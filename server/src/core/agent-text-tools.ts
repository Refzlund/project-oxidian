import { extensionOf } from '@oxidian/paths';
import { LIMITS, SyncError, toHex, utf8 } from '@oxidian/protocol';

/*
	──────────────────────────────
	    Texts, for agent tools
	──────────────────────────────
	What the agent tools do with a text once they have it: its version, a page of its lines, the lines holding some words,
	one exact piece replaced, and where a long listing goes on. Pure, so a note (whose text the vault holds) and a text file
	(which only the Worker reads) are treated alike.
*/

/** The largest text file the tools read, in bytes: as many characters as a tool writes, when each takes three. */
export const TEXT_FILE_MAX = 3 * LIMITS.agentWriteChars;
/** A matching line is shown at most this long, cut around its first match. */
const MATCH_CHARS = 300;

/** Files that are never text, by extension: answered without reading them. Anything else is tried (`decodeText`). */
const BINARY = new Set(
	(
		'png jpg jpeg gif webp bmp ico icns avif heic heif tif tiff psd ai eps ' +
		'mp3 wav m4a ogg oga opus flac aac 3gp mp4 m4v mov mkv avi webm ogv ' +
		'pdf doc docx xls xlsx ppt pptx odt ods odp epub mobi ' +
		'zip gz tgz bz2 xz zst 7z rar tar jar apk dmg iso exe msi dll so dylib bin wasm class pyc o ' +
		'woff woff2 ttf otf eot sqlite sqlite3 db'
	).split(' ')
);

/** Whether a file may be text, by its name alone. */
export const mayBeText = (path: string): boolean => !BINARY.has(extensionOf(path));

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** A file's bytes as text, exactly (a byte order mark is kept); null when they aren't UTF-8 text. */
export function decodeText(bytes: Uint8Array): string | null {
	if (bytes.includes(0)) return null;
	try {
		return decoder.decode(bytes);
	} catch {
		// RECOVER: not UTF-8: "not a text file", which the caller words.
		return null;
	}
}

/** Lines as an editor counts them: one that only ends the line before isn't a line. */
export function countLines(text: string): number {
	if (text === '') return 0;
	let n = text.endsWith('\n') ? 0 : 1;
	for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) n++;
	return n;
}

/** Some of a text's lines (`linesFrom`). */
export interface LinePage {
	text: string;
	/** Lines in the whole text. */
	lines: number;
	/** More comes after these: ask for `line` + `count`. Also true of a line cut inside, whose rest is lost. */
	more: boolean;
	/** Lines given, one cut inside included. */
	count: number;
}

/**
 * @description Whole lines from `line` on (1 is the first), at most `lines` of them and `max` characters: exactly the text's
 *   own characters, so pages put together are the text. One line longer than `max` is cut inside; the rest of it can't be
 *   asked for.
 */
export function linesFrom(text: string, line: number, lines = Infinity, max: number = LIMITS.agentReadChars): LinePage {
	const total = countLines(text);
	let start = 0;
	for (let n = 1; n < line && start < text.length; n++) {
		const end = text.indexOf('\n', start);
		start = end === -1 ? text.length : end + 1;
	}
	let end = start;
	let count = 0;
	let cut = false;
	while (count < lines && end < text.length) {
		const at = text.indexOf('\n', end);
		const next = at === -1 ? text.length : at + 1;
		if (next - start > max) {
			if (count === 0) {
				cut = true;
				count = 1;
				end = start + max;
				// Never half of a character made of two units.
				if (/[\ud800-\udbff]/.test(text[end - 1])) end--;
			}
			break;
		}
		end = next;
		count++;
	}
	return { text: text.slice(start, end), lines: total, more: cut || line - 1 + count < total, count };
}

/** One line of a text that holds the words looked for. */
export interface LineMatch {
	line: number;
	text: string;
}

/**
 * @description The lines holding every word of `query`, in any letter case and order.
 * @param after - only lines after this one (0: all)
 * @param max - at most this many
 */
export function matchingLines(text: string, query: string, after: number, max: number): LineMatch[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const whole = text.toLowerCase();
	const found: LineMatch[] = [];
	if (!words.length || words.some((w) => !whole.includes(w))) return found;
	let start = 0;
	for (let line = 1; start < text.length && found.length < max; line++) {
		const at = text.indexOf('\n', start);
		const end = at === -1 ? text.length : at;
		if (line > after) {
			const shown = text.slice(start, end).replace(/\r$/, '');
			const lower = shown.toLowerCase();
			if (words.every((w) => lower.includes(w))) found.push({ line, text: cutAround(shown, lower.indexOf(words[0])) });
		}
		start = end + 1;
	}
	return found;
}

function cutAround(line: string, at: number): string {
	if (line.length <= MATCH_CHARS) return line;
	const start = Math.max(0, Math.min(at - MATCH_CHARS / 4, line.length - MATCH_CHARS));
	const end = start + MATCH_CHARS;
	return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

/**
 * @description `find` replaced by `replace`, where it is once, or everywhere with `all`.
 * @returns the new text and how many were replaced; without `all`, `times` as found when that isn't once
 */
export function replaceIn(text: string, find: string, replace: string, all: boolean): { text: string; replaced: number } | { times: number } {
	const pieces = text.split(find);
	const times = pieces.length - 1;
	if (times === 0 || (times > 1 && !all)) return { times };
	return { text: pieces.join(replace), replaced: times };
}

/**
 * Where a listing or a search goes on: after a file the caller was shown or may see (its path in lower case and its id),
 * or, with `line`, in that file after that line.
 * → KEY: never made from a file hidden from the caller: it travels through them.
 */
export interface Cursor {
	key: string;
	fileId: string;
	line: number;
}

export const writeCursor = (c: Cursor): string => JSON.stringify([c.key, c.fileId, c.line]);

/** Reads a `next` back. @throws bad-request for anything `writeCursor` didn't make */
export function readCursor(text: string): Cursor {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		// RECOVER: never a `next` of ours: refused as any malformed argument is.
		throw new SyncError('bad-request');
	}
	const [key, fileId, line] = Array.isArray(parsed) && parsed.length === 3 ? (parsed as unknown[]) : [];
	if (typeof key !== 'string' || typeof fileId !== 'string' || !Number.isInteger(line)) throw new SyncError('bad-request');
	return { key, fileId, line: line as number };
}

// ── A text's version ──

const K = (() => {
	// The first 32 bits of the fractional parts of the cube roots of the first 64 primes (FIPS 180-4).
	const k = new Uint32Array(64);
	for (let n = 2, i = 0; i < 64; n++) {
		let prime = true;
		for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
		if (prime) k[i++] = Math.floor((Math.cbrt(n) % 1) * 2 ** 32);
	}
	return k;
})();
const START = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/**
 * @description A text's version: SHA-256 of it as UTF-8, lower-case hex.
 *   → KEY: worked out without `await`, unlike `sha256` (`crypto.subtle`): the vault compares a note's version and writes the
 *     new text in one uninterrupted step, so nobody's edit can come between the two.
 */
export function textVersion(text: string): string {
	const data = utf8.encode(text);
	const padded = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
	padded.set(data);
	padded[data.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor(data.length / 2 ** 29));
	view.setUint32(padded.length - 4, (data.length << 3) >>> 0);
	const h = Uint32Array.from(START);
	const w = new Uint32Array(64);
	for (let at = 0; at < padded.length; at += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
		for (let i = 16; i < 64; i++) {
			const x = w[i - 15];
			const y = w[i - 2];
			const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
			const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
			w[i] = w[i - 16] + s0 + w[i - 7] + s1;
		}
		let [a, b, c, d, e, f, g, i8] = h;
		for (let i = 0; i < 64; i++) {
			const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
			const t1 = (i8 + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
			const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
			const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
			i8 = g;
			g = f;
			f = e;
			e = (d + t1) | 0;
			d = c;
			c = b;
			b = a;
			a = (t1 + t2) | 0;
		}
		[a, b, c, d, e, f, g, i8].forEach((v, i) => (h[i] += v));
	}
	const out = new Uint8Array(32);
	const outView = new DataView(out.buffer);
	h.forEach((v, i) => outView.setUint32(i * 4, v));
	return toHex(out);
}

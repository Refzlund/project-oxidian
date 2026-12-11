import type { FileFacts } from '@oxidian/protocol';

export type { FileFacts };

export type ParseError = { error: 'frontmatter' | 'unknown'; message: string };
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

/** Longest partial link target or tag the reader holds between pieces. */
export const LIMIT = 4096;
/** Longest frontmatter line, and the whole frontmatter, in UTF-16 units. */
export const FM_LINE_MAX = 65536;
export const FM_SIZE_MAX = 1 << 20;
/** Longest canvas file the reader buffers. */
export const CANVAS_MAX = 64 << 20;

/**
 * Where the inline reader is.
 * text: plain text. tag: after `#`. wiki: inside `[[`. dest: inside `](`.
 * code: inline code. math: inline `$`. mathBlock: `$$`. comment: `%%`. html: `<!--`.
 */
export type Mode = 'text' | 'tag' | 'wiki' | 'dest' | 'code' | 'math' | 'mathBlock' | 'comment' | 'html';

export interface InlineState {
	m: Mode;
	/** The previous character is whitespace or the start of a line: a `#` here may start a tag. */
	ws: boolean;
	/** The previous character was an unescaped backslash. */
	esc: boolean;
	/** Backticks counted so far: an opening run in text, a closing run in code. */
	ticks: number;
	/** Length of the backtick run that opened the current inline code. */
	codeLen: number;
	/** A `%` was read (text: may open `%%`; comment: may close it). */
	pct: boolean;
	/** Progress through `<!--` in text, or `-` read towards `-->` in html. */
	lt: number;
	/** A `!` was read: may open an embed. */
	bang: boolean;
	/** A `[` was read: 1 link, 2 embed. */
	br: number;
	/** An open `[` on this line may be link text: 1 link, 2 embed. */
	md: number;
	/** A `]` was read. */
	rb: boolean;
	/** A `$` was read (text: may open maths; math/mathBlock: may close it). */
	dollar: boolean;
	/** Inside inline maths, the previous character is whitespace. */
	mws: boolean;
	/** The current wiki link or destination is an embed. */
	embed: boolean;
	/** The partial target or tag read so far. */
	buf: string;
	/** Wiki link: 0 reading the target, 1 past `#` or `|`. */
	part: number;
	/** The current link target is external: its text is not kept. */
	ext: boolean;
	/** Open parentheses inside a destination. */
	depth: number;
	/** This reader is the alternative reading and may not fork again. */
	noAlt: boolean;
	/** `$` is plain text for this reader. */
	noMath: boolean;
}

/**
 * The reading of the text as if the inline code or maths that is open had no closing
 * delimiter. Its facts are held until the primary reading closes (drop) or cannot (adopt).
 */
export interface AltState {
	s: InlineState;
	tags: string[];
	links: string[];
	embeds: string[];
	unknown: boolean;
}

export interface LineState {
	/** The start of the line is still being read: leading whitespace and a possible fence. */
	ls: boolean;
	lead: number;
	/** Fence character seen at the start of the line, and how many. */
	fch: string;
	run: number;
	/** The line has held only whitespace so far. */
	blank: boolean;
}

export interface FenceState {
	ch: string;
	len: number;
	/** Still on the opening line, reading the info string. */
	opening: boolean;
	info: string;
	/** Closing-line scan: 0 leading space, 1 fence run, 2 trailing space, 3 not a closing line. */
	phase: number;
	run: number;
}

export interface FmState {
	props: Record<string, unknown>;
	/** The frontmatter line read so far. */
	line: string;
	size: number;
	/** The last key whose value was empty or a block scalar. */
	key: string | null;
	mode: 'none' | 'list' | 'block';
	/** Block scalar header, e.g. `|` or `>-`. */
	style: string;
	indent: number;
	lines: string[];
}

/** Everything the reader knows between two pieces of text. Plain data: safe to JSON. */
export interface ParserState {
	v: 1;
	/** Nothing has been read yet: frontmatter may start here. */
	start: boolean;
	failed: null | 'frontmatter' | 'unknown';
	/** A high surrogate waiting for its pair. */
	hi: string;
	/** The last character was `\r`: a `\n` next is part of the same line break. */
	cr: boolean;
	/** Dashes and spaces read on the first line, which may open frontmatter. */
	probe: { n: number; sp: number } | null;
	fm: FmState | null;
	line: LineState;
	fence: FenceState | null;
	inl: InlineState;
	alt: AltState | null;
	/** Canvas files: the JSON read so far. */
	canvas: string | null;
}

export const newInline = (): InlineState => ({
	m: 'text',
	ws: true,
	esc: false,
	ticks: 0,
	codeLen: 0,
	pct: false,
	lt: 0,
	bang: false,
	br: 0,
	md: 0,
	rb: false,
	dollar: false,
	mws: false,
	embed: false,
	buf: '',
	part: 0,
	ext: false,
	depth: 0,
	noAlt: false,
	noMath: false,
});

export const newLine = (): LineState => ({ ls: true, lead: 0, fch: '', run: 0, blank: true });

export const newState = (): ParserState => ({
	v: 1,
	start: true,
	failed: null,
	hi: '',
	cr: false,
	probe: null,
	fm: null,
	line: newLine(),
	fence: null,
	inl: newInline(),
	alt: null,
	canvas: null,
});

function deepFreeze<T>(o: T): T {
	if (o && typeof o === 'object') {
		for (const v of Object.values(o)) deepFreeze(v);
		Object.freeze(o);
	}
	return o;
}

/** The state before any text. */
export const START: ParserState = deepFreeze(newState());

export function isWs(c: string): boolean {
	if (c === ' ' || c === '\t' || c === '\n') return true;
	return c > '\x7f' ? /^\s$/u.test(c) : c === '\f' || c === '\v' || c === '\r';
}

const TAG_RE = /^[\p{L}\p{N}\p{M}_\-/]+$/u;

export function isTagChar(c: string): boolean {
	if (c.length === 1 && c < '\x80') {
		return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '-' || c === '/';
	}
	return TAG_RE.test(c);
}

/** A tag needs at least one character that is not a digit. */
export const validTag = (t: string): boolean => t.length > 0 && /[^0-9]/.test(t);

const SCHEME_PREFIX = /^([A-Za-z][A-Za-z0-9+.-]+):/;

function safeDecode(s: string): string {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
}

/**
 * The note a link points at, or null. External schemes give null; `obsidian://` gives the
 * `file` parameter. Markdown destinations are percent-decoded and lose their `#fragment`.
 */
export function resolveTarget(raw: string, markdown: boolean): string | null {
	const m = SCHEME_PREFIX.exec(raw);
	if (m) {
		if (m[1]!.toLowerCase() !== 'obsidian') return null;
		const q = raw.indexOf('?');
		if (q < 0) return null;
		for (const pair of raw.slice(q + 1).split('&')) {
			const eq = pair.indexOf('=');
			if (eq > 0 && pair.slice(0, eq) === 'file') {
				const file = safeDecode(pair.slice(eq + 1));
				const h = file.indexOf('#');
				const t = (h >= 0 ? file.slice(0, h) : file).trim();
				return t || null;
			}
		}
		return null;
	}
	let t = raw;
	if (markdown) {
		const h = t.indexOf('#');
		if (h >= 0) t = t.slice(0, h);
		t = safeDecode(t);
	}
	t = t.trim();
	return t || null;
}

/** True when `buf` (a partial target ending before a `:`) names an external scheme. */
export function externalScheme(buf: string): boolean {
	const b = buf.replace(/^\s*<?/, '');
	return /^[A-Za-z][A-Za-z0-9+.-]+$/.test(b) && b.toLowerCase() !== 'obsidian';
}

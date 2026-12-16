const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Bytes per `btoa` call: a multiple of 3, so only the last piece is padded and the pieces join into one valid
 * text, and small enough for `String.fromCharCode.apply`'s argument limit.
 */
const BASE64_PIECE = 3 * 8192;

/**
 * @description Standard base64 with padding.
 *   → GOTCHA: built in pieces and joined once. Appending four characters at a time made V8 keep a rope of tiny
 *   strings, about 19 bytes of heap per input byte (a 4 MiB note's text took 78 MB under node, close to a Durable
 *   Object's 128 MB; this way took 28 ms and no such growth).
 *   → GOTCHA: both that rope and `apply`'s argument-count limit are V8's (workerd, Obsidian). The tests run on Bun,
 *   which is JavaScriptCore: they prove the bytes are right, not the memory, and not the piece size's limit on V8.
 *   Measure under node before changing how this builds its text or raising `BASE64_PIECE`.
 * @param bytes - any bytes
 * @returns the text, `=`-padded to a multiple of 4
 * @example toBase64(new Uint8Array([104, 105])) // 'aGk='
 */
export function toBase64(bytes: Uint8Array): string {
	const pieces: string[] = [];
	for (let i = 0; i < bytes.length; i += BASE64_PIECE) {
		pieces.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_PIECE) as unknown as number[])));
	}
	return pieces.join('');
}

const LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64.length; i++) LOOKUP[B64.charCodeAt(i)] = i;
LOOKUP['-'.charCodeAt(0)] = 62;
LOOKUP['_'.charCodeAt(0)] = 63;

export function fromBase64(text: string): Uint8Array {
	const clean = text.replace(/[=\s]/g, '');
	const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
	let bits = 0;
	let value = 0;
	let o = 0;
	for (let i = 0; i < clean.length; i++) {
		const v = LOOKUP[clean.charCodeAt(i)] ?? -1;
		if (v < 0) throw new Error('bad base64');
		value = (value << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (value >> bits) & 255;
		}
	}
	return out.subarray(0, o);
}

export const toBase64Url = (bytes: Uint8Array): string =>
	toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const utf8 = {
	encode: (text: string): Uint8Array => new TextEncoder().encode(text),
	decode: (bytes: Uint8Array): string => new TextDecoder().decode(bytes)
};

export function toHex(bytes: Uint8Array): string {
	let out = '';
	for (const b of bytes) out += b.toString(16).padStart(2, '0');
	return out;
}

export function randomId(bytes = 16): string {
	return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

import { expect, test } from 'bun:test';
import { fromBase64, toBase64, toBase64Url } from './encoding';

/** The implementation `toBase64` replaced (one character group at a time), kept as the reference it must match. */
function referenceBase64(bytes: Uint8Array): string {
	const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	let out = '';
	let i = 0;
	for (; i + 2 < bytes.length; i += 3) {
		const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
		out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
	}
	const rest = bytes.length - i;
	if (rest === 1) {
		const n = bytes[i] << 16;
		out += B64[n >> 18] + B64[(n >> 12) & 63] + '==';
	} else if (rest === 2) {
		const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
		out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '=';
	}
	return out;
}

/** Deterministic bytes, every value 0-255 likely. */
function bytesOf(n: number, seed: number): Uint8Array {
	const out = new Uint8Array(n);
	let s = seed;
	for (let i = 0; i < n; i++) {
		s = (s * 1664525 + 1013904223) >>> 0;
		out[i] = s >>> 24;
	}
	return out;
}

/** Every length to 300 (each remainder of 3), and lengths around the 24,576-byte pieces it is built in. */
const LENGTHS = [
	...Array.from({ length: 301 }, (_, i) => i),
	...[1, 2, 3, 4].flatMap((k) => [k * 24_576 - 2, k * 24_576 - 1, k * 24_576, k * 24_576 + 1, k * 24_576 + 2]),
	1_000_001,
	1_000_002,
	1_000_003
];

test('toBase64 is byte for byte the old encoding, at every length and remainder', () => {
	for (const [i, n] of LENGTHS.entries()) {
		const bytes = bytesOf(n, i + 1);
		expect([n, toBase64(bytes)]).toEqual([n, referenceBase64(bytes)]);
	}
});

test('fromBase64 reads back what toBase64 wrote, and the url-safe form too', () => {
	for (const [i, n] of LENGTHS.entries()) {
		const bytes = bytesOf(n, i + 7);
		expect([n, Buffer.from(fromBase64(toBase64(bytes))).equals(Buffer.from(bytes))]).toEqual([n, true]);
		expect([n, Buffer.from(fromBase64(toBase64Url(bytes))).equals(Buffer.from(bytes))]).toEqual([n, true]);
	}
});

test('a view into a larger buffer encodes only its own bytes', () => {
	const whole = bytesOf(100_000, 3);
	const view = whole.subarray(10_001, 60_004);
	expect(toBase64(view)).toBe(referenceBase64(view.slice()));
});

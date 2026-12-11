import { describe, expect, test } from 'bun:test';
import { checkStructured, chunkStream, contentHash, createChunker, merge3, sha256 } from './index';

const small = { min: 64, avg: 256, max: 1024 };

function random(n: number, seed = 1): Uint8Array {
	const out = new Uint8Array(n);
	let s = seed;
	for (let i = 0; i < n; i++) {
		s = (s * 1103515245 + 12345) >>> 0;
		out[i] = s >>> 24;
	}
	return out;
}

function cutAll(bytes: Uint8Array, pieceSize = bytes.length): Uint8Array[] {
	const c = createChunker(small);
	const out: Uint8Array[] = [];
	for (let i = 0; i < bytes.length; i += pieceSize) out.push(...c.push(bytes.subarray(i, i + pieceSize)));
	out.push(...c.end());
	return out;
}

const join = (chunks: Uint8Array[]) => {
	const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
	let o = 0;
	for (const c of chunks) {
		out.set(c, o);
		o += c.length;
	}
	return out;
};

describe('FastCDC chunker', () => {
	const data = random(100_000);

	test('chunks join back to the input, within the size limits', () => {
		const chunks = cutAll(data);
		expect(join(chunks)).toEqual(data as Uint8Array<ArrayBuffer>);
		for (const c of chunks.slice(0, -1)) {
			expect(c.length).toBeGreaterThanOrEqual(small.min);
			expect(c.length).toBeLessThanOrEqual(small.max);
		}
	});

	test('boundaries do not depend on how the stream is cut into pieces', () => {
		const whole = cutAll(data).map((c) => c.length);
		for (const piece of [1, 7, 333, 4096]) expect(cutAll(data, piece).map((c) => c.length)).toEqual(whole);
	});

	test('an insert near the start only changes the chunks around it', async () => {
		const edited = new Uint8Array(data.length + 10);
		edited.set(data.subarray(0, 500));
		edited.set(random(10, 9), 500);
		edited.set(data.subarray(500), 510);
		const a = await Promise.all(cutAll(data).map(sha256));
		const b = new Set(await Promise.all(cutAll(edited).map(sha256)));
		const shared = a.filter((h) => b.has(h)).length;
		expect(shared).toBeGreaterThan(a.length - 4);
	});

	test('the empty input has no chunks', () => expect(cutAll(new Uint8Array(0))).toEqual([]));
});

describe('hashes', () => {
	test('sha256 of "abc"', async () =>
		expect(await sha256(new TextEncoder().encode('abc'))).toBe(
			'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
		));

	test('chunkStream gives the same content hash however the stream is split', async () => {
		const data = random(50_000, 3);
		async function* pieces(size: number) {
			for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
		}
		const hashOf = async (size: number) => {
			const refs = [];
			for await (const c of chunkStream(pieces(size), small)) refs.push({ hash: c.hash, size: c.size });
			return contentHash(refs);
		};
		expect(await hashOf(13)).toBe(await hashOf(50_000));
	});
});

describe('merge3', () => {
	const base = 'a\nb\nc\nd\ne\n';
	test('changes to different lines both apply', () =>
		expect(merge3(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toEqual({ text: 'A\nb\nc\nd\nE\n' }));
	test('inserts on both sides', () =>
		expect(merge3(base, 'a\nx\nb\nc\nd\ne\n', 'a\nb\nc\nd\ne\ny\n')).toEqual({ text: 'a\nx\nb\nc\nd\ne\ny\n' }));
	test('one side deletes, the other edits elsewhere', () =>
		expect(merge3(base, 'a\nc\nd\ne\n', 'a\nb\nc\nD\ne\n')).toEqual({ text: 'a\nc\nD\ne\n' }));
	test('the same change on both sides', () =>
		expect(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nB\nc\nd\ne\n')).toEqual({ text: 'a\nB\nc\nd\ne\n' }));
	test('different changes to the same line conflict', () =>
		expect(merge3(base, 'a\nX\nc\nd\ne\n', 'a\nY\nc\nd\ne\n')).toEqual({ conflict: true }));
	test('no final newline', () => expect(merge3('a\nb\n', 'a\nb\nc', 'z\nb\n')).toEqual({ text: 'z\nb\nc' }));
	test('empty base', () => expect(merge3('', 'x', 'y')).toEqual({ conflict: true }));
	test('CRLF lines', () =>
		expect(merge3('a\r\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n')).toEqual({ text: 'A\r\nb\r\nC\r\n' }));
});

test('structured checks', () => {
	expect(checkStructured('a.json', '{"a":1}')).toBe(true);
	expect(checkStructured('a.canvas', '{"a":')).toBe(false);
	expect(checkStructured('a.txt', '{')).toBe(true);
});

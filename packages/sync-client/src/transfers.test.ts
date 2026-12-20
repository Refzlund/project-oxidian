import { expect, test } from 'bun:test';
import { LIMITS, type FileMeta } from '@oxidian/protocol';
import type { Api } from './api';
import { MemoryFs } from './memory';
import { WaitingForWifi } from './mobile-data';
import { Transfers } from './transfers';

/**
 * A server stub that answers `missing` from a set of hashes it lacks, recording the size of every request.
 * @param lacks - the hashes this server doesn't have
 */
function server(lacks: Set<string>) {
	const asked: number[] = [];
	const api = {
		missing: async (hashes: string[]) => {
			asked.push(hashes.length);
			return hashes.filter((h) => lacks.has(h));
		}
	} as unknown as Api;
	return { api, asked };
}

test('which chunks the server lacks is asked for every hash, a batch at a time: none past the first batch is taken as there', async () => {
	// 2.5 batches' worth, with lacking hashes in every batch, the last one included.
	const hashes = Array.from({ length: LIMITS.missingBatch * 2 + LIMITS.missingBatch / 2 }, (_, i) => `h${i}`);
	const lacks = new Set(hashes.filter((_, i) => i % 7 === 0));
	expect([...lacks].some((h) => hashes.indexOf(h) >= LIMITS.missingBatch * 2)).toBe(true);
	const { api, asked } = server(lacks);

	const missing = await new Transfers(api, new MemoryFs()).missing(hashes);

	expect([...missing].sort()).toEqual([...lacks].sort());
	expect(asked).toEqual([LIMITS.missingBatch, LIMITS.missingBatch, LIMITS.missingBatch / 2]);
});

/** A gate that refuses files over `max` bytes, and the bytes it was told travelled. */
function gate(max: number) {
	const told = { spent: [] as number[], passed: [] as string[] };
	return {
		told,
		gate: {
			check: async (path: string, bytes: number) => {
				if (bytes > max) throw new WaitingForWifi('size');
			},
			spent: async (bytes: number) => void told.spent.push(bytes),
			passed: (path: string) => void told.passed.push(path)
		}
	};
}

/** A server stub holding chunks, recording every chunk sent and fetched. */
function chunkServer() {
	const chunks = new Map<string, Uint8Array>();
	const calls = { put: 0, get: 0 };
	const api = {
		missing: async (hashes: string[]) => hashes.filter((h) => !chunks.has(h)),
		putChunk: async (hash: string, bytes: Uint8Array) => {
			calls.put++;
			chunks.set(hash, bytes);
		},
		getChunk: async (hash: string) => {
			calls.get++;
			return chunks.get(hash)!;
		}
	} as unknown as Api;
	return { api, calls };
}

test('a gate refuses an upload or a download before a single chunk travels, and hears the bytes of those that go', async () => {
	const { api, calls } = chunkServer();
	const fs = new MemoryFs();
	fs.put('big.bin', 'x'.repeat(100));
	fs.put('small.bin', 'y'.repeat(10));
	const { gate: limit, told } = gate(50);
	const transfers = new Transfers(api, fs, undefined, null, limit);

	await expect(transfers.upload('big.bin')).rejects.toBeInstanceOf(WaitingForWifi);
	expect(calls.put).toBe(0);
	const up = await transfers.upload('small.bin');
	expect(calls.put).toBe(1);
	expect(told).toEqual({ spent: [10], passed: ['small.bin'] });

	// The other way: the big file (sent by a transfer without a gate) can't come down; the small one can.
	const bigUp = await new Transfers(api, fs).upload('big.bin');
	const meta = (u: typeof up, path: string) => ({ fileId: path, path, kind: 'blob', scope: 'vault', owner: '', version: 1, hash: u.hash, size: u.size, mtime: 0, deleted: false, level: 'edit', chunks: u.chunks }) as FileMeta;
	calls.get = 0;
	await expect(transfers.download(meta(bigUp, 'big.bin'), 'big copy.bin')).rejects.toBeInstanceOf(WaitingForWifi);
	expect(calls.get).toBe(0);
	expect(fs.files.has('big copy.bin')).toBe(false);
	await transfers.download(meta(up, 'small.bin'), 'small copy.bin');
	expect(fs.text('small copy.bin')).toBe('y'.repeat(10));
	expect(told).toEqual({ spent: [10, 10], passed: ['small.bin', 'small copy.bin'] });
});

import { expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { Api } from './api';
import { MemoryFs } from './memory';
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

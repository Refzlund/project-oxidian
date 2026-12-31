import { describe, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { LIMITS, SyncError, type FileMeta } from '@oxidian/protocol';
import type { Api } from './api';
import { AHEAD_MS } from './ahead';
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
			limits: (): object | null => ({ max }),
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

describe('small files fetched before their turn', () => {
	/** A server stub that has files, gives their chunks alone or in bundles, and records both. */
	async function bundles(texts: string[], options: ConstructorParameters<typeof Transfers>[4] = null, now?: () => number) {
		const stored = new Map<string, Uint8Array>();
		const asked = { alone: 0, bundles: [] as number[], hashes: [] as string[], atOnce: 0, most: 0 };
		const files: FileMeta[] = [];
		for (const [i, text] of texts.entries()) {
			const bytes = new TextEncoder().encode(text);
			const chunks = bytes.length ? [{ hash: await sha256(bytes), size: bytes.length }] : [];
			for (const { hash } of chunks) stored.set(hash, bytes);
			files.push({ fileId: `f${i}`, path: `${i}.txt`, kind: 'blob', scope: 'vault', owner: '', version: 1, hash: await contentHash(chunks), size: bytes.length, mtime: 0, deleted: false, level: 'edit', chunks } as FileMeta);
		}
		const stub = {
			news: 0,
			getChunk: async (hash: string) => (asked.alone++, stored.get(hash)!),
			chunkBundle: async (hashes: string[]) => {
				asked.bundles.push(hashes.length);
				asked.hashes.push(...hashes);
				asked.most = Math.max(asked.most, ++asked.atOnce);
				await Bun.sleep(1);
				asked.atOnce--;
				return new Map(hashes.map((hash) => [hash, stored.get(hash)!.slice()]));
			}
		};
		const fs = new MemoryFs();
		const transfers = new Transfers(stub as unknown as Api, fs, undefined, null, options, now);
		const all = async () => {
			for (const file of files) await transfers.download(file, file.path);
			return files.map((file) => fs.text(file.path));
		};
		return { stub, asked, files, stored, transfers, all };
	}
	const held = (transfers: Transfers) => (transfers as unknown as { ahead: { bytes: number } }).ahead.bytes;

	test('70 files come in 3 requests, each once, and nothing of them is kept', async () => {
		const texts = Array.from({ length: 70 }, (_, i) => `file ${i}`);
		const { transfers, files, asked, all } = await bundles(texts);
		await transfers.bringAhead(files);
		expect(await all()).toEqual(texts);
		expect(asked).toMatchObject({ alone: 0, bundles: [32, 32, 6] });
		expect(held(transfers)).toBe(0);
		// Each is there once: the same file fetched again is asked for.
		await all();
		expect(asked.alone).toBe(70);
	});

	test('what several files have alike is asked for once and there for each of them; an empty file needs nothing', async () => {
		const { transfers, files, asked, all } = await bundles(['same', 'other', '', 'same', 'same']);
		await transfers.bringAhead(files);
		await transfers.bringAhead(files);
		expect(await all()).toEqual(['same', 'other', '', 'same', 'same']);
		expect(asked).toMatchObject({ alone: 0, bundles: [2] });
		expect(held(transfers)).toBe(0);
	});

	test('a file read into memory finds it there too', async () => {
		const { transfers, files, asked } = await bundles(['words']);
		await transfers.bringAhead(files);
		expect([await transfers.text(files[0]), asked.alone]).toEqual(['words', 0]);
		expect([await transfers.text(files[0]), asked.alone]).toEqual(['words', 1]);
	});

	test('large files are left out, and so is all that is past the room there is: no more is asked for, a few bundles at once', async () => {
		const each = 900_000;
		const texts = ['x'.repeat(1024 * 1024 + 1), ...Array.from({ length: 12 }, (_, i) => String.fromCharCode(97 + i).repeat(each))];
		const { transfers, files, asked, all } = await bundles(texts);
		await transfers.bringAhead(files);
		const fits = Math.floor(LIMITS.aheadBytes / each);
		expect(asked.hashes.sort()).toEqual(files.slice(1, fits + 1).map((file) => file.chunks![0].hash).sort());
		expect(asked.bundles.every((count) => count * each <= LIMITS.aheadBytes / 4)).toBe(true);
		expect(asked.most).toBe(4);
		expect(held(transfers)).toBeLessThanOrEqual(LIMITS.aheadBytes);
		expect(await all()).toEqual(texts);
		expect(asked.alone).toBe(texts.length - fits);
	});

	test('a chunk that isn’t what its hash says, or is missing from the answer, is fetched by itself', async () => {
		const texts = ['one', 'two', 'three'];
		const { stub, transfers, files, asked, all } = await bundles(texts);
		const whole = stub.chunkBundle;
		stub.chunkBundle = async (hashes) => {
			const answer = await whole(hashes);
			answer.set(files[0].chunks![0].hash, new TextEncoder().encode('0ne'));
			answer.delete(files[2].chunks![0].hash);
			return answer;
		};
		await transfers.bringAhead(files);
		expect(await all()).toEqual(texts);
		expect(asked.alone).toBe(2);
	});

	test('a server that doesn’t know the question is asked once, and otherwise twice in vain, until all is let go of. It isn’t told of, and the files come', async () => {
		const texts = Array.from({ length: 300 }, (_, i) => `file ${i}`);
		for (const [refusal, again] of [[new SyncError('not-found', 404), false], [new SyncError('bad-request', 400), false], [new SyncError('forbidden', 403), false], [new SyncError('network', 0), true], [new SyncError('rate-limited', 429), true], [new TypeError('cut off'), true]] as const) {
			const { stub, transfers, files, asked, all } = await bundles(texts);
			const whole = stub.chunkBundle;
			let refused = 0;
			stub.chunkBundle = async () => {
				refused++;
				throw refusal;
			};
			await transfers.bringAhead(files);
			// (Those that were out together.)
			expect(refused).toBe(4);
			await transfers.bringAhead(files);
			await transfers.bringAhead(files);
			expect([refusal.message, refused]).toEqual([refusal.message, again ? 8 : 4]);
			stub.chunkBundle = whole;
			await transfers.bringAhead(files.slice(0, 5));
			expect(asked.bundles).toEqual([]);
			transfers.forgetAhead();
			await transfers.bringAhead(files.slice(0, 5));
			expect([refusal.message, asked.bundles]).toEqual([refusal.message, [5]]);
			expect(await all()).toEqual(texts);
			expect(asked.alone).toBe(295);
		}
	});

	test('an answer in between makes the count of those in vain begin anew', async () => {
		const { stub, transfers, files, asked } = await bundles(['one', 'two']);
		const whole = stub.chunkBundle;
		const inVain = async (): Promise<never> => Promise.reject(new SyncError('network', 0));
		for (let i = 0; i < 3; i++)
			for (const now of [inVain, whole]) {
				stub.chunkBundle = now;
				await transfers.bringAhead(files);
				expect(files.map((file) => transfers.isHere(file))).toEqual(now === whole ? [true, true] : [false, false]);
				for (const file of files) await transfers.download(file, file.path);
			}
		expect(asked.bundles).toEqual([2, 2, 2]);
	});

	test('let go of, or with the log read again, there is nothing of it, also of what was still on its way', async () => {
		const { stub, transfers, files, asked, all } = await bundles(['one', 'two']);
		await transfers.bringAhead(files);
		transfers.forgetAhead();
		expect(held(transfers)).toBe(0);
		const coming = transfers.bringAhead(files);
		transfers.forgetAhead();
		await coming;
		expect(held(transfers)).toBe(0);
		await transfers.bringAhead(files);
		stub.news++;
		expect(await all()).toEqual(['one', 'two']);
		expect(asked.alone).toBe(2);
	});

	test('let go of while they are on their way, no further ones are asked for', async () => {
		const { transfers, files, asked } = await bundles(Array.from({ length: 300 }, (_, i) => `file ${i}`));
		const coming = transfers.bringAhead(files);
		transfers.forgetAhead();
		await coming;
		// (Those that were out together, of ten.)
		expect(asked.bundles).toEqual([32, 32, 32, 32]);
	});

	test('one that waited for more than a minute is fetched by itself, or brought anew: it may have been closed to this person since', async () => {
		let time = 0;
		const texts = ['one', 'two', 'three'];
		const { transfers, files, asked, all } = await bundles(texts, null, () => time);
		const here = () => files.map((file) => transfers.isHere(file));
		await transfers.bringAhead(files.slice(0, 2));
		time = AHEAD_MS;
		expect(here()).toEqual([true, true, false]);
		await transfers.bringAhead(files.slice(2));
		time++;
		expect(here()).toEqual([false, false, true]);
		expect([await all(), asked.alone, held(transfers)]).toEqual([texts, 2, 0]);

		await transfers.bringAhead(files);
		time += AHEAD_MS + 1;
		await transfers.bringAhead(files);
		expect([await all(), asked.alone, asked.bundles, held(transfers)]).toEqual([texts, 2, [2, 1, 3, 3], 0]);
	});

	test('nor is the rest of a file taken from what waited too long as its first part was being written', async () => {
		let time = 0;
		const { transfers, files, asked } = await bundles(['one', 'two'], null, () => time);
		const chunks = files.flatMap((file) => file.chunks!);
		const whole = { ...files[0], path: 'whole.txt', chunks, size: 6, hash: await contentHash(chunks) };
		await transfers.bringAhead([whole]);
		expect([transfers.isHere(whole), asked.bundles]).toEqual([true, [2]]);
		const { fs } = transfers as unknown as { fs: MemoryFs };
		const write = fs.write.bind(fs);
		fs.write = (path, pieces, where) => {
			async function* slowly(): AsyncGenerator<Uint8Array> {
				for await (const piece of pieces) {
					yield piece;
					time = AHEAD_MS + 1;
				}
			}
			return write(path, slowly(), where);
		};
		await transfers.download(whole, whole.path);
		expect([fs.text(whole.path), asked.alone, held(transfers)]).toEqual(['onetwo', 1, 0]);
	});

	test('a file is here with all of its chunks only, and not where nobody knows which it has', async () => {
		const { transfers, files } = await bundles(['one', 'two', 'three', '']);
		await transfers.bringAhead(files.slice(0, 2));
		const [one, two, three, empty] = files;
		const isHere = (...parts: FileMeta[]) => transfers.isHere({ ...one, chunks: parts.flatMap(({ chunks }) => chunks!) });
		expect([isHere(one, two), isHere(one, three), transfers.isHere({ ...one, chunks: undefined }), isHere(empty)]).toEqual([true, false, false, true]);
	});

	test('on limited mobile data nothing comes before its turn; else what came is counted, once', async () => {
		const { gate: limit, told } = gate(50);
		const limited = await bundles(['one', 'three'], limit);
		await limited.transfers.bringAhead(limited.files);
		expect([limited.asked.bundles, told.spent]).toEqual([[], []]);

		limit.limits = () => null;
		const { transfers, files, all } = await bundles(['one', 'three'], limit);
		await transfers.bringAhead(files);
		await all();
		expect(told.spent.filter((bytes) => bytes)).toEqual([8]);
		expect(told.passed).toEqual(['0.txt', '1.txt']);
	});
});

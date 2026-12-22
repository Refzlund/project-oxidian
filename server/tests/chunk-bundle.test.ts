import { describe, expect, test } from 'bun:test';
import { textOf, Y } from '@oxidian/notes';
import { LIMITS, toBase64, type CommitOp, type Principal } from '@oxidian/protocol';
import { bundlePlan, bundleResponse, frameHead, type BlobBody } from '../src/http/bundle';
import { readFrames } from './bundle-frames';
import { joinFiles } from '../src/core/join-folders';
import { callCore } from '../src/core/rpc';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/**
 * The pieces of round 2's faster first download, without a server: which chunks a bundle answer sends (the
 * 16 MiB cut), its frames as bytes, how it reads the store (in order, at most four reads open, piped, a broken read
 * aborting the answer), the files a join link lists, and the 500-id note texts batch under its unchanged 4 MiB cap.
 * The routes themselves are e2e-chunk-bundle.test.ts and e2e-join-files.test.ts.
 */

/** A made-up chunk hash: `n` written out to 64 hex digits. */
const hashOf = (n: number) => n.toString(16).padStart(64, '0');

/** A stream of `bytes` in pieces of `piece`, telling `track` when it ends or is cancelled (its read is over). */
function streamOf(bytes: Uint8Array, piece: number, track?: { open: number; most: number }): ReadableStream<Uint8Array> {
	let at = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (at >= bytes.length) {
				controller.close();
				if (track) track.open--;
				return;
			}
			controller.enqueue(bytes.slice(at, at + piece));
			at += piece;
		},
		cancel() {
			if (track) track.open--;
		}
	});
}

describe('which chunks an answer sends', () => {
	test('in order until the next would pass the cap; that one and every one after it are absent', () => {
		expect(bundlePlan([10, null, 10, 10], 25)).toEqual([10, null, 10, null]);
		// A smaller chunk after the cut is absent too: the answer stops at the first that doesn't fit.
		expect(bundlePlan([20, 10, 1], 25)).toEqual([20, null, null]);
		// Exactly the cap fits, and so does one chunk as large as the cap on its own.
		expect(bundlePlan([10, 15], 25)).toEqual([10, 15]);
		expect(bundlePlan([null, LIMITS.chunkMax, 1], LIMITS.chunkBundleBytes)).toEqual([null, LIMITS.chunkMax, null]);
	});

	test('the limits: 32 hashes, 16 MiB, and the largest chunk always fits an answer', () => {
		expect(LIMITS.chunkBundleMax).toBe(32);
		expect(LIMITS.chunkBundleBytes).toBe(16 * 1024 * 1024);
		expect(LIMITS.chunkMax).toBeLessThanOrEqual(LIMITS.chunkBundleBytes);
	});
});

describe('the answer, as bytes', () => {
	test("a frame's header is the hash's 32 bytes, the flag, and the length as 8 bytes big-endian", () => {
		const hash = 'ab'.repeat(31) + '01';
		const present = frameHead(hash, 0x0102030405);
		expect([...present.subarray(0, 32)]).toEqual([...Array(31).fill(0xab), 0x01]);
		expect([...present.subarray(32)]).toEqual([1, 0, 0, 0, 0x01, 0x02, 0x03, 0x04, 0x05]);
		expect([...frameHead(hash, null).subarray(32)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
	});

	test('frames in request order, absent ones with no bytes, bodies piped piece by piece, at most four reads open', async () => {
		const track = { open: 0, most: 0 };
		const stored = new Map(Array.from({ length: 12 }, (_, i) => [hashOf(i + 1), new Uint8Array(1000 + i).fill(i + 1)]));
		const asked = [...stored.keys(), hashOf(99)];
		// A read is open from its start until its body ends; it takes a moment, as R2's does, and its body comes in
		// pieces held back until the answer is read, so the reads started ahead are open together.
		const read = async (hash: string): Promise<BlobBody | null> => {
			track.most = Math.max(track.most, ++track.open);
			const bytes = stored.get(hash);
			await Bun.sleep(2);
			if (!bytes) track.open--;
			return bytes ? { body: streamOf(bytes, 300, track), size: bytes.length } : null;
		};
		const plan = asked.map((hash) => stored.get(hash)?.length ?? null);
		const res = bundleResponse(read, asked, plan);
		expect(res.headers.get('content-type')).toBe('application/octet-stream');
		const frames = readFrames(new Uint8Array(await res.arrayBuffer()));
		expect(frames.map((f) => [f.hash, f.present, f.bytes.length])).toEqual(asked.map((hash) => [hash, hash !== hashOf(99), stored.get(hash)?.length ?? 0]));
		expect(frames.slice(0, 12).map((f) => f.bytes)).toEqual([...stored.values()]);
		// Reads run ahead of the frame being written, but never more than four at once; none is left open.
		expect(track.most).toBe(4);
		expect(track.open).toBe(0);
	});

	test('a chunk the plan leaves out is never read; one the store lacks or holds at another length is sent absent', async () => {
		const reads: string[] = [];
		const read = async (hash: string): Promise<BlobBody | null> => {
			reads.push(hash);
			if (hash === hashOf(2)) return null;
			if (hash === hashOf(3)) return { body: new Uint8Array(7), size: 7 };
			return { body: new Uint8Array(5).fill(1), size: 5 };
		};
		const asked = [hashOf(1), hashOf(2), hashOf(3), hashOf(4)];
		const frames = readFrames(new Uint8Array(await bundleResponse(read, asked, [5, 5, 5, null]).arrayBuffer()));
		expect(frames.map((f) => [f.present, f.bytes.length])).toEqual([
			[true, 5],
			[false, 0],
			[false, 0],
			[false, 0]
		]);
		expect(reads).toEqual([hashOf(1), hashOf(2), hashOf(3)]);
	});

	test('a body shorter or longer than its header said, or a read that fails, cuts the answer off', async () => {
		const answer = (read: (hash: string) => Promise<BlobBody | null>) => bundleResponse(read, [hashOf(1)], [10]).arrayBuffer();
		await expect(answer(async () => ({ body: streamOf(new Uint8Array(9), 4), size: 10 }))).rejects.toThrow();
		await expect(answer(async () => ({ body: streamOf(new Uint8Array(11), 4), size: 10 }))).rejects.toThrow();
		await expect(answer(async () => Promise.reject(new Error('R2 is down')))).rejects.toThrow();
	});
});

describe('the files a join link lists (`?files=1`)', () => {
	test('every file not under a hidden folder, part by part A to Z, top-level files included', () => {
		const files = [
			{ path: 'b.md', size: 1 },
			{ path: 'Notes b/x.md', size: 2 },
			{ path: 'notes/Deep/y.png', size: 3 },
			{ path: 'Notes/a.md', size: 4 },
			{ path: '.obsidian/app.json', size: 5 },
			{ path: 'Notes/.cache/z.md', size: 6 },
			{ path: '.hidden.md', size: 7 }
		];
		expect(joinFiles(files)).toEqual({
			files: [
				{ path: 'b.md', size: 1 },
				{ path: 'Notes/a.md', size: 4 },
				{ path: 'notes/Deep/y.png', size: 3 },
				{ path: 'Notes b/x.md', size: 2 }
			]
		});
	});

	test('at most the cap: the first ones, and `filesTruncated` only when more were left out', () => {
		const files = Array.from({ length: 3 }, (_, i) => ({ path: `F/${i}.md`, size: i }));
		expect(joinFiles(files, 3)).toEqual({ files: files });
		expect(joinFiles(files, 2)).toEqual({ files: files.slice(0, 2), filesTruncated: true });
		// The real cap, 20,000.
		expect(LIMITS.joinFilesMax).toBe(20_000);
		const many = Array.from({ length: LIMITS.joinFilesMax + 1 }, (_, i) => ({ path: `F/${String(i).padStart(6, '0')}.md`, size: 1 }));
		const listing = joinFiles(many);
		expect(listing.files).toHaveLength(LIMITS.joinFilesMax);
		expect(listing.filesTruncated).toBe(true);
		expect(joinFiles(many.slice(1)).filesTruncated).toBeUndefined();
	});
});

describe('notes/texts takes 500 ids', () => {
	/** A new note at `path`, as a device commits it. */
	function noteOp(path: string, text: string): CommitOp {
		const doc = new Y.Doc();
		textOf(doc).insert(0, text);
		const op: CommitOp = { op: 'note', path, update: toBase64(Y.encodeStateAsUpdate(doc)), mtime: 1 };
		doc.destroy();
		return op;
	}

	test('500 notes in one call, in order, still cut at 4 MiB of text', () => {
		expect(LIMITS.noteTextsBatch).toBe(500);
		expect(LIMITS.noteTextsBytes).toBe(4 * 1024 * 1024);
		const core = new VaultCore(bunSql(), { conns: () => [], now: () => 1_000_000, noteLogMs: 0 });
		const made = callCore(core, 'setup', ['Arthur', 'Laptop', 'AAAA', 'home']) as { ok: true; value: { personId: string; deviceId: string } };
		const laptop: Principal = { vault: 'home', person: made.value.personId, device: made.value.deviceId };
		// 500 notes of 10 KB: 5 MB of text, more than one answer carries.
		const text = 'x'.repeat(10_000);
		for (let i = 0; i < 500; i += LIMITS.commitBatch)
			core.commit(laptop, Array.from({ length: Math.min(LIMITS.commitBatch, 500 - i) }, (_, j) => noteOp(`N/${i + j}.md`, text)));
		const ids = core.snapshot(laptop).files.filter((f) => f.kind === 'note').map((f) => f.fileId);
		expect(ids).toHaveLength(500);

		const answer = callCore(core, 'noteTexts', [laptop, ids]) as { ok: true; value: { notes: { fileId: string }[]; later: string[] } };
		const sent = answer.value.notes.map((n) => n.fileId);
		expect(sent.length).toBe(Math.floor(LIMITS.noteTextsBytes / 10_000));
		expect([...sent, ...answer.value.later]).toEqual(ids);
	});
});

import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { SocketLike } from '@oxidian/sync-client';
import { online, until, World, type TestDevice } from './harness';

/**
 * What a pass does once the server's request limit is hit, how new files go up in batches, and how a new note
 * edited while it goes up is recorded: each case grades one decision a mutation run found nothing else grading.
 *
 * → KEY: the request-limit cases count requests AFTER the first 429. The pass stops starting work there, so only
 *   files already under way may still make a request (one each): at most the pool's size in all.
 */
let world: World;
afterEach(() => world?.stop());

/** Files the phone syncs at once (`Ports.transfers`), and so the most requests still under way when one fails. */
const POOL = 4;

/** Kind of a request: its method and path inside the vault, a file's or chunk's id left out. */
function kindOf(input: string | URL | Request, init?: RequestInit): string {
	const rest = new URL(String(input)).pathname.replace(/^.*\/api\/vaults\/[^/]+\//, '').replace(/\/[^/]{12,}$/, '/<id>');
	return `${init?.method ?? 'GET'} ${rest}`;
}

/**
 * A network that counts requests by kind, and can play the server's request limit (Cloudflare's 429): once armed
 * with `limitAfter`, every request after the given number of one kind is refused.
 */
function limiting() {
	const seen: string[] = [];
	/**
	 * Requests about a file made from the first one refused on, the refused one included. Not the reads of the log: the
	 * socket asks for one whenever a commit went in, beside the pass, so how many fall in here is chance.
	 */
	const afterLimit: string[] = [];
	let armed: { kind: string; left: number } | null = null;
	let limited = false;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const kind = kindOf(input, init);
		seen.push(kind);
		if (limited) {
			if (kind !== 'GET changes') afterLimit.push(kind);
			return new Response('error code: 1027', { status: 429 });
		}
		if (armed && kind === armed.kind && armed.left-- <= 0) {
			limited = true;
			afterLimit.push(kind);
			return new Response('error code: 1027', { status: 429 });
		}
		return fetch(input, init);
	}) as typeof fetch;
	return {
		fetch: fetcher,
		count: (kind: string) => seen.filter((s) => s === kind).length,
		/** From now on, `n` requests of `kind` get through; the next one, and every request after it, is refused. */
		limitAfter(kind: string, n: number) {
			armed = { kind, left: n };
		},
		afterLimit,
		reset: () => void (seen.length = 0)
	};
}

/** A laptop and a phone of one person, both online and synced; the phone's network is `net`, its pool `POOL`. */
async function pair(net: ReturnType<typeof limiting>, files: Record<string, string> = {}): Promise<{ laptop: TestDevice; phone: TestDevice }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch, transfers: POOL });
	await online(phone);
	await world.settle();
	for (const [path, text] of Object.entries(files)) expect(phone.fs.text(path)).toBe(text);
	return { laptop, phone };
}

describe('the request limit stops the work under way, not only the next pass', () => {
	test('a scan of edited files (each looked at on its own) starts no further file once one is refused', async () => {
		const files: Record<string, string> = {};
		for (let i = 0; i < 30; i++) files[`Docs/f${i}.csv`] = `${i}\n`;
		const net = limiting();
		const { phone } = await pair(net, files);

		// Every file edited (not new: so each goes the one-by-one way, several at once, and none in a batch).
		for (let i = 0; i < 30; i++) phone.fs.put(`Docs/f${i}.csv`, `${i} edited\n`);
		net.reset();
		net.limitAfter('POST commit', 3);
		await phone.engine.syncNow();

		// Premise: the limit was hit part-way, by the one-by-one way (three files committed, no batch asked about).
		expect(net.count('POST commit')).toBeGreaterThanOrEqual(3);
		expect(net.afterLimit.length).toBeGreaterThan(0);
		// Only the files already under way made a request after the first refusal; the other 20-odd were never tried.
		expect(net.afterLimit.length).toBeLessThanOrEqual(POOL);
		expect(phone.engine.progress.state).toBe('incomplete');
		expect(phone.engine.progress.incomplete.notTried).toBeGreaterThan(20);
	}, 60_000);

	test("a batch of new files starts none of its remaining uploads once one is refused", async () => {
		const net = limiting();
		const { phone } = await pair(net);

		for (let i = 0; i < 30; i++) phone.fs.put(`In/f${i}.csv`, `new file ${i}\n`);
		net.reset();
		net.limitAfter('PUT chunks/<id>', 3);
		await phone.engine.syncNow();

		// Premise: the files went as one batch (one question about all their chunks), and the limit hit its uploads.
		expect(net.count('POST chunks/missing')).toBe(1);
		expect(net.afterLimit[0]).toBe('PUT chunks/<id>');
		// Only the uploads already under way made a request after the first refusal; the batch was not committed.
		expect(net.afterLimit.length).toBeLessThanOrEqual(POOL);
		expect(net.count('POST commit')).toBe(0);
		expect(phone.engine.progress.state).toBe('incomplete');
		expect(phone.engine.progress.lastError?.message).toContain('request limit');
	}, 60_000);
});

describe('new files in batches', () => {
	test("a delete pushed during a long scan of new notes is applied between the batches, not after all of them", async () => {
		world = new World(undefined, false, { noteLogMs: LIMITS.noteLogMs });
		const laptop = await world.setup('Arthur');
		laptop.fs.put('data.csv', 'a,b\n');
		await online(laptop);
		// The phone's commits are slow while `slow`: 600 new notes are three batches of 200, so its scan takes a few seconds.
		let slow = false;
		let commitsStarted = 0;
		let commitsDone = 0;
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			if (!slow || !String(input).endsWith('/commit')) return fetch(input, init);
			commitsStarted++;
			await Bun.sleep(1500);
			const res = await fetch(input, init);
			commitsDone++;
			return res;
		}) as typeof fetch;
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net });
		await online(phone);
		await world.settle();
		await until(() => phone.engine.connected);
		expect(phone.fs.text('data.csv')).toBe('a,b\n');

		// When the delete reaches the phone's disk: how many batches were committed, and whether the scan still ran.
		// Typed by a cast: assigned only in the callback, TypeScript would narrow it to `null` for good.
		let removedAt = null as { commitsDone: number; scanning: boolean } | null;
		const remove = phone.fs.remove.bind(phone.fs);
		phone.fs.remove = async (path, trash) => {
			if (path === 'data.csv') removedAt = { commitsDone, scanning: phone.engine.progress.scan !== null };
			return remove(path, trash);
		};

		// Notes only: no batch has a chunk upload, whose loop reads the log on its own.
		for (let i = 0; i < 600; i++) phone.fs.put(`Inbox/n${i}.md`, `note ${i}\n`);
		slow = true;
		const pass = phone.engine.syncNow();
		await until(() => commitsStarted > 0, 10_000);

		await laptop.fs.remove('data.csv', true);
		laptop.engine.fileDeleted('data.csv');
		await until(() => !phone.fs.files.has('data.csv'), 10_000);
		await pass;
		// Premise: the scan went in batches (three commits, not 600).
		expect(commitsStarted).toBe(3);
		// Applied between two batches: after the first, before the last.
		expect(removedAt).toEqual({ commitsDone: 1, scanning: true });
	}, 60_000);

	test('files with the same bytes in one batch send their shared chunk once', async () => {
		const net = limiting();
		const { laptop, phone } = await pair(net);

		const same = `the same bytes ${Math.random()}\n`;
		for (let i = 0; i < 5; i++) phone.fs.put(`Same/c${i}.csv`, same);
		net.reset();
		await phone.engine.syncNow();

		// Premise: one batch (one question about the chunks, one commit for the five files).
		expect(net.count('POST chunks/missing')).toBe(1);
		expect(net.count('POST commit')).toBe(1);
		expect(net.count('PUT chunks/<id>')).toBe(1);
		await laptop.engine.syncNow();
		for (let i = 0; i < 5; i++) expect(laptop.fs.text(`Same/c${i}.csv`)).toBe(same);
	}, 60_000);
});

/** A socket that never opens: the device hears no push, and reads the log only by its poll (`offlinePollMs`). */
function deadSocket(): SocketLike {
	const socket: SocketLike = { binaryType: '', readyState: 3, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => socket.onclose?.({ code: 1006, reason: '' }), 0);
	return socket;
}

describe('a new note edited while it goes up', () => {
	/**
	 * → NOTE: with its socket up, the phone reads its own new note back from the log at once, and that read compares
	 *   the disk's TEXT with the record (`writeNote`), which finds the edit whatever the record says. Its socket down,
	 *   that read waits for the poll; only the look the note's answer asked for (`again`) can find the edit sooner,
	 *   and it trusts time and size (`unchanged`) unless the record was marked untrusted.
	 */
	test('rewritten by a writer that keeps file times (rsync -a), on a phone whose socket is down: read in at once, not at the next read of the log', async () => {
		// The phone's network: while `edit` is set, the next commit's answer comes back only after it ran.
		let edit: (() => void) | null = null;
		let edited = 0;
		let logReads = 0;
		const net = (async (input: string | URL | Request, init?: RequestInit) => {
			if (String(input).includes('/changes?')) logReads++;
			const res = await fetch(input, init);
			if (edit && String(input).endsWith('/commit')) {
				edit();
				edit = null;
				edited++;
			}
			return res;
		}) as typeof fetch;
		world = new World();
		const laptop = await world.setup('Arthur');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net, socket: deadSocket });
		await online(phone);
		await world.settle();
		await phone.engine.idle();

		// A note dated a minute ago: its time and size alone prove it unchanged (outside the racy window).
		const path = 'Notes/new.md';
		const old = Date.now() - 60_000;
		phone.fs.put(path, 'first text\n');
		phone.fs.files.get(path)!.mtime = old;
		// While its commit is under way, it's rewritten (another size) and its time put back.
		edit = () => {
			phone.fs.put(path, 'second text, longer\n');
			phone.fs.files.get(path)!.mtime = old;
		};
		const readsBefore = logReads;
		phone.engine.fileChanged(path);
		await phone.engine.idle();
		// Premise: the rewrite landed while the note went up, and the phone has not read the log since.
		expect(edited).toBe(1);
		expect(logReads).toBe(readsBefore);

		// The note's agreed text (what this device last read in from its disk) is the rewrite.
		const fileId = phone.engine.fileIdOf(path);
		expect(fileId).not.toBeNull();
		expect(await phone.store.get(`text:${fileId}`)).toBe('second text, longer\n');
	}, 60_000);
});

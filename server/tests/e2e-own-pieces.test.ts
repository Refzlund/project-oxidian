import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { utf8, type ChunkRef, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, rawAs } from './agent-harness';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * Files that hold the same content are stored once, and each person sends what they can't read themselves: a piece of a file
 * is there for whoever can read it or sent it in the last day, and missing to everybody else. Against the real router and vault.
 * (An agent's side of it: e2e-agents-guard.test.ts.)
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let world: World;
let arthur: TestDevice;
/** Arthur's other device. */
let phone: TestDevice;
let basia: TestDevice;

beforeEach(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Phone');
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
});
afterEach(() => world.stop());

const core = () => world.server.core(world.vault);
const sql = () => (core() as unknown as { sql: Sql }).sql;
const asCaller = (d: TestDevice): Principal => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
/** Past the time new files are held from everyone else. */
const pastHold = () => world.server.advance(31_000);

/** A file's content, cut into these pieces. */
interface Content {
	pieces: (ChunkRef & { bytes: Uint8Array })[];
	hashes: string[];
	chunks: ChunkRef[];
	hash: string;
	size: number;
}
async function content(...texts: string[]): Promise<Content> {
	const pieces = await Promise.all(texts.map(utf8.encode.bind(utf8)).map(async (bytes) => ({ hash: await sha256(bytes), size: bytes.length, bytes })));
	const chunks = pieces.map(({ hash, size }) => ({ hash, size }));
	return { pieces, chunks, hashes: chunks.map((c) => c.hash), hash: await contentHash(chunks), size: chunks.reduce((n, c) => n + c.size, 0) };
}

/** Which of these a device is told to send. */
const missing = async (d: TestDevice, hashes: string[]): Promise<string[]> => (await rawAs(world, d, 'POST', 'chunks/missing', { hashes })).body.missing;
const send = (d: TestDevice, piece: Content['pieces'][number]) => d.engine.api.putChunk(piece.hash, piece.bytes);
/** Names a file's pieces without sending any; `over`: as the next version of that file. */
const commit = async (d: TestDevice, path: string, { hash, size, chunks }: Content, over?: { fileId: string; version: number }) =>
	(await commitAs(world, d, { op: 'put', path, fileId: over?.fileId, base: over?.version ?? null, hash, size, mtime: 1, chunks }))[0];
/** Saves a file as a device does: asks what's missing, sends that, and commits. @returns how many pieces it sent */
async function save(d: TestDevice, path: string, file: Content, over?: { fileId: string; version: number }): Promise<number> {
	const lacks = new Set(await missing(d, file.hashes));
	for (const piece of file.pieces) if (lacks.has(piece.hash)) await send(d, piece);
	expect(await commit(d, path, file, over)).toMatchObject({ ok: true });
	return lacks.size;
}
const paths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();

/** The ways a file of Arthur's is closed to Basia. */
const CLOSED: Record<string, (file: Content) => Promise<unknown>> = {
	'a Private file': async (file) => {
		await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		await save(arthur, 'Diary/photo.bin', file);
	},
	'a file that a rule keeps': async (file) => {
		await arthur.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Diary")', who: [basia.info.personId], level: 'hidden' }]);
		await save(arthur, 'Diary/photo.bin', file);
	},
	'a file whose access ended': async (file) => {
		await save(arthur, 'Diary/photo.bin', file);
		pastHold();
		// While she may read it, she needn't send it, and her device knows its pieces by name.
		expect((await fileAt(basia, 'Diary/photo.bin')).chunks).toEqual(file.chunks);
		expect(await missing(basia, file.hashes)).toEqual([]);
		await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	}
};

describe('what a person can’t read, they send themselves', () => {
	for (const [what, close] of Object.entries(CLOSED))
		test(`${what}: its pieces are missing to them, asked for and at the commit, until they sent them`, async () => {
			const file = await content('a photo of ', 'the diary');
			const nowhere = await content('what nobody ', 'ever sent');
			await close(file);
			pastHold();
			await save(basia, 'Mine/own.bin', await content('her own'));
			const own = await fileAt(basia, 'Mine/own.bin');

			expect(await missing(basia, [...file.hashes, ...nowhere.hashes])).toEqual([...file.hashes, ...nowhere.hashes]);
			for (const over of [undefined, own]) {
				const answer = await commit(basia, over?.path ?? 'Mine/photo.bin', file, over);
				expect(answer).toMatchObject({ ok: false, code: 'missing-chunks' });
				expect(answer).toEqual(await commit(basia, over?.path ?? 'Mine/photo.bin', nowhere, over));
			}
			// One of the two sent: the other is still to come.
			await send(basia, file.pieces[0]!);
			expect(await missing(basia, file.hashes)).toEqual([file.hashes[1]!]);
			expect(await commit(basia, 'Mine/photo.bin', file)).toMatchObject({ ok: false, code: 'missing-chunks' });
			expect(await paths(basia)).toEqual(['Mine/own.bin']);
			expect((await rawAs(world, basia, 'GET', `chunks/${file.hashes[1]}`)).status).toBe(404);
			expect(callCore(core(), 'bundleChunks', [asCaller(basia), file.hashes])).toMatchObject({ ok: true, value: [null, null] });

			// All sent: it's a file of hers as any other, alone and in a bundle.
			await send(basia, file.pieces[1]!);
			expect(await missing(basia, file.hashes)).toEqual([]);
			expect(await commit(basia, 'Mine/photo.bin', file)).toMatchObject({ ok: true });
			expect(await basia.engine.api.getChunk(file.hashes[1]!)).toEqual(file.pieces[1]!.bytes);
			expect(callCore(core(), 'bundleChunks', [asCaller(basia), file.hashes])).toMatchObject({ ok: true, value: file.chunks.map((c) => c.size) });
			// And nothing changed for Arthur, on any device of his.
			for (const d of [arthur, phone]) expect(await missing(d, file.hashes)).toEqual([]);
		}, 30_000);

	test('every answer is the same whether somebody else has the content or nobody does, and storage is read for neither', async () => {
		const theirs = await content('name: Trips\n');
		const nowhere = await content('name: Plans\n');
		await CLOSED['a Private file']!(theirs);
		const { blobs } = world.server;
		const read: string[] = [];
		const get = blobs.get.bind(blobs);
		blobs.get = (key) => (read.push(key), get(key));

		const answers = async (file: Content) => {
			const piece = file.pieces[0]!;
			const put = async (path: string) => (await rawAs(world, basia, 'POST', 'commit', { ops: [{ op: 'put', path, base: null, hash: file.hash, size: file.size, mtime: 1, chunks: file.chunks }] })).body;
			const before = [(await missing(basia, file.hashes)).length, (await rawAs(world, basia, 'GET', `chunks/${piece.hash}`)).status, await put('Mine/a.base'), await put('Mine/a.md'), await put('Mine/a.bin')];
			expect(read).toEqual([]);
			return [...before, await send(basia, piece), await missing(basia, file.hashes)];
		};
		expect(await answers(theirs)).toEqual(await answers(nowhere));
		// (Storage is read for a base she sent, so it would have shown.)
		expect(await commit(basia, 'Mine/a.base', theirs)).toMatchObject({ ok: true });
		expect(read).toEqual([`${world.vault}/${theirs.hashes[0]}`]);
	}, 30_000);
});

describe('what somebody sent is there for them', () => {
	test('an upload that broke off goes on where it was, on any device of theirs, also after the server slept', async () => {
		const file = await content('one ', 'two ', 'three');
		// Basia has the same already, where Arthur can't see it: what he sent counts by itself.
		await basia.engine.api.setPathSetting('folder', 'Hers', 'hidden');
		await save(basia, 'Hers/film.bin', file);
		for (const piece of file.pieces.slice(0, 2)) await send(arthur, piece);
		expect(await missing(phone, file.hashes)).toEqual([file.hashes[2]!]);
		/** The vault as it starts again from its database, with nothing it had in memory. */
		const woken = new VaultCore(sql(), { conns: () => [], now: core()['now'] });
		expect(woken.missing(asCaller(arthur), file.hashes)).toEqual([file.hashes[2]!]);
		expect(await save(phone, 'Film/film.bin', file)).toBe(1);
	}, 30_000);

	test('it counts for a day after they sent it or asked for it last, whoever else has it', async () => {
		const file = await content('sent, and in no file yet');
		await CLOSED['a Private file']!(file);
		await send(basia, file.pieces[0]!);
		// A large file takes longer than a day to send: it's asked for again each time it goes on.
		for (let i = 0; i < 3; i++) {
			world.server.advance(20 * HOUR);
			expect(await missing(basia, file.hashes)).toEqual([]);
		}
		world.server.advance(DAY + HOUR);
		expect(await missing(basia, file.hashes)).toEqual(file.hashes);
		expect(await missing(arthur, file.hashes)).toEqual([]);
		// Arthur asked for it just now: that says nothing for her.
		expect(await missing(basia, file.hashes)).toEqual(file.hashes);
	}, 30_000);

	test('two people send the same at once: neither takes the other’s place', async () => {
		const file = await content('the same ', 'at once');
		for (const [d, folder] of [[arthur, 'His'], [basia, 'Hers']] as const) await d.engine.api.setPathSetting('folder', folder, 'hidden');
		expect(await missing(arthur, file.hashes)).toEqual(file.hashes);
		expect(await missing(basia, file.hashes)).toEqual(file.hashes);
		for (const piece of file.pieces) {
			await send(arthur, piece);
			await send(basia, piece);
		}
		expect(await commit(arthur, 'His/a.bin', file)).toMatchObject({ ok: true });
		expect(await commit(basia, 'Hers/a.bin', file)).toMatchObject({ ok: true });
	}, 30_000);

	test('clean-up takes what is in no file, from whoever sent it too, and it can be sent again', async () => {
		const file = await content('never put in a file');
		await send(basia, file.pieces[0]!);
		const key = `${world.vault}/${file.hashes[0]}`;
		for (let i = 0; i < 3; i++) world.server.advance(DAY + HOUR);
		expect(world.server.blobs.has(key)).toBe(false);
		expect(await missing(basia, file.hashes)).toEqual(file.hashes);
		await send(basia, file.pieces[0]!);
		// While it's being cleaned up, it is missing to the one who sent it as well.
		sql().run('INSERT INTO gc_pending (hash) VALUES (?)', file.hashes[0]!);
		expect(await missing(basia, file.hashes)).toEqual(file.hashes);
		sql().run('DELETE FROM gc_pending');
		expect(await save(basia, 'Mine/a.bin', file)).toBe(0);
	}, 30_000);

	test('on the day it is due to go, a piece that somebody else asked for stays until they have sent it, and is in their file', async () => {
		const [asked, left] = [await content('asked for by Basia'), await content('asked for by nobody')];
		for (const file of [asked, left]) await send(arthur, file.pieces[0]!);
		const stored = (file: Content) => world.server.blobs.has(`${world.vault}/${file.hashes[0]}`);
		// The clean-up is due a day from now, and each day after: the first finds both unused, the second lets go of them.
		world.server.advance(0);
		world.server.advance(DAY + HOUR);
		world.server.advance(20 * HOUR);
		// No file holds it, and Arthur sent it days ago: to both it is missing, and it's there still.
		expect(await missing(basia, asked.hashes)).toEqual(asked.hashes);
		expect([stored(asked), stored(left)]).toEqual([true, true]);
		world.server.advance(5 * HOUR);
		expect([stored(asked), stored(left)]).toEqual([true, false]);

		world.server.advance(3 * HOUR);
		await send(basia, asked.pieces[0]!);
		expect(await missing(basia, asked.hashes)).toEqual([]);
		expect(await missing(arthur, asked.hashes)).toEqual(asked.hashes);
		// The next clean-up, before the commit, changes nothing about whose it is.
		const due = () => sql().all<{ value: string }>("SELECT value FROM meta WHERE key = 'gc_at'")[0]!.value;
		const before = due();
		world.server.advance(22 * HOUR);
		expect(due()).not.toBe(before);
		expect(await commit(arthur, 'His/a.bin', asked)).toMatchObject({ ok: false, code: 'missing-chunks' });
		expect(await commit(basia, 'Hers/a.bin', asked)).toMatchObject({ ok: true });
		for (let i = 0; i < 3; i++) world.server.advance(DAY + HOUR);
		expect(await basia.engine.api.getChunk(asked.hashes[0]!)).toEqual(asked.pieces[0]!.bytes);
	}, 30_000);

	test('while a piece is being deleted nobody may put it there, and after that it is there for whoever sent it anew', async () => {
		const file = await content('on its way out');
		const [hash] = file.hashes as [string];
		await send(arthur, file.pieces[0]!);
		sql().run('INSERT INTO gc_pending (hash) VALUES (?)', hash);
		for (const d of [arthur, basia]) {
			expect(await missing(d, [hash])).toEqual([hash]);
			expect(callCore(core(), 'missing', [asCaller(d), [hash], true])).toEqual({ ok: false, code: 'server-error' });
		}
		const sending = send(basia, file.pieces[0]!);
		await Bun.sleep(300);
		world.server.blobs.delete(`${world.vault}/${hash}`);
		core().chunksDeleted([hash]);
		await sending;
		expect(world.server.blobs.get(`${world.vault}/${hash}`)).toEqual(file.pieces[0]!.bytes);
		expect([await missing(basia, [hash]), await missing(arthur, [hash])]).toEqual([[], [hash]]);
	}, 30_000);

	test('who sent it is written in the row the piece has anyway, and only of the last day', async () => {
		const [hash] = (await content('a piece')).hashes as [string];
		const rows = (d: TestDevice) => {
			const written = () => core().meter.report(1)[0]!.writes;
			const before = written();
			core().chunkPresent(asCaller(d), hash, 7);
			return written() - before;
		};
		// The piece, and that it was sent just now.
		expect(rows(arthur)).toBe(2);
		expect(rows(basia)).toBe(1);
		const sentBy = () => Object.keys(JSON.parse(sql().all<{ sent: string }>('SELECT sent FROM chunks WHERE hash = ?', hash)[0]!.sent)).sort();
		expect(sentBy()).toEqual([arthur.info.personId, basia.info.personId].sort());
		world.server.advance(DAY + HOUR);
		core().chunkPresent(asCaller(basia), hash, 7);
		expect(sentBy()).toEqual([basia.info.personId]);
	});
});

describe('what somebody can read is there for them, however long ago it was sent', () => {
	test('an earlier version of an own file is put back without sending it; to others it is missing', async () => {
		const [first, second] = [await content('same ', 'first'), await content('same ', 'second')];
		await save(arthur, 'Pics/a.bin', first);
		expect(await save(arthur, 'Pics/a.bin', second, await fileAt(arthur, 'Pics/a.bin'))).toBe(1);
		for (let i = 0; i < 3; i++) world.server.advance(DAY + HOUR);
		// Basia sees the file as it is now.
		expect(await missing(basia, [...first.hashes, ...second.hashes])).toEqual([first.hashes[1]!]);
		expect(await save(phone, 'Pics/a.bin', first, await fileAt(phone, 'Pics/a.bin'))).toBe(0);
		expect(await missing(basia, first.hashes)).toEqual([]);
	}, 30_000);

	test('a file that goes over to somebody else: they go on with it, and send only what is new', async () => {
		const file = await content('hers ', 'and then his');
		await save(basia, 'Work/plan.bin', file);
		for (let i = 0; i < 2; i++) world.server.advance(DAY + HOUR);
		await arthur.engine.api.removePerson(basia.info.personId);
		const his = await fileAt(arthur, 'Work/plan.bin');
		expect(his.owner).toBe(arthur.info.personId);
		expect(await save(arthur, 'Work/plan.bin', await content('hers ', 'and changed'), his)).toBe(1);
	}, 30_000);

	test('a file somebody deleted, and somebody else still has: it goes up again as theirs', async () => {
		const file = await content('from Arthur');
		await save(arthur, 'Work/plan.bin', file);
		pastHold();
		const { fileId, version } = await fileAt(basia, 'Work/plan.bin');
		await commitAs(world, arthur, { op: 'delete', fileId, base: version });
		expect(await save(basia, 'Work/again.bin', file)).toBe(1);
		expect((await fileAt(basia, 'Work/again.bin')).owner).toBe(basia.info.personId);
	}, 30_000);
});

for (const [what, path] of [['a new file', 'Mine/copy.bin'], ['a file of hers', 'Mine/own.bin']] as const)
	test(`her device saves what it can read as ${what}, and access to that ends just before the commit: it sends it, and the file is whole`, async () => {
		let before: (() => Promise<unknown>) | null = null;
		const slow = (async (input: string | URL | Request, init?: RequestInit) => {
			if (before && String(input).endsWith('/commit')) await [before, (before = null)][0]!();
			return fetch(input, init);
		}) as typeof fetch;
		const tablet = await world.join(await basia.engine.api.invite('device'), 'Basia', "Basia's tablet", undefined, { fetch: slow });
		const picture = randomBytes(90_000, 7);
		arthur.fs.put('Work/picture.bin', picture);
		tablet.fs.put('Mine/own.bin', randomBytes(20_000, 8));
		await Promise.all([arthur, tablet].map(online));
		await world.settle();
		expect(tablet.fs.files.get('Work/picture.bin')?.bytes).toEqual(picture);

		const hashes = (await fileAt(tablet, 'Work/picture.bin')).chunks!.map((c) => c.hash);
		let sent = 0;
		const put = tablet.engine.api.putChunk;
		tablet.engine.api.putChunk = (hash, bytes) => (hashes.includes(hash) && sent++, put(hash, bytes));
		before = async () => {
			expect(sent).toBe(0);
			await arthur.engine.api.setPathSetting('folder', 'Work', 'hidden');
		};
		tablet.fs.put(path, picture);
		await world.settle();
		expect(before).toBeNull();
		expect(sent).toBe(hashes.length);
		expect(tablet.fs.files.has('Work/picture.bin')).toBe(false);
		// It comes down whole on another device of hers.
		await online(basia);
		await world.settle();
		expect(basia.fs.files.get(path)?.bytes).toEqual(picture);
	}, 60_000);

test('two people’s devices, each with the same files where the other can’t see them, both going up at once: all of it arrives, and comes down whole', async () => {
	const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${i}.bin`, randomBytes(30_000 + i * 9_000, i % 5)]));
	const tablet = await world.join(await basia.engine.api.invite('device'), 'Basia', "Basia's tablet");
	for (const [d, folder] of [[arthur, 'His'], [basia, 'Hers']] as const) {
		await d.engine.api.setPathSetting('folder', folder, 'hidden');
		for (const [name, bytes] of Object.entries(files)) d.fs.put(`${folder}/${name}`, bytes);
	}
	await Promise.all([arthur, basia].map(online));
	await Promise.all([phone, tablet].map(online));
	await world.settle();
	for (const [d, folder] of [[phone, 'His'], [tablet, 'Hers']] as const)
		expect(Object.fromEntries([...d.fs.files].filter(([path]) => /^(His|Hers)\//.test(path)).map(([path, f]) => [path, f.bytes]))).toEqual(
			Object.fromEntries(Object.entries(files).map(([name, bytes]) => [`${folder}/${name}`, bytes]))
		);
	expect(world.devices.flatMap((d) => d.events.filter((e) => e.type === 'error' || e.type === 'refused' || e.type === 'conflict'))).toEqual([]);
}, 60_000);

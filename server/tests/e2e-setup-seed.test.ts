import { afterEach, describe, expect, test } from 'bun:test';
import { classifyPath, deviceFilesOf, syncs } from '@oxidian/paths';
import { fromBase64, LIMITS, SETUP_SEED_FILE, type SetupSeedHeader, type SetupSeedLine } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom, MemoryFs, modeFor, type DeviceModeSetting, type LiveNote, type SyncProgress } from '@oxidian/sync-client';
import { sha256 } from '@oxidian/content';
import { setSegmentsText } from '@oxidian/notes';
import type * as Y from 'yjs';
import { offline, online, randomBytes, snapshot, until, World, type TestDevice } from './harness';

/*
	The Windows setup program joins a vault and downloads its files before Obsidian first opens, and hands the
	engine the list of files it wrote (`SETUP_SEED_FILE`). These tests stand in for the setup program in TypeScript
	(the snapshot, the chunks and `POST notes/texts`, as it downloads), then start a real engine on what it left, and
	check that the engine adopts the files rather than meeting strangers: no conflict copies, no downloads and no
	writes when nothing changed, and every change made elsewhere meanwhile applied in place.
*/

let world: World;
afterEach(() => world?.stop());

/** Long enough to be kept in several segments (a note's text over `segmentSplitAt` is split when it's made). */
const LONG = Array.from({ length: Math.ceil((LIMITS.segmentSplitAt * 1.2) / 32) }, (_, i) => `line ${String(i).padStart(8, '0')} of a long note\n`).join('');

/** The inviter's vault: notes of several shapes (an empty one and a long one), pictures, text files, a setting. */
async function inviter(): Promise<TestDevice> {
	world = new World();
	world.adoptConfig = true;
	const arthur = await world.setup('Arthur');
	arthur.fs.put('Notes/a.md', 'alpha\nbeta\n');
	arthur.fs.put('Notes/crlf.md', 'one\r\ntwo  \r\n\tthree');
	arthur.fs.put('Notes/empty.md', '');
	arthur.fs.put('Notes/long.md', LONG);
	arthur.fs.put('Pics/x.png', randomBytes(150_000, 1));
	arthur.fs.put('Pics/y.png', randomBytes(3_000, 2));
	arthur.fs.put('Docs/readme.txt', 'read me\n');
	arthur.fs.put('Folder/sub/n.md', 'in a folder\n');
	arthur.fs.put('Folder/pic.png', randomBytes(5_000, 3));
	arthur.fs.put('Archive/old.md', 'archived\n');
	arthur.fs.put('Archive/scan.png', randomBytes(4_000, 4));
	arthur.fs.put('Later/book.png', randomBytes(4_000, 5));
	arthur.fs.put('.obsidian/types.json', '{"types":{}}');
	await online(arthur);
	await world.settle();
	return arthur;
}

/** What the person chose in the setup program, as the pairing carries it. */
const CHOICES = { folders: [{ path: 'Archive', mode: 'skip' as const }, { path: 'Later', mode: 'demand' as const }] };

/**
 * The setup program, in TypeScript: claims the code with its own key, downloads every file it keeps (blobs by their
 * chunks, notes by `POST notes/texts`) into a fresh vault folder dated a minute back (it finished a while before
 * Obsidian opened), and writes the seed list. Files in folders chosen `skip` or `demand` are left out, as setup's
 * port of the engine's rule does, unless `ignoreChoices` (a port that disagrees with the engine).
 */
async function setupProgram(code: string, options: { choices?: DeviceModeSetting[]; ignoreChoices?: boolean; seedFor?: string } = {}) {
	const keys = keysFrom(await generateKeys());
	const info = await claimInvite(fetch, world.server.url, world.vault, { code, personName: 'Basia', deviceName: 'BASIA-PC' }, keys);
	const clock = { skew: -60_000 };
	const fs = new MemoryFs(() => Date.now() + clock.skew);
	const api = new Api(fetch, info, keys);
	const scope = { configDir: '.obsidian', exclusions: [], gitRepos: [], deviceFiles: deviceFilesOf('.obsidian') };
	const keep = (await api.snapshot()).files.filter(
		(f) => !f.deleted && syncs(classifyPath(f.path, scope)) && (options.ignoreChoices || modeFor(f.path, options.choices ?? []) === 'keep')
	);

	const texts = new Map<string, Uint8Array>();
	let ids = keep.filter((f) => f.kind === 'note').map((f) => f.fileId);
	while (ids.length) {
		const answer = await api.noteTexts(ids.slice(0, LIMITS.noteTextsBatch));
		for (const note of answer.notes) texts.set(note.fileId, fromBase64(note.utf8));
		ids = [...answer.later, ...ids.slice(LIMITS.noteTextsBatch)];
	}

	const header: SetupSeedHeader = { v: 1, server: info.server, vault: info.vault, deviceId: options.seedFor ?? info.deviceId, made: Date.now() };
	const lines: SetupSeedLine[] = [];
	for (const file of keep) {
		const bytes = file.kind === 'note' ? texts.get(file.fileId)! : await chunksOf(api, file.chunks ?? []);
		fs.put(file.path, bytes);
		const { mtime } = (await fs.stat(file.path))!;
		const hash = file.kind === 'note' ? await sha256(bytes) : file.hash;
		lines.push({ fileId: file.fileId, path: file.path, kind: file.kind === 'note' ? 'note' : 'blob', version: file.version, hash, size: bytes.length, mtime });
	}
	fs.put(SETUP_SEED_FILE, [header, ...lines].map((o) => JSON.stringify(o) + '\n').join(''));
	clock.skew = 0;
	return { info, keys, fs, lines };
}

async function chunksOf(api: Api, chunks: { hash: string }[]): Promise<Uint8Array> {
	const parts = await Promise.all(chunks.map((c) => api.getChunk(c.hash)));
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/**
 * A network that records every request; it can hold requests whose address contains `heldAt` (the reads of the
 * server's log, by default) until released, and be cut off entirely (`offline`: every request fails, so no socket
 * opens either, as its ticket comes over HTTP).
 */
function network() {
	const requests: string[] = [];
	let held: Promise<void> | null = null;
	let heldAt = '/changes?';
	let release = () => {};
	const state = { offline: false };
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		requests.push(`${init?.method ?? 'GET'} ${url}`);
		if (state.offline) throw new TypeError('fetch failed (offline)');
		if (held && url.includes(heldAt)) await held;
		return fetch(input, init);
	}) as typeof fetch;
	return {
		fetch: fetcher,
		requests,
		state,
		chunkGets: () => requests.filter((r) => /^GET .*\/chunks\//.test(r)).length,
		holdLog: (at = '/changes?') => {
			heldAt = at;
			held = new Promise((resolve) => (release = resolve));
		},
		releaseLog: () => {
			held = null;
			release();
		}
	};
}

/**
 * What the plugin's editor binding does with an opened note: shows the document's text, and the person's save
 * writes what the editor shows back to the disk before the editor closes.
 */
async function openAndSave(d: TestDevice, fs: MemoryFs, path: string, typed?: (shown: string) => string, leave: 'close' | 'release' = 'close'): Promise<string | null> {
	const live = await d.engine.openNote(path);
	if (!live) return null;
	const shown = live.segments().map((t) => t.toString()).join('');
	fs.put(path, typed ? typed(shown) : shown);
	d.engine.fileChanged(path);
	live[leave]();
	return shown;
}

/** Records the engine's writes to the vault (its own `.oxidian/` folder aside) and its streamed reads. */
function watchDisk(fs: MemoryFs) {
	const writes: string[] = [];
	const reads: string[] = [];
	const target = fs as unknown as Record<string, (path: string, ...rest: unknown[]) => unknown>;
	for (const method of ['write', 'writeText', 'rename', 'remove'] as const) {
		const original = target[method].bind(fs);
		target[method] = (path, ...rest) => {
			if (!path.startsWith('.oxidian/')) writes.push(`${method} ${path}`);
			return original(path, ...rest);
		};
	}
	const read = target.read.bind(fs);
	target.read = (path) => {
		reads.push(path);
		return read(path);
	};
	return { writes, reads };
}

/** The vault as a person sees it: every file but Oxidian's own folder. */
const visible = (fs: MemoryFs) => Object.fromEntries(Object.entries(snapshot(fs)).filter(([p]) => !p.startsWith('.oxidian/')));
const conflicts = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict');

/**
 * Every download run's count `d` showed while `run` went (`progress.pull`), read at the end of the run, whole: each
 * run's count object is caught as the engine sets it, so no sample can miss its last file.
 * → NOTE: reaches into the engine's private `progressOf`; the public `progress.pull` is a copy per call.
 */
async function pulls(d: TestDevice, run: () => Promise<void>): Promise<NonNullable<SyncProgress['pull']>[]> {
	const counts = new Set<{ view(): SyncProgress['pull'] }>();
	const progress = (d.engine as unknown as { progressOf: { pull: { view(): SyncProgress['pull'] } | null } }).progressOf;
	let current = progress.pull;
	Object.defineProperty(progress, 'pull', {
		configurable: true,
		get: () => current,
		set: (count) => {
			current = count;
			if (count) counts.add(count);
		}
	});
	await run();
	return [...counts].flatMap((c) => c.view() ?? []);
}

describe('a vault the setup program downloaded', () => {
	test('nothing changed meanwhile: the engine adopts every file, with no copies, no downloads and no writes', async () => {
		const arthur = await inviter();
		const before = visible(arthur.fs);
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		const net = network();
		const disk = watchDisk(setup.fs);
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, fetch: net.fetch, joinChoices: CHOICES });

		const seen = await pulls(basia, async () => {
			await online(basia);
			await world.settle();
		});

		expect(conflicts(basia)).toEqual([]);
		expect(basia.events.filter((e) => e.type === 'config-adopted' || e.type === 'error')).toEqual([]);
		expect(net.chunkGets()).toBe(0);
		// The one write: the on-demand file's placeholder, which setup never writes.
		expect(disk.writes).toEqual(['write Later/book.png']);
		// Not even hashed: each blob's size and modified time prove it.
		const blobs = setup.lines.filter((l) => l.kind === 'blob').map((l) => l.path);
		expect(blobs.length).toBeGreaterThan(3);
		expect(disk.reads.filter((p) => blobs.includes(p))).toEqual([]);
		expect(setup.fs.files.has(SETUP_SEED_FILE)).toBe(false);
		expect(basia.store.data.get('setup-seed-done')).toBe(true);
		// A text file keeps its base for the next clash's line merge, as after a download.
		const readme = setup.lines.find((l) => l.path === 'Docs/readme.txt')!;
		expect(basia.store.data.get(`base:${readme.fileId}`)).toBe('read me\n');
		const { position, head } = basia.engine.progress.log;
		expect(position).toBeGreaterThan(0);
		expect(position).toBe(head);

		// Everything kept is here as the inviter has it, and the server's copies are as they were (the long note,
		// whose segments the engine learns on its first sync, wasn't emptied or doubled).
		const kept = Object.fromEntries(Object.entries(before).filter(([p]) => !p.startsWith('Archive/') && !p.startsWith('Later/')));
		expect(visible(setup.fs)).toEqual({ ...kept, 'Later/book.png': '<0 bytes>' });
		expect(visible(arthur.fs)).toEqual(before);
		expect(arthur.fs.text('Notes/long.md')).toBe(LONG);

		// The first sync's count never holds a blob setup wrote (no bytes at all). It holds the on-demand placeholder,
		// and each seeded note whose sync really received something (0 bytes each): a seeded note has no Yjs state
		// yet, so every one with text comes down once; the empty one brings nothing.
		const notes = setup.lines.filter((l) => l.kind === 'note' && l.size > 0).length;
		expect(seen.map(({ total, done, bytesTotal }) => ({ total, done, bytesTotal }))).toEqual([{ total: notes + 1, done: notes + 1, bytesTotal: 0 }]);
	}, 60_000);

	test('changes made elsewhere before the first start are applied in place: edits, moves, deletes, new files', async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });

		// Meanwhile, on the inviter's computer.
		arthur.fs.put('Notes/a.md', 'alpha\nbeta, edited elsewhere\n');
		arthur.fs.put('Pics/y.png', randomBytes(3_500, 22));
		await arthur.fs.rename('Pics/x.png', 'Pics/renamed.png');
		arthur.engine.fileRenamed('Pics/x.png', 'Pics/renamed.png');
		await arthur.fs.rename('Notes/crlf.md', 'Notes/moved.md');
		arthur.engine.fileRenamed('Notes/crlf.md', 'Notes/moved.md');
		await arthur.fs.remove('Docs/readme.txt', true);
		await arthur.fs.remove('Notes/empty.md', true);
		arthur.fs.put('New/new.md', 'brand new\n');
		arthur.fs.put('New/new.png', randomBytes(2_000, 6));
		for (const p of ['Folder/sub/n.md', 'Folder/pic.png']) await arthur.fs.rename(p, 'Folder2' + p.slice('Folder'.length));
		arthur.engine.folderRenamed('Folder', 'Folder2');
		await world.settle();

		const net = network();
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, fetch: net.fetch, joinChoices: CHOICES });
		await online(basia);
		await world.settle();

		expect(conflicts(basia)).toEqual([]);
		expect(conflicts(arthur)).toEqual([]);
		const kept = (fs: MemoryFs) => Object.fromEntries(Object.entries(visible(fs)).filter(([p]) => !p.startsWith('Archive/') && !p.startsWith('Later/')));
		expect(kept(setup.fs)).toEqual(kept(arthur.fs));
		expect(setup.fs.files.has('Docs/readme.txt')).toBe(false);
		expect(setup.fs.files.has('Folder/pic.png')).toBe(false);
		// Only what changed came down: the edited picture and the new one.
		expect(net.chunkGets()).toBeGreaterThan(0);
		expect(net.requests.filter((r) => r.includes('/chunks/') && r.startsWith('GET')).length).toBeLessThanOrEqual(2);
	}, 60_000);

	test('a note edited here before the first start keeps that edit as a conflict copy (the list no longer proves it)', async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		arthur.fs.put('Notes/a.md', 'alpha\nbeta, edited elsewhere\n');
		await world.settle();
		// Typed into the note before Oxidian first ran (Restricted mode, say), and a picture replaced by one of the
		// same size: neither is what setup wrote, so neither line proves.
		setup.fs.put('Notes/a.md', 'alpha\nbeta, edited here\n');
		setup.fs.put('Pics/y.png', randomBytes(3_000, 42));

		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, joinChoices: CHOICES });
		await online(basia);
		await world.settle();

		const made = conflicts(basia).map((e) => (e.value as { path: string }).path);
		expect(made.sort()).toEqual(['Notes/a.md', 'Pics/y.png']);
		expect(setup.fs.text('Notes/a.md')).toBe('alpha\nbeta, edited elsewhere\n');
		const copy = [...setup.fs.files.keys()].find((p) => p.startsWith('Notes/a') && p !== 'Notes/a.md')!;
		expect(setup.fs.text(copy)).toBe('alpha\nbeta, edited here\n');
	}, 60_000);

	test('a note edited here after start, before the first sync reaches it: the edit goes up once, never the whole text again', async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		const net = network();
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, fetch: net.fetch, joinChoices: CHOICES });

		net.holdLog();
		await online(basia);
		// The list is imported (start finished loading); the read of the log is held, so no note has synced yet.
		expect(basia.store.data.get('setup-seed-done')).toBe(true);
		setup.fs.put('Notes/a.md', 'alpha\nbeta\ngamma, typed here\n');
		setup.fs.put('Notes/long.md', LONG + 'one more line, typed here\n');
		basia.engine.fileChanged('Notes/a.md');
		basia.engine.fileChanged('Notes/long.md');
		net.releaseLog();
		await world.settle();

		expect(conflicts(basia)).toEqual([]);
		expect(arthur.fs.text('Notes/a.md')).toBe('alpha\nbeta\ngamma, typed here\n');
		expect(arthur.fs.text('Notes/long.md')).toBe(LONG + 'one more line, typed here\n');
		expect(setup.fs.text('Notes/a.md')).toBe('alpha\nbeta\ngamma, typed here\n');
	}, 60_000);

	test('a list found once the log has been read is never imported: what it names may be gone from the server', async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, joinChoices: CHOICES });
		await online(basia);
		await world.settle();
		await arthur.fs.remove('Docs/readme.txt', true);
		await world.settle();
		expect(setup.fs.files.has('Docs/readme.txt')).toBe(false);

		// Later, with Oxidian off: the file comes back on this computer (restored from a backup), and a list naming it
		// as setup wrote it is found, in a store that never imported one.
		basia.online = false;
		await basia.engine.stop();
		setup.fs.put('Docs/readme.txt', 'read me\n');
		const line = setup.lines.find((l) => l.path === 'Docs/readme.txt')!;
		const header = { v: 1, server: setup.info.server, vault: setup.info.vault, deviceId: setup.info.deviceId, made: Date.now() };
		setup.fs.put(SETUP_SEED_FILE, [header, { ...line, mtime: (await setup.fs.stat(line.path))!.mtime }].map((o) => JSON.stringify(o) + '\n').join(''));
		basia.store.data.delete('setup-seed-done');

		const again = await world.joined('Basia again', setup.info, setup.keys, { fs: setup.fs, store: basia.store, joinChoices: CHOICES });
		await online(again);
		await world.settle();
		// Not recorded as synced, so it goes up as a file of its own rather than sitting here unsynced for good.
		expect(arthur.fs.text('Docs/readme.txt')).toBe('read me\n');
	}, 60_000);

	test('a seeded note opened offline is not shown empty: nothing a save writes can empty it on any device', async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		const net = network();
		net.state.offline = true;
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, fetch: net.fetch, joinChoices: CHOICES });
		await basia.engine.start();

		// No document can be had: the note isn't opened (the binding looks again later), so no editor shows it empty.
		// Offline is expected there: nothing is reported about the note (the pass's own failure to reach the server is).
		expect(await openAndSave(basia, setup.fs, 'Notes/a.md')).toBeNull();
		expect(basia.events.filter((e) => e.type === 'error' && (e.value as { path?: string }).path === 'Notes/a.md')).toEqual([]);
		// Typed into the file meanwhile (the editor shows the disk): kept, and sent once the network is back.
		setup.fs.put('Notes/crlf.md', 'zero\r\none\r\ntwo  \r\n\tthree');
		basia.engine.fileChanged('Notes/crlf.md');
		expect(await openAndSave(basia, setup.fs, 'Notes/crlf.md')).toBeNull();

		net.state.offline = false;
		basia.online = true;
		await world.settle();
		expect(conflicts(basia)).toEqual([]);
		expect(arthur.fs.text('Notes/a.md')).toBe('alpha\nbeta\n');
		expect(setup.fs.text('Notes/a.md')).toBe('alpha\nbeta\n');
		expect(arthur.fs.text('Notes/crlf.md')).toBe('zero\r\none\r\ntwo  \r\n\tthree');
		expect(setup.fs.text('Notes/crlf.md')).toBe('zero\r\none\r\ntwo  \r\n\tthree');
	}, 60_000);

	test.each(['close', 'release'] as const)('a seeded note opened right after start, before the socket is up, shows its real text (%s)', async (leave) => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders });
		const net = network();
		// The socket's ticket waits, so the note can't be opened over it.
		net.holdLog('/ticket');
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, fetch: net.fetch, joinChoices: CHOICES });
		await online(basia);
		expect(basia.engine.connected).toBe(false);

		expect(await openAndSave(basia, setup.fs, 'Notes/a.md', (shown) => `${shown}gamma\n`, leave)).toBe('alpha\nbeta\n');
		expect(await openAndSave(basia, setup.fs, 'Notes/long.md', undefined, leave)).toBe(LONG);
		net.releaseLog();
		await world.settle();
		expect(conflicts(basia)).toEqual([]);
		expect(arthur.fs.text('Notes/a.md')).toBe('alpha\nbeta\ngamma\n');
		expect(arthur.fs.text('Notes/long.md')).toBe(LONG);
	}, 60_000);

	test("a list made for another device is ignored (and left), so the engine does what it would without one", async () => {
		const arthur = await inviter();
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders, seedFor: 'someone-else' });
		arthur.fs.put('Notes/a.md', 'alpha\nbeta, edited elsewhere\n');
		await world.settle();

		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, joinChoices: CHOICES });
		await online(basia);
		await world.settle();

		// Without records, the note setup wrote is a stranger at a synced path: kept as a copy, as before setup listed files.
		expect(conflicts(basia).map((e) => (e.value as { path: string }).path)).toEqual(['Notes/a.md']);
		expect(setup.fs.files.has(SETUP_SEED_FILE)).toBe(true);
		expect(basia.store.data.get('setup-seed-done')).toBeUndefined();
	}, 60_000);

	test("files setup kept in folders this device leaves out or keeps on demand: the engine's choices win, nothing doubles", async () => {
		const arthur = await inviter();
		const before = visible(arthur.fs);
		const setup = await setupProgram(await arthur.engine.api.invite('person'), { choices: CHOICES.folders, ignoreChoices: true });
		expect(setup.lines.map((l) => l.path)).toEqual(expect.arrayContaining(['Archive/old.md', 'Archive/scan.png', 'Later/book.png']));

		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs, joinChoices: CHOICES });
		await online(basia);
		await world.settle();

		expect(conflicts(basia)).toEqual([]);
		expect(Object.keys(visible(setup.fs)).filter((p) => p.startsWith('Archive/'))).toEqual([]);
		// Kept on demand: the whole file stays (its quiet period starts now), synced, never a second copy.
		expect(setup.fs.files.get('Later/book.png')?.bytes.length).toBe(4_000);
		expect(visible(arthur.fs)).toEqual(before);
	}, 60_000);
});

describe('the pull count, for notes whose segments changed', () => {
	test('a note the server split while this device was away counts as come down: its text changed here', async () => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/grows.md', 'short at first\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();
		expect(phone.fs.text('Notes/grows.md')).toBe('short at first\n');

		// Away while the laptop pastes past the split size in its editor: the laptop splits the note.
		await offline(phone);
		const live = (await laptop.engine.openNote('Notes/grows.md'))!;
		setSegmentsText(live.segments(), LONG, 'editor');
		const fileId = (laptop.store.data.get('tree:Notes/grows.md') as { fileId: string }).fileId;
		await until(async () => (await laptop.engine.api.noteLayout(fileId)).keys.length > 1, 20_000);
		live.close();
		await world.settle();

		const seen = await pulls(phone, async () => {
			await online(phone);
			await world.settle();
		});
		expect(phone.fs.text('Notes/grows.md')).toBe(LONG);
		expect(seen.map(({ total, done }) => ({ total, done }))).toEqual([{ total: 1, done: 1 }]);
	}, 60_000);

	test("a note the server only split, while this device was away with its whole text, doesn't count: nothing came down", async () => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/grows.md', 'short at first\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();

		// The laptop grows the note in one segment, its split held back, and the phone gets it whole.
		const notes = (laptop.engine as unknown as { notes: { checkLayout(fileId: string): Promise<void> } }).notes;
		const split = notes.checkLayout.bind(notes);
		notes.checkLayout = async () => {};
		const live = (await laptop.engine.openNote('Notes/grows.md'))!;
		setSegmentsText(live.segments(), LONG, 'editor');
		live.close();
		await world.settle();
		const fileId = (laptop.store.data.get('tree:Notes/grows.md') as { fileId: string }).fileId;
		expect((await laptop.engine.api.noteLayout(fileId)).keys).toHaveLength(1);
		expect(phone.fs.text('Notes/grows.md')).toBe(LONG);

		// Away while the laptop splits it, its text unchanged.
		await offline(phone);
		await split(fileId);
		expect((await laptop.engine.api.noteLayout(fileId)).keys.length).toBeGreaterThan(1);
		await world.settle();
		const seen = await pulls(phone, async () => {
			await online(phone);
			await world.settle();
		});
		expect(phone.fs.text('Notes/grows.md')).toBe(LONG);
		expect(seen).toEqual([]);
	}, 60_000);

	test('a note changed by a retry outside a read is not counted again by the next read that brings nothing', async () => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/x.md', 'x1\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();

		await offline(phone);
		laptop.fs.put('Notes/x.md', 'x2\n');
		await world.settle();
		// The phone's first write of the note fails (a full disk), after the laptop has changed it once more: the
		// retry later in the same pass, outside the read, brings that change.
		const writeText = phone.fs.writeText.bind(phone.fs);
		let failed = false;
		phone.fs.writeText = async (path, text) => {
			if (path === 'Notes/x.md' && !failed) {
				failed = true;
				laptop.fs.put('Notes/x.md', 'x3\n');
				await laptop.engine.syncNow();
				throw new Error('No space left on the device');
			}
			return writeText(path, text);
		};
		const seen = await pulls(phone, async () => {
			await online(phone);
			await world.settle();
		});
		expect(failed).toBe(true);
		expect(phone.fs.text('Notes/x.md')).toBe('x3\n');
		// Counted once, by the read that brought x2; the read of x3's entry found it here already.
		expect(seen.map(({ total, done }) => ({ total, done }))).toEqual([{ total: 1, done: 1 }]);
	}, 60_000);
});

describe('a note opened in a second pane', () => {
	test("is never read in from its file again: a save older than the document, and a server change, lose nothing", async () => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/two.md', 'one\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();

		// The first pane types "A"; Obsidian saves it (the engine hasn't read the save yet); then the pane replaces it
		// with "B", in the document only.
		const first = (await phone.engine.openNote('Notes/two.md'))!;
		setSegmentsText(first.segments(), 'one\nA\n', 'editor');
		phone.fs.put('Notes/two.md', 'one\nA\n');
		setSegmentsText(first.segments(), 'one\nB\n', 'editor');
		// Meanwhile the laptop adds a line, which reaches the open note.
		laptop.fs.put('Notes/two.md', 'zero\none\n');
		await laptop.engine.syncNow();
		await until(() => first.segments().map((t) => t.toString()).join('') === 'zero\none\nB\n', 10_000);

		// A second pane opens the note: it gets the document as it is, the older save isn't merged in.
		const second = (await phone.engine.openNote('Notes/two.md'))!;
		expect(second.segments().map((t) => t.toString()).join('')).toBe('zero\none\nB\n');
		// Obsidian saves what its panes show, the document's text.
		phone.fs.put('Notes/two.md', 'zero\none\nB\n');
		phone.engine.fileChanged('Notes/two.md');
		second.close();
		first.close();
		await world.settle();
		expect(conflicts(phone)).toEqual([]);
		expect(laptop.fs.text('Notes/two.md')).toBe('zero\none\nB\n');
		expect(phone.fs.text('Notes/two.md')).toBe('zero\none\nB\n');
	}, 60_000);
});

describe('a note opened and then let go unbound', () => {
	type Device = Awaited<ReturnType<World['join']>>;

	/**
	 * Laptop and phone sharing `Notes/n.md`; the phone's queue busy (a read of the server's log, for another note's
	 * change, waiting with no pass behind it) while the note is opened and let go (`release`: its editor had typing,
	 * so it wasn't bound; `close`: a bound editor left it), then `after` runs on the phone, and the log read is let
	 * through. `before` runs on the laptop once both have the note. Returns the note's file id from before.
	 */
	async function letGoWithTheQueueBusy(
		letGo: 'release' | 'close',
		after: (phone: Device) => Promise<void>,
		before: (laptop: Device) => Promise<void> = async () => {}
	) {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/n.md', 'one\n');
		await online(laptop);
		const net = network();
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { fetch: net.fetch });
		await online(phone);
		await world.settle();
		const fileId = phone.engine.fileIdOf('Notes/n.md');
		expect(fileId).not.toBeNull();
		await before(laptop);

		net.holdLog();
		const reads = () => net.requests.filter((r) => r.includes('/changes?')).length;
		const seen = reads();
		laptop.fs.put('Notes/other.md', 'other\n');
		await laptop.engine.syncNow();
		world.server.advance(31_000);
		await until(() => reads() > seen, 10_000);
		const live = (await phone.engine.openNote('Notes/n.md'))!;
		live[letGo]();
		await after(phone);
		net.releaseLog();
		await phone.engine.idle();
		await world.settle();
		expect(conflicts(phone)).toEqual([]);
		return { laptop, phone, fileId };
	}

	const rename = async (phone: Device) => {
		await phone.fs.rename('Notes/n.md', 'Notes/m.md');
		phone.engine.fileRenamed('Notes/n.md', 'Notes/m.md');
	};

	test("never has its document written over a save made meanwhile, even with the queue busy", async () => {
		const { laptop, phone } = await letGoWithTheQueueBusy('release', async (phone) => {
			phone.fs.put('Notes/n.md', 'one\ntyped while it opened\n');
			phone.engine.fileChanged('Notes/n.md');
		});
		expect(phone.fs.text('Notes/n.md')).toBe('one\ntyped while it opened\n');
		expect(laptop.fs.text('Notes/n.md')).toBe('one\ntyped while it opened\n');
	}, 60_000);

	for (const letGo of ['release', 'close'] as const) {
		test(`deleted meanwhile, stays deleted: here and on the other device (${letGo})`, async () => {
			const { laptop, phone } = await letGoWithTheQueueBusy(letGo, async (phone) => {
				await phone.fs.remove('Notes/n.md', false);
				phone.engine.fileDeleted('Notes/n.md');
			});
			expect(phone.fs.text('Notes/n.md')).toBeUndefined();
			expect(laptop.fs.text('Notes/n.md')).toBeUndefined();
		}, 60_000);

		test(`renamed meanwhile, stays the same note under its new name, never a delete and a new note (${letGo})`, async () => {
			const { laptop, phone, fileId } = await letGoWithTheQueueBusy(letGo, rename);
			for (const device of [phone, laptop]) {
				expect(device.fs.text('Notes/n.md')).toBeUndefined();
				expect(device.fs.text('Notes/m.md')).toBe('one\n');
				expect(device.engine.fileIdOf('Notes/m.md')).toBe(fileId);
			}
		}, 60_000);
	}

	test('renamed meanwhile while another device has it open with a saved edit: one note, the edit kept, no copy', async () => {
		let open: LiveNote | undefined;
		const { laptop, phone, fileId } = await letGoWithTheQueueBusy('release', rename, async (laptop) => {
			open = (await laptop.engine.openNote('Notes/n.md'))!;
			const text = open.segments()[0];
			text.insert(text.length, 'from the laptop\n');
			laptop.fs.put('Notes/n.md', 'one\nfrom the laptop\n');
			laptop.engine.fileChanged('Notes/n.md');
			await world.settle();
		});
		open!.close();
		await laptop.engine.idle();
		await world.settle();
		for (const device of [phone, laptop]) {
			expect(device.fs.text('Notes/n.md')).toBeUndefined();
			expect(device.fs.text('Notes/m.md')).toBe('one\nfrom the laptop\n');
			expect(device.engine.fileIdOf('Notes/m.md')).toBe(fileId);
			expect(conflicts(device)).toEqual([]);
		}
	}, 60_000);

	test("a note whose file can't be read in when opening isn't opened: its document would be written over that file", async () => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/n.md', 'one\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();

		// Saved by another program, and locked when the note opens.
		phone.fs.put('Notes/n.md', 'one\nedited elsewhere on this computer\n');
		const readText = phone.fs.readText.bind(phone.fs);
		phone.fs.readText = async (path) => {
			if (path === 'Notes/n.md') throw new Error('locked by another program');
			return readText(path);
		};
		expect(await phone.engine.openNote('Notes/n.md')).toBeNull();
		phone.fs.readText = readText;
		phone.engine.fileChanged('Notes/n.md');
		await world.settle();
		expect(laptop.fs.text('Notes/n.md')).toBe('one\nedited elsewhere on this computer\n');
	}, 60_000);
});

describe('a bound note closed', () => {
	const older = 'one\nabc\n';
	test.each<[string, Parameters<LiveNote['close']>, string]>([
		['says what Obsidian saved from it: its document is written over that older save, never merged with it', [() => older], 'one\n'],
		["can't say what was saved, but knows the texts it had: the same", [undefined, (text) => text === older], 'one\n'],
		// Nothing tells its older save from another program's words. A line taken back that returns can be taken back again.
		['says neither: the file may hold what is nowhere else, so it is merged in, and nothing is lost', [], older]
	])("%s", async (_, said, kept) => {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/n.md', 'one\n');
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();

		const live = (await phone.engine.openNote('Notes/n.md'))!;
		const text = live.segments()[0];
		// Typed into the bound editor, saved by Obsidian, then taken back before Obsidian's next save.
		text.insert(text.length, 'abc\n');
		phone.fs.put('Notes/n.md', 'one\nabc\n');
		phone.engine.fileChanged('Notes/n.md');
		await phone.engine.idle();
		text.delete(text.length - 4, 4);
		live.close(...said);
		await phone.engine.idle();
		await world.settle();
		expect(phone.fs.text('Notes/n.md')).toBe(kept);
		expect(laptop.fs.text('Notes/n.md')).toBe(kept);
		expect(conflicts(phone)).toEqual([]);
	}, 60_000);
});

describe('a bound editor let go while it stays on its note (sync stopping, a line break it cannot show, a closed note)', () => {
	/**
	 * Laptop and phone sharing `Notes/n.md` (`start`); the phone's editor bound to it, typing through the document:
	 * `typed` runs with the note's text, Obsidian's save and another program's write, and returns what Obsidian
	 * last saved.
	 */
	async function letGoBound(start: string, typed: (text: Y.Text, save: (s: string) => void, write: (s: string) => void) => string) {
		world = new World();
		const laptop = await world.setup('Arthur');
		laptop.fs.put('Notes/n.md', start);
		await online(laptop);
		const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
		await online(phone);
		await world.settle();
		const live = (await phone.engine.openNote('Notes/n.md'))!;
		const write = (text: string) => phone.fs.put('Notes/n.md', text);
		const saved = typed(
			live.segments()[0],
			(text) => {
				write(text);
				phone.engine.fileChanged('Notes/n.md');
			},
			write
		);
		await phone.engine.idle();
		live.release(saved);
		await phone.engine.idle();
		await world.settle();
		return { laptop, phone };
	}

	test('the document a keystroke ahead of the save, on the same line: the keystroke kept, no conflict copy', async () => {
		const { laptop, phone } = await letGoBound('one\n', (text, save) => {
			text.insert(3, ' x');
			save('one x\n');
			text.insert(5, 'y');
			return 'one x\n';
		});
		for (const device of [phone, laptop]) {
			expect(device.fs.text('Notes/n.md')).toBe('one xy\n');
			expect(conflicts(device)).toEqual([]);
		}
	}, 60_000);

	test('a deleted line saved, then undone: the undo stands on every device', async () => {
		const { laptop, phone } = await letGoBound('one\ntwo\n', (text, save) => {
			text.delete(4, 4);
			save('one\n');
			text.insert(4, 'two\n');
			return 'one\n';
		});
		for (const device of [phone, laptop]) {
			expect(device.fs.text('Notes/n.md')).toBe('one\ntwo\n');
			expect(conflicts(device)).toEqual([]);
		}
	}, 60_000);

	test('another program\'s edit since that save is still merged in', async () => {
		const { laptop, phone } = await letGoBound('one\ntwo\n', (text, save, write) => {
			text.insert(0, 'zero\n');
			save('zero\none\ntwo\n');
			// Written by another program after Obsidian's save, never read in while the note was open.
			write('zero\none\ntwo\nthree\n');
			return 'zero\none\ntwo\n';
		});
		for (const device of [phone, laptop]) expect(device.fs.text('Notes/n.md')).toBe('zero\none\ntwo\nthree\n');
	}, 60_000);
});

describe("Obsidian's own settings file, made when it opens the vault", () => {
	/**
	 * A vault with shared settings (unless `settings` is false) but no `types.json`, joined through setup by someone
	 * whose Obsidian made one, with `also` on their disk too.
	 */
	async function joinedWithTypes(admin: boolean, also: Record<string, string> = {}, settings = true) {
		world = new World();
		world.adoptConfig = true;
		const arthur = await world.setup('Arthur');
		arthur.fs.put('Notes/a.md', 'alpha\n');
		if (settings) arthur.fs.put('.obsidian/snippets/look.css', 'body { color: teal; }\n');
		await online(arthur);
		await world.settle();
		const setup = await setupProgram(await arthur.engine.api.invite('person', admin));
		// Obsidian writes it on opening the vault, before Oxidian starts.
		setup.fs.put('.obsidian/types.json', '{"types":{"aliases":"aliases"}}');
		for (const [path, text] of Object.entries(also)) setup.fs.put(path, text);
		const basia = await world.joined('Basia', setup.info, setup.keys, { fs: setup.fs });
		await online(basia);
		await world.settle();
		return { arthur, basia, fs: setup.fs, setup };
	}

	test('is not a "differing" setting taken aside; without admin rights it just stays here, unreported', async () => {
		const { arthur, basia, fs } = await joinedWithTypes(false);
		expect(basia.events.filter((e) => ['config-adopted', 'refused', 'error', 'conflict'].includes(e.type))).toEqual([]);
		expect(fs.text('.obsidian/types.json')).toBe('{"types":{"aliases":"aliases"}}');
		expect(fs.files.has('.oxidian/config-backup/.obsidian/types.json')).toBe(false);
		expect(arthur.fs.files.has('.obsidian/types.json')).toBe(false);
		// A setting the person adds is theirs: its refusal is still told.
		fs.put('.obsidian/snippets/mine.css', 'body { color: red; }\n');
		await world.settle();
		expect(basia.events.filter((e) => e.type === 'refused').map((e) => (e.value as { path: string }).path)).toEqual(['.obsidian/snippets/mine.css']);
		// Joined: Obsidian changing it now is this person's change, refused and told.
		fs.put('.obsidian/types.json', '{"types":{"aliases":"aliases","tags":"tags"}}');
		await world.settle();
		expect(basia.events.filter((e) => e.type === 'refused').map((e) => (e.value as { path: string }).path)).toEqual([
			'.obsidian/snippets/mine.css',
			'.obsidian/types.json'
		]);
	}, 60_000);

	test('a file of the same name elsewhere in the settings is the person\'s own: taken aside as any differing setting', async () => {
		const { basia, fs } = await joinedWithTypes(false, { '.obsidian/snippets/types.json': '{}' });
		expect(basia.events.filter((e) => e.type === 'config-adopted')).toHaveLength(1);
		expect(fs.files.has('.oxidian/config-backup/.obsidian/snippets/types.json')).toBe(true);
		expect(fs.files.has('.oxidian/config-backup/.obsidian/types.json')).toBe(false);
	}, 60_000);

	test('in a vault without shared settings, any other setting refused while joining is still told', async () => {
		const { basia, fs } = await joinedWithTypes(false, { '.obsidian/snippets/mine.css': 'body { color: red; }\n' }, false);
		expect(fs.text('.obsidian/snippets/mine.css')).toBe('body { color: red; }\n');
		expect(basia.events.filter((e) => e.type === 'refused').map((e) => (e.value as { path: string }).path)).toEqual(['.obsidian/snippets/mine.css']);
	}, 60_000);

	test('without admin rights it stays unreported at every later start, until it changes: then told once', async () => {
		const { basia, fs, setup } = await joinedWithTypes(false);
		let running = basia;
		const again = async () => {
			await offline(running);
			running = await world.joined('Basia', setup.info, setup.keys, { fs, store: basia.store });
			const restarted = running;
			await online(restarted);
			await world.settle();
			return restarted.events.filter((e) => e.type === 'refused').map((e) => (e.value as { path: string }).path);
		};
		expect(await again()).toEqual([]);
		expect(await again()).toEqual([]);
		fs.put('.obsidian/types.json', '{"types":{"aliases":"aliases","tags":"tags"}}');
		expect(await again()).toEqual(['.obsidian/types.json']);
		expect(await again()).toEqual([]);
	}, 60_000);

	test("with admin rights it goes up to the vault like any new file", async () => {
		const { arthur, basia } = await joinedWithTypes(true);
		expect(basia.events.filter((e) => ['config-adopted', 'refused', 'error', 'conflict'].includes(e.type))).toEqual([]);
		expect(arthur.fs.text('.obsidian/types.json')).toBe('{"types":{"aliases":"aliases"}}');
	}, 60_000);
});

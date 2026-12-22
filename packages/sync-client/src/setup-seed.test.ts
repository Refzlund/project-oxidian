import { describe, expect, test } from 'bun:test';
import { sha256 } from '@oxidian/content';
import { deviceFilesOf } from '@oxidian/paths';
import { seedCodeHash, SETUP_SEED_FILE, utf8, type SetupSeedHeaderV1, type SetupSeedHeaderV2, type SetupSeedLine } from '@oxidian/protocol';
import type { Ctx } from './context';
import { Emitter } from './events';
import { MemoryFs, MemoryStore } from './memory';
import type { DeviceInfo } from './ports';
import { importSetupSeed, JOINED_CODE_HASH, SETUP_SEED_DONE } from './setup-seed';
import { TreeStore } from './tree';

/*
	`importSetupSeed` on its own: which lines of the setup program's list become records. The engine e2e
	(`server/tests/e2e-setup-seed.test.ts`) shows what those records do to a real first sync; these cases grade the
	importer's own rules, line by line.
*/

const device: DeviceInfo = { server: 'https://sync.example.com', vault: 'family', personId: 'p1', deviceId: 'd1' };

/** The importer's view of an engine: a vault, a store and its tree, the path rules, the events. */
function engine() {
	const fs = new MemoryFs(() => 1_700_000_000_000);
	const store = new MemoryStore();
	const tree = new TreeStore(store, () => 1_800_000_000_000);
	const events = new Emitter();
	const errors: { message: string; path?: string }[] = [];
	events.on('error', (e) => errors.push(e));
	const ctx = { fs, store, tree, events, isExact: () => false, configDir: '.obsidian', exclusions: ['Private'], gitRepos: [], deviceFiles: deviceFilesOf('.obsidian') } as unknown as Ctx;
	return { ctx, fs, store, tree, errors };
}

type Env = ReturnType<typeof engine>;
let ids = 0;

/** Writes a file as setup does and returns its line, as setup would list it. */
async function wrote(env: Env, path: string, text: string, kind: 'note' | 'blob' = path.endsWith('.md') ? 'note' : 'blob', fileId = `f${++ids}`): Promise<SetupSeedLine> {
	env.fs.put(path, text);
	const stat = (await env.fs.stat(path))!;
	return { fileId, path, kind, version: 1, hash: await sha256(utf8.encode(text)), size: stat.size, mtime: stat.mtime };
}

function seed(env: Env, lines: SetupSeedLine[], header: Partial<Record<keyof SetupSeedHeaderV1 | keyof SetupSeedHeaderV2, unknown>> = {}): void {
	const head = { v: 1, server: device.server, vault: device.vault, deviceId: device.deviceId, made: 1, ...header };
	env.fs.put(SETUP_SEED_FILE, [head, ...lines].map((o) => JSON.stringify(o) + '\n').join(''));
}

/** The join code this pairing was claimed with, and its hash, as the plugin keeps it and the phone app's list names it. */
const CODE = 'AbCd1234-_efGH';

/** A version-2 header (the phone app's): the code's hash instead of the device. */
const v2 = async (header: Partial<SetupSeedHeaderV2> = {}) => ({ v: 2, deviceId: undefined, code: await seedCodeHash(CODE), ...header });

const recorded = (env: Env) => env.tree.all().map((r) => `${r.path}=${r.fileId}`).sort();

describe("the setup program's list, imported", () => {
	test('a proven note and blob become records, with the agreed text and the text base; then the list goes', async () => {
		const env = engine();
		const note = await wrote(env, 'Notes/a.md', 'alpha\n');
		const blob = await wrote(env, 'Docs/b.txt', 'bee\n');
		seed(env, [note, blob]);
		expect(await importSetupSeed(env.ctx, device)).toBe(2);
		expect(env.tree.get('Notes/a.md')).toMatchObject({ fileId: note.fileId, kind: 'note', hash: note.hash, version: 1 });
		expect(env.tree.get('Docs/b.txt')).toMatchObject({ fileId: blob.fileId, kind: 'blob', size: 4 });
		expect(await env.store.get(`text:${note.fileId}`)).toBe('alpha\n');
		expect(await env.store.get(`base:${blob.fileId}`)).toBe('bee\n');
		expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(false);
		expect(await env.store.get(SETUP_SEED_DONE)).toBe(true);
		// Never twice.
		const later = await wrote(env, 'Notes/c.md', 'later\n');
		seed(env, [later]);
		expect(await importSetupSeed(env.ctx, device)).toBe(0);
	});

	test('the header must name this pairing: server (a trailing slash aside), vault and device', async () => {
		for (const [header, imports] of [
			[{ server: 'https://sync.example.com/' }, true],
			[{ server: 'https://other.example.com' }, false],
			[{ vault: 'work' }, false],
			[{ deviceId: 'd2' }, false]
		] as const) {
			const env = engine();
			seed(env, [await wrote(env, 'Notes/a.md', 'alpha\n')], header);
			expect(await importSetupSeed(env.ctx, device)).toBe(imports ? 1 : 0);
			// Another pairing's list is left as it is, and the store unmarked.
			expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(!imports);
			expect(await env.store.get(SETUP_SEED_DONE)).toBe(imports ? true : undefined);
		}
	});

	test("the phone app's list (version 2) is imported when this store was joined with the code it names", async () => {
		const env = engine();
		await env.store.set(JOINED_CODE_HASH, await seedCodeHash(CODE));
		const note = await wrote(env, 'Notes/a.md', 'alpha\n');
		seed(env, [note], await v2());
		expect(await importSetupSeed(env.ctx, device)).toBe(1);
		expect(recorded(env)).toEqual([`Notes/a.md=${note.fileId}`]);
		expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(false);
		expect(await env.store.get(SETUP_SEED_DONE)).toBe(true);
	});

	test('a version-2 list names this pairing only by the code this store holds, and its server and vault', async () => {
		for (const [joined, header, imports] of [
			// The control: the same store and list as below, with every field agreeing.
			[CODE, {}, true],
			[CODE, { server: 'https://sync.example.com/' }, true],
			// Joined with another code (by hand, say, after the phone app wrote the list for its own code).
			['AbCd1234-_efGh', {}, false],
			// A store without the hash: joined before the plugin kept it, or by the setup program.
			[null, {}, false],
			[CODE, { server: 'https://other.example.com' }, false],
			[CODE, { vault: 'work' }, false]
		] as const) {
			const env = engine();
			if (joined) await env.store.set(JOINED_CODE_HASH, await seedCodeHash(joined));
			seed(env, [await wrote(env, 'Notes/a.md', 'alpha\n')], await v2(header));
			expect(await importSetupSeed(env.ctx, device)).toBe(imports ? 1 : 0);
			expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(!imports);
			expect(await env.store.get(SETUP_SEED_DONE)).toBe(imports ? true : undefined);
		}
	});

	test('a version-2 list is never imported into a store that already took a list, nor replaces a record', async () => {
		const done = engine();
		await done.store.set(JOINED_CODE_HASH, await seedCodeHash(CODE));
		await done.store.set(SETUP_SEED_DONE, true);
		seed(done, [await wrote(done, 'Notes/a.md', 'alpha\n')], await v2());
		expect(await importSetupSeed(done.ctx, device)).toBe(0);
		expect(recorded(done)).toEqual([]);

		const held = engine();
		await held.store.set(JOINED_CODE_HASH, await seedCodeHash(CODE));
		const note = await wrote(held, 'Notes/a.md', 'alpha\n');
		await held.tree.set({ path: 'Notes/a.md', fileId: 'older', kind: 'note', version: 4, hash: note.hash, size: 6, mtime: note.mtime });
		seed(held, [note], await v2());
		expect(await importSetupSeed(held.ctx, device)).toBe(0);
		expect(recorded(held)).toEqual(['Notes/a.md=older']);
	});

	test('a line the disk no longer proves is ignored: a blob of another size or time, a note of another text', async () => {
		const env = engine();
		const resized = await wrote(env, 'Pics/a.png', 'aaaa');
		const retimed = await wrote(env, 'Pics/b.png', 'bbbb');
		const edited = await wrote(env, 'Notes/c.md', 'cee\n');
		const gone = await wrote(env, 'Notes/d.md', 'dee\n');
		const kept = await wrote(env, 'Pics/e.png', 'eeee');
		seed(env, [{ ...resized, size: 5 }, { ...retimed, mtime: retimed.mtime + 1 }, edited, gone, kept]);
		env.fs.put('Notes/c.md', 'cee, edited\n');
		await env.fs.remove('Notes/d.md', false);
		expect(await importSetupSeed(env.ctx, device)).toBe(1);
		expect(recorded(env)).toEqual([`Pics/e.png=${kept.fileId}`]);
	});

	test("a path sync never sends (excluded, per device, Oxidian's own) gets no record", async () => {
		const env = engine();
		const lines = [
			await wrote(env, 'Private/x.md', 'mine\n'),
			await wrote(env, '.obsidian/workspace.json', '{}'),
			await wrote(env, '.oxidian/x.md', 'ours\n'),
			await wrote(env, 'Notes/a.md', 'alpha\n')
		];
		seed(env, lines);
		expect(await importSetupSeed(env.ctx, device)).toBe(1);
		expect(recorded(env)).toEqual([`Notes/a.md=${lines[3].fileId}`]);
	});

	test('every line of a file id or a path listed twice is ignored, whichever comes first', async () => {
		const env = engine();
		// One file at its old path and its new one (a resumed setup that left the old copy): which is right isn't known.
		const old = await wrote(env, 'Pics/old.png', 'pppp', 'blob', 'moved');
		const now = await wrote(env, 'Pics/new.png', 'pppp', 'blob', 'moved');
		// Two files at one path, in two letter cases.
		const first = await wrote(env, 'Notes/Plan.md', 'plan\n');
		const second = await wrote(env, 'Notes/plan.md', 'plan\n');
		const fine = await wrote(env, 'Notes/fine.md', 'fine\n');
		for (const order of [[old, now, first, second, fine], [fine, second, first, now, old]]) {
			const fresh = engine();
			for (const l of order) fresh.fs.put(l.path, env.fs.text(l.path)!);
			// Same times as the lines say (the clock is fixed).
			seed(fresh, order);
			expect(await importSetupSeed(fresh.ctx, device)).toBe(1);
			expect(recorded(fresh)).toEqual([`Notes/fine.md=${fine.fileId}`]);
		}
	});

	test('a record already in the store (taken from a shared one) is never replaced, by path or by file id', async () => {
		const env = engine();
		const note = await wrote(env, 'Notes/a.md', 'alpha\n');
		const other = await wrote(env, 'Notes/b.md', 'bee\n');
		await env.tree.set({ path: 'Notes/a.md', fileId: 'older', kind: 'note', version: 4, hash: note.hash, size: 6, mtime: note.mtime });
		await env.tree.set({ path: 'Notes/elsewhere.md', fileId: other.fileId, kind: 'note', version: 2, hash: other.hash, size: 4, mtime: 0 });
		seed(env, [note, other]);
		expect(await importSetupSeed(env.ctx, device)).toBe(0);
		expect(recorded(env)).toEqual(['Notes/a.md=older', `Notes/elsewhere.md=${other.fileId}`]);
	});

	test("a list that can't be deleted is reported, and the start goes on (the store is marked, so it's never read again)", async () => {
		const env = engine();
		seed(env, [await wrote(env, 'Notes/a.md', 'alpha\n')]);
		env.fs.remove = async () => {
			throw new Error('locked');
		};
		expect(await importSetupSeed(env.ctx, device)).toBe(1);
		expect(await env.store.get(SETUP_SEED_DONE)).toBe(true);
		expect(env.errors).toEqual([{ message: "Couldn't delete the setup program's file list: locked", path: SETUP_SEED_FILE }]);
	});

	test('a line the disk refuses to be asked about is not proven, reported, and the rest of the list goes on', async () => {
		const env = engine();
		const bad = await wrote(env, 'Notes/bad.md', 'bad\n');
		const good = await wrote(env, 'Notes/good.md', 'good\n');
		seed(env, [bad, good]);
		const stat = env.fs.stat.bind(env.fs);
		env.fs.stat = async (path) => {
			if (path === 'Notes/bad.md') throw new Error('outside the vault');
			return stat(path);
		};
		expect(await importSetupSeed(env.ctx, device)).toBe(1);
		expect(recorded(env)).toEqual([`Notes/good.md=${good.fileId}`]);
		expect(env.errors).toEqual([{ message: "Setup's file list: outside the vault", path: 'Notes/bad.md' }]);
		expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(false);
	});

	test("a store that can't be written fails the import (and so the start, which tries again), never skipped", async () => {
		const env = engine();
		seed(env, [await wrote(env, 'Notes/a.md', 'alpha\n')]);
		// Only a record's write fails (the store's mark would be written fine).
		const set = env.store.set.bind(env.store);
		env.store.set = async (key, value) => {
			if (key.startsWith('tree:') || key.startsWith('text:')) throw new Error(`disk full: ${key}`);
			return set(key, value);
		};
		await expect(importSetupSeed(env.ctx, device)).rejects.toThrow('disk full');
		expect(env.fs.files.has(SETUP_SEED_FILE)).toBe(true);
	});
});

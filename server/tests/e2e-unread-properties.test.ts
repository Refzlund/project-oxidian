import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { contentHash, hashChunk } from '@oxidian/content';
import { LIMITS } from '@oxidian/protocol';
import { getFile } from '../src/core/rows';
import type { Sql } from '../src/core/sql';
import type { VaultCore } from '../src/core/vault';
import { commitAs, joinAgent, makeAgent } from './agent-harness';
import { offline, online, sentText, until, World, type TestDevice } from './harness';

/**
 * Notes whose `---` block YAML can't read (a property that stands twice, a bracket that never closes), while a line in it says
 * Private: such a note is Private until its block can be read again, and its owner is told. A block that can't be read and says nothing
 * of Private leaves the note as it was. Two people, each at their own device.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let core: VaultCore;

type Db = { all<T>(q: string, ...a: unknown[]): T[]; run(q: string, ...a: unknown[]): void };
const db = () => (core as unknown as { sql: Db }).sql;
const fileId = (path: string) => db().all<{ file_id: string }>('SELECT file_id FROM files WHERE path = ? AND deleted = 0', path)[0]!.file_id;
const factsAt = (path: string) => JSON.parse(db().all<{ facts: string }>('SELECT facts FROM files WHERE file_id = ?', fileId(path))[0]!.facts);
/** Whether a note is open to whoever is invited next, by its place and what it says itself. */
const opensAt = (path: string) => core.sharing.opensTo(getFile(db() as unknown as Sql, fileId(path))!);
const levelOf = (d: TestDevice, path: string) => db().all<{ level: string }>('SELECT level FROM access WHERE file_id = ? AND person_id = ?', fileId(path), d.info.personId)[0]?.level;

beforeAll(async () => {
	world = new World();
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	await until(() => world.devices.every((d) => d.engine.connected));
	core = world.server.core(world.vault);
	await world.settle();
});
afterAll(() => world.stop());

/** Both change a note they have open to both while neither hears of the other, Basia's change arriving first. */
async function atTheSameMoment(path: string, before: string, his: string, hers: string): Promise<string> {
	arthur.fs.put(path, before);
	await world.settle();
	expect(basia.fs.text(path)).toBe(before);
	await offline(arthur);
	await offline(basia);
	arthur.fs.put(path, his);
	basia.fs.put(path, hers);
	await online(basia);
	await world.settle(2, false);
	await online(arthur);
	await world.settle(2, false);
	return core.segments.text(fileId(path));
}

describe('a property that stands twice', () => {
	test('two people set Private at the same moment, one of them to true: the note is Private', async () => {
		const text = await atTheSameMoment('Budget.md', '---\nstatus: open\n---\nfor both\n', '---\nstatus: open\nPrivate: true\n---\nfor both\n', '---\nstatus: open\nPrivate: false\n---\nfor both\n');
		expect(text.match(/^Private:/gm)?.length).toBe(2);
		expect(factsAt('Budget.md').error).toBe('frontmatter');
		expect(levelOf(basia, 'Budget.md')).toBe('hidden');
		expect(opensAt('Budget.md')).toBe(false);
		arthur.fs.put('Budget.md', `${arthur.fs.text('Budget.md')}the word is zzmedlar\n`);
		await world.settle();
		expect(basia.fs.files.has('Budget.md')).toBe(false);
		expect(sentText(world, basia)).not.toContain('zzmedlar');
	});

	test('two people set another property at the same moment, and one sets Private besides: the note is Private', async () => {
		const text = await atTheSameMoment('Trip.md', '---\ntitle: Trip\n---\nfor both\n', '---\ntitle: Trip\nstatus: a\nprivate: true\n---\nfor both\n', '---\ntitle: Trip\nstatus: b\n---\nfor both\n');
		expect(text.match(/^status:/gm)?.length).toBe(2);
		expect(factsAt('Trip.md').error).toBe('frontmatter');
		expect(levelOf(basia, 'Trip.md')).toBe('hidden');
	});

	test('another property stands twice and no line says Private: the note stays as it was', async () => {
		const text = await atTheSameMoment('Menu.md', '---\ntitle: Menu\n---\nfor both\n', '---\ntitle: Menu\nstatus: a\n---\nfor both\n', '---\ntitle: Menu\nstatus: b\n---\nfor both\n');
		expect(text.match(/^status:/gm)?.length).toBe(2);
		expect(factsAt('Menu.md').error).toBe('frontmatter');
		expect(levelOf(basia, 'Menu.md')).toBe('edit');
		expect(opensAt('Menu.md')).toBe(true);
	});
});

/** Types into a note key by key, and says how open it was to Basia after each key. */
async function typed(path: string, at: number, keys: string): Promise<(string | undefined)[]> {
	const note = (await arthur.engine.openNote(path))!;
	const id = fileId(path);
	const levels: (string | undefined)[] = [levelOf(basia, path)];
	for (const [i, key] of [...keys].entries()) {
		note.text.insert(at + i, key);
		const now = note.text.toString();
		await until(() => core.segments.text(id) === now);
		levels.push(levelOf(basia, path));
	}
	note.close();
	return levels;
}
const changes = (levels: unknown[]) => levels.filter((level, i) => i > 0 && level !== levels[i - 1]).length;
/** The quiet time after which what its owner opens is open to others. */
async function quiet(): Promise<void> {
	world.server.advance(LIMITS.loosenQuietMs + 1000);
	await world.settle();
}

describe('typing in the block', () => {
	const START = '---\nstatus: open\n';

	test('a line that says Private closes the note once', async () => {
		arthur.fs.put('Typed.md', `${START}---\nfor both\n`);
		await world.settle();
		const levels = await typed('Typed.md', START.length, 'private: true\ntags: [a, b]\n"and": \'c\'\n');
		expect([levels[0], levels.at(-1), changes(levels)]).toEqual(['edit', 'hidden', 1]);
		await quiet();
		expect(levelOf(basia, 'Typed.md')).toBe('hidden');
	});

	test('a Private note stays Private while another property is typed', async () => {
		arthur.fs.put('Kept.md', `${START}private: true\n---\nmine\n`);
		await world.settle();
		const levels = await typed('Kept.md', START.length, 'tags: [a, {b: "c"}]\n');
		expect([levels[0], changes(levels)]).toEqual(['hidden', 0]);
	});

	test('a note that is Private only while its block can\'t be read closes once, and opens once after the wait', async () => {
		arthur.fs.put('Nested.md', `${START}---\nfor both\n`);
		await world.settle();
		const levels = await typed('Nested.md', START.length, 'about: {private: true, by: [x, y], of: "z"}\n');
		expect([levels[0], levels.at(-1), changes(levels)]).toEqual(['edit', 'hidden', 1]);
		expect(factsAt('Nested.md').error).toBeUndefined();
		await quiet();
		expect(levelOf(basia, 'Nested.md')).toBe('edit');
	});
});

describe('its owner is told', () => {
	test('the view and the list say which note it is and why; nobody else hears of it', async () => {
		let told = 0;
		let toldHer = 0;
		const stop = [arthur.engine.on('waits-to-be-shared', () => void told++), basia.engine.on('waits-to-be-shared', () => void toldHer++)];
		const block = '---\nstatus: a\nstatus: b\nprivate: true\n---\n';
		for (const path of ['Told.md', 'Said.md', 'Plain.md']) arthur.fs.put(path, 'for both\n');
		await world.settle();
		arthur.fs.put('Said.md', '---\nprivate: true\n---\nmine\n');
		await world.settle();
		expect(told).toBe(0);
		arthur.fs.put('Told.md', `${block}mine\n`);
		await world.settle();
		await until(() => told > 0);

		const { entries } = await arthur.engine.api.sharingTree();
		const mine = (path: string) => entries.find((file) => file.path === path)?.mine;
		expect(mine('Told.md')).toMatchObject({ property: true, unreadable: true });
		expect(mine('Told.md')!.access.map((a) => a.level)).toEqual(['hidden']);
		expect(mine('Said.md')).toMatchObject({ property: true });
		expect(mine('Said.md')).not.toHaveProperty('unreadable');
		expect(mine('Plain.md')).toMatchObject({ property: false });
		// (Its properties can't be read either, and say nothing of Private.)
		expect(mine('Menu.md')).toMatchObject({ property: false });
		expect(mine('Menu.md')).not.toHaveProperty('unreadable');
		expect((await arthur.engine.api.held()).unread.map((note) => note.path)).toContain('Told.md');
		for (const path of ['Said.md', 'Menu.md']) expect((await arthur.engine.api.held()).unread.map((note) => note.path)).not.toContain(path);
		expect((await basia.engine.api.held()).unread).toEqual([]);
		expect(toldHer).toBe(0);

		// Put right, it is an ordinary Private note.
		arthur.fs.put('Told.md', '---\nstatus: a\nprivate: true\n---\nmine\n');
		await world.settle();
		expect((await arthur.engine.api.held()).unread.map((note) => note.path)).not.toContain('Told.md');
		expect(levelOf(basia, 'Told.md')).toBe('hidden');
		for (const end of stop) end();
	});
});

describe('a picture', () => {
	const BLOCK = '---\nstatus: a\nstatus: b\nprivate: true\n---\n';

	test('that only such a note embeds is as closed as the note, one that a shared note embeds as well is shared', async () => {
		arthur.fs.put('Album.md', `${BLOCK}![[pics/fig.png]] ![[pics/pear.png]]\n`);
		arthur.fs.put('Page.md', 'for both ![[pics/pear.png]]\n');
		await world.settle();
		arthur.fs.put('pics/fig.png', 'PNG fig-bytes');
		arthur.fs.put('pics/pear.png', 'PNG pear-bytes');
		await world.settle();
		await quiet();
		expect(levelOf(basia, 'pics/fig.png') ?? 'hidden').toBe('hidden');
		expect(basia.fs.files.has('pics/fig.png')).toBe(false);
		expect(basia.fs.files.has('pics/pear.png')).toBe(true);
	});
});

describe('read in another way', () => {
	/** Sends a note as a whole file, as one too long for live edits goes up: its facts are read as it comes in. */
	async function putWhole(path: string, text: string, over?: { fileId: string; version: number }): Promise<{ fileId: string; version: number }> {
		const { bytes, hash, size } = await hashChunk(new TextEncoder().encode(text));
		await arthur.engine.api.putChunk(hash, bytes);
		const [result] = await commitAs(world, arthur, { op: 'put', path, fileId: over?.fileId, base: over?.version ?? null, hash: await contentHash([{ hash, size }]), size, mtime: 1, chunks: [{ hash, size }] });
		expect(result).toMatchObject({ ok: true });
		return result as unknown as { fileId: string; version: number };
	}

	test('a note kept as a whole file goes by the same lines', async () => {
		const [note, other] = [await putWhole('Whole.md', 'for both\n'), await putWhole('Whole too.md', 'for both\n')];
		await quiet();
		expect(['Whole.md', 'Whole too.md'].map((path) => levelOf(basia, path))).toEqual(['edit', 'edit']);
		await putWhole('Whole.md', '\uFEFF---\r\nstatus: a\r\nstatus: b\r\nPrivate: "Yes"\r\n---\r\nmine\r\n', note);
		await putWhole('Whole too.md', '---\nstatus: a\nstatus: b\nprivate: false\n---\nfor both\n', other);
		expect(['Whole.md', 'Whole too.md'].map((path) => [factsAt(path).error, levelOf(basia, path)])).toEqual([['frontmatter', 'hidden'], ['frontmatter', 'edit']]);
		await quiet();
		expect(['Whole.md', 'Whole too.md'].map((path) => levelOf(basia, path))).toEqual(['hidden', 'edit']);
	});

	test('an access that goes without Private notes goes by them too', async () => {
		for (const path of ['Work/one.md', 'Work/two.md']) arthur.fs.put(path, 'for all\n');
		await quiet();
		const agent = await joinAgent(world, await makeAgent(arthur, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
		await world.settle();
		// It has written in both, so one that says nothing of Private stays with it.
		for (const path of ['Work/one.md', 'Work/two.md']) agent.fs.put(path, `${agent.fs.text(path)}and mine\n`);
		await world.settle();
		expect(['Work/one.md', 'Work/two.md'].map((path) => arthur.fs.text(path))).toEqual(['for all\nand mine\n', 'for all\nand mine\n']);
		arthur.fs.put('Work/one.md', '---\nstatus: a\nstatus: b\nprivate: true\n---\nthe word is zzquince\n');
		arthur.fs.put('Work/two.md', '---\nstatus: a\nstatus: b\n---\nfor all\n');
		await quiet();
		expect(['Work/one.md', 'Work/two.md'].map((path) => agent.fs.files.has(path))).toEqual([false, true]);
		expect(sentText(world, agent)).not.toContain('zzquince');
	});

	test('somebody invited later, and pictures', async () => {
		arthur.fs.put('Later.md', '---\nprivate: true\n---\n![[pics/later.png]]\n');
		arthur.fs.put('pics/later.png', 'PNG later-bytes');
		await world.settle();
		arthur.fs.put('Later.md', '---\nprivate: true\nstatus: a\nstatus: b\n---\nthe word is zzdamson ![[pics/later.png]]\n');
		await quiet();
		expect(factsAt('Later.md').error).toBe('frontmatter');
		const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await quiet();
		expect(carl.fs.files.has('Page.md')).toBe(true);
		for (const d of [basia, carl]) {
			expect(['Later.md', 'pics/later.png'].map((path) => d.fs.files.has(path))).toEqual([false, false]);
			expect(sentText(world, d)).not.toContain('zzdamson');
		}
	});
});

test('where nobody else is in the vault: an access that goes without Private notes and wrote in one goes by its lines', async () => {
	const alone = new World();
	try {
		const laptop = await alone.setup('Arthur');
		await online(laptop);
		for (const path of ['Work/one.md', 'Work/two.md']) laptop.fs.put(path, 'for its access\n');
		await alone.settle();
		alone.server.advance(LIMITS.loosenQuietMs + 1000);
		const agent = await joinAgent(alone, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
		await alone.settle();
		for (const path of ['Work/one.md', 'Work/two.md']) agent.fs.put(path, `${agent.fs.text(path)}and mine\n`);
		await alone.settle();
		laptop.fs.put('Work/one.md', '---\nstatus: a\nstatus: b\nprivate: true\n---\nthe word is zzquince\n');
		laptop.fs.put('Work/two.md', '---\nstatus: a\nstatus: b\n---\nfor its access\n');
		await alone.settle();
		alone.server.advance(LIMITS.loosenQuietMs + 1000);
		await alone.settle();
		expect(['Work/one.md', 'Work/two.md'].map((path) => agent.fs.files.has(path))).toEqual([false, true]);
		expect(sentText(alone, agent)).not.toContain('zzquince');
	} finally {
		await alone.stop();
	}
});

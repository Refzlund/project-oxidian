import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { contentHash, hashChunk } from '@oxidian/content';
import { LIMITS } from '@oxidian/protocol';
import { getFile } from '../src/core/rows';
import type { Sql } from '../src/core/sql';
import type { VaultCore } from '../src/core/vault';
import { commitAs, joinAgent, makeAgent } from './agent-harness';
import { offline, online, sentText, until, World, type TestDevice } from './harness';

/**
 * Notes whose `---` block YAML can't read (a property that stands twice, a bracket that never closes): with a line in it that says
 * Private, the note is Private until its block can be read again; without, it stays as it was. Its owner is told when others don't get it
 * by that. Two people, each at their own device.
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
	test('Private stands twice after two devices joined, once as true: the note is Private', async () => {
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

	test('another property stands twice after two devices joined, beside Private: the note is Private', async () => {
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
async function typed(path: string, at: number, keys: string, by = arthur): Promise<(string | undefined)[]> {
	const note = (await by.engine.openNote(path))!;
	const id = fileId(path);
	const levels: (string | undefined)[] = [levelOf(basia, path)];
	for (const [i, key] of [...keys].entries()) {
		note.text.insert(at + i, key);
		const now = note.text.toString();
		await until(() => core.segments.text(id) === now);
		levels.push(levelOf(basia, path));
	}
	await world.settle(1, false);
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
		const levels = await typed('Nested.md', START.length, 'about: {\n  private: true, by: [x, y], of: "z"}\n');
		expect([levels[0], levels.at(-1), changes(levels)]).toEqual(['edit', 'hidden', 1]);
		expect(factsAt('Nested.md').error).toBeUndefined();
		await quiet();
		expect(levelOf(basia, 'Nested.md')).toBe('edit');
	});

	test('what is typed inside another property says nothing, whoever types it, and they keep the note', async () => {
		for (const [path, by] of [['Inside his.md', arthur], ['Inside hers.md', basia]] as const) {
			arthur.fs.put(path, `${START}---\nfor both\n`);
			await world.settle();
			await quiet();
			const levels = await typed(path, START.length, 'about: {private: true, by: [x], of: "private: 1"}\ntitle: "Private: yes"\n', by);
			expect([path, levels[0], changes(levels)]).toEqual([path, 'edit', 0]);
			await world.settle();
			expect(factsAt(path).properties).toMatchObject({ about: { private: true }, title: 'Private: yes' });
			for (const d of [arthur, basia]) expect(d.fs.text(path)).toContain('title: "Private: yes"\n');
		}
	});

	test('a Private note stays so at every key, also as its line is moved, and opens only once it says so no more', async () => {
		arthur.fs.put('Moved.md', `${START}private: true\n---\nmine\n`);
		await world.settle();
		const levels = [
			...(await typed('Moved.md', 4, 'about: {of: "\n')),
			...(await typed('Moved.md', 4 + 'about: {of: "\n'.length, '"}\n*x : [\n'))
		];
		await quiet();
		expect([...new Set([...levels, levelOf(basia, 'Moved.md')])]).toEqual(['hidden']);
	});
});

describe('its owner is told', () => {
	test('the view and the list say which note it is and why, to its owner alone', async () => {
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
		expect(mine('Told.md')).toMatchObject({ property: true, unreadable: 'says-private' });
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

	test('a block that isn\'t at the top any more once two devices joined says Private still, and where it belongs is said', async () => {
		const his = '---\nprivate: true\n---\nfor both\nmine\n';
		for (const [path, hers] of [['Joined.md', '---\ntags: b\n---\nfor both\n'], ['Below.md', 'A line\nfor both\n']]) {
			await atTheSameMoment(path, 'for both\n', his, hers);
			// (Which of the two comes first is left to chance: hers, here.)
			arthur.fs.put(path, hers.replace('for both\n', '') + his);
			await world.settle();
			expect([path, levelOf(basia, path), opensAt(path)]).toEqual([path, 'hidden', false]);
			expect(await saidOf(path)).toEqual(['off-top', 'off-top']);
		}
		// Put at the top it's an ordinary Private note, and without that line an ordinary one.
		arthur.fs.put('Below.md', '---\nprivate: true\n---\nA line\nfor both\n');
		arthur.fs.put('Joined.md', '---\ntags: b\n---\nfor both\n');
		await world.settle();
		await quiet();
		expect([levelOf(basia, 'Below.md'), levelOf(basia, 'Joined.md')]).toEqual(['hidden', 'edit']);
		for (const path of ['Below.md', 'Joined.md']) expect(await saidOf(path)).toEqual([undefined, undefined]);
	});

	test('a line typed above a Private note\'s properties leaves it Private', async () => {
		arthur.fs.put('Typed above.md', '---\nprivate: true\n---\nmine\n');
		await world.settle();
		expect(new Set(await typed('Typed above.md', 0, 'Zed\n'))).toEqual(new Set(['hidden']));
		await quiet();
		expect(levelOf(basia, 'Typed above.md')).toBe('hidden');
		expect(await saidOf('Typed above.md')).toEqual(['off-top', 'off-top']);
	});

	test('a link that is too long to read is said to be that, but not of a note that is Private anyway', async () => {
		const long = `[[${'z'.repeat(5000)}]]\n`;
		arthur.fs.put('Long.md', long);
		arthur.fs.put('Long and Private.md', `---\nprivate: true\n---\n${long}`);
		await world.settle();
		await quiet();
		expect([levelOf(basia, 'Long.md'), levelOf(basia, 'Long and Private.md')]).toEqual(['hidden', 'hidden']);
		expect(await saidOf('Long.md')).toEqual(['long-link', 'long-link']);
		expect(await saidOf('Long and Private.md')).toEqual([undefined, undefined]);
	});

	/** What the list and the view say of a note, for its owner. */
	const saidOf = async (path: string, d = arthur) => {
		const { entries } = await d.engine.api.sharingTree();
		return [(await d.engine.api.held()).unread.find((note) => note.path === path)?.why, entries.find((file) => file.path === path)?.mine?.unreadable];
	};
	/** Counts how often a device hears that there is something in its list. */
	const hears = (d: TestDevice) => {
		const heard = { times: 0, end: d.engine.on('waits-to-be-shared', () => void heard.times++) };
		return heard;
	};

	test('a note that stays closed once its Private line is gone, as its properties still can\'t be read, says so until they can', async () => {
		arthur.fs.put('Half.md', 'for both\n');
		await world.settle();
		await quiet();
		expect(await saidOf('Half.md')).toEqual([undefined, undefined]);
		arthur.fs.put('Half.md', '---\nstatus: a\nstatus: b\nprivate: true\n---\nfor both\n');
		await world.settle();
		expect(await saidOf('Half.md')).toEqual(['says-private', 'says-private']);
		// Below a mark it isn't listed, and the view still knows that its property can't be taken out.
		await arthur.engine.api.setPathSetting('file', fileId('Half.md'), 'hidden');
		expect(await saidOf('Half.md')).toEqual([undefined, 'says-private']);
		await arthur.engine.api.setPathSetting('file', fileId('Half.md'), null);
		await world.settle();
		const heard = hears(arthur);
		arthur.fs.put('Half.md', '---\nstatus: a\nstatus: b\n---\nfor both\n');
		await quiet();
		expect(levelOf(basia, 'Half.md')).toBe('hidden');
		expect(await saidOf('Half.md')).toEqual(['as-it-was', 'as-it-was']);
		await until(() => heard.times === 1);
		// Edited on, it's no news.
		arthur.fs.put('Half.md', '---\nstatus: a\nstatus: b\n---\nfor both #more\n');
		await quiet();
		// Neither a mark nor what waits to be shared is told of as this.
		await arthur.engine.api.setPathSetting('file', fileId('Half.md'), 'hidden');
		expect(await saidOf('Half.md')).toEqual([undefined, undefined]);
		expect(heard.times).toBe(1);
		await arthur.engine.api.setPathSetting('file', fileId('Half.md'), null);
		await quiet();
		expect(levelOf(basia, 'Half.md')).toBe('hidden');
		expect(await saidOf('Half.md')).toEqual(['as-it-was', 'as-it-was']);
		heard.end();
		arthur.fs.put('Half.md', '---\nstatus: b\n---\nfor both\n');
		await world.settle();
		await quiet();
		expect(levelOf(basia, 'Half.md')).toBe('edit');
		expect(await saidOf('Half.md')).toEqual([undefined, undefined]);
	});

	test('a new note made so is told of too, and one of hers to her', async () => {
		const [his, hers] = [hears(arthur), hears(basia)];
		arthur.fs.put('Made so.md', '---\nstatus: a\nstatus: b\nprivate: true\n---\nmine\n');
		await world.settle();
		await until(() => his.times === 1);
		expect(await saidOf('Made so.md')).toEqual(['says-private', 'says-private']);
		basia.fs.put('Made by her.md', '---\nstatus: a\nstatus: b\n---\nfor both\n');
		await world.settle();
		await until(() => hers.times === 1);
		await quiet();
		expect(arthur.fs.files.has('Made by her.md')).toBe(false);
		expect(await saidOf('Made by her.md', basia)).toEqual(['as-it-was', 'as-it-was']);
		expect((await arthur.engine.api.held()).unread.map((note) => note.path)).not.toContain('Made by her.md');
		expect(his.times).toBe(1);
		for (const { end } of [his, hers]) end();
	});

	test('a note that is closed by something else as well is told of as that', async () => {
		const broken = '---\nstatus: a\nstatus: b\n---\nmine\n';
		await arthur.engine.api.setRules([{ id: '', filter: 'file.inFolder("Ruled")', who: 'everyone', level: 'hidden' }]);
		for (const path of ['Ruled/One.md', 'Waits.md']) arthur.fs.put(path, broken);
		await world.settle();
		expect(await saidOf('Ruled/One.md')).toEqual([undefined, undefined]);
		expect(await saidOf('Waits.md')).toEqual(['as-it-was', 'as-it-was']);
		core.sharing.waitForShare(getFile(db() as unknown as Sql, fileId('Waits.md'))!);
		expect(await saidOf('Waits.md')).toEqual([undefined, undefined]);
		expect((await arthur.engine.api.held()).files.map((file) => file.path)).toContain('Waits.md');
		// Shared as it is, it's only its properties that keep it closed.
		await arthur.engine.api.release(fileId('Waits.md'));
		expect(await saidOf('Waits.md')).toEqual(['as-it-was', 'as-it-was']);
		await arthur.engine.api.setRules([]);
	});

	test('whoever connects hears of it when there is one, and only then, also where nothing is known of it yet', async () => {
		const notes = async (d: TestDevice) => (await d.engine.api.held()).unread.length;
		expect([await notes(arthur) > 0, await notes(basia) > 0]).toEqual([true, true]);
		for (const { path } of (await basia.engine.api.held()).unread) basia.fs.put(path, 'for both\n');
		await world.settle();
		for (const isKnown of [true, false]) {
			if (!isKnown) db().run("DELETE FROM meta WHERE key LIKE 'unread-notes:%'");
			for (const d of [arthur, basia]) await offline(d);
			const [his, hers] = [hears(arthur), hears(basia)];
			// (She has none, which the first who asks finds.)
			if (isKnown) await notes(basia);
			for (const d of [basia, arthur]) await online(d);
			await until(() => his.times > 0);
			await world.settle();
			expect([isKnown, hers.times]).toEqual([isKnown, 0]);
			for (const { end } of [his, hers]) end();
		}
		basia.fs.put('Made by her.md', '---\nstatus: a\nstatus: b\nprivate: yes\n---\nhers\n');
		await world.settle();
	});

	test('whoever has none is asked for once: their files aren\'t read again for the list until there may be one', async () => {
		const own = (await basia.engine.api.held()).unread.map((note) => note.path);
		for (const path of own) basia.fs.put(path, 'for both\n');
		await world.settle();
		const reads: string[] = [];
		const sql = db() as unknown as { all: (q: string, ...a: unknown[]) => unknown[] };
		const all = sql.all;
		sql.all = (q, ...a) => (q.includes('facts LIKE') && reads.push(q), all.call(sql, q, ...a));
		try {
			for (let i = 0; i < 3; i++) expect((await basia.engine.api.held()).unread).toEqual([]);
			expect(reads.length).toBe(1);
			basia.fs.put('Made by her.md', '---\nstatus: a\nstatus: b\nprivate: 1\n---\nhers\n');
			await world.settle();
			expect((await basia.engine.api.held()).unread).toMatchObject([{ path: 'Made by her.md', why: 'says-private' }]);
		} finally {
			sql.all = all;
		}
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
		let told = 0;
		const stop = arthur.engine.on('waits-to-be-shared', () => void told++);
		expect((await arthur.engine.api.held()).unread.map((note) => note.path)).not.toContain('Menu.md');
		const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await quiet();
		expect(carl.fs.files.has('Page.md')).toBe(true);
		for (const d of [basia, carl]) {
			expect(['Later.md', 'pics/later.png'].map((path) => d.fs.files.has(path))).toEqual([false, false]);
			expect(sentText(world, d)).not.toContain('zzdamson');
		}
		// Basia has this one, and he doesn't: its properties can't be read.
		expect([basia, carl].map((d) => levelOf(d, 'Menu.md'))).toEqual(['edit', 'hidden']);
		expect((await arthur.engine.api.held()).unread).toContainEqual({ fileId: fileId('Menu.md'), path: 'Menu.md', why: 'as-it-was' });
		expect(told).toBeGreaterThan(0);
		stop();

		// Somebody is removed, and their files go to an admin, who is told of theirs.
		carl.fs.put('From Carl.md', '---\nstatus: a\nstatus: b\n---\nfor all\n');
		await world.settle();
		expect((await arthur.engine.api.held()).unread.map((note) => note.path)).not.toContain('From Carl.md');
		told = 0;
		const again = arthur.engine.on('waits-to-be-shared', () => void told++);
		await arthur.engine.api.removePerson(carl.info.personId);
		await until(() => told > 0);
		expect((await arthur.engine.api.held()).unread).toContainEqual({ fileId: fileId('From Carl.md'), path: 'From Carl.md', why: 'as-it-was' });
		again();
	});
});

test('alone in the vault, with an access; and then somebody is invited', async () => {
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

		// Nobody is kept from them yet: the view says it, as of whoever is invited next, and nothing is listed.
		const { entries } = await laptop.engine.api.sharingTree();
		expect(['Work/one.md', 'Work/two.md'].map((path) => entries.find((file) => file.path === path)?.mine?.unreadable)).toEqual(['says-private', 'as-it-was']);
		expect((await laptop.engine.api.held()).unread).toEqual([]);
		let told = 0;
		const stop = laptop.engine.on('waits-to-be-shared', () => void told++);
		const dora = await alone.join(await laptop.engine.api.invite('person'), 'Dora', "Dora's laptop", 'Dora');
		await until(() => told > 0);
		await online(dora);
		await alone.settle();
		expect((await laptop.engine.api.held()).unread.map(({ path, why }) => [path, why])).toEqual([['Work/one.md', 'says-private'], ['Work/two.md', 'as-it-was']]);
		expect(['Work/one.md', 'Work/two.md'].map((path) => dora.fs.files.has(path))).toEqual([false, false]);
		stop();
	} finally {
		await alone.stop();
	}
});

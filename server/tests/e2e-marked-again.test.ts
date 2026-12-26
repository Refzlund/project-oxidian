import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { online, sentText, World, type TestDevice } from './harness';

/**
 * A file that its person marked Private by itself is away for longer than sync waits: a program took it away and is slow to put the new one there, or she
 * deleted it and has it back. To the server it's a new file then. It's as Private as the one it was, with nothing left for her to do, and nobody hears of it.
 */

setDefaultTimeout(30_000);

let world: World;
let anna: TestDevice;
let ben: TestDevice;
afterEach(() => world?.stop());

const TEXT = 'plum for the birthday, and nobody knows of it yet: a walk by the sea and a cake\n';
const FILES: Record<string, string> = { 'Plans/gift.md': TEXT, 'Plans/gift.csv': `day;what\n1;${TEXT}2;sea\n`, 'Plans/gift.png': `PNG ${TEXT}` };

/** Both have the open files; each of these is marked by itself, and Ben has none of them. */
async function begin(paths: readonly string[], alone = false): Promise<void> {
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	if (!alone) {
		ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
		await online(ben);
	}
	anna.fs.put('Plans/a.md', 'for everybody to read\n');
	for (const path of paths) anna.fs.put(path, 'nothing yet\n');
	await world.settle();
	for (const path of paths) await anna.engine.api.setPathSetting('file', (await ids()).get(path)!, 'hidden');
	await world.settle();
	for (const path of paths) anna.fs.put(path, FILES[path] ?? TEXT);
	await world.settle();
}
const ids = async () => new Map((await anna.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => [f.path, f.fileId]));
/** Which files there now are marked by themselves. */
const marked = async () => {
	const targets = (await anna.engine.api.pathSettings()).filter((s) => s.kind === 'file').map((s) => s.target);
	return [...(await ids())].filter(([, id]) => targets.includes(id)).map(([path]) => path).sort();
};
const held = async () => Object.fromEntries((await anna.engine.api.heldFiles()).map((f) => [f.path, f.reason]));
const bens = () => [...ben.fs.files.keys()].filter((path) => !path.startsWith('.')).sort();
/** They are gone for everybody, not only on their way. */
async function away(paths: readonly string[]): Promise<void> {
	for (const path of paths) anna.fs.files.delete(path);
	await world.settle();
	for (const path of paths) expect((await ids()).has(path)).toBe(false);
}
const isNobodys = () => {
	expect(bens()).toEqual(['Plans/a.md']);
	expect(sentText(world, ben)).not.toContain('plum');
	expect(sentText(world, ben)).not.toContain(TEXT.slice(-20));
};

const ALL = Object.keys(FILES);
describe('it comes again at its name', () => {
	for (const [what, text] of [
		['as it was', (text: string) => text],
		['with a few words more', (text: string) => `${text}3;and a song\n`]
	] as const)
		test(what, async () => {
			await begin(ALL);
			const before = await ids();
			await away(ALL);
			for (const path of ALL) anna.fs.put(path, text(FILES[path]));
			await world.settle();
			expect(await marked()).toEqual([...ALL].sort());
			expect(await held()).toEqual({});
			expect(before.get(ALL[0])).not.toBe((await ids()).get(ALL[0]));
			isNobodys();
			// It's a mark like any other: what is written in it stays with her, and she takes it off.
			for (const path of ALL) anna.fs.put(path, `${text(FILES[path])}4;later\n`);
			await world.settle();
			isNobodys();
			for (const path of ALL) await anna.engine.api.setPathSetting('file', (await ids()).get(path)!, null);
			await world.settle();
			expect(bens()).toEqual(['Plans/a.md', ...ALL].sort());
		});

	test('again and again', async () => {
		await begin(['Plans/gift.md']);
		for (let n = 0; n < 3; n++) {
			await away(['Plans/gift.md']);
			anna.fs.put('Plans/gift.md', `${TEXT}for the ${n}th time\n`);
			await world.settle();
			expect([n, await marked()]).toEqual([n, ['Plans/gift.md']]);
		}
		isNobodys();
	});

	test('in a vault that nobody else is in yet: who is invited next gets none of it', async () => {
		await begin(['Plans/gift.md'], true);
		await away(['Plans/gift.md']);
		anna.fs.put('Plans/gift.md', TEXT);
		await world.settle();
		expect(await marked()).toEqual(['Plans/gift.md']);
		ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
		await online(ben);
		await world.settle();
		isNobodys();
	});

	test('while the server is out of reach just then: marked at the next look, and only if she hasn’t shared it by then', async () => {
		const paths = ['Plans/gift.md', 'Plans/other.md'];
		await begin(paths);
		await away(paths);
		const { api } = anna.engine;
		const { pathSettings } = api;
		api.pathSettings = () => Promise.reject(new SyncError('network'));
		for (const path of paths) anna.fs.put(path, TEXT);
		await world.settle();
		api.pathSettings = pathSettings;
		expect(Object.keys(await held()).sort()).toEqual(paths);
		isNobodys();
		await api.release((await ids()).get('Plans/other.md')!);
		await world.settle();
		expect(await marked()).toEqual(['Plans/gift.md']);
		expect(bens()).toEqual(['Plans/a.md', 'Plans/other.md']);
	});
});

describe('she has it back from the deleted files', () => {
	const deletedId = async (path: string) => (await anna.engine.api.deletedFiles()).find((f) => f.path === path)!.fileId;

	test('at its place', async () => {
		await begin(['Plans/gift.md', 'Plans/gift.csv']);
		await away(['Plans/gift.md', 'Plans/gift.csv']);
		await anna.engine.restoreDeletedNote(await deletedId('Plans/gift.md'));
		const table = await deletedId('Plans/gift.csv');
		await anna.engine.restoreVersion(table, (await anna.engine.api.versions(table)).versions[0].version);
		await world.settle();
		expect(await marked()).toEqual(['Plans/gift.csv', 'Plans/gift.md']);
		expect(await held()).toEqual({});
		isNobodys();
	});

	test('an earlier text of it, which says something else: marked all the same, and the one that has its name isn’t', async () => {
		await begin(['Plans/gift.md']);
		const was = (await ids()).get('Plans/gift.md')!;
		world.server.advance(60 * 60_000);
		anna.fs.put('Plans/gift.md', 'by now there is quite another plan in here: a train, two tickets, and rain on Sunday\n');
		await world.settle();
		await away(['Plans/gift.md']);
		anna.fs.put('Plans/gift.md', 'a list for the whole house, with nothing that would be a secret\n');
		await world.settle();
		const { versions } = await anna.engine.api.noteVersions(was);
		const texts = await Promise.all(versions.map(async ({ n }) => (await anna.engine.api.noteVersion(was, n)).text));
		expect(texts[0]).toContain('train');
		const n = versions[texts.findIndex((text) => text.includes('plum'))].n;
		const at = await anna.engine.restoreDeletedNote(was, n);
		await world.settle();
		expect([at === 'Plans/gift.md', anna.fs.text(at)?.includes('plum')]).toEqual([false, true]);
		expect(await marked()).toEqual([at]);
		isNobodys();
	});

	test('beside another one that has its name by now', async () => {
		await begin(['Plans/gift.md']);
		await away(['Plans/gift.md']);
		const was = await deletedId('Plans/gift.md');
		anna.fs.put('Plans/gift.md', 'a list for the whole house, with nothing that would be a secret\n');
		await world.settle();
		const at = await anna.engine.restoreDeletedNote(was);
		await world.settle();
		expect(at).not.toBe('Plans/gift.md');
		expect(await marked()).toEqual([at]);
		isNobodys();
	});
});

describe('it comes again long after it went, as long as it’s kept among the deleted files', () => {
	const HOURS = 60 * 60_000;
	for (const [when, ms] of [['an hour and a half', 1.5 * HOURS], ['three weeks', 21 * 24 * HOURS]] as const)
		for (const isOld of [false, true])
			test(`${when} later, ${isOld ? 'with a plugin that marks nothing: it waits' : 'with a line more: it is marked again'}`, async () => {
				const paths = ['Plans/gift.md', 'Plans/gift.csv'];
				await begin(paths);
				await away(paths);
				world.server.advance(ms);
				if (isOld) (anna.engine as unknown as { api: { waiting: () => void } }).api.waiting = () => {};
				for (const path of paths) anna.fs.put(path, `${FILES[path]}and one line more\n`);
				await world.settle();
				expect(await marked()).toEqual(isOld ? [] : [...paths].sort());
				if (isOld) expect(await held()).toEqual(Object.fromEntries(paths.map((path) => [path, 'was-closed'])));
				isNobodys();
			});

	test('with another text, or as an empty note first: it waits, and so does the next one there', async () => {
		await begin(['Plans/gift.md', 'Plans/walk.md']);
		await away(['Plans/gift.md', 'Plans/walk.md']);
		world.server.advance(3 * HOURS);
		anna.fs.put('Plans/gift.md', 'a list for the whole house: bread, milk, lamps, string\n');
		anna.fs.put('Plans/walk.md', '');
		await world.settle();
		expect(await held()).toEqual({ 'Plans/gift.md': 'was-closed', 'Plans/walk.md': 'was-closed' });
		await away(['Plans/gift.md']);
		world.server.advance(3 * HOURS);
		anna.fs.put('Plans/gift.md', 'and one more list, of what is to be mended\n');
		await world.settle();
		expect(Object.keys(await held())).toEqual(['Plans/gift.md', 'Plans/walk.md']);
		expect(await marked()).toEqual([]);
		isNobodys();
	});

	test('a new note that Obsidian made empty at that name goes to everybody, each time, under the name it is given', async () => {
		await begin(['Plans/gift.md', 'Plans/walk.md']);
		await away(['Plans/gift.md']);
		world.server.advance(3 * HOURS);
		for (const name of ['Plans/shopping.md', 'Plans/garden.md']) {
			anna.fs.put('Plans/gift.md', '');
			anna.engine.fileCreated('Plans/gift.md', 0);
			await world.settle();
			await anna.fs.rename('Plans/gift.md', name);
			anna.engine.fileRenamed('Plans/gift.md', name);
			anna.fs.put(name, `what is to be done for ${name}\n`);
			anna.engine.fileChanged(name);
			await world.settle();
			world.server.advance(3 * HOURS);
			await world.settle();
			expect([bens().includes(name), await held()]).toEqual([true, {}]);
		}
	});

	test('one that everybody had was there since, or its mark was taken off: it goes to everybody', async () => {
		await begin(['Plans/gift.md', 'Plans/walk.md']);
		const walk = (await ids()).get('Plans/walk.md')!;
		await anna.engine.api.setPathSetting('file', walk, null);
		await world.settle();
		await away(['Plans/gift.md', 'Plans/walk.md']);
		world.server.advance(3 * HOURS);
		anna.fs.put('Plans/gift.md', 'a list for the whole house: bread, milk, lamps, string\n');
		anna.fs.put('Plans/walk.md', 'where we all walk on Sunday\n');
		await world.settle();
		expect(bens()).toEqual(['Plans/a.md', 'Plans/walk.md']);
		await anna.engine.api.release((await ids()).get('Plans/gift.md')!);
		await world.settle();
		await away(['Plans/gift.md']);
		world.server.advance(3 * HOURS);
		anna.fs.put('Plans/gift.md', 'and one more list, of what is to be mended\n');
		await world.settle();
		expect(await held()).toEqual({});
		expect(bens()).toEqual(['Plans/a.md', 'Plans/gift.md', 'Plans/walk.md']);
	});

	test('its folder was marked, not the file, and isn’t any more: it goes to everybody', async () => {
		await begin([]);
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		anna.fs.put('Diary/day.md', TEXT);
		anna.fs.put('Diary/stays.md', 'for later\n');
		await world.settle();
		await away(['Diary/day.md']);
		await anna.engine.api.setPathSetting('folder', 'Diary', null);
		world.server.advance(3 * HOURS);
		anna.fs.put('Diary/day.md', 'a new day, for all of us to read\n');
		await world.settle();
		expect(await held()).toEqual({});
		expect(bens()).toContain('Diary/day.md');
	});
});

test('what one of them held can’t be had: the others are marked all the same, and it is said once', async () => {
	const paths = ['Plans/gift.md', 'Plans/walk.md', 'Plans/cake.md'];
	await begin(paths);
	await away(paths);
	const { api } = anna.engine as unknown as { api: { noteVersions(id: string): Promise<unknown> } };
	const versions = api.noteVersions;
	let asked = 0;
	api.noteVersions = (id) => (asked++ ? versions(id) : Promise.reject(new SyncError('not-found')));
	for (const path of paths) anna.fs.put(path, TEXT);
	await world.settle();
	expect(await marked()).toHaveLength(2);
	expect(Object.keys(await held())).toHaveLength(1);
	const said = () => anna.events.filter(({ type }) => type === 'error').length;
	expect(said()).toBe(1);
	await anna.engine.syncNow();
	await world.settle();
	expect([said(), asked]).toEqual([1, 3]);
	isNobodys();
});

describe('what isn’t marked again', () => {
	test('another text under its name: it waits for her, as ever', async () => {
		await begin(['Plans/gift.md']);
		await away(['Plans/gift.md']);
		anna.fs.put('Plans/gift.md', 'a list for the whole house: bread, milk, lamps, string\n');
		await world.settle();
		expect(await marked()).toEqual([]);
		expect(await held()).toEqual({ 'Plans/gift.md': 'was-closed' });
		isNobodys();
	});

	test('its text under another name: it waits, too', async () => {
		await begin(['Plans/gift.md']);
		await away(['Plans/gift.md']);
		anna.fs.put('Plans/idea.md', TEXT);
		await world.settle();
		expect(await marked()).toEqual([]);
		expect(await held()).toEqual({ 'Plans/idea.md': 'was-closed' });
		isNobodys();
	});

	test('one whose mark she had taken off: everybody has it again', async () => {
		await begin(['Plans/gift.md']);
		await anna.engine.api.setPathSetting('file', (await ids()).get('Plans/gift.md')!, null);
		await world.settle();
		await away(['Plans/gift.md']);
		anna.fs.put('Plans/gift.md', TEXT);
		await world.settle();
		expect(await marked()).toEqual([]);
		expect(bens()).toEqual(['Plans/a.md', 'Plans/gift.md']);
	});

	test('new files where nothing was marked: the server is asked nothing more', async () => {
		await begin([]);
		const asked: string[] = [];
		const { api } = anna.engine as unknown as { api: Record<string, (...of: unknown[]) => Promise<unknown>> };
		for (const name of ['pathSettings', 'deletedFiles', 'heldFiles']) {
			const ask = api[name];
			api[name] = (...of) => (asked.push(name), ask(...of));
		}
		for (let i = 0; i < 20; i++) anna.fs.put(`Plans/${i}.md`, `the ${i}th\n`);
		await world.settle();
		expect(asked).toEqual([]);
		expect(bens()).toHaveLength(21);
	});
});

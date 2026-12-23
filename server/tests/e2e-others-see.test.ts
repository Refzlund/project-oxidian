import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { OthersSee } from '@oxidian/protocol';
import { SyncEngine, type Ports } from '@oxidian/sync-client';
import { online, World, type TestDevice } from './harness';

/**
 * `SyncEngine.othersSee`, held against what the other two really get. "Nobody" (false) has one ground only: the folder is closed,
 * and nothing on this device waits. Whatever else keeps a file private today is `unknown`.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let carl: TestDevice;

beforeEach(async () => {
	world = new World(undefined, true);
	arthur = await world.setup('Arthur');
	await online(arthur);
	basia = await world.join(await arthur.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	for (const d of [basia, carl]) await online(d);
	await world.settle();
});
afterEach(() => world.stop());

/** As the plugin asks: right after a look at everything. A folder ends in `/`. */
async function see(path: string, device = arthur): Promise<OthersSee> {
	await device.engine.flush({ waitMs: 0 });
	return now(path, device);
}
const now = async (path: string, device = arthur): Promise<OthersSee> => (await device.engine.othersSee([{ path, folder: path.endsWith('/') }])).get(path) ?? 'unknown';
const got = (path: string) => [basia, carl].some((d) => d.fs.files.has(path));
const bytes = (text: string) => new TextEncoder().encode(text);
const hide = (filter: string, who: 'everyone' | string[] = 'everyone') => ({ id: '', filter, who, level: 'hidden' as const });

async function start(settings: Partial<Ports>): Promise<void> {
	await arthur.engine.stop();
	arthur.engine = new SyncEngine({ ...(arthur.engine as unknown as { ports: Ports }).ports, ...settings });
	await online(arthur);
	await world.settle();
}

test('nobody, in a folder that is closed as a whole: and so it is, whatever a file there says', async () => {
	const { api } = arthur.engine;
	await api.setPathSetting('folder', 'Journal', 'hidden');
	await api.setRules([hide('file.inFolder("Closed")')]);
	const closed = ['Journal', 'journal/Deep', 'Closed', 'closed/Deep/er', '.scratch', '.scratch/deep', '.trash'];
	for (const folder of closed) {
		expect([folder, await see(`${folder}/`), await see(`${folder}/a.md`), await see(`${folder}/new/b.md`)]).toEqual([folder, false, false, false]);
	}
	arthur.fs.put('Shown.md', '![[p.png]]');
	for (const folder of closed) {
		arthur.fs.put(`${folder}/a.md`, '---\nPrivate: false\ntags: [open, shared]\n---\ntext #open');
		arthur.fs.put(`${folder}/p.png`, bytes(folder));
	}
	await world.settle();
	for (const folder of closed)
		for (const name of ['a.md', 'p.png']) expect([folder, name, got(`${folder}/${name}`), await see(`${folder}/${name}`)]).toEqual([folder, name, false, false]);
});

test('a rule that keeps out only some of the people, or only some of the files there: never nobody', async () => {
	const { api } = arthur.engine;
	for (const rule of [
		hide('file.inFolder("X")', [basia.info.personId]),
		hide('file.inFolder("X") && !file.hasTag("open")'),
		hide('file.inFolder("X") && !file.inFolder("X/Out")'),
		hide('file.inFolder("X") && file.ext != "pdf"'),
		hide('!file.hasTag("open")'),
		hide('file.folder == "X"'),
		hide('file.inFolder("X") && status != "open"'),
		{ ...hide('file.inFolder("X")'), level: 'read' as const }
	]) {
		await api.setRules([rule]);
		for (const path of ['X/', 'X/a.md']) expect([rule.filter, path, await see(path)]).not.toEqual([rule.filter, path, false]);
	}
	// The part that is left out is somebody else's, and what is beside it isn't.
	await api.setRules([hide('file.inFolder("X") && !file.inFolder("X/Out")')]);
	expect([await see('X/'), await see('X/In/'), await see('X/Out/')]).toEqual(['unknown', false, true]);
});

test('everybody, where nothing is closed: said before the file is there, while it waits, and after', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	for (const path of ['Work/', 'Journals/', 'New.md', 'Work/.scratch/']) expect([path, await see(path)]).toEqual([path, true]);
	arthur.fs.put('Work/just.md', 'text');
	expect([await see('Work/just.md'), got('Work/just.md')]).toEqual([true, false]);
	await world.settle();
	expect([await see('Work/just.md'), got('Work/just.md')]).toEqual([true, true]);
	// Somebody else's file, and a folder somebody else closed for theirs.
	expect(await see('Work/just.md', basia)).toBe(true);
	await basia.engine.api.setPathSetting('folder', 'Work', 'hidden');
	expect([await see('Work/', basia), await see('Work/just.md', basia), await see('Work/')]).toEqual([false, true, true]);
	expect(await see('Journal/', basia)).toBe(true);
});

test('what is private by its own words, or by the notes that show it, is unknown', async () => {
	arthur.fs.put('Work/own.md', '---\nPrivate: true\n---\nmine');
	arthur.fs.put('Pics/p.png', bytes('PICTURE'));
	arthur.fs.put('Diary.md', '---\nPrivate: true\n---\n![[p.png]]');
	await world.settle();
	expect([got('Work/own.md'), got('Pics/p.png')]).toEqual([false, false]);
	expect([await see('Work/own.md'), await see('Pics/p.png')]).toEqual(['unknown', 'unknown']);
	const { fileId } = (await arthur.engine.api.snapshot()).files.find((f) => f.path === 'Work/own.md')!;
	await arthur.engine.api.setPathSetting('file', fileId, 'hidden');
	expect(await see('Work/own.md')).toBe('unknown');
	// A note that shows it is written here, and the server doesn't know.
	arthur.fs.put('Shown.md', '![[p.png]]');
	expect(await now('Pics/p.png')).toBe('unknown');
	await world.settle();
	expect([got('Pics/p.png'), await see('Pics/p.png')]).toEqual([true, true]);
});

test('while anything waits, nobody is said of nothing: deletes for the person, here', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	const paths = Array.from({ length: 30 }, (_, i) => `Diary/${i}.md`);
	for (const p of paths) arthur.fs.put(p, `---\nPrivate: true\n---\n${p}`);
	arthur.fs.put('stays.txt', 'x');
	await world.settle();
	expect(await see('Journal/')).toBe(false);
	for (const p of paths) await arthur.fs.remove(p, false);
	expect([await see('Diary/3.md'), await see('Diary/never.md'), await see('Journal/')]).toEqual(['unknown', true, 'unknown']);
	arthur.fs.put('Diary/3.md', 'PERSONAL');
	await world.settle();
	expect(got('Diary/3.md')).toBe(true);
	arthur.engine.confirmDeletes();
	await world.settle();
	expect(await see('Journal/')).toBe(false);
});

test('a folder that is not kept on this device, or that never leaves it: unknown', async () => {
	arthur.fs.put('Off/plan.md', '---\nPrivate: true\n---\nold');
	arthur.fs.put('Off/table.csv', 'x');
	await world.settle();
	await arthur.engine.setDeviceMode('Off', 'skip');
	await world.settle();
	expect([await see('Off/'), await see('Off/plan.md'), await see('Off/never.md')]).toEqual(['unknown', 'unknown', 'unknown']);
	await arthur.engine.api.setPathSetting('folder', 'Code', 'hidden');
	expect(await see('Code/')).toBe(false);
	arthur.fs.put('Code/.git/config', 'x');
	expect([await see('Code/'), await see('Code/new.ts')]).toEqual(['unknown', 'unknown']);
	await start({ exclusions: ['Code', 'Kept'], deviceFiles: ['Mine only'] });
	for (const path of ['Code/', 'Kept/', 'Kept/a.md', 'Mine only/', 'Mine only/a.md', 'node_modules/x.js']) expect([path, await see(path)]).toEqual([path, 'unknown']);
});

test('the settings folder is everybody’s in part: never nobody', async () => {
	await arthur.engine.api.setRules([hide('file.inFolder("")')]);
	for (const device of [arthur, basia])
		for (const path of ['.obsidian/', '.obsidian/plugins/tasks/', '.obsidian/plugins/tasks/data.json', '.obsidian/snippets/a.css']) expect([path, await see(path, device)]).toEqual([path, 'unknown']);
	expect(await see('any.md')).toBe(false);
});

test('a closed folder that was moved here, and the server does not know yet: its old place is not sure', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	arthur.fs.put('Diary/a.md', 'x');
	await world.settle();
	expect(await see('Diary/')).toBe(false);
	let go!: () => void;
	const busy = new Promise<void>((resolve) => (go = resolve));
	(arthur.engine as unknown as { enqueue(task: () => Promise<void>): void }).enqueue(() => busy);
	await arthur.fs.rename('Diary/a.md', 'Old/a.md');
	arthur.engine.folderRenamed('Diary', 'Old');
	expect(await now('Diary/')).toBe('unknown');
	go();
	await world.settle();
	expect([await see('Diary/'), await see('Old/')]).toEqual([true, false]);
	arthur.fs.put('Diary/new.md', 'text');
	await world.settle();
	expect([got('Diary/new.md'), got('Old/a.md')]).toEqual([true, false]);
});

test('a server from before the question, or none at all: unknown', async () => {
	await arthur.engine.api.setPathSetting('folder', 'Journal', 'hidden');
	expect(await see('Journal/')).toBe(false);
	const { api } = arthur.engine;
	const { othersSee } = api;
	for (const answer of [() => Promise.reject(new Error('404')), async () => new Uint8Array(), async () => ({ files: { Journal: false } }), async () => ({ folders: { Journal: { seen: false } } })]) {
		api.othersSee = answer as never;
		expect(await now('Journal/')).toBe('unknown');
	}
	api.othersSee = othersSee;
	expect(await now('Journal/')).toBe(false);
});

test('nobody means nobody who joins later, too: alone in the vault, or with a rule for each of the others, only a closed folder is', async () => {
	const { api } = arthur.engine;
	await api.setRules([hide('file.inFolder("Named")', [basia.info.personId, carl.info.personId]), hide('file.inFolder("Closed")')]);
	await api.setPathSetting('folder', 'Journal', 'hidden');
	const invitation = await api.invite('person');
	expect([await see('Named/'), await see('Closed/'), await see('Journal/')]).toEqual(['unknown', false, false]);
	for (const d of [basia, carl]) await api.removePerson(d.info.personId);
	const folders: [string, OthersSee][] = [['Named', 'unknown'], ['Work', 'unknown'], ['Closed', false], ['Journal', false], ['.scratch', false]];
	for (const [folder, says] of folders) {
		expect([folder, await see(`${folder}/`), await see(`${folder}/a.md`)]).toEqual([folder, says, says]);
		arthur.fs.put(`${folder}/a.md`, 'text');
	}
	await world.settle();
	const dora = await world.join(invitation, 'Dora', "Dora's laptop", 'Dora');
	await online(dora);
	await world.settle();
	expect(folders.filter(([folder]) => dora.fs.files.has(`${folder}/a.md`)).map(([folder]) => folder)).toEqual(['Named', 'Work']);
});

test('whatever a question asks, the server reads little for it', async () => {
	const { api } = arthur.engine;
	for (let i = 0; i < 40; i++) {
		arthur.fs.put(`Pics/${i}.png`, bytes(`picture ${i}`));
		arthur.fs.put(`Pics/${i}.md`, `---\nPrivate: true\n---\n![[${i}.png]]`);
	}
	await world.settle();
	const { sharing } = world.server.core(world.vault) as unknown as { sharing: { sql: { all(q: string, ...p: unknown[]): unknown[] } } };
	const { all } = sharing.sql;
	const asked: string[] = [];
	sharing.sql.all = (q, ...p) => {
		asked.push(q);
		return all(q, ...p);
	};
	try {
		const pictures = Array.from({ length: 40 }, (_, i) => `Pics/${i}.png`);
		expect(new Set(Object.values((await api.othersSee(pictures, [])).files))).toEqual(new Set<OthersSee>(['unknown']));
		expect(asked.length).toBeGreaterThan(30);
		expect(asked.length).toBeLessThan(200);
		// None that goes through the whole list of files.
		expect(asked.filter((q) => / FROM files\b/.test(q) && !/ WHERE (path_key|file_id) = \?| WHERE log_due /.test(q))).toEqual([]);
	} finally {
		sharing.sql.all = all;
	}
});

test('a question in a vault of very many people: past the rows it may read, unknown', async () => {
	const { people } = world.server.core(world.vault) as unknown as { people: { others(person: string): string[] } };
	const others = people.others.bind(people);
	people.others = (person) => [...others(person), ...Array.from({ length: 97 }, (_, i) => `nobody${i}`)];
	const paths = Array.from({ length: 200 }, (_, i) => `.scratch/${i}.md`);
	const { files } = await arthur.engine.api.othersSee(paths, []);
	expect([files['.scratch/0.md'], files['.scratch/99.md'], files['.scratch/100.md'], files['.scratch/199.md']]).toEqual([false, false, 'unknown', 'unknown']);
});

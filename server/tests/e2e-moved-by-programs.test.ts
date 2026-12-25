import { afterEach, describe, expect, test } from 'bun:test';
import { SyncEngine, type MemoryFs, type Ports } from '@oxidian/sync-client';
import type { Sql } from '../src/core/sql';
import { textHash } from '../src/core/text-hash';
import { offline, online, World, type TestDevice } from './harness';

/**
 * What other programs do with files: they copy one and write another where it was, move one that was written in, put a file with the size and the
 * time of another somewhere, and so on. Each file stays the one it is, and a copy of a file with a setting of its own waits to be shared.
 */
type MemoryFile = NonNullable<ReturnType<MemoryFs['files']['get']>>;
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
/** The phone reaches no server. */
let cut = false;
/** The server fails over what the phone asks of it here. */
let fails: (body: string) => boolean = () => false;
afterEach(() => world.stop());

/** Everybody's devices, with some other files, and with these: `closed` ones are Basia's to see at no time, by the mark that `closedBy` says. */
async function start(files: Record<string, string>, closed: Record<string, { text: string; by: 'file' | 'folder' }> = {}, others = 60): Promise<void> {
	[cut, fails] = [false, () => false];
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, {
		fetch: (async (...request: Parameters<typeof fetch>) => {
			if (cut) throw new TypeError('no connection');
			if (fails(String(request[1]?.body))) return new Response('{"error":"server-error"}', { status: 500 });
			return fetch(...request);
		}) as typeof fetch
	});
	await online(phone);
	const { api } = laptop.engine;
	const folders = [...new Set(Object.keys(closed).map(folderOf))];
	await Promise.all(folders.map((folder) => api.setPathSetting('folder', folder, 'hidden')));
	for (let i = 0; i < others; i++) laptop.fs.put(`Other/${i}.txt`, `${i}\n`);
	for (const [path, { text }] of Object.entries(closed)) laptop.fs.put(path, text);
	await world.settle(2);
	const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
	for (const [path, { by }] of Object.entries(closed)) if (by === 'file') await api.setPathSetting('file', ids.get(path)!, 'hidden');
	const stay = new Set(Object.entries(closed).flatMap(([path, { by }]) => (by === 'folder' ? [folderOf(path)] : [])));
	for (const folder of folders) if (!stay.has(folder)) await api.setPathSetting('folder', folder, null);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(3);
}

const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/'));
const listed = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted);
const text = (path: string, d = phone) => d.fs.text(path)!;
const share = async (path: string) => laptop.engine.api.setPathSetting('file', (await listed()).find((f) => f.path === path)!.fileId, null);
/** What somebody else has, but for the other files. */
const has = (d = basia) => [...d.fs.files.keys()].filter((path) => !path.startsWith('Other/') && !path.startsWith('.')).sort();
/** What waits to be shared. */
const waits = async () => (await laptop.engine.api.heldFiles()).map((f) => f.path).sort();

// ── What happens on the phone, as Obsidian tells of it ──
const made = (path: string) => phone.engine.fileCreated(path, phone.fs.files.get(path)!.bytes.length);
const make = (path: string, words: string) => (phone.fs.put(path, words), made(path));
const edit = (path: string, words: string) => (phone.fs.put(path, words), phone.engine.fileChanged(path));
function remove(path: string): MemoryFile {
	const file = phone.fs.files.get(path)!;
	phone.fs.files.delete(path);
	phone.engine.fileDeleted(path, { size: file.bytes.length, mtime: file.mtime });
	return file;
}
/** In Obsidian. */
async function rename(from: string, to: string): Promise<void> {
	await phone.fs.rename(from, to);
	phone.engine.fileRenamed(from, to);
}
async function renameFolder(from: string, to: string): Promise<void> {
	const files = [...phone.fs.files.keys()].filter((path) => path.startsWith(`${from}/`));
	for (const path of files) await phone.fs.rename(path, to + path.slice(from.length));
	phone.engine.folderRenamed(from, to);
	for (const path of files) phone.engine.fileRenamed(path, to + path.slice(from.length));
}
/** By another program: it's told of as one file gone, and another made. */
function moved(from: string, to: string): void {
	const file = remove(from);
	const isThere = phone.fs.files.has(to);
	phone.fs.files.set(to, file);
	if (isThere) phone.engine.fileChanged(to);
	else made(to);
}

async function back(times = 3): Promise<void> {
	cut = false;
	for (let i = 0; i < times; i++) {
		await phone.engine.syncNow();
		await world.settle();
	}
}
/** Obsidian ends on the phone, or is killed, which leaves what the store and the disk hold just then, and is there again with the connection. */
async function again(how: 'closed' | 'killed'): Promise<void> {
	const [store, files] = [structuredClone([...phone.store.data]), [...phone.fs.files]];
	await offline(phone);
	if (how === 'killed') {
		for (const [held, was] of [[phone.store.data, store], [phone.fs.files, files]] as [Map<string, unknown>, [string, unknown][]][]) {
			held.clear();
			for (const [key, value] of was) held.set(key, value);
		}
	}
	phone.engine = new SyncEngine((phone.engine as unknown as { ports: Ports }).ports);
	cut = false;
	await online(phone);
}

/** Words that are in no other file, as a file of a kind holds them. */
function wordsOf(kind: string, tag: string): string {
	const lines = [`${tag} these are the words of ${tag}`, `the second line that ${tag} has alone`, `and what ${tag} ends with`];
	if (kind === 'canvas') return JSON.stringify({ nodes: lines.map((line, i) => ({ id: `${i}`, type: 'text', text: line, x: i * 10, y: 0, width: 100, height: 60 })), edges: [] });
	return kind === 'csv' ? lines.map((line, i) => `${i},${line},${i * 7}\n`).join('') : `${lines.join('\n')}\n`;
}

const KINDS = ['md', 'csv', 'canvas', 'xlsx'] as const;

describe('a program copies a file with a setting of its own, and writes another one where it was: the copy waits to be shared', () => {
	/** What the program does with `A`, its copy `C` and the new text, in steps with a pause between them. */
	const ORDERS: Record<string, (a: string, c: string, next: string) => (() => unknown)[]> = {
		'copied, taken away, and another one there': (a, c, next) => [() => make(c, text(a)), () => remove(a), () => make(a, next)],
		'copied, and written over then': (a, c, next) => [() => make(c, text(a)), () => edit(a, next)],
		'written over first, and what it held put elsewhere': (a, c, next) => {
			let was = '';
			return [() => ((was = text(a)), edit(a, next)), () => make(c, was)];
		},
		'moved, and another one there': (a, c, next) => [() => moved(a, c), () => make(a, next)],
		'copied, and the new one written beside it, and put in its place': (a, c, next) => [
			() => make(c, text(a)),
			() => make(`${folderOf(a)}/new.tmp`, next),
			async () => {
				remove(a);
				const from = `${folderOf(a)}/new.tmp`;
				await phone.fs.rename(from, a);
				phone.engine.fileRenamed(from, a);
			}
		]
	};
	const cells = KINDS.flatMap((kind) =>
		(['file', 'folder'] as const).flatMap((by) => Object.keys(ORDERS).map((order, i) => ({ kind, by, order, dir: `${kind} ${by} ${i}`, a: `${kind} ${by} ${i}/In/A.${kind}`, c: `${kind} ${by} ${i}/Out/C.${kind}` })))
	);

	for (const [how, pause] of [['connected', 0], ['connected', 60], ['connected', 700], ['offline', 0], ['offline', 700], ['closed', 60], ['killed', 60]] as const)
		test(`${how === 'connected' ? 'with a connection' : how === 'offline' ? 'without one' : `without one, Obsidian ${how} then`}, ${pause} ms between the steps`, async () => {
			const open = { ...Object.fromEntries(KINDS.map((kind) => [`Open/A.${kind}`, wordsOf(kind, `open ${kind}`)])), 'x.md': 'x\n' };
			await start(open, Object.fromEntries(cells.map(({ a, by, dir, kind }) => [a, { text: wordsOf(kind, dir.replaceAll(' ', '')), by }])));
			expect([...basia.fs.files.keys()].some((path) => path.includes('/In/'))).toBe(false);
			const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
			cut = how !== 'connected';
			const steps = cells.map(({ order, a, c, dir, kind }) => ORDERS[order](a, c, wordsOf(kind, `next${dir.replaceAll(' ', '')}`)));
			const openSteps = KINDS.map((kind) => ORDERS['copied, and written over then'](`Open/A.${kind}`, `Open/C.${kind}`, wordsOf(kind, `nextopen${kind}`)));
			for (let i = 0; i < 3; i++) {
				for (const its of [...steps, ...openSteps]) await its[i]?.();
				if (pause) await Bun.sleep(pause);
			}
			make('Open/N.md', 'a note of its own, which has nothing of any of them\n');
			if (how === 'closed' || how === 'killed') await again(how);
			await back();
			await world.settle(2);

			const hers = [...basia.fs.files.keys()].filter((path) => !path.startsWith('Other/') && !path.startsWith('.'));
			// (What is new where one was that went elsewhere as itself is a file like any other.)
			expect(hers.filter((path) => !path.startsWith('Open/') && !text(path, basia).includes('next')).sort()).toEqual(['x.md']);
			expect(hers.filter((path) => path.startsWith('Open/')).sort()).toEqual(['Open/N.md', ...KINDS.flatMap((kind) => [`Open/A.${kind}`, `Open/C.${kind}`])].sort());
			for (const { a, c, dir, kind } of cells) {
				expect(text(c, laptop)).toBe(wordsOf(kind, dir.replaceAll(' ', '')));
				expect(text(a, laptop)).toBe(wordsOf(kind, `next${dir.replaceAll(' ', '')}`));
			}
			const held = new Map((await laptop.engine.api.heldFiles()).map((file) => [file.path, file]));
			const at = new Map((await listed()).map((f) => [f.path, f.fileId]));
			for (const { a, by } of cells) if (by === 'folder' || at.get(a) === ids.get(a)) expect(hers).not.toContain(a);
			for (const { a, c } of cells) if (at.get(c) !== ids.get(a)) expect([c, held.get(c)?.reason]).toEqual([c, 'was-closed']);
			// Shared, it goes to her.
			const [{ c }] = cells;
			await laptop.engine.api.release(held.get(c)!.fileId);
			await world.settle(2);
			expect(text(c, basia)).toBe(text(c));
		}, 60_000);

	for (const kind of ['md', 'csv'])
		for (const [how, pause] of [['with a connection', 0], ['with a connection', 150], ['without one', 0]] as const)
			for (const then of ['written anew', 'deleted'])
				test(`two copies of one ${kind} file, which is ${then} then, ${how}, ${pause} ms apart: both wait, and neither says that the other may be seen`, async () => {
					const [a, was] = [`Own/a.${kind}`, wordsOf(kind, 'plum')];
					await start({}, { [a]: { text: was, by: 'file' } });
					if (how === 'without one') cut = true;
					const copies = [`Out/c1.${kind}`, `Out/c2.${kind}`];
					for (const copy of copies) {
						make(copy, was);
						if (!pause) continue;
						await phone.engine.idle();
						await Bun.sleep(pause);
					}
					if (then === 'deleted') remove(a);
					else edit(a, wordsOf(kind, 'pear'));
					await back();
					expect(has()).toEqual([]);
					expect(await waits()).toEqual(copies);
				}, 60_000);

	test('a copy goes by its place where the file is still what it was, written on; so does a new file that has nothing of one', async () => {
		const closed = Object.fromEntries(['md', 'csv', 'canvas'].map((kind) => [`In/A.${kind}`, { text: wordsOf(kind, `in${kind}`), by: 'file' as const }]));
		await start({ 'x.md': 'x\n' }, closed);
		for (const kind of ['md', 'csv']) {
			make(`Out/C.${kind}`, text(`In/A.${kind}`));
			edit(`In/A.${kind}`, `${text(`In/A.${kind}`)}and one more line\n`);
		}
		await Bun.sleep(60);
		edit('In/A.canvas', wordsOf('canvas', 'nextcanvas'));
		make('Out/N.canvas', wordsOf('canvas', 'nothing'));
		make('Out/A.canvas', wordsOf('canvas', 'thename'));
		await back(2);
		await world.settle(2);
		expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/') || path.startsWith('In/')).sort()).toEqual(['Out/A.canvas', 'Out/C.csv', 'Out/C.md', 'Out/N.canvas']);
		expect(await laptop.engine.api.heldFiles()).toEqual([]);
	});

	test('what is in its place now can’t go up yet: the copy waits all the same', async () => {
		await start({ 'x.md': 'x\n' }, { 'In/A.csv': { text: wordsOf('csv', 'inside'), by: 'file' }, 'In/B.xlsx': { text: wordsOf('xlsx', 'table'), by: 'file' } });
		const ids = (await listed()).filter((f) => f.path.startsWith('In/')).map((f) => f.fileId);
		fails = (body) => /"op":"put"/.test(body) && ids.some((id) => body.includes(`"fileId":"${id}"`));
		for (const [from, to] of [['In/A.csv', 'Out/C.csv'], ['In/B.xlsx', 'Out/D.xlsx']]) {
			const was = text(from);
			edit(from, wordsOf('csv', `next${to}`));
			make(to, was);
		}
		await back(2);
		await world.settle(2);
		expect((await laptop.engine.api.heldFiles()).map((f) => f.path).sort()).toEqual(['Out/C.csv', 'Out/D.xlsx']);
		expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/'))).toEqual([]);
	});

	for (const first of ['copied', 'written over'] as const)
		test(`the note is open in an editor, and ${first} first`, async () => {
			await start({ 'x.md': 'x\n' }, { 'In/A.md': { text: wordsOf('md', 'inside'), by: 'file' } });
			const [was, next] = [text('In/A.md'), wordsOf('md', 'nextone')];
			const live = (await phone.engine.openNote('In/A.md'))!;
			const copy = () => make('Out/C.md', was);
			if (first === 'copied') copy();
			await Bun.sleep(60);
			phone.fs.put('In/A.md', next);
			phone.engine.fileChanged('In/A.md');
			expect(await phone.engine.mayTakeIn(live.fileId, next, was)).toBe(true);
			live.text.delete(0, live.text.length);
			live.text.insert(0, next);
			await Bun.sleep(60);
			if (first !== 'copied') copy();
			await Bun.sleep(60);
			live.release();
			await back(2);
			await world.settle(2);
			expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/') || path.startsWith('In/'))).toEqual([]);
			expect([text('In/A.md', laptop), text('Out/C.md', laptop)]).toEqual([next, was]);
		});

	test('its former text is no secret once the file itself was shared, nor in a file that others have; and it holds that itself once it’s put back', async () => {
		const tagged = (tag: string, words: string) => `---\ntags: [${tag}]\n---\n${wordsOf('md', words)}`;
		await start({ 'Open/same.csv': wordsOf('csv', 'both'), 'Open/T.md': tagged('one', 'tagged') }, { 'In/T.md': { text: tagged('one', 'tagged'), by: 'file' }, 'In/A.csv': { text: wordsOf('csv', 'one'), by: 'file' }, 'In/B.csv': { text: wordsOf('csv', 'both'), by: 'file' }, 'In/D.csv': { text: wordsOf('csv', 'back'), by: 'file' }, 'In/D.md': { text: wordsOf('md', 'back'), by: 'file' } });
		const [first, both] = [text('In/A.csv'), text('In/B.csv')];
		for (const path of ['In/D.csv', 'In/D.md']) {
			const was = text(path);
			edit(path, wordsOf(path.slice(5), 'for a moment'));
			await back(1);
			edit(path, was);
		}
		edit('In/A.csv', wordsOf('csv', 'nextone'));
		edit('In/B.csv', wordsOf('csv', 'nextboth'));
		edit('In/T.md', tagged('other', 'nexttagged'));
		await back(1);
		make('Out/B.csv', both);
		make('Out/T.md', tagged('one', 'tagged'));
		for (const path of ['In/D.csv', 'In/D.md']) make(path.replace('In', 'Out'), text(path));
		await share('In/A.csv');
		await world.settle(2);
		make('Out/A.csv', first);
		await back(1);
		await world.settle(2);
		expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/')).sort()).toEqual(['Out/A.csv', 'Out/B.csv', 'Out/D.csv', 'Out/D.md', 'Out/T.md']);
	});

	test('a file that was shared since says nothing of another one that had the same: a copy of that one waits as any', async () => {
		const kinds = ['md', 'csv', 'xlsx'];
		const same = (kind: string) => wordsOf(kind, `both${kind}`);
		await start({ 'x.md': 'x\n' }, Object.fromEntries(kinds.flatMap((kind) => ['A', 'X'].map((name) => [`In/${name}.${kind}`, { text: same(kind), by: 'file' as const }]))));
		for (const kind of kinds) edit(`In/X.${kind}`, wordsOf(kind, 'harmless'));
		await back(1);
		for (const kind of kinds) await share(`In/X.${kind}`);
		await world.settle(2);
		for (const kind of kinds) make(`Out/K.${kind}`, same(kind));
		// (Longer than a new file waits by itself.)
		await Bun.sleep(1_500);
		for (const kind of kinds) remove(`In/A.${kind}`);
		await back(2);
		await world.settle(2);
		expect(has()).toEqual(['In/X.csv', 'In/X.md', 'In/X.xlsx', 'x.md']);
		expect(await waits()).toEqual(['Out/K.csv', 'Out/K.md', 'Out/K.xlsx']);
	});

	test('shared with one of two people since: each of them by what it is for them', async () => {
		await start({ 'x.md': 'x\n' });
		const carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		const closed = (name: string, ...people: TestDevice[]) => ({ id: name, filter: `file.name == "${name}"`, who: people.map((d) => d.info.personId), level: 'hidden' as const });
		await laptop.engine.api.setRules(['A.csv', 'X.csv', 'Z.csv'].map((name) => closed(name, basia, carl)));
		const [same, alone] = [wordsOf('csv', 'both'), wordsOf('csv', 'alone')];
		for (const [name, words] of [['A', same], ['X', same], ['Z', alone]]) laptop.fs.put(`In/${name}.csv`, words);
		await world.settle(3);
		for (const name of ['X', 'Z']) edit(`In/${name}.csv`, wordsOf('csv', `next${name}`));
		await back(1);
		await laptop.engine.api.setRules([closed('A.csv', basia, carl), closed('X.csv', carl), closed('Z.csv', carl)]);
		await world.settle(3);
		expect([has(), has(carl)]).toEqual([['In/X.csv', 'In/Z.csv', 'x.md'], ['x.md']]);
		make('Out/K.csv', same);
		make('Out/L.csv', alone);
		await Bun.sleep(60);
		remove('In/A.csv');
		await back(2);
		await world.settle(2);
		expect([has(), has(carl)]).toEqual([['In/X.csv', 'In/Z.csv', 'Out/L.csv', 'x.md'], ['x.md']]);
		expect((await laptop.engine.api.heldFiles()).map((f) => [f.path, f.reason]).sort()).toEqual([['Out/K.csv', 'was-closed'], ['Out/L.csv', 'was-closed']]);
	});

	test('what it held counts for an hour, as programs begin each of their files with the same; an empty canvas is nothing', async () => {
		const [begins, empty] = ['PK a workbook with nothing in it, as its program begins each\n', '{\n\t"nodes":[],\n\t"edges":[]\n}'];
		await start({ 'x.md': 'x\n' }, { 'In/one.xlsx': { text: begins, by: 'folder' }, 'In/one.canvas': { text: empty, by: 'folder' } });
		edit('In/one.xlsx', wordsOf('xlsx', 'filled'));
		edit('In/one.canvas', wordsOf('canvas', 'filled'));
		await back(1);
		make('Open/two.canvas', empty);
		await back(1);
		world.server.advance(61 * 60_000);
		await again('closed');
		make('Open/two.xlsx', begins);
		await back(2);
		await world.settle(2);
		expect(await waits()).toEqual([]);
		expect(has()).toEqual(['Open/two.canvas', 'Open/two.xlsx', 'x.md']);
	});

	for (const how of ['with', 'without'] as const)
		test(`a copy of a file that is there still, written in since, says nothing of its folder: what else comes where the copy is goes by its place, ${how} a connection`, async () => {
			await start({ 'x.md': 'x\n' }, { 'In/a.xlsx': { text: wordsOf('xlsx', 'invoice'), by: 'folder' }, 'In/b.xlsx': { text: wordsOf('xlsx', 'another'), by: 'folder' }, 'Loose/c.xlsx': { text: wordsOf('xlsx', 'another'), by: 'file' } });
			cut = how === 'without';
			make('Sent/a.xlsx', text('In/a.xlsx'));
			await Bun.sleep(100);
			edit('In/a.xlsx', `${text('In/a.xlsx')}and one more line\n`);
			await Bun.sleep(100);
			make('Sent/letter.md', wordsOf('md', 'letter'));
			make('Sent/picture.png', 'PNG of something else, long enough to say what it is\n');
			await back(2);
			make('Sent/later.md', wordsOf('md', 'later'));
			// One that held the same as a file in there, and is gone from elsewhere.
			edit('In/b.xlsx', wordsOf('xlsx', 'nextanother'));
			moved('Loose/c.xlsx', 'Others/c.xlsx');
			make('Others/note.md', wordsOf('md', 'note'));
			await back(2);
			await world.settle(2);
			expect(has()).toEqual(['Others/note.md', 'Sent/later.md', 'Sent/letter.md', 'Sent/picture.png', 'x.md']);
			expect(await waits()).toEqual(['Others/c.xlsx', 'Sent/a.xlsx']);
		});

	test('the store takes nothing more: what was written goes up all the same, and a copy of the former text waits', async () => {
		await start({ 'B.md': wordsOf('md', 'open') }, { 'In/A.md': { text: wordsOf('md', 'inside'), by: 'file' } });
		const was = text('In/A.md');
		const { store } = phone;
		const set = store.set.bind(store);
		store.set = async (key, value) => {
			if (!store.data.has(key)) throw new Error('The disk is full');
			return set(key, value);
		};
		edit('B.md', wordsOf('md', 'nextopen'));
		edit('In/A.md', wordsOf('md', 'nextinside'));
		await back(2);
		expect([text('B.md', laptop), text('In/A.md', laptop)]).toEqual([wordsOf('md', 'nextopen'), wordsOf('md', 'nextinside')]);
		store.set = set;
		make('Out/C.md', was);
		await back(2);
		await world.settle(2);
		expect(has()).toEqual(['B.md']);
		expect(await waits()).toEqual(['Out/C.md']);
	});

	test('what a file held is taken from whom it’s theirs to write in, and of one kept whole only what it did hold; the clean-up of the next day forgets it', async () => {
		await start({ 'x.md': 'x\n' });
		const carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		const rule = (name: string, d: TestDevice, level: 'hidden' | 'read') => ({ id: `${name} ${level}`, filter: `file.name == "${name}"`, who: [d.info.personId], level });
		await laptop.engine.api.setRules(['A.md', 'A.csv'].flatMap((name) => [rule(name, carl, 'hidden'), rule(name, basia, 'read')]));
		for (const kind of ['md', 'csv']) laptop.fs.put(`In/A.${kind}`, wordsOf(kind, 'first'));
		await world.settle(3);
		expect([has(), has(carl)]).toEqual([['In/A.csv', 'In/A.md', 'x.md'], ['x.md']]);
		const [csv, md] = ['csv', 'md'].map((kind) => ({ kind, path: `In/A.${kind}` }));
		const ids = new Map((await listed()).map((f) => [f.path, f]));
		const core = world.server.core(world.vault);
		const { sql } = core as unknown as { sql: Sql };
		const rows = () => sql.all<{ path: string }>("SELECT path FROM left_closed WHERE name_key = ''").map(({ path }) => path).sort();
		const say = (d: TestDevice, { path }: typeof csv, hash: string) => d.engine.api.replaced([{ fileId: ids.get(path)!.fileId, hash, size: 90 }]);
		const former = ids.get(csv.path)!.hash!;
		laptop.fs.put(csv.path, `${wordsOf('csv', 'first')}9,one more,9\n`);
		await world.settle(1);
		for (const file of [csv, md]) await say(basia, file, former);
		await say(laptop, csv, textHash('what it never held, long enough to say what it is'));
		expect(rows()).toEqual([]);
		await say(laptop, csv, former);
		await say(laptop, md, textHash(wordsOf('md', 'first')));
		expect(rows()).toEqual([csv.path, md.path]);
		world.server.advance(25 * 60 * 60_000);
		core.collectGarbage();
		expect(rows()).toEqual([]);
	});
});

describe('written into without a connection, and moved by a program then: it is that file still, and waits to be shared under another name', () => {
	/** To where: the name of an open file that went in that second or long before, one that is still there, or a name that nothing had. */
	const WHERE = ['just gone', 'gone', 'there', 'free'] as const;
	const cells = (['md', 'csv', 'xlsx'] as const).flatMap((kind) =>
		WHERE.flatMap((where) => (['moved', 'copied'] as const).map((by, i) => ({ kind, where, by, tag: `${kind}${where.replace(' ', '')}${i}`, a: `${kind} ${where} ${i}/In/A.${kind}`, e: `${kind} ${where} ${i}/Out/E.${kind}` })))
	);

	for (const how of ['open', 'closed', 'killed'] as const)
		test(how === 'open' ? 'Obsidian open' : `Obsidian ${how} before the connection is back`, async () => {
			const files = Object.fromEntries(cells.flatMap(({ kind, where, tag, e }) => (where === 'free' ? [] : [[e, wordsOf(kind, `open${tag}`)]])));
			// (The same with files that everybody has.)
			const open = { 'Open/A.md': wordsOf('md', 'openA'), 'Open/E.md': wordsOf('md', 'openE'), 'Open/F.md': wordsOf('md', 'openF') };
			await start({ ...files, ...open }, Object.fromEntries(cells.map(({ kind, tag, a }) => [a, { text: wordsOf(kind, `in${tag}`), by: 'file' }])));
			cut = true;
			for (const { a, e, where, tag } of cells) {
				edit(a, `${text(a)}written in ${tag} later\n`);
				if (where === 'gone') remove(e);
			}
			edit('Open/A.md', `${text('Open/A.md')}written later\n`);
			await phone.engine.idle();
			await Bun.sleep(2_300);
			for (const { a, e, where, by } of cells) {
				if (where === 'just gone') remove(e);
				if (by === 'moved') moved(a, e);
				else {
					const words = text(a);
					(phone.fs.files.has(e) ? edit : make)(e, words);
					remove(a);
				}
			}
			moved('Open/A.md', 'Open/E.md');
			edit('Open/F.md', wordsOf('md', 'another'));
			await phone.engine.idle();
			await Bun.sleep(300);
			if (how !== 'open') await again(how);
			await back();
			await world.settle(2);

			const hers = Object.fromEntries([...basia.fs.files.keys()].filter((path) => path.includes('/Out/')).map((path) => [path, text(path, basia)]));
			for (const { e, tag } of cells) expect([e, hers[e]?.includes(`in${tag}`) ?? false]).toEqual([e, false]);
			for (const { e, tag, kind } of cells) expect(text(e, laptop)).toBe(`${wordsOf(kind, `in${tag}`)}written in ${tag} later\n`);
			expect(text('Open/E.md', basia)).toBe(`${wordsOf('md', 'openA')}written later\n`);
			expect(text('Open/F.md', basia)).toBe(wordsOf('md', 'another'));
			expect(basia.fs.files.has('Open/A.md')).toBe(false);
		}, 60_000);

	for (const how of ['open', 'killed'] as const)
		test(`made from one template with the open one, which held little else and went, Obsidian ${how}: it waits all the same`, async () => {
			const template = ['Meeting of the team in the large room', 'Who was there and who was not', 'What was said about the last time', 'What is to be done until then', 'Who does it and by when it is done'];
			const as = (kind: string, lines: string[]) => (kind === 'canvas' ? JSON.stringify({ nodes: lines.map((line, i) => ({ id: `${i}`, type: 'text', text: line, x: 0, y: i * 60, width: 200, height: 50 })), edges: [] }) : `${lines.join('\n')}\n`);
			// What the open one held, when it went, and with a date first that changes.
			const ways = [[template.slice(0, 2), 'now', false], [template.slice(0, 1), 'now', false], [template, 'before', true]] as const;
			const cells = ['md', 'csv', 'canvas'].flatMap((kind) =>
				ways.map(([bare, went, isDated], i) => {
					const lines = (date: string, ...more: string[]) => as(kind, [...(isDated ? [date] : []), ...template, `${kind}${i} plum said so`, `${kind}${i} plum and pear`, `${kind}${i} plum or not`, ...more]);
					return { a: `${kind} ${i}/In/A.${kind}`, e: `${kind} ${i}/Out/E.${kind}`, went, open: as(kind, [...bare]), was: lines('2026-12-23'), next: lines('2026-12-25', `${kind}${i} plum later`) };
				})
			);
			await start(Object.fromEntries(cells.map(({ e, open }) => [e, open])), Object.fromEntries(cells.map(({ a, was }) => [a, { text: was, by: 'file' }])));
			cut = true;
			for (const { a, e, next, went } of cells) {
				edit(a, next);
				if (went === 'before') remove(e);
			}
			await phone.engine.idle();
			await Bun.sleep(2_300);
			for (const { a, e, went } of cells) {
				if (went === 'now') remove(e);
				moved(a, e);
			}
			await phone.engine.idle();
			await Bun.sleep(300);
			if (how === 'killed') await again(how);
			await back();
			await world.settle(2);
			for (const path of has()) expect([path, text(path, basia).includes('plum')]).toEqual([path, false]);
			for (const { e, next } of cells) expect(text(e, laptop)).toBe(next);
		}, 60_000);

	test('written anew by a program on its way over an open one: that one was replaced', async () => {
		await start({ 'Out/E.md': wordsOf('md', 'open'), 'Out/F.md': wordsOf('md', 'other') }, { 'In/A.md': { text: wordsOf('md', 'inside'), by: 'file' } });
		edit('Out/E.md', `${text('In/A.md')}changed on the way\n`);
		remove('In/A.md');
		await back(2);
		await world.settle(2);
		expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/') || path.startsWith('In/'))).toEqual(['Out/F.md']);
		// What is only edited, however much, is what it was, also with something of the other kind gone.
		edit('Out/F.md', wordsOf('md', 'another'));
		await back(1);
		await world.settle(1);
		expect(text('Out/F.md', basia)).toBe(wordsOf('md', 'another'));
	});

	for (const kind of ['md', 'csv', 'xlsx'] as const)
		test(`one ${kind} file alone, copied over an open one: as soon as it's gone itself, that one was replaced`, async () => {
			await start({ [`Out/E.${kind}`]: wordsOf(kind, 'open') }, { [`In/A.${kind}`]: { text: wordsOf(kind, 'inside'), by: 'file' } });
			cut = true;
			edit(`In/A.${kind}`, `${text(`In/A.${kind}`)}written later\n`);
			await phone.engine.idle();
			await Bun.sleep(1_000);
			edit(`Out/E.${kind}`, text(`In/A.${kind}`));
			remove(`In/A.${kind}`);
			await phone.engine.idle();
			await back();
			await world.settle(2);
			expect([...basia.fs.files.keys()].filter((path) => path.startsWith('Out/') || path.startsWith('In/'))).toEqual([]);
			expect(text(`Out/E.${kind}`, laptop)).toBe(`${wordsOf(kind, 'inside')}written later\n`);
		});

	for (const how of ['open', 'killed'] as const)
		test(`somebody else moves or edits it meanwhile${how === 'open' ? '' : ', and Obsidian is killed'}: what this device has under another name waits all the same`, async () => {
			const cells = (['md', 'csv'] as const).flatMap((kind) => ['edited', 'moved'].map((there) => ({ there, kind, tag: `${kind}${there}`, at: (name: string) => `${kind} ${there}/${name}.${kind}` })));
			await start(Object.fromEntries(cells.map(({ kind, tag, at }) => [at('B'), wordsOf(kind, `other${tag}`)])), Object.fromEntries(cells.map(({ kind, tag, at }) => [at('A'), { text: wordsOf(kind, `in${tag}`), by: 'file' }])));
			cut = true;
			const go = async (from: string, to: string) => (await phone.fs.rename(from, to), phone.engine.fileRenamed(from, to));
			for (const { there, at } of cells) {
				if (there === 'moved') await go(at('A'), at('E'));
				else {
					edit(at('A'), `${text(at('A'))}written later\n`);
					// (With a time of its own: nothing but its words says what it is.)
					await Bun.sleep(5);
					make(at('D'), text(at('A')));
					remove(at('A'));
				}
			}
			await phone.engine.idle();
			await Bun.sleep(2_300);
			for (const { there, at } of cells) {
				moved(at('B'), at('A'));
				if (there === 'edited') await go(at('D'), at('E'));
			}
			await phone.engine.idle();
			await Bun.sleep(2_300);
			for (const { there, at } of cells) {
				if (there === 'edited') laptop.fs.put(at('A'), `${text(at('A'), laptop)}by the other one\n`);
				else {
					await laptop.fs.rename(at('A'), at('Z'));
					laptop.engine.fileRenamed(at('A'), at('Z'));
				}
			}
			await laptop.engine.syncNow();
			if (how === 'killed') await again('killed');
			await back();
			await world.settle(2);
			for (const { tag, at } of cells) {
				expect(text(at('E'), laptop)).toContain(`in${tag}`);
				expect([...basia.fs.files.keys()].filter((path) => path.startsWith(folderOf(at('A'))) && text(path, basia).includes(`in${tag}`))).toEqual([]);
			}
		}, 60_000);
});

describe('a program puts a file somewhere with the name, the size and the time of another', () => {
	/** The same number of bytes for each. */
	const twin = (tag: string) => `<${tag}> has as many words as the others\n`;
	const known = (d: TestDevice) => (d.engine as unknown as { tree: { get(path: string): { mtime: number }; set(rec: unknown): Promise<void> } }).tree;
	/** Gives files here one time, which sync knows as theirs. */
	async function sameTime(mtime: number, ...paths: string[]): Promise<void> {
		for (const path of paths) {
			phone.fs.files.get(path)!.mtime = mtime;
			await known(phone).set({ ...known(phone).get(path), mtime });
		}
	}

	for (const kind of ['md', 'csv'] as const)
		for (const ended of [false, true])
			test(`a ${kind} file${ended ? ', while Obsidian is closed' : ''}: everybody has what is there`, async () => {
				const [a, b, x] = [`A.${kind}`, `B.${kind}`, `F/x.${kind}`];
				await start({ [a]: twin('A'), [b]: twin('B'), [x]: twin('X'), [`F/stays.${kind}`]: 'stays\n', [`Old/one.${kind}`]: twin('1'), [`Old/stays.${kind}`]: 'stays too\n' });
				await sameTime(1_700_000_000_123, a, b);
				await sameTime(1_600_000_000_456, `Old/one.${kind}`);
				const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
				cut = true;
				await phone.fs.rename(x, `Y.${kind}`);
				phone.engine.fileRenamed(x, `Y.${kind}`);
				await phone.engine.idle();
				await phone.fs.rename(a, x);
				phone.engine.fileRenamed(a, x);
				await phone.engine.idle();
				if (ended) await offline(phone);
				// Another program: a twin of what is at `F/x` now goes to that name elsewhere, and `F/x` is written in.
				phone.fs.files.set(`G/x.${kind}`, phone.fs.files.get(b)!);
				phone.fs.files.delete(b);
				phone.fs.put(x, `${twin('A')}written there\n`);
				// And another file, with all that `Old/one` had but its words.
				phone.fs.files.set(`New/one.${kind}`, { ...phone.fs.files.get(`Old/one.${kind}`)!, bytes: new TextEncoder().encode(twin('2')) });
				phone.fs.files.delete(`Old/one.${kind}`);
				cut = false;
				if (ended) {
					phone.engine = new SyncEngine((phone.engine as unknown as { ports: Ports }).ports);
					await online(phone);
				}
				await back();
				const now = { [`Y.${kind}`]: twin('X'), [x]: `${twin('A')}written there\n`, [`G/x.${kind}`]: twin('B'), [`New/one.${kind}`]: twin('2') };
				for (const [path, words] of Object.entries(now)) for (const d of [phone, laptop, basia]) expect([d.name, path, text(path, d)]).toEqual([d.name, path, words]);
				expect([...laptop.fs.files.keys()].filter((path) => [a, b, `Old/one.${kind}`].includes(path))).toEqual([]);
				const at = new Map((await listed()).map((f) => [f.path, f.fileId]));
				expect([at.get(x), at.get(`G/x.${kind}`), at.get(`Y.${kind}`)]).toEqual([ids.get(a), ids.get(b), ids.get(x)]);
				expect(phone.engine.progress.state).toBe('idle');
			}, 30_000);
});

describe('the server fails over one move for good', () => {
	const said = () => phone.events.filter((e) => e.type === 'error' && JSON.stringify(e.value).includes('was moved to')).length;

	for (const kind of ['md', 'csv'] as const)
		for (const how of ['renamed', 'moved by a program'] as const)
			test(`a ${kind} file ${how}: all else goes on, it's said once, and it goes later as the file it is`, async () => {
				const [first, second] = [`First.${kind}`, `Second.${kind}`];
				await start({ [first]: wordsOf(kind, 'first'), 'A.md': wordsOf('md', 'the first one'), 'B.md': wordsOf('md', 'another'), 'F/c.md': wordsOf('md', 'c'), 'x.md': 'x\n' });
				const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
				cut = true;
				const go = async (from: string, to: string) => {
					await phone.fs.rename(from, to);
					if (how === 'renamed') phone.engine.fileRenamed(from, to);
				};
				await go(first, second);
				await go('A.md', 'C.md');
				await go('B.md', 'A.md');
				await phone.engine.idle();
				edit('x.md', 'x\nwritten later\n');
				make('new.md', wordsOf('md', 'new'));
				fails = (body) => /"op":"rename"/.test(body) && body.includes(ids.get(first)!);
				await back(5);
				const names = (path: string) => !path.startsWith('Other/');
				const now = async () => Object.fromEntries((await listed()).filter((f) => names(f.path)).map((f) => [f.path, [...ids].find(([, id]) => id === f.fileId)?.[0] ?? 'new']));
				expect(await now()).toEqual({ [first]: first, 'A.md': 'B.md', 'C.md': 'A.md', 'F/c.md': 'F/c.md', 'new.md': 'new', 'x.md': 'x.md' });
				expect(text('x.md', laptop)).toBe('x\nwritten later\n');
				expect(said()).toBe(1);
				expect(phone.engine.progress).toMatchObject({ state: 'incomplete', incomplete: { failed: 1, sample: [{ path: second }] } });

				// What comes after goes too, also what others do. What they write in that file waits with its move.
				make('later.md', wordsOf('md', 'later'));
				laptop.fs.put('from the laptop.md', 'hers\n');
				laptop.fs.put(first, `${text(first, laptop)}from the laptop\n`);
				edit(second, `from the phone\n${text(second)}`);
				await back(2);
				expect(text('later.md', laptop)).toBe(wordsOf('md', 'later'));
				expect(text('from the laptop.md')).toBe('hers\n');
				expect([...phone.fs.files.keys()].filter((path) => path === first || path.includes('conflict'))).toEqual([]);
				expect(said()).toBe(1);

				fails = () => false;
				await back(3);
				const both = `from the phone\n${wordsOf(kind, 'first')}from the laptop\n`;
				expect([text(second), text(second, laptop), laptop.fs.files.has(first)]).toEqual([both, both, false]);
				expect((await now())[second]).toBe(first);
				expect(phone.engine.progress.state).toBe('idle');
			}, 30_000);

	test('another file that has its old name by now waits with it, and has that name in the end', async () => {
		await start({ 'First.md': wordsOf('md', 'first'), 'Other one.md': wordsOf('md', 'another'), 'A.md': wordsOf('md', 'a'), 'x.md': 'x\n' });
		const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
		cut = true;
		for (const [from, to] of [['First.md', 'Second.md'], ['Other one.md', 'First.md'], ['A.md', 'C.md']]) {
			await phone.fs.rename(from, to);
			phone.engine.fileRenamed(from, to);
		}
		await phone.engine.idle();
		fails = (body) => /"op":"rename"/.test(body) && body.includes(ids.get('First.md')!);
		await back(4);
		const now = async () => Object.fromEntries((await listed()).filter((f) => ids.has(f.path) || !f.path.startsWith('Other/')).map((f) => [f.path, [...ids].find(([, id]) => id === f.fileId)?.[0] ?? 'new']).filter(([path]) => !path.startsWith('Other/')));
		expect(await now()).toEqual({ 'First.md': 'First.md', 'Other one.md': 'Other one.md', 'C.md': 'A.md', 'x.md': 'x.md' });
		fails = () => false;
		await back(3);
		expect(await now()).toEqual({ 'Second.md': 'First.md', 'First.md': 'Other one.md', 'C.md': 'A.md', 'x.md': 'x.md' });
		expect([text('First.md', laptop), text('Second.md', laptop)]).toEqual([wordsOf('md', 'another'), wordsOf('md', 'first')]);
		expect(phone.engine.progress.state).toBe('idle');
	}, 30_000);

	const names = async (ids: ReadonlyMap<string, string>) =>
		Object.fromEntries((await listed()).filter((f) => !f.path.startsWith('Other/')).map((f) => [f.path, [...ids].find(([, id]) => id === f.fileId)?.[0] ?? 'new']));

	test('a new file at its old name waits with it, and is named too', async () => {
		await start({ 'First.md': wordsOf('md', 'first'), 'x.md': 'x\n' });
		const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
		cut = true;
		await rename('First.md', 'Second.md');
		await phone.engine.idle();
		fails = (body) => /"op":"rename"/.test(body) && body.includes(ids.get('First.md')!);
		await back(4);
		make('First.md', wordsOf('md', 'new'));
		make('Third.md', wordsOf('md', 'third'));
		await back(2);
		const waiting = () => phone.engine.progress.incomplete.sample.map(({ path }) => path).sort();
		expect(await names(ids)).toEqual({ 'First.md': 'First.md', 'Third.md': 'new', 'x.md': 'x.md' });
		expect(waiting()).toEqual(['First.md', 'Second.md']);
		// Also when Obsidian was closed meanwhile.
		await again('closed');
		await back(2);
		expect(waiting()).toEqual(['First.md', 'Second.md']);
		fails = () => false;
		await back(3);
		expect(await names(ids)).toEqual({ 'Second.md': 'First.md', 'First.md': 'new', 'Third.md': 'new', 'x.md': 'x.md' });
		expect([text('First.md', laptop), text('Second.md', laptop)]).toEqual([wordsOf('md', 'new'), wordsOf('md', 'first')]);
		expect(phone.engine.progress).toMatchObject({ state: 'idle', incomplete: { failed: 0 } });
	}, 30_000);

	for (const kind of ['md', 'csv'] as const)
		test(`the folder that a ${kind} file was moved out of has another name too: it waits as well, and each of its files goes as the one it is`, async () => {
			const at = (folder: string, name: string | number) => `${folder}/${name}.${kind}`;
			await start({ ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [at('F', i), wordsOf(kind, `file${i}`)])), 'x.md': 'x\n' });
			const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
			await laptop.engine.api.setPathSetting('file', ids.get(at('F', 3))!, 'hidden');
			await world.settle(2);
			cut = true;
			await rename(at('F', 0), `Out.${kind}`);
			await renameFolder('F', 'G');
			await phone.engine.idle();
			fails = (body) => /"op":"rename"/.test(body) && body.includes(ids.get(at('F', 0))!);
			laptop.fs.put(at('F', 7), `${wordsOf(kind, 'file7')}from the laptop\n`);
			await laptop.engine.syncNow();
			await back(5);
			expect(Object.values(await names(ids)).filter((was) => was === 'new')).toEqual([]);
			edit(at('G', 5), `${text(at('G', 5))}from the phone\n`);
			remove(at('G', 6));
			make(at('G', 'new'), wordsOf(kind, 'new'));
			make('later.md', wordsOf('md', 'later'));
			await back(2);
			expect(text('later.md', laptop)).toBe(wordsOf('md', 'later'));
			expect(phone.engine.progress.state).toBe('incomplete');
			fails = () => false;
			await back(4);
			await world.settle(2);
			expect(await names(ids)).toEqual({ [`Out.${kind}`]: at('F', 0), ...Object.fromEntries([1, 2, 3, 4, 5, 7].map((i) => [at('G', i), at('F', i)])), [at('G', 'new')]: 'new', 'later.md': 'new', 'x.md': 'x.md' });
			expect(text(at('G', 5), laptop)).toBe(`${wordsOf(kind, 'file5')}from the phone\n`);
			for (const d of [phone, laptop]) expect(text(at('G', 7), d)).toBe(`${wordsOf(kind, 'file7')}from the laptop\n`);
			expect(has()).not.toContain(at('G', 3));
			expect(await waits()).toEqual([]);
			expect(phone.engine.progress.state).toBe('idle');
		}, 60_000);

	test('a folder’s own move: it’s given up with all that comes after it by a name, and goes as it’s found then; nothing is there twice', async () => {
		const files = ['F/a.md', 'F/b.md', 'B.md', 'C.md', 'x.md'];
		await start(Object.fromEntries(files.map((path) => [path, wordsOf('md', path)])));
		cut = true;
		await renameFolder('F', 'G');
		await phone.engine.idle();
		await rename('G/a.md', 'Out.md');
		await phone.engine.idle();
		await rename('Out.md', 'Z.md');
		await rename('B.md', 'Out.md');
		await rename('C.md', 'D.md');
		await phone.engine.idle();
		fails = (body) => /"op":"folder"/.test(body);
		await back(5);
		await world.settle(2);
		for (const d of [phone, laptop, basia]) expect(Object.fromEntries(has(d).map((path) => [path, text(path, d)]))).toEqual({ 'D.md': wordsOf('md', 'C.md'), 'G/b.md': wordsOf('md', 'F/b.md'), 'Out.md': wordsOf('md', 'B.md'), 'Z.md': wordsOf('md', 'F/a.md'), 'x.md': wordsOf('md', 'x.md') });
		expect(phone.engine.progress.state).toBe('idle');
	}, 60_000);

	test('more of them than are asked about in one go: what is behind them wasn’t asked about, and waits as what it is', async () => {
		const bad = Array.from({ length: 22 }, (_, i) => `Old/${i}.md`);
		await start(Object.fromEntries([...bad, 'Old/good.md', 'Old/stays.md', 'F/a.md', 'F/b.md'].map((path) => [path, wordsOf('md', path)])));
		const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
		const now = async () => Object.fromEntries(Object.entries(await names(ids)).filter(([is, was]) => is !== was));
		cut = true;
		for (const path of [...bad, 'Old/good.md']) await rename(path, path.replace('Old', 'New'));
		await renameFolder('F', 'G');
		await phone.engine.idle();
		fails = (body) => /"op":"rename"/.test(body) && bad.some((path) => body.includes(ids.get(path)!));
		await back(5);
		expect(await now()).toEqual({});
		expect(said()).toBe(20);
		fails = () => false;
		await back(3);
		expect(await now()).toEqual({ ...Object.fromEntries([...bad, 'Old/good.md'].map((path) => [path.replace('Old', 'New'), path])), 'G/a.md': 'F/a.md', 'G/b.md': 'F/b.md' });
		expect(phone.engine.progress.state).toBe('idle');
	}, 60_000);

	test('many at once: each of the others goes, and each of these is said once', async () => {
		const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Old/${i}.md`, wordsOf('md', `file${i}`)]));
		await start({ ...files, 'Old/stays.md': 'stays\n', 'New/there.md': 'there\n' });
		const ids = new Map((await listed()).map((f) => [f.path, f.fileId]));
		cut = true;
		for (let i = 0; i < 30; i++) await phone.fs.rename(`Old/${i}.md`, `New/${i}.md`);
		make('new.md', wordsOf('md', 'new'));
		fails = (body) => /"op":"rename"/.test(body) && [3, 17].some((i) => body.includes(ids.get(`Old/${i}.md`)!));
		await back(5);
		const at = async () => new Map((await listed()).map((f) => [f.fileId, f.path]));
		const now = await at();
		expect(Array.from({ length: 30 }, (_, i) => now.get(ids.get(`Old/${i}.md`)!))).toEqual(Array.from({ length: 30 }, (_, i) => `${i === 3 || i === 17 ? 'Old' : 'New'}/${i}.md`));
		expect(text('new.md', laptop)).toBe(wordsOf('md', 'new'));
		expect(said()).toBe(2);
		fails = () => false;
		await back(2);
		expect([...(await at()).values()].filter((path) => path.startsWith('Old/'))).toEqual(['Old/stays.md']);
	}, 30_000);
});

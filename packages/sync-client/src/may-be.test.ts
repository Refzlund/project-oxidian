import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { LIMITS, SyncError, type OverAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { textHash } from './context';
import { MayBe } from './may-be';
import * as compares from './missed-moves';
import type { LocalStore } from './ports';
import { TreeStore, type TreeRecord } from './tree';

/** What a new file may be, over a list of known files, some of which aren't at their place. */
let tree: TreeStore;
let missing: Set<string>;
let looks: number;
let asked: { fileId: string; mayBe?: unknown }[];
/** What the server was told of as replaced, and the files whose delete was told of, or that hold something else on the disk by now. */
let replaced: { fileId: string; hash: string; size: number }[];
let tells: number;
let told: { rec: TreeRecord; was?: { size: number; mtime: number } }[];
let written: Set<string>;
/** Which files somebody is kept from, and what the server was asked of that. */
let closed: Set<string> | SyncError;
let questions: string[][];
let asks: number;
/** What new tables hold. */
let texts: Map<string, string | null>;
let answer: OverAnswer['over'] | SyncError;
let mayBe: MayBe;
/** What the notes hold that are open live, by path. */
let open: Map<string, string>;
let isAgent: boolean;
let data: Map<string, unknown>;
let now: number;

beforeEach(() => {
	data = new Map();
	now = 0;
	const store = { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value), delete: async (key: string) => void data.delete(key), keys: async (prefix: string) => [...data.keys()].filter((key) => key.startsWith(prefix)) } as unknown as LocalStore;
	tree = new TreeStore(store);
	missing = new Set();
	looks = 0;
	asked = [];
	[replaced, tells, told, written] = [[], 0, [], new Set()];
	answer = 'replace';
	isAgent = false;
	closed = new Set();
	[questions, asks] = [[], 0];
	texts = new Map();
	const api = {
		get forAgent() {
			return isAgent;
		},
		over: async (fileId: string, is: { mayBe?: unknown }) => {
			asked.push({ fileId, mayBe: is.mayBe });
			if (answer instanceof SyncError) throw answer;
			return answer;
		},
		replaced: async (files: typeof replaced) => {
			tells++;
			if (answer instanceof SyncError) throw answer;
			replaced.push(...files);
		},
		closed: async (ids: string[]) => {
			asks++;
			if (closed instanceof SyncError) throw closed;
			questions.push(ids);
			return ids.filter((id) => (closed as Set<string>).has(id));
		}
	} as unknown as Api;
	const isMissing = async (rec: TreeRecord) => (looks++, missing.has(rec.path));
	const hasText = (path: string) => /\.(md|csv|canvas)$/.test(path);
	open = new Map();
	const openNotes = () => [...open.keys()].map((path) => tree.get(path)!);
	const openText = async (fileId: string) => open.get(tree.byFile(fileId)!.path)!;
	const where = { told: () => told, placeOf: (rec: TreeRecord) => rec.path, isAsSynced: async (rec: TreeRecord) => !written.has(rec.path) };
	mayBe = new MayBe({ store, tree, api, isMissing, ...where, openNotes, openText, hasText, textOf: async (path) => texts.get(path) ?? null, hashOf: async (path) => pieces(texts.get(path) ?? ''), now: () => now });
});

/** The hash of a file that is kept whole. */
const pieces = (text: string) => `pieces of ${text}`;
const know = (path: string, hash = path) => tree.set({ path, fileId: `id ${path}`, kind: 'blob', version: 1, hash, size: 100, mtime: 1 });
const file = (hash: string, size = 100) => ({ hash, size });
/** What is said of a new file that has what a known one held. */
const holds = (path: string) => ({ mayBe: [`id ${path}`], alike: [`id ${path}`] });
/** The same, where that one is at its place, with something else in it. */
const held = (path: string) => ({ ...holds(path), stays: [`id ${path}`] });
const closeAll = () => (closed = new Set(tree.all().map((rec) => rec.fileId)));

test('missing files that held the same; and only where there are none, those of its name', async () => {
	await know('Plans/gift.csv', 'gift');
	await know('Other/idea.csv', 'other');
	await know('Here/idea.csv', 'here');
	missing.add('Plans/gift.csv').add('Other/idea.csv');
	expect(await mayBe.of('New/idea.csv', file('gift'))).toEqual(holds('Plans/gift.csv'));
	expect(await mayBe.of('New/IDEA.csv', file('new'))).toEqual({ mayBe: ['id Other/idea.csv'] });
	// It says that it looked, also when it’s none of them.
	expect(await mayBe.of('New/else.csv', file('new'))).toEqual({ mayBe: [] });
	expect(await mayBe.of('New/idea.csv', file('empty', 0))).toEqual({ mayBe: [] });
});

test('a few bytes are no sign of one file', async () => {
	await know('Private/board.canvas', 'braces');
	missing.add('Private/board.canvas');
	expect(await mayBe.of('Work/new.canvas', file('braces', 2))).toEqual({ mayBe: [] });
	expect(await mayBe.of('Work/board.canvas', file('braces', 2))).toEqual({ mayBe: ['id Private/board.canvas'] });
});

test('more than can be listed: only the closed ones count, and if these are more, that is said', async () => {
	for (let i = 0; i <= LIMITS.mayBeMost; i++) {
		await know(`Work/${i}/index.md`);
		missing.add(`Work/${i}/index.md`);
	}
	const ask = () => mayBe.of('Job/index.md', file('new'));
	expect(await ask()).toEqual({ mayBe: [] });
	now += 2 * 60_000;
	closed = new Set(['id Work/7/index.md']);
	expect(await ask()).toEqual({ mayBe: ['id Work/7/index.md'] });
	now += 2 * 60_000;
	closeAll();
	expect(await ask()).toMatchObject({ mayBe: { length: LIMITS.mayBeMost }, mayBeMore: true });
	// What it holds says which one it is, however many there are of its name.
	expect(await mayBe.of('Job/index.md', file('Work/50/index.md'))).toEqual(holds('Work/50/index.md'));
	// A server from before the question asks for none of it.
	now += 2 * 60_000;
	closed = new SyncError('not-found');
	expect(await ask()).toEqual({ mayBe: [] });
	now += 2 * 60_000;
	closed = new SyncError('network');
	expect(await ask().catch((e: SyncError) => e.code)).toBe('network');
});

test('what this device has told as deleted isn’t named: the server knows of it', async () => {
	for (let i = 0; i < 60; i++) {
		await know(`Site/${i}/index.html`);
		await mayBe.more([tree.get(`Site/${i}/index.html`)!]);
		await tree.delete(`Site/${i}/index.html`);
	}
	expect(await mayBe.of('Site/0/index.html', file('built'))).toEqual({ mayBe: [] });
	expect(questions).toEqual([]);
	// By what it held it is, and one that is there says so too.
	expect(await mayBe.of('Site/0/index.html', file('Site/3/index.html'))).toEqual(holds('Site/3/index.html'));
	await know('Site/a.html');
	expect(await mayBe.of('Site/b.html', file('Site/a.html'))).toEqual({ mayBe: [], copyOf: ['id Site/a.html'] });
});

describe('a missing file that was written to as well', () => {
	const words = (n: number, of = '') => Array.from({ length: n }, (_, i) => `${of}${i}`).join(' ');
	const there = async (path: string, text: string) => {
		const kind = path.endsWith('.md') ? 'note' : 'blob';
		await tree.set({ path, fileId: `id ${path}`, kind, version: 1, hash: path, size: text.length, mtime: 1 });
		data.set(`${kind === 'note' ? 'text' : 'base'}:id ${path}`, text);
	};
	const went = async (path: string, text: string) => {
		await there(path, text);
		missing.add(path);
	};
	const look = (...fresh: string[]) => mayBe.missing(tree.all().filter((rec) => missing.has(rec.path)), fresh);
	const table = (path: string, text: string) => (texts.set(path, text), mayBe.of(path, file(text, text.length)));

	test('is known by its words, if it’s closed to somebody', async () => {
		await went('Diary/monday.md', words(50, 'plum'));
		await went('Diary/list.md', words(50, 'list'));
		const ask = () => mayBe.of('New/one.md', { text: `${words(50, 'plum')} and more` });
		await look();
		expect(await ask()).toEqual({ mayBe: [] });
		closeAll();
		await look();
		expect(await ask()).toEqual(holds('Diary/monday.md'));
		expect(await mayBe.of('New/two.md', { text: words(50, 'else') })).toEqual({ mayBe: [] });
		// Its name says so too, whichever other file has it.
		await went('Work/one.md', 'something else');
		mayBe.changed();
		expect(await ask()).toEqual({ mayBe: ['id Work/one.md', 'id Diary/monday.md'], alike: ['id Diary/monday.md'] });
	});

	test('what it shares with open files says nothing: a template, a day', async () => {
		const day = (date: string, own = '') => `# ${date}\n\n## Tasks\n\n- [ ] water the plants\n- [ ] read the post\n\n## Notes of today\n${own}`;
		await there('Templates/day.md', day('{{date}}'));
		await went('Secret/2026-12-24.md', day('2026-12-24', 'the ring is under the stairs'));
		closeAll();
		(closed as Set<string>).delete('id Templates/day.md');
		await look();
		expect(await mayBe.of('Work/2026-12-24 b.md', { text: day('2026-12-24') })).toEqual({ mayBe: [] });
		expect(await mayBe.of('Work/2026-12-24 b.md', { text: day('2026-12-24', 'call the bank at nine') })).toEqual({ mayBe: [] });
		expect(await mayBe.of('Work/2026-12-24 b.md', { text: day('2026-12-24', 'the ring is under the stairs now') })).toEqual(holds('Secret/2026-12-24.md'));
	});

	test('a table by its rows, a board by what is written on it', async () => {
		const board = (...said: string[]) => JSON.stringify({ nodes: said.map((text, i) => ({ id: `${i}`, type: 'text', text, x: 0, y: 0, width: 250, height: 60 })), edges: [] });
		await went('Plans/pay.csv', 'who,what\nBen,4100\nCarl,3900\n');
		await went('Plans/ideas.canvas', board('a boat for two', 'the island in June'));
		closeAll();
		await look();
		expect(await table('Plans/pay 2027.csv', 'who,what\nBen,4100\nCarl,3900\nEve,4000\n')).toEqual(holds('Plans/pay.csv'));
		expect(await table('Plans/list.csv', 'one,two\nthree,four\n')).toEqual({ mayBe: [] });
		expect(await table('Work/plan.canvas', board('a boat for two', 'the island in June', 'and a tent'))).toEqual(holds('Plans/ideas.canvas'));
		expect(await table('Work/other.canvas', board('sales', 'numbers of May'))).toEqual({ mayBe: [] });
	});

	test('one without a text by its folder and its ending, if a look at the whole vault finds both and neither is anything else', async () => {
		await know('Plans/pay.xlsx', 'pay');
		await know('Plans/tax.xlsx', 'tax');
		await know('Plans/cat.png', 'cat');
		missing.add('Plans/pay.xlsx').add('Plans/tax.xlsx').add('Plans/cat.png');
		await look('Plans/pay 2027.xlsx', 'Other/tax.xlsx', 'Plans/dog.png');
		expect(await mayBe.of('Plans/pay 2027.xlsx', file('new'))).toEqual({ mayBe: ['id Plans/pay.xlsx'] });
		// Made with Obsidian open, in another folder, of another kind; and a new picture is another one.
		for (const path of ['Plans/pay b.xlsx', 'Other/pay 2027.xlsx', 'Plans/pay.docx', 'Plans/dog.png']) expect(await mayBe.of(path, file('new'))).toEqual({ mayBe: [] });
		// That one is elsewhere by what it held.
		expect(await mayBe.of('Work/a.xlsx', file('pay'))).toEqual(holds('Plans/pay.xlsx'));
		expect(await mayBe.of('Plans/pay 2027.xlsx', file('new'))).toEqual({ mayBe: [] });
	});

	test('more text than can be read, or compared in one go: it may be any of the closed ones', async () => {
		await went('Long/1.md', words(400_000));
		closeAll();
		await look();
		const ask = () => mayBe.of('New/one.md', { text: 'else' });
		for (let i = 0; i < 7; i++) expect(await ask()).toEqual({ mayBe: [] });
		expect(await ask()).toEqual({ mayBe: ['id Long/1.md'] });
		now += 2 * 60_000;
		expect(await ask()).toEqual({ mayBe: [] });

		await went('Long/2.md', words(400_000, 'more'));
		await went('Long/3.md', 'the last one');
		closeAll();
		await mayBe.more(tree.all());
		expect(await ask()).toEqual({ mayBe: ['id Long/3.md'] });
		// Still so after the next look, as it’s still not read.
		await mayBe.missing([], []);
		expect(await ask()).toEqual({ mayBe: ['id Long/3.md'] });
	}, 30_000);
});

test('thousands of one name: the server is asked about them once, and only the closed ones are looked at', async () => {
	for (let i = 0; i < 1500; i++) await know(`Work/${i}/index.html`);
	closed = new Set(['id Work/3/index.html', 'id Work/4/index.html']);
	missing.add('Work/3/index.html');
	for (let i = 0; i < 20; i++) {
		mayBe.changed();
		expect(await mayBe.of(`New/${i}/index.html`, file(`${i}`))).toEqual({ mayBe: ['id Work/3/index.html'] });
		await know(`New/${i}/index.html`, `${i}`);
	}
	expect(questions.map((ids) => ids.length)).toEqual([1000, 500]);
	expect(looks).toBeLessThan(20 * 25);
});

test('those of a name are looked at once, until something changes on the disk', async () => {
	for (let i = 0; i < 20; i++) await know(`Work/${i}/index.md`);
	for (let i = 0; i < 5; i++) await mayBe.of(`New/${i}/index.md`, file(`${i}`));
	expect(looks).toBe(20);
	missing.add('Work/3/index.md');
	mayBe.changed();
	expect(await mayBe.of('New/index.md', file('new'))).toEqual({ mayBe: ['id Work/3/index.md'] });
});

test('one that was missing counts on, though something has its place again', async () => {
	await know('Diary/2.csv', 'numbers');
	await mayBe.more([tree.get('Diary/2.csv')!]);
	expect(await mayBe.of('Journal/2.csv', file('numbers'))).toEqual(held('Diary/2.csv'));
	// Known by another content since.
	await know('Diary/2.csv', 'of the phone');
	await mayBe.missing([], []);
	expect(await mayBe.of('Journal/2.csv', file('numbers'))).toEqual(held('Diary/2.csv'));
});

test('one file over another: the server is asked, but only when it holds what a missing one held', async () => {
	await know('Diary/a.csv', 'diary');
	await know('Open/a.csv', 'open');
	const over = () => mayBe.over(tree.get('Open/a.csv')!, file('diary'));
	expect(await over()).toBe('edit');
	missing.add('Diary/a.csv');
	mayBe.changed();
	expect(await over()).toBe('replace');
	expect(asked).toEqual([{ fileId: 'id Open/a.csv', mayBe: ['id Diary/a.csv'] }]);
	expect(await mayBe.over(tree.get('Open/a.csv')!, file('written'))).toBe('edit');
	// A server from before the question.
	answer = new SyncError('not-found');
	expect(await over()).toBe('edit');
	// One that can't be reached says nothing: it isn't sent.
	answer = new SyncError('network');
	expect(await over().catch((e: SyncError) => e.code)).toBe('network');
});

test('a missing one that is open: what was written in it since counts, not only what it held before', async () => {
	await know('Diary/a.md', 'as it was opened');
	await know('Open/a.md', 'open');
	open.set('Diary/a.md', 'written in it').set('Open/a.md', 'open');
	const over = async () => mayBe.over(tree.get('Open/a.md')!, { hash: await textHash('written in it'), size: 13 });
	expect(await over()).toBe('edit');
	missing.add('Diary/a.md');
	mayBe.changed();
	expect(await over()).toBe('replace');
	expect(asked).toEqual([{ fileId: 'id Open/a.md', mayBe: ['id Diary/a.md'] }]);
});

describe('something else is in the place of a file that is there', () => {
	const PLUM = 'the plum is ripe, and nobody knows which tree it hangs on\n';
	const OTHER = 'quite another text has its place now\n';
	const there = async (path: string, text: string) => {
		const hash = await textHash(text);
		await tree.set({ path, fileId: `id ${path}`, kind: path.endsWith('.md') ? 'note' : 'blob', version: 1, hash, size: text.length, mtime: 1 });
		data.set(`${path.endsWith('.md') ? 'text' : 'base'}:id ${path}`, text);
		return { path, hash };
	};
	/** Another text on the disk, that nothing has looked at. */
	const write = (path: string, text: string) => void (written.add(path), texts.set(path, text), mayBe.changed());
	const ask = async (path: string, text: string) => (texts.set(path, text), await mayBe.of(path, path.endsWith('.md') ? { text } : { hash: await textHash(text), size: text.length }));

	test('what it held is said to be from there, seen on the disk alone; as long as it’s only written on, it’s a copy', async () => {
		for (const path of ['In/a.csv', 'In/a.md']) {
			await there(path, PLUM);
			expect(await ask(`Out/1${path.slice(4)}`, PLUM)).toEqual({ mayBe: [], copyOf: [`id ${path}`] });
			write(path, `${PLUM}and more\n`);
			expect(await ask(`Out/1${path.slice(4)}`, PLUM)).not.toHaveProperty('alike');
			write(path, OTHER);
			expect(await ask(`Out/1${path.slice(4)}`, PLUM)).toEqual(held(path));
			// (Another one that has it still is named as well: it may go a little later.)
			await there(`Else/b${path.slice(4)}`, PLUM);
			expect(await ask(`Out/1${path.slice(4)}`, PLUM)).toEqual({ ...held(path), copyOf: [`id Else/b${path.slice(4)}`] });
			for (const one of [path, `Else/b${path.slice(4)}`]) await tree.delete(one);
		}
	});

	test('a file of another kind that holds what one did before an edit was made from it, for an hour, also after a start', async () => {
		await there('In/a.md', PLUM);
		await tree.set({ path: 'In/b.csv', fileId: 'id In/b.csv', kind: 'blob', version: 1, hash: pieces(OTHER), size: OTHER.length, mtime: 1 });
		data.set('base:id In/b.csv', OTHER);
		const inOthers = async () => [await ask('Out/a.txt', PLUM), await ask('Out/b.md', OTHER)];
		const from = (path: string) => ({ mayBe: [`id ${path}`], alike: [`id ${path}`] });

		// A line more in each, which the server has by now.
		await mayBe.textReplaced(tree.get('In/a.md')!, `${PLUM}and more\n`);
		await there('In/a.md', `${PLUM}and more\n`);
		expect(await mayBe.replaces(tree.get('In/b.csv')!, 'new', `${OTHER}and more\n`)).toEqual({});
		await know('In/b.csv', 'new');
		expect(await inOthers()).toEqual([from('In/a.md'), from('In/b.csv')]);
		// (One of its own kind is a copy like any other, and the server hears of nothing.)
		expect([await ask('Out/a.md', PLUM), tells]).toEqual([{ mayBe: [] }, 0]);

		const { ports } = mayBe as unknown as { ports: ConstructorParameters<typeof MayBe>[0] };
		mayBe = new MayBe(ports);
		expect(await inOthers()).toEqual([from('In/a.md'), from('In/b.csv')]);
		now += 61 * 60_000;
		expect(await inOthers()).toEqual([{ mayBe: [] }, { mayBe: [] }]);
		await mayBe.missing([], []);
		expect([...data.keys()].filter((key) => key.startsWith('earlier:'))).toEqual([]);
	});

	test('a note that is another one’s backup by its name: the server says what becomes of it, but not of one whose file is open', async () => {
		for (const path of ['In/a.md', 'In/a.old.md', 'In/p.pdf', 'In/p.pdf.annotations.md', 'In/t.csv', 'In/t.csv.bak']) await there(path, path.endsWith('.md') ? PLUM : OTHER);
		const next = async (path: string) => ({ rec: tree.get(path)!, is: { hash: await textHash(OTHER), size: OTHER.length, text: OTHER } });
		const over = async (path: string) => {
			const { rec, is } = await next(path);
			return [(await mayBe.elsewhere(rec, is, true)).length, await mayBe.over(rec, is)];
		};
		closed = new Set(['id In/a.md', 'id In/p.pdf', 'id In/t.csv']);
		for (const path of ['In/a.old.md', 'In/p.pdf.annotations.md']) expect([path, ...(await over(path))]).toEqual([path, 1, 'replace']);
		// (Kept whole: the server sees it as that one comes.)
		expect(await over('In/t.csv.bak')).toEqual([0, 'edit']);
		// What Oxidian writes in the notes of a PDF as they're open live is theirs who have them open.
		const [note, marked] = [await next('In/a.old.md'), await next('In/p.pdf.annotations.md')];
		now += 61_000;
		expect([await mayBe.elsewhere(note.rec, note.is), await mayBe.elsewhere(marked.rec, marked.is)]).toEqual([['id In/a.md'], []]);
		closed = new Set();
		now += 61_000;
		expect(await over('In/a.old.md')).toEqual([0, 'edit']);
	});

	test('a canvas that nothing was written on yet held nothing', async () => {
		const empty = '{\n\t"nodes":[],\n\t"edges":[]\n}';
		await there('In/a.canvas', empty);
		write('In/a.canvas', JSON.stringify({ nodes: [{ id: '1', type: 'text', text: PLUM }], edges: [] }));
		expect(await ask('Out/b.canvas', empty)).toEqual({ mayBe: [], copyOf: ['id In/a.canvas'] });
	});

	test('a store that takes nothing more, or gives nothing, holds up no edit: it’s kept in mind, and told from there', async () => {
		const { store } = (mayBe as unknown as { ports: { store: LocalStore } }).ports;
		const { set, keys } = store;
		const { hash } = await there('In/a.md', PLUM);
		store.set = store.keys = async () => {
			throw new Error('The disk is full');
		};
		await mayBe.textReplaced(tree.get('In/a.md')!, OTHER);
		answer = new SyncError('network');
		expect(await ask('Out/b.md', PLUM)).toEqual({ mayBe: [], copyOf: ['id In/a.md'] });
		[store.set, store.keys] = [set, keys];
		// (From before the start: that it couldn't be read once isn't for good.)
		data.set('replaced:id Old/b.md:b', { fileId: 'id Old/b.md', hash: 'b', size: 9 });
		await there('In/a.md', OTHER);
		expect(await ask('Out/b.md', PLUM)).toEqual(held('In/a.md'));
		answer = 'replace';
		await mayBe.missing([], []);
		expect(replaced).toEqual([{ fileId: 'id In/a.md', hash, size: PLUM.length }, { fileId: 'id Old/b.md', hash: 'b', size: 9 }]);
	});

	test('with little of it left it’s another one; a file without a text is with every change', async () => {
		await there('In/a.csv', 'who,what\nBen,4100\nCarl,3900\nEve,4000\n');
		const rec = tree.get('In/a.csv')!;
		expect(await mayBe.replaces(rec, 'new', 'who,what\nBen,4100\nCarl,3900\nEve,4000\nIda,1\n')).toEqual({});
		expect(await mayBe.replaces(rec, 'new', 'who,what\nBen,5200\nCarl,2700\nEve,8800\n')).toEqual({ replaces: true });
		expect(await mayBe.replaces(rec, rec.hash, null)).toEqual({});
		await know('In/a.xlsx', 'numbers');
		expect(await mayBe.replaces(tree.get('In/a.xlsx')!, 'new', null)).toEqual({ replaces: true });
	});

	const again = () => (mayBe = new MayBe((mayBe as unknown as { ports: ConstructorParameters<typeof MayBe>[0] }).ports));

	test('a note: the server is told before the next new file goes, also after a start; a server that fails over that holds up nothing', async () => {
		const { hash } = await there('In/a.md', PLUM);
		const rec = tree.get('In/a.md')!;
		await mayBe.textReplaced(rec, `${PLUM}and more\n`);
		await mayBe.textReplaced(rec, OTHER);
		await there('In/a.md', OTHER);
		expect(tells).toBe(0);
		answer = new SyncError('server-error');
		again();
		for (const n of [1, 2]) expect(await ask(`Out/${n}.md`, PLUM)).toEqual(held('In/a.md'));
		expect(await ask('Out/c.md', 'nothing of it at all\n')).toEqual({ mayBe: [] });
		expect(tells).toBe(1);
		answer = 'replace';
		again();
		await mayBe.missing([], []);
		expect(replaced).toEqual([{ fileId: 'id In/a.md', hash, size: PLUM.length }]);
		again();
		await ask('Out/c.md', 'nothing of it at all\n');
		expect(tells).toBe(2);
	});

	test('it’s told at once where a new file may have what a note held, and of many notes in one request', async () => {
		for (let i = 0; i < 30; i++) await there(`In/${i}.md`, `${i} ${PLUM}`);
		for (let i = 0; i < 29; i++) await mayBe.textReplaced(tree.get(`In/${i}.md`)!, OTHER);
		expect(tells).toBe(0);
		expect(await ask('Out/b.md', `29 ${PLUM}`)).toEqual({ mayBe: [], copyOf: ['id In/29.md'] });
		expect([tells, replaced.length]).toEqual([1, 29]);
		await mayBe.textReplaced(tree.get('In/29.md')!, OTHER);
		expect([tells, replaced.length]).toEqual([2, 30]);
	});

	test('written in without a connection, copied, and written over then: a look at the whole vault knows it by its words', async () => {
		await there('In/a.csv', PLUM);
		closeAll();
		write('In/a.csv', OTHER);
		await mayBe.missing([], ['Out/b.csv'], [tree.get('In/a.csv')!]);
		expect(await ask('Out/b.csv', `${PLUM}and what came after\n`)).toEqual(holds('In/a.csv'));
		expect(await ask('Out/c.csv', 'nothing of it at all\n')).toEqual({ mayBe: [] });
	});
});

describe('a file that has the words of a missing one, written in since', () => {
	const day = (date: string, own: string) => `# ${date}\n\n## Tasks\n\n- [ ] water the plants\n- [ ] read the post\n\n## Notes of today\n${own}`;
	const there = async (path: string, text: string) => {
		await tree.set({ path, fileId: `id ${path}`, kind: 'note', version: 1, hash: await textHash(text), size: text.length, mtime: 1 });
		data.set(`text:id ${path}`, text);
	};
	const isIn = async (path: string, text: string) => mayBe.elsewhere(tree.get(path)!, { hash: await textHash(text), size: text.length, text });

	const WORDS = Array.from({ length: 30_000 }, (_, i) => (i * 7_919).toString(36)).join(' ');
	/** Notes that went, each with a long text of its own. */
	const manyWent = async (n: number) => {
		for (let i = 0; i < n; i++) {
			await there(`Old/${i}.md`, `${i} ${WORDS}`);
			missing.add(`Old/${i}.md`);
		}
		told = Array.from({ length: n }, (_, i) => ({ rec: tree.get(`Old/${i}.md`)! }));
		await there('Now/a.md', day('Monday', 'the ring is under the stairs'));
	};
	const rewritten = async (own: string) => {
		const text = `# Another day\n\n${own}\n`;
		return { hash: await textHash(text), size: text.length, text };
	};

	test('compared only with those that are closed to somebody: the server is asked first, and once for many', async () => {
		await manyWent(3);
		const compare = spyOn(compares, 'likeness');
		try {
			for (const own of ['call the bank at nine', 'water the plants, and read the post']) expect(await mayBe.over(tree.get('Now/a.md')!, await rewritten(own))).toBe('edit');
			expect([compare.mock.calls.length, questions.length]).toEqual([0, 1]);
			now += 2 * 60_000;
			closed = new Set(['id Old/1.md']);
			expect(await mayBe.over(tree.get('Now/a.md')!, await rewritten('call the bank at nine'))).toBe('edit');
			expect(compare.mock.calls.filter(([was]) => was.length > 100_000)).toHaveLength(1);
		} finally {
			compare.mockRestore();
		}
	});

	test('where the server isn’t asked, or doesn’t answer: with those it didn’t say it of, and Obsidian has its turns; of too much it may be any', async () => {
		await manyWent(12);
		const size = 12 * WORDS.length;
		const ask = async (own: string) => mayBe.elsewhere(tree.get('Now/a.md')!, await rewritten(own));
		let turns = 0;
		const timer = setInterval(() => turns++, 0);
		expect(await ask('call the bank at nine')).toEqual([]);
		clearInterval(timer);
		expect(turns).toBeGreaterThan(5);
		expect(questions).toEqual([]);
		closed = new SyncError('network');
		for (const at of ['ten', 'eleven']) expect(await mayBe.over(tree.get('Now/a.md')!, await rewritten(`call the bank at ${at}`))).toBe('edit');
		expect(asks).toBe(1);
		for (let compared = 3 * size; compared + size < 20_000_000; compared += size) expect(await ask('water the plants')).toEqual([]);
		expect(await ask('water the plants')).toHaveLength(12);
		// What the server says of them leaves room for the one that is closed.
		closed = new Set(['id Old/1.md']);
		(mayBe as unknown as { unanswered: number }).unanswered = -Infinity;
		expect(await mayBe.elsewhere(tree.get('Now/a.md')!, await rewritten('water the plants'), true)).toEqual([]);
		now += 2 * 60_000;
		expect(await ask('water the plants')).toEqual([]);
	}, 60_000);

	test('it’s the one it is most like, and an edit of itself as long as that is so', async () => {
		await there('In/monday.md', day('Monday', 'the ring is under the stairs, behind the third stone'));
		await there('Out/tuesday.md', day('Tuesday', 'call the bank at nine, and ask for Mister Lund'));
		missing.add('In/monday.md');
		told = [{ rec: tree.get('In/monday.md')! }];
		expect(await isIn('Out/tuesday.md', day('Tuesday', 'call the bank at ten, and ask for Misses Lund'))).toEqual([]);
		expect(await isIn('Out/tuesday.md', day('Monday', 'the ring is under the stairs, behind the fourth stone'))).toEqual(['id In/monday.md']);
		// Only as long as it's missing: a program that saves it puts it back.
		missing.clear();
		mayBe.changed();
		expect(await isIn('Out/tuesday.md', day('Monday', 'the ring is under the stairs, behind the fourth stone'))).toEqual([]);
	});

	test('a new file at the place of one that went is that one, as long as it’s like it too', async () => {
		await there('In/index.md', day('Site', 'the ring is under the stairs, behind the third stone'));
		await there('Out/index.md', day('Site', 'call the bank at nine, and ask for Mister Lund'));
		missing.add('In/index.md').add('Out/index.md');
		closed = new Set(['id In/index.md']);
		await mayBe.missing(tree.all(), []);
		expect(await mayBe.of('Out/index.md', { text: day('Site', 'call the bank at ten, and ask for Mister Lund') })).toEqual({ mayBe: ['id In/index.md'] });
		expect(await mayBe.of('Out/index.md', { text: day('Site', 'the ring is under the stairs, behind the fourth stone') })).toEqual(holds('In/index.md'));
	});

	test('one without a text by the size it had as it went', async () => {
		await know('In/pay.xlsx', 'pay');
		await know('Out/tax.xlsx', 'tax');
		missing.add('In/pay.xlsx');
		told = [{ rec: tree.get('In/pay.xlsx')!, was: { size: 1234, mtime: 9 } }];
		closeAll();
		expect(await mayBe.elsewhere(tree.get('Out/tax.xlsx')!, file('new', 1234))).toEqual(['id In/pay.xlsx']);
		expect(await mayBe.elsewhere(tree.get('Out/tax.xlsx')!, file('new', 1235))).toEqual([]);
		expect(await mayBe.of('Out/new.xlsx', file('new', 1234))).toEqual(holds('In/pay.xlsx'));
		expect(await mayBe.of('Out/new.xlsx', file('new', 1235))).toEqual({ mayBe: [] });
	});
});

test('an access says nothing of it: its person’s files aren’t its to know of', async () => {
	await know('Plans/gift.csv', 'gift');
	missing.add('Plans/gift.csv');
	isAgent = true;
	expect(await mayBe.of('New/idea.csv', file('gift'))).toEqual({});
	expect(looks).toBe(0);
});

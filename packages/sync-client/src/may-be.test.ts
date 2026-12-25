import { beforeEach, describe, expect, test } from 'bun:test';
import { LIMITS, SyncError, type OverAnswer } from '@oxidian/protocol';
import type { Api } from './api';
import { textHash } from './context';
import { MayBe } from './may-be';
import type { LocalStore } from './ports';
import { TreeStore, type TreeRecord } from './tree';

/** What a new file may be, over a list of known files, some of which aren't at their place. */
let tree: TreeStore;
let missing: Set<string>;
let looks: number;
let asked: { fileId: string; mayBe?: unknown }[];
/** Which files somebody is kept from, and what the server was asked of that. */
let closed: Set<string> | SyncError;
let questions: string[][];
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
	const store = { get: async (key: string) => data.get(key), set: async (key: string, value: unknown) => void data.set(key, value), delete: async (key: string) => void data.delete(key), keys: async () => [] } as unknown as LocalStore;
	tree = new TreeStore(store);
	missing = new Set();
	looks = 0;
	asked = [];
	answer = 'replace';
	isAgent = false;
	closed = new Set();
	questions = [];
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
		closed: async (ids: string[]) => {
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
	mayBe = new MayBe({ store, tree, api, isMissing, openNotes, openText, hasText, textOf: async (path) => texts.get(path) ?? null, now: () => now });
});

const know = (path: string, hash = path) => tree.set({ path, fileId: `id ${path}`, kind: 'blob', version: 1, hash, size: 100, mtime: 1 });
const file = (hash: string, size = 100) => ({ hash, size });
const closeAll = () => (closed = new Set(tree.all().map((rec) => rec.fileId)));

test('missing files that held the same; and only where there are none, those of its name', async () => {
	await know('Plans/gift.csv', 'gift');
	await know('Other/idea.csv', 'other');
	await know('Here/idea.csv', 'here');
	missing.add('Plans/gift.csv').add('Other/idea.csv');
	expect(await mayBe.of('New/idea.csv', file('gift'))).toEqual({ mayBe: ['id Plans/gift.csv'] });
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
	expect(await mayBe.of('Job/index.md', file('Work/50/index.md'))).toEqual({ mayBe: ['id Work/50/index.md'] });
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
	expect(await mayBe.of('Site/0/index.html', file('Site/3/index.html'))).toEqual({ mayBe: ['id Site/3/index.html'] });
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
		expect(await ask()).toEqual({ mayBe: ['id Diary/monday.md'] });
		expect(await mayBe.of('New/two.md', { text: words(50, 'else') })).toEqual({ mayBe: [] });
		// Its name says so too, whichever other file has it.
		await went('Work/one.md', 'something else');
		mayBe.changed();
		expect(await ask()).toEqual({ mayBe: ['id Work/one.md', 'id Diary/monday.md'] });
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
		expect(await mayBe.of('Work/2026-12-24 b.md', { text: day('2026-12-24', 'the ring is under the stairs now') })).toEqual({ mayBe: ['id Secret/2026-12-24.md'] });
	});

	test('a table by its rows, a board by what is written on it', async () => {
		const board = (...said: string[]) => JSON.stringify({ nodes: said.map((text, i) => ({ id: `${i}`, type: 'text', text, x: 0, y: 0, width: 250, height: 60 })), edges: [] });
		await went('Plans/pay.csv', 'who,what\nBen,4100\nCarl,3900\n');
		await went('Plans/ideas.canvas', board('a boat for two', 'the island in June'));
		closeAll();
		await look();
		expect(await table('Plans/pay 2027.csv', 'who,what\nBen,4100\nCarl,3900\nEve,4000\n')).toEqual({ mayBe: ['id Plans/pay.csv'] });
		expect(await table('Plans/list.csv', 'one,two\nthree,four\n')).toEqual({ mayBe: [] });
		expect(await table('Work/plan.canvas', board('a boat for two', 'the island in June', 'and a tent'))).toEqual({ mayBe: ['id Plans/ideas.canvas'] });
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
		expect(await mayBe.of('Work/a.xlsx', file('pay'))).toEqual({ mayBe: ['id Plans/pay.xlsx'] });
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
	expect(await mayBe.of('Journal/2.csv', file('numbers'))).toEqual({ mayBe: ['id Diary/2.csv'] });
	// Known by another content since.
	await know('Diary/2.csv', 'of the phone');
	await mayBe.missing([], []);
	expect(await mayBe.of('Journal/2.csv', file('numbers'))).toEqual({ mayBe: ['id Diary/2.csv'] });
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

test('an access says nothing of it: its person’s files aren’t its to know of', async () => {
	await know('Plans/gift.csv', 'gift');
	missing.add('Plans/gift.csv');
	isAgent = true;
	expect(await mayBe.of('New/idea.csv', file('gift'))).toEqual({});
	expect(looks).toBe(0);
});

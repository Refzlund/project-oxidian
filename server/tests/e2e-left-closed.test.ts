import { afterEach, describe, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { commitAs, joinAgent, makeAgent, noteOf } from './agent-harness';
import { offline, online, snapshot, World, type TestDevice } from './harness';

/**
 * What the server alone makes of a file that somebody was kept from, deleted under one name and new under another, as any device may
 * send it that knows of no move. It stays closed there until its person shares it.
 */
let world: World;
let anna: TestDevice;
let ben: TestDevice;

async function start(): Promise<void> {
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
}
afterEach(() => world.stop());

const has = (d: TestDevice, part = '') => Object.keys(snapshot(d.fs)).filter((path) => !path.startsWith('.') && path.startsWith(part));
const held = async () => Object.fromEntries((await anna.engine.api.heldFiles()).map((f) => [f.path, f.reason]));
const marks = async () => (await anna.engine.api.pathSettings()).map((s) => `${s.kind} ${s.target}`).sort();
const listed = async () => new Map((await anna.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => [f.path, f]));

/** Commits as a plugin does that knows nothing of a move: what is at the old paths is deleted, and what is on Anna's disk goes up as new. */
async function sentAnew(from: string, to: (path: string) => string, { newFirst = false } = {}): Promise<void> {
	const files = [...(await listed()).values()].filter((f) => f.path.startsWith(from));
	const texts = new Map(files.map((f) => [f.path, anna.fs.files.get(f.path)!]));
	await offline(anna);
	const deletes: CommitOp[] = files.map((f) => ({ op: 'delete', fileId: f.fileId, base: f.version }));
	// (A second device of hers, as a store of the first one's would still know the files.)
	const other = await world.join(await anna.engine.api.invite('device'), 'Anna', "Anna's PC");
	const send = async () => {
		if (!newFirst) await other.engine.api.commit(deletes);
		for (const [path, file] of texts) other.fs.files.set(to(path), file);
		await online(other);
		if (newFirst) {
			await other.engine.syncNow();
			await other.engine.api.commit(deletes);
		}
	};
	await send();
	for (const path of texts.keys()) anna.fs.files.delete(path);
	await world.settle();
}

const DIARY = { 'Diary/1.md': 'plum on Monday, and a walk by the sea\n', 'Diary/2.csv': 'plum;anvil;the numbers of this week\n', 'Diary/2024/3.md': 'plum of last year, and what came of it\n' } as const;
const put = (files: Record<string, string>) => Object.entries(files).forEach(([path, text]) => anna.fs.put(path, text));

describe('a closed folder that comes again under another name', () => {
	for (const newFirst of [false, true])
		test(newFirst ? 'its new files told of first' : 'its deletes told of first', async () => {
			await start();
			await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
			put({ ...DIARY, 'Open/a.md': 'for everybody to read\n' });
			await world.settle();
			expect(has(ben)).toEqual(['Open/a.md']);
			await sentAnew('Diary/', (path) => path.replace('Diary/', 'Journal/'), { newFirst });
			expect([...(await listed()).keys()].sort()).toEqual(['Journal/1.md', 'Journal/2.csv', 'Journal/2024/3.md', 'Open/a.md']);
			expect(has(ben)).toEqual(['Open/a.md']);
			expect(await marks()).toContain('folder Journal');
			// It's a mark like any other: what comes into it later is closed, and she takes it off.
			world.devices[2].fs.put('Journal/new.md', 'written there later\n');
			await world.settle();
			expect(has(ben)).toEqual(['Open/a.md']);
			await anna.engine.api.setPathSetting('folder', 'Journal', null);
			await world.settle();
			expect(has(ben, 'Journal/')).toHaveLength(4);
		});

	test('into a folder with other files: each waits by itself, and its owner shares it', async () => {
		await start();
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		put({ ...DIARY, 'Open/a.md': 'for everybody to read\n' });
		await world.settle();
		world.server.advance(2 * 60 * 60_000);
		await sentAnew('Diary/', (path) => path.replace('Diary/', 'Open/'));
		expect(has(ben)).toEqual(['Open/a.md']);
		expect(await held()).toEqual({ 'Open/1.md': 'was-closed', 'Open/2.csv': 'was-closed' });
		// (The folder that was in it is one still, and closed as one.)
		expect(await marks()).toEqual(['folder Diary', 'folder Open/2024']);
		await anna.engine.api.release((await listed()).get('Open/1.md')!.fileId);
		await world.settle();
		expect(has(ben)).toEqual(['Open/1.md', 'Open/a.md']);
		expect(Object.keys(await held())).toEqual(['Open/2.csv']);
	});

	test('somebody invited afterwards gets none of it either', async () => {
		world = new World();
		anna = await world.setup('Anna');
		await online(anna);
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		put({ ...DIARY, 'Open/a.md': 'for everybody to read\n' });
		await world.settle();
		world.server.advance(2 * 60 * 60_000);
		await sentAnew('Diary/', (path) => path.replace('Diary/', 'Open/'));
		ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
		await online(ben);
		await world.settle();
		expect(has(ben)).toEqual(['Open/a.md']);
	});
});

describe('copied under another name, and then the old one deleted: its device looked, and nothing was missing there yet', () => {
	const text = 'plum for the birthday, and nobody knows yet\n';
	/** Both within the first moment of the new one, in which nobody has it. */
	const copied = async () => {
		put({ 'Plans/gift.md': text, 'Plans/a.md': 'open\n' });
		await world.settle();
		const { fileId, version } = (await listed()).get('Plans/gift.md')!;
		await anna.engine.api.setPathSetting('file', fileId, 'hidden');
		await anna.engine.api.commit([{ op: 'note', path: 'Plans/idea.md', update: noteOf(text), mtime: 1, mayBe: [] }], 0);
		await anna.engine.api.commit([{ op: 'delete', fileId, base: version }]);
		await world.settle();
		expect(await held()).toEqual({ 'Plans/idea.md': 'was-closed' });
	};

	test('it waits', async () => {
		await start();
		await copied();
		expect(has(ben)).toEqual(['Plans/a.md']);
	});

	test('for whoever is invited next, too', async () => {
		world = new World();
		anna = await world.setup('Anna');
		await online(anna);
		await copied();
		ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
		await online(ben);
		await world.settle();
		expect(has(ben)).toEqual(['Plans/a.md']);
	});
});

test('a file marked by itself that comes again under another name waits, also when that is days later', async () => {
	await start();
	put({ 'Plans/gift.md': 'plum for the birthday, and nobody knows yet\n', 'Plans/a.md': 'open\n' });
	await world.settle();
	await anna.engine.api.setPathSetting('file', (await listed()).get('Plans/gift.md')!.fileId, 'hidden');
	await world.settle();
	expect(has(ben)).toEqual(['Plans/a.md']);
	anna.fs.files.delete('Plans/gift.md');
	await world.settle();
	world.server.advance(5 * 24 * 60 * 60_000);
	anna.fs.put('Plans/idea.md', 'plum for the birthday, and nobody knows yet\n');
	await world.settle();
	expect(has(ben)).toEqual(['Plans/a.md']);
	expect(await held()).toEqual({ 'Plans/idea.md': 'was-closed' });
});

describe('a new file in a folder where Private ones wait under another name', () => {
	for (const [what, hours, isMarked, goes] of [
		['somebody has a file there: it goes up at once', 0, false, true],
		['one that nobody has was there long before: it goes up at once', 3, true, true],
		['one that nobody has came there just before: it waits too', 0, true, false]
	] as const)
		test(what, async () => {
			await start();
			await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
			put({ ...DIARY, 'Work/a.md': 'plum of work\n' });
			await world.settle();
			const known = await listed();
			if (isMarked) await anna.engine.api.setPathSetting('file', known.get('Work/a.md')!.fileId, 'hidden');
			world.server.advance(hours * 60 * 60_000);
			const { fileId, version } = known.get('Diary/1.md')!;
			await anna.engine.api.commit([{ op: 'delete', fileId, base: version }]);
			const make = async (path: string, text: string) => {
				await anna.engine.api.commit([{ op: 'note', path, update: noteOf(text), mtime: 1 }], 0);
				await world.settle();
			};
			await make('Work/1.md', DIARY['Diary/1.md']);
			await make('Work/new.md', 'nothing of the kind\n');
			expect(has(ben, 'Work/new')).toEqual(goes ? ['Work/new.md'] : []);
			expect(Object.keys(await held())).toEqual(goes ? ['Work/1.md'] : ['Work/1.md', 'Work/new.md']);
		});
});

describe('told by a device that says nothing of what is missing there', () => {
	const NEW = 'nothing of the kind, for everybody to read\n';
	const make = (path: string, text: string): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 });
	const gone = async (...paths: string[]) => {
		const known = await listed();
		await anna.engine.api.commit(paths.map((path): CommitOp => ({ op: 'delete', fileId: known.get(path)!.fileId, base: known.get(path)!.version })));
		await world.settle();
	};
	async function closedDiary(more: Record<string, string> = {}): Promise<void> {
		await start();
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		put({ ...DIARY, 'Open/a.md': 'open\n', ...more });
		await world.settle();
		await offline(anna);
	}

	test('new files first, one of them no old one, and some of the old ones stay: it waits with the others', async () => {
		await closedDiary();
		await anna.engine.api.commit([make('Journal/1.md', DIARY['Diary/1.md']), make('Journal/new.md', NEW), make('Open/new.md', NEW)], 0);
		await gone('Diary/1.md');
		expect(has(ben)).toEqual(['Open/a.md', 'Open/new.md']);
		expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Journal/new.md']);
	});

	test('a note that came empty and was written then', async () => {
		await closedDiary();
		const other = await world.join(await anna.engine.api.invite('device'), 'Anna', "Anna's PC");
		await online(other);
		await anna.engine.api.commit([make('Open/week.md', '')], 0);
		await other.engine.syncNow();
		other.fs.put('Open/week.md', DIARY['Diary/1.md']);
		await other.engine.syncNow();
		await gone('Diary/1.md');
		expect(has(other, 'Open/')).toEqual(['Open/a.md', 'Open/week.md']);
		expect(has(ben)).toEqual(['Open/a.md']);
		expect(await held()).toEqual({ 'Open/week.md': 'was-closed' });
	});

	test('the old one goes only when others have the new one: they keep it', async () => {
		await closedDiary();
		await anna.engine.api.commit([make('Open/1.md', DIARY['Diary/1.md'])], 0);
		world.server.advance(60_000);
		await world.settle();
		expect(has(ben)).toEqual(['Open/1.md', 'Open/a.md']);
		await gone('Diary/1.md');
		expect(has(ben)).toEqual(['Open/1.md', 'Open/a.md']);
		expect(await held()).toEqual({});
	});

	test('all of it goes to a folder in which somebody else has a file: that one isn’t marked', async () => {
		await closedDiary();
		ben.fs.put('Journal/his.md', 'a file of Ben\n');
		await world.settle();
		await gone(...Object.keys(DIARY));
		await anna.engine.api.commit([make('Journal/1.md', DIARY['Diary/1.md']), make('Journal/2024/3.md', DIARY['Diary/2024/3.md'])], 0);
		await world.settle();
		expect(await marks()).not.toContain('folder Journal');
		expect(has(ben)).toEqual(['Journal/his.md', 'Open/a.md']);
	});
});

test('a mark that was taken off isn’t set again when one more file goes there, moved where nobody saw it', async () => {
	// (In a vault nobody else is in yet: who has a file there says that it isn’t closed.)
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	put({ ...DIARY, 'Open/a.md': 'open\n' });
	await world.settle();
	await sentAnew('Diary/', (path) => path.replace('Diary/', 'Journal/'));
	expect(await marks()).toContain('folder Journal');
	await anna.engine.api.setPathSetting('folder', 'Journal', null);
	await world.settle();
	const pc = world.devices[1];
	pc.fs.put('Diary/later.md', 'plum, and one that came only later\n');
	await world.settle();
	const later = (await listed()).get('Diary/later.md')!;
	await offline(pc);
	await pc.engine.api.commit([{ op: 'rename', fileId: later.fileId, to: 'Journal/later.md', base: later.version, unseen: true }]);
	await world.settle();
	expect(await marks()).not.toContain('folder Journal');
	ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	await world.settle();
	expect(has(ben, 'Journal/')).toEqual(['Journal/1.md', 'Journal/2.csv', 'Journal/2024/3.md']);
	expect(await held()).toEqual({ 'Journal/later.md': 'was-closed' });
});

test('a name counts longer than the hour while the others of its folder go on coming', async () => {
	await start();
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	put({ 'Diary/1.md': DIARY['Diary/1.md'], 'Diary/list.md': 'plum\n', 'Diary/stays.md': 'plum\n' });
	await world.settle();
	const known = await listed();
	await anna.engine.api.commit(['Diary/1.md', 'Diary/list.md'].map((path): CommitOp => ({ op: 'delete', fileId: known.get(path)!.fileId, base: known.get(path)!.version })));
	const make = (path: string, text: string) => anna.engine.api.commit([{ op: 'note', path, update: noteOf(text), mtime: 1 }], 0);
	world.server.advance(50 * 60_000);
	await make('Journal/1.md', DIARY['Diary/1.md']);
	world.server.advance(50 * 60_000);
	await make('Log/list.md', 'plum, and written to since\n');
	await world.settle();
	expect(has(ben)).toEqual([]);
	expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Log/list.md']);
});

describe('what says nothing of the file it was', () => {
	const TEMPLATE = '# Today\n\n- [ ] what is to be done today\n- [ ] what came of it\n';

	test('an empty note, a few bytes, a template that others read', async () => {
		await start();
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		put({ 'Diary/empty.md': '', 'Diary/few.canvas': '{}', 'Diary/day.md': TEMPLATE, 'Diary/stays.md': 'plum\n', 'Work/monday.md': TEMPLATE });
		await world.settle();
		for (const name of ['empty.md', 'few.canvas', 'day.md']) anna.fs.files.delete(`Diary/${name}`);
		await world.settle();
		put({ 'Work/new.md': '', 'Work/board.canvas': '{}', 'Work/tuesday.md': TEMPLATE });
		await world.settle();
		expect(await held()).toEqual({});
		expect(has(ben)).toEqual(['Work/board.canvas', 'Work/monday.md', 'Work/new.md', 'Work/tuesday.md']);
	});

	test('a name, once the hour is over', async () => {
		await start();
		await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
		put({ 'Diary/list.md': 'plum\n', 'Diary/stays.md': 'plum\n' });
		await world.settle();
		anna.fs.files.delete('Diary/list.md');
		await world.settle();
		put({ 'Work/list.md': 'bread\n' });
		await world.settle();
		expect(await held()).toEqual({ 'Work/list.md': 'was-closed' });
		anna.fs.files.delete('Work/list.md');
		await world.settle();
		world.server.advance(61 * 60_000);
		put({ 'Work/again/list.md': 'milk\n' });
		await world.settle();
		// (The one that waited was closed itself when it went.)
		expect(has(ben)).toEqual(['Work/again/list.md']);
	});

	test('a file that was open before', async () => {
		await start();
		put({ 'Open/a.md': 'for everybody to read, whatever it is called\n', 'Open/stays.md': 'open\n' });
		await world.settle();
		anna.fs.files.delete('Open/a.md');
		await world.settle();
		put({ 'Other/a.md': 'for everybody to read, whatever it is called\n' });
		await world.settle();
		expect(has(ben)).toEqual(['Open/stays.md', 'Other/a.md']);
		expect(await held()).toEqual({});
	});
});

test('she takes the mark off the new folder: the next file from the old one is no reason to set it again', async () => {
	await start();
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	const { 'Diary/2.csv': _, ...notes } = DIARY;
	const more = { ...notes, 'Diary/4.md': 'plum, and one more that comes only later\n', 'Diary/5.md': 'plum, and the one that says what folder it is\n' };
	put({ ...more, 'Open/a.md': 'open\n' });
	await world.settle();
	const send = (ops: CommitOp[]) => anna.engine.api.commit(ops);
	const made = (path: keyof typeof more): CommitOp => ({ op: 'note', path: path.replace('Diary/', 'Journal/'), update: noteOf(more[path]), mtime: 1 });
	const went = [...(await listed()).values()].filter((f) => f.path.startsWith('Diary/'));
	await send(went.map((f) => ({ op: 'delete', fileId: f.fileId, base: f.version })));
	await send([made('Diary/1.md'), made('Diary/2024/3.md')]);
	await world.settle();
	// (Half of it says nothing yet: they wait one by one.)
	expect(await marks()).toEqual(['folder Diary']);
	expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Journal/2024/3.md']);
	await send([made('Diary/5.md')]);
	await world.settle();
	expect(await marks()).toContain('folder Journal');
	expect(await held()).toEqual({});
	expect(has(ben)).toEqual(['Open/a.md']);
	await anna.engine.api.setPathSetting('folder', 'Journal', null);
	await world.settle();
	expect(has(ben, 'Journal/')).toEqual(['Journal/1.md', 'Journal/2024/3.md', 'Journal/5.md']);
	await send([made('Diary/4.md')]);
	await world.settle();
	expect(await marks()).not.toContain('folder Journal');
	expect(has(ben, 'Journal/')).toEqual(['Journal/1.md', 'Journal/2024/3.md', 'Journal/4.md', 'Journal/5.md']);
	expect(await held()).toEqual({});
});

test('an AI access that was given nothing closed makes a file like any other, whatever went before', async () => {
	await start();
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	put({ ...DIARY, 'Diary/stays.md': 'plum\n', 'Site/a.md': 'open\n' });
	await world.settle();
	anna.fs.files.delete('Diary/1.md');
	await world.settle();
	const made = await makeAgent(anna, 'Claude', [{ path: 'Site', level: 'edit' }]);
	const agent = await joinAgent(world, made);
	const update = noteOf(DIARY['Diary/1.md']);
	const answers = await commitAs(world, agent, ...['Site/1.md', 'Site/other.md'].map((path) => ({ op: 'note' as const, path, update, mtime: 1 })));
	// Neither its answer nor anything it's told says that there was a file like this one.
	expect(answers.map((answer) => (answer.ok ? Object.keys(answer).sort() : answer.code))).toEqual([['fileId', 'ok', 'version'], ['fileId', 'ok', 'version']]);
	await world.settle();
	expect(has(ben)).toEqual(['Site/1.md', 'Site/a.md', 'Site/other.md']);
	expect(await held()).toEqual({});
});

test('a note that says itself that it is Private is no question under another name', async () => {
	await start();
	put({ 'Work/a.md': '---\nPrivate: true\n---\nplum and what else there is to say\n', 'Work/b.md': 'open\n' });
	await world.settle();
	await sentAnew('Work/a.md', () => 'Work/c.md');
	expect(await held()).toEqual({});
	expect(has(ben)).toEqual(['Work/b.md']);
});

test('what was written down goes after its thirty days', async () => {
	await start();
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	put({ ...DIARY, 'Diary/stays.md': 'plum\n' });
	await world.settle();
	anna.fs.files.delete('Diary/2.csv');
	await world.settle();
	world.server.advance(31 * 24 * 60 * 60_000);
	world.server.core(world.vault).collectGarbage();
	put({ 'Work/2.csv': DIARY['Diary/2.csv'] });
	await world.settle();
	expect(has(ben)).toEqual(['Work/2.csv']);
});

/** Cloudflare counts each row that is read, 5 million a day on its free plan: what is asked at every delete may not read all files, nor all that went. */
test('a Private folder renamed, new files first: nothing reads every file, nor everything that was deleted', async () => {
	await start();
	await anna.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	put({ ...DIARY, 'Work/a.md': 'open\n', 'Work/b.csv': 'open,1\n' });
	await world.settle();
	const files = [...(await listed()).values()].filter((f) => f.path.startsWith('Diary/'));
	const { sql } = world.server.core(world.vault) as unknown as { sql: Sql };
	const all = sql.all;
	const asked = new Map<string, unknown[]>();
	sql.all = ((query: string, ...args: never[]) => (asked.set(query, args), all.call(sql, query, ...args))) as Sql['all'];
	await sentAnew('Diary/', (path) => path.replace('Diary/', 'Journal/'), { newFirst: true });
	await anna.engine.api.closed(files.map((f) => f.fileId));
	sql.all = all;
	const plans = [...asked]
		.filter(([query]) => /\bleft_closed\b|came_from c/.test(query))
		.flatMap(([query, args]) => (all.call(sql, `EXPLAIN QUERY PLAN ${query}`, ...(args as never[])) as { detail: string }[]).map(({ detail }) => ({ detail, query })));
	// (Seen at all: the files in their first wait, and what a device asks of those that went.)
	expect(plans.filter(({ detail }) => /INDEX (access_loosen|files_wait_device)/.test(detail))).toHaveLength(2);
	expect(plans.filter(({ detail }) => detail.includes('INDEX left_closed_path')).length).toBeGreaterThan(0);
	// A SCAN is every row, by way of an index too. By its person alone, `left_closed` is a month of deletes.
	expect(plans.filter(({ detail }) => /^SCAN|left_closed USING PRIMARY KEY \(person=\?\)$/.test(detail))).toEqual([]);
});

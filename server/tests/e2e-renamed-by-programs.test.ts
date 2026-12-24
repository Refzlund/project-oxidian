import { afterEach, describe, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import { textHash } from '../src/core/text-hash';
import { noteOf } from './agent-harness';
import { offline, online, type TestDevice } from './harness';
import { at, ben, closed, cut, DIARY, fromHere, held, hide, hideFile, ids, listed, marks, move, OPEN, pc, phone, put, rename, start, stop, texts, tell, told, toldBen, under, world } from './renaming';

/**
 * What another program does to files while Oxidian runs, and what can't be told for certain. Whoever was kept from a file goes on being
 * kept from it; nobody loses a file they have; and what waits, or was marked, is told and listed, and can be ended.
 */
afterEach(stop);

const GIFT = 'plum for her birthday, a surprise, and nobody knows of it\n';
/** How many rows the server has of what it writes down. */
const rows = () => {
	const { sql } = world.server.core(world.vault) as unknown as { sql: { all<T>(text: string): T[] } };
	return Object.fromEntries(['left_closed', 'came_from', 'came_closed'].map((table) => [table, sql.all(`SELECT 1 FROM ${table}`).length]));
};
/** Nothing of hers that was closed reached him. */
const nothingTold = () => expect(toldBen()).not.toContain('plum');

describe('one Private file gets another name', () => {
	for (const kind of ['md', 'csv'])
		for (const first of ['made', 'gone'] as const)
			test(`${kind}, and it’s told as ${first === 'made' ? 'made, then as gone' : 'gone, then as made'}`, async () => {
				await start({ [`Plans/gift.${kind}`]: GIFT, 'Plans/a.md': 'for all\n' });
				await hideFile(`Plans/gift.${kind}`);
				await world.settle();
				fromHere();
				move(`Plans/gift.${kind}`, `Plans/idea.${kind}`);
				await tell([`Plans/gift.${kind}`], [`Plans/idea.${kind}`], first);
				expect(at(ben)).toEqual(['Plans/a.md']);
				nothingTold();
				expect(await held()).toEqual({ [`Plans/idea.${kind}`]: 'was-closed' });
				expect(told).toBe(1);
			});
});

describe('the network is away, and it’s done meanwhile', () => {
	for (const [what, made] of [
		['nothing else happens', {}],
		['a file in it is written to elsewhere', { 'Diary/2.csv': 'plum;phone\n' }],
		['a note in it is written to elsewhere', { 'Diary/1.md': 'plum on Monday\nand the phone\n' }],
		['a file is made in a new folder of it elsewhere', { 'Diary/2025/phone.md': 'plum of the phone\n' }]
	] as const)
		test(what, async () => {
			await start({ ...DIARY, ...OPEN });
			await hide('Diary');
			await world.settle();
			fromHere();
			const back = await cut();
			rename('Diary', 'Journal');
			await tell(Object.keys(DIARY), Object.keys(under(DIARY, 'Diary', 'Journal')), 'gone');
			put({ 'Journal/new.md': 'plum written meanwhile\n' });
			await tell([], ['Journal/new.md'], 'made');
			put(made, phone);
			await world.settle();
			await back();
			expect(at(ben)).toEqual(Object.keys(OPEN));
			nothingTold();
			expect(texts(pc)).toEqual({ ...under({ ...DIARY, ...made }, 'Diary', 'Journal'), 'Journal/new.md': 'plum written meanwhile\n', ...OPEN });
			expect(await marks()).toEqual(['Journal']);
			expect(await held()).toEqual({});
		});
});

describe('files of one name, and one of their folders Private', () => {
	const PROJECTS = { 'Work/A/README.md': 'about project A, for the team\n', 'Work/A/plan.md': 'plan of A\n', 'Work/B/README.md': 'about project B, for the team\n', 'Work/B/plan.md': 'plan of B\n', 'Work/Me/README.md': 'plum, my own things\n', 'Work/Me/pay.md': 'plum pay\n' };
	const now = under(PROJECTS, 'Work', 'Job');
	const forBen = Object.keys(now).filter((path) => !path.startsWith('Job/Me/'));

	for (const first of ['gone', 'made'] as const)
		test(`the folder above them gets another name, ${first} told first`, async () => {
			await start(PROJECTS);
			await hide('Work/Me');
			await world.settle();
			world.server.advance(3 * 60 * 60_000);
			fromHere();
			rename('Work', 'Job');
			await tell(Object.keys(PROJECTS), Object.keys(now), first);
			expect(at(ben)).toEqual(forBen);
			nothingTold();
			expect(await marks()).toEqual(['Job/Me', 'Work/Me']);
			expect(await listed()).toEqual({ files: [], folders: [{ folder: 'Job/Me', was: 'Work/Me' }] });
		});

	for (const first of ['gone', 'made'] as const)
		test(`by a device that says nothing of what is missing there, ${first} told first`, async () => {
			await start(PROJECTS);
			await hide('Work/Me');
			await world.settle();
			world.server.advance(3 * 60 * 60_000);
			await offline(pc);
			fromHere();
			const files = [...(await ids(phone))];
			const tells = [
				files.map(([fileId]): CommitOp => ({ op: 'delete', fileId, base: 1 })),
				Object.entries(now).map(([path, text]): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 }))
			];
			for (const ops of first === 'gone' ? tells : tells.reverse()) await phone.engine.api.commit(ops, 0);
			await world.settle();
			expect(at(ben)).toEqual(forBen);
			nothingTold();
			expect(await marks()).toEqual(['Job/Me', 'Work/Me']);
			expect((await listed()).files).toEqual([]);
		});

	test('one text in an open folder and in a Private one: what was open is, and the other isn’t', async () => {
		const list = 'What to bring: a tent, a lamp, and something warm to wear\n';
		const files = { 'Work/A/list.md': list, 'Work/A/plan.md': 'plan of A\n', 'Work/Me/list.md': list, 'Work/Me/pay.md': 'plum pay, and from whom\n' };
		await start(files);
		await hide('Work/Me');
		await world.settle();
		await offline(pc);
		fromHere();
		await phone.engine.api.commit([...(await ids(phone))].map(([fileId]): CommitOp => ({ op: 'delete', fileId, base: 1 })));
		await phone.engine.api.commit(Object.entries(under(files, 'Work', 'Job')).map(([path, text]): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 })), 0);
		await world.settle();
		expect(at(ben)).toEqual(['Job/A/list.md', 'Job/A/plan.md']);
		nothingTold();
		expect(await marks()).toEqual(['Job/Me', 'Work/Me']);
		expect((await listed()).files).toEqual([]);
	});

	test('sixty of them, more than a device lists: the closed one is among them', async () => {
		const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Work/${i + 10}/index.md`, i === 59 ? 'plum in the last index, and what is in it\n' : `the index of number ${i}, with what is in it\n`]));
		await start({ ...many, 'Work/20/more.md': 'of the twentieth\n' });
		await hide('Work/69');
		await world.settle();
		world.server.advance(3 * 60 * 60_000);
		fromHere();
		rename('Work', 'Job');
		// (Each written to as well: what they hold says nothing, and of the name there are too many.)
		for (const [path, text] of Object.entries(under(many, 'Work', 'Job'))) put({ [path]: `${text}written to\n` });
		await tell(Object.keys(many), Object.keys(under(many, 'Work', 'Job')), 'made');
		nothingTold();
		expect(at(ben)).not.toContain('Job/69/index.md');
		expect(Object.keys(await held())).toContain('Job/69/index.md');
		expect(await marks()).toEqual(['Work/69']);
	});

	test('more of a name went than the server looks at: a new one waits for everybody', async () => {
		const name = (i: number) => `Carl/${i}/index.md`;
		const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [name(i), `index ${i} of what Carl isn’t to know\n`]));
		await start({ ...many, 'Ben/index.md': 'plum for Ben\n', ...OPEN });
		const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await pc.engine.api.setRules([
			{ id: 'c', filter: 'file.inFolder("Carl")', who: [carl.info.personId], level: 'hidden' },
			{ id: 'b', filter: 'file.inFolder("Ben")', who: [ben.info.personId], level: 'hidden' }
		]);
		await world.settle();
		const known = new Map([...(await ids(phone))].map(([fileId, path]) => [path, fileId]));
		for (const paths of [Object.keys(many), ['Ben/index.md']]) {
			await phone.engine.api.commit(paths.map((path): CommitOp => ({ op: 'delete', fileId: known.get(path)!, base: 1 })));
			world.server.advance(1_000);
		}
		await phone.engine.api.commit([{ op: 'note', path: 'Work/index.md', update: noteOf('one that was written to\n'), mtime: 1 }], 0);
		await world.settle();
		expect(at(ben)).not.toContain('Work/index.md');
		expect(at(carl as TestDevice)).not.toContain('Work/index.md');
		expect(await held()).toEqual({ 'Work/index.md': 'was-closed' });
	});

	test('a device that has more closed ones than it can list: it waits for everybody; but no more of open ones does that', async () => {
		await start({ ...DIARY, ...OPEN });
		const carl = (await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl')) as TestDevice;
		await online(carl);
		await pc.engine.api.setRules([{ id: 'c', filter: 'file.inFolder("Diary")', who: [carl.info.personId], level: 'hidden' }]);
		await world.settle();
		const known = new Map([...(await ids(pc))].map(([fileId, path]) => [path, fileId]));
		const make = (path: string, mayBe: string[], mayBeMore?: boolean) => pc.engine.api.commit([{ op: 'note', path, update: noteOf(`${path}, new\n`), mtime: 1, mayBe, mayBeMore }]);
		await make('Work/1.md', [], true);
		await make('Work/2.md', [known.get(Object.keys(OPEN)[0])!], true);
		await make('Work/3.md', [known.get(Object.keys(DIARY)[0])!]);
		await make('Work/4.md', [known.get(Object.keys(DIARY)[0])!], true);
		await world.settle();
		const [forBen, forCarl] = [ben, carl].map((device) => at(device).filter((path) => path.startsWith('Work/')));
		expect(forBen).toEqual(['Work/1.md', 'Work/2.md', 'Work/3.md']);
		expect(forCarl).toEqual(['Work/1.md', 'Work/2.md']);
		expect(Object.keys(await held())).toEqual(['Work/3.md', 'Work/4.md']);
	});

	test('a new project within the hour, with a file of the name of one that went', async () => {
		await start({ 'Private/try/README.md': 'plum try, and how it went\n', 'Private/stays.md': 'plum\n', ...OPEN });
		await hide('Private');
		await world.settle();
		pc.fs.files.delete('Private/try/README.md');
		await tell(['Private/try/README.md'], [], 'gone');
		world.server.advance(30 * 60_000);
		const made = { 'Work/site/README.md': 'The site of the team, all are welcome to write here\n', 'Work/site/a.md': 'first page\n' };
		put(made);
		await tell([], Object.keys(made), 'made');
		put({ 'Work/site/b.md': 'second page, a day later\n' });
		await world.settle();
		expect(await marks()).toEqual(['Private']);
		expect(await held()).toEqual({ 'Work/site/README.md': 'was-closed' });
		expect(at(ben)).toEqual([...Object.keys(OPEN), 'Work/site/a.md', 'Work/site/b.md']);
		expect(told).toBe(1);
	});
});

describe('what somebody has stays theirs', () => {
	test('she copies a Private file to where others see it, and deletes the old one later', async () => {
		await start({ 'Private/plan.md': 'The plan, which is for everybody from now on\n', 'Private/stays.md': 'plum\n', 'Private/Untitled.canvas': '{}', ...OPEN });
		await hide('Private');
		await world.settle();
		const copies = { 'Open/plan.md': 'The plan, which is for everybody from now on\n', 'Open/Untitled.canvas': '{}' };
		put(copies);
		await tell([], Object.keys(copies), 'made');
		const has = [...Object.keys(OPEN), ...Object.keys(copies)].sort();
		expect(at(ben)).toEqual(has);
		world.server.advance(5 * 60_000);
		for (const path of ['Private/plan.md', 'Private/Untitled.canvas']) pc.fs.files.delete(path);
		await tell(['Private/plan.md', 'Private/Untitled.canvas'], [], 'gone');
		expect(at(ben)).toEqual(has);
		expect(await held()).toEqual({});
		expect(told).toBe(0);
	});

	test('a Private folder and an open one are put together in a new one: each file is as open as it was', async () => {
		await start({ ...DIARY, 'Trip/x.md': 'open x\n', 'Trip/y.md': 'open y\n', ...OPEN });
		await hide('Diary');
		await world.settle();
		const before = await ids();
		await closed(() => {
			rename('Diary', 'All');
			rename('Trip', 'All');
		});
		expect(at(ben)).toEqual(['All/x.md', 'All/y.md', ...Object.keys(OPEN)]);
		nothingTold();
		expect([...(await ids()).keys()].sort()).toEqual([...before.keys()].sort());
		expect(await marks()).toEqual(['Diary']);
		expect(Object.keys(await held())).toEqual(Object.keys(under(DIARY, 'Diary', 'All')));
		expect(told).toBeGreaterThan(0);
	});

	for (const mode of ['skip', 'demand'] as const)
		test(`an open file is put into a Private folder that gets another name, and some of that ${mode === 'skip' ? 'isn’t kept on this device' : 'is only downloaded there when it’s opened'}`, async () => {
			await start(OPEN);
			await hide('Diary');
			await phone.engine.setDeviceMode('Diary/2024', mode);
			put(DIARY);
			await world.settle();
			expect(phone.engine.placeholders()).toHaveLength(mode === 'skip' ? 0 : 2);
			const before = await ids();
			fromHere();
			await offline(phone);
			rename('Diary', 'Journal', phone);
			move('Open/a.md', 'Journal/a.md', phone);
			await online(phone);
			await world.settle();
			expect(at(ben)).toEqual(['Journal/a.md', 'Open/b.csv']);
			nothingTold();
			expect([...(await ids()).keys()].sort()).toEqual([...before.keys()].sort());
			expect(await marks()).toEqual(['Diary']);
			expect(Object.keys(await held())).toEqual(Object.keys(under(DIARY, 'Diary', 'Journal')));
		});

	test('one can read what the file holds elsewhere, another can’t: it opens to the first alone', async () => {
		const plan = 'plum;for;her;birthday;a;surprise;and;nobody;knows\n';
		await start({ 'Plans/gift.csv': plan, 'ForCarl/gift.csv': plan, ...OPEN });
		const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("ForCarl")', who: [ben.info.personId], level: 'hidden' }]);
		await hideFile('Plans/gift.csv');
		await world.settle();
		world.server.advance(3 * 60 * 60_000);
		await world.settle();
		fromHere();
		pc.fs.files.delete('Plans/gift.csv');
		await tell(['Plans/gift.csv'], [], 'gone');
		put({ 'Open/idea.csv': plan });
		await tell([], ['Open/idea.csv'], 'made');
		expect(at(ben)).toEqual(Object.keys(OPEN));
		nothingTold();
		expect(at(carl)).toEqual(['ForCarl/gift.csv', 'Open/a.md', 'Open/b.csv', 'Open/idea.csv']);
		expect(await held()).toEqual({ 'Open/idea.csv': 'was-closed' });
	});
});

describe('a Private file is put over an open one', () => {
	const FILES = { 'Diary/a.md': 'plum, what is in the diary and nowhere else\n', 'Diary/b.csv': 'plum;what;is;in;the;diary\n', 'Diary/c.md': 'plum c\n' };
	const over = () => {
		move('Diary/a.md', 'Open/a.md');
		move('Diary/b.csv', 'Open/b.csv');
	};
	const paths = [['Diary/a.md', 'Diary/b.csv'], ['Open/a.md', 'Open/b.csv']] as const;

	for (const how of ['closed', 'open, the old one told first', 'open, the new one told first'])
		test(`her own is replaced, and the other waits in its place: Obsidian ${how}`, async () => {
			await start({ ...FILES, ...OPEN });
			await hide('Diary');
			await world.settle();
			fromHere();
			if (how === 'closed') await closed(over);
			else {
				over();
				await tell(...paths, how.includes('old one told') ? 'gone' : 'made');
			}
			expect(at(ben)).toEqual([]);
			nothingTold();
			expect(texts(phone)).toEqual({ 'Diary/c.md': 'plum c\n', 'Open/a.md': FILES['Diary/a.md'], 'Open/b.csv': FILES['Diary/b.csv'] });
			expect(await held()).toEqual({ 'Open/a.md': 'was-closed', 'Open/b.csv': 'was-closed' });
			// What was there is among her deleted files.
			expect((await pc.engine.api.deletedFiles()).map((f) => f.path)).toEqual(expect.arrayContaining(['Open/a.md', 'Open/b.csv']));
		});

	test('somebody else’s stays as it is for everybody, and hers waits beside it', async () => {
		await start(FILES);
		await hide('Diary');
		put(OPEN, ben);
		await world.settle();
		await closed(over);
		expect(texts(ben)).toEqual(OPEN);
		nothingTold();
		const hers = { 'Diary/c.md': 'plum c\n', 'Open/a 2.md': FILES['Diary/a.md'], 'Open/b 2.csv': FILES['Diary/b.csv'], ...OPEN };
		expect(texts(pc)).toEqual(hers);
		expect(texts(phone)).toEqual(hers);
		expect(await held()).toEqual({ 'Open/a 2.md': 'was-closed', 'Open/b 2.csv': 'was-closed' });
	});

	test('whether others can read that elsewhere is asked anew each time', async () => {
		await start({ ...FILES, 'Open/same.md': FILES['Diary/a.md'], ...OPEN });
		await hide('Diary');
		await world.settle();
		const known = new Map([...(await ids())].map(([fileId, path]) => [path, fileId]));
		const text = FILES['Diary/a.md'];
		const asked = async () => pc.engine.api.over(known.get('Open/a.md')!, { hash: await textHash(text), size: text.length, mayBe: [known.get('Diary/a.md')!] });
		expect(await asked()).toBe('edit');
		await hideFile('Open/same.md');
		expect(await asked()).toBe('replace');
	});

	test('an open one over another is an edit like any other', async () => {
		await start({ 'Open/new.md': 'the new list, for everybody to use from now on\n', ...OPEN });
		await closed(() => move('Open/new.md', 'Open/a.md'));
		expect(texts(ben)).toEqual({ 'Open/a.md': 'the new list, for everybody to use from now on\n', 'Open/b.csv': OPEN['Open/b.csv'] });
		expect(await held()).toEqual({});
	});
});

describe('a folder that can’t be told as a whole', () => {
	test('some of it isn’t kept on this device: what is new in it waits too', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		await pc.engine.setDeviceMode('Diary/2024', 'skip');
		await world.settle();
		fromHere();
		const kept = { 'Diary/1.md': DIARY['Diary/1.md'], 'Diary/2.csv': DIARY['Diary/2.csv'] };
		rename('Diary', 'Journal');
		await tell(Object.keys(kept), Object.keys(under(kept, 'Diary', 'Journal')), 'gone');
		put({ 'Journal/new.md': 'plum written meanwhile\n' });
		await tell([], ['Journal/new.md'], 'made');
		expect(at(ben)).toEqual(Object.keys(OPEN));
		nothingTold();
		expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Journal/2.csv', 'Journal/new.md']);
	});

	test('what is new in it waits until she shares the others, and no longer', async () => {
		await start({ ...DIARY, 'Diary/stays.md': 'plum stays\n', ...OPEN });
		await hide('Diary');
		await world.settle();
		const some = { 'Diary/1.md': DIARY['Diary/1.md'], 'Diary/2.csv': DIARY['Diary/2.csv'] };
		rename('Diary', 'Journal');
		for (const path of ['Journal/stays.md', 'Journal/2024/3.md', 'Journal/2024/4.png']) move(path, path.replace('Journal', 'Diary'));
		await tell(Object.keys(some), Object.keys(under(some, 'Diary', 'Journal')), 'gone');
		const make = async (path: string) => {
			put({ [path]: `${path}, written later\n` });
			await tell([], [path], 'made');
		};
		await make('Journal/one.md');
		expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Journal/2.csv', 'Journal/one.md']);
		for (const { fileId } of (await pc.engine.api.held()).files) await pc.engine.api.release(fileId);
		await world.settle();
		await make('Journal/two.md');
		expect(await held()).toEqual({});
		expect(at(ben)).toEqual(['Journal/1.md', 'Journal/2.csv', 'Journal/one.md', 'Journal/two.md', ...Object.keys(OPEN)]);
	});

	test('one that a rule closes by its place, in one that gets another name: closed as a whole there too', async () => {
		await start({ 'Life/Diary/1.md': 'plum one\n', 'Life/Diary/2.csv': 'plum;two\n', 'Life/c.md': 'for all, too\n', ...OPEN });
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Life/Diary")', who: 'everyone', level: 'hidden' }]);
		await world.settle();
		await closed(() => {
			rename('Life', 'Me');
			put({ 'Me/Diary/new.md': 'plum new\n' });
		});
		expect(at(ben)).toEqual(['Me/c.md', ...Object.keys(OPEN)]);
		nothingTold();
		expect(await marks()).toEqual(['Me/Diary']);
		expect(await listed()).toEqual({ files: [], folders: [{ folder: 'Me/Diary', was: 'Life/Diary' }] });
	});
});

describe('what she is told, and how it ends', () => {
	test('a large folder: one mark, and nothing else in the list', async () => {
		const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`Diary/${i % 7}/${i}.md`, `plum ${i}\n`]));
		await start({ ...many, ...OPEN });
		await hide('Diary');
		await world.settle();
		fromHere();
		rename('Diary', 'Journal');
		await tell(Object.keys(many), Object.keys(under(many, 'Diary', 'Journal')), 'made');
		expect(at(ben)).toEqual(Object.keys(OPEN));
		nothingTold();
		expect(await marks()).toEqual(['Diary', 'Journal']);
		expect(await listed()).toEqual({ files: [], folders: [{ folder: 'Journal', was: 'Diary' }] });
		expect(told).toBeGreaterThan(0);
		// One press takes all of it back.
		await pc.engine.api.setPathSetting('folder', 'Journal', null);
		await world.settle();
		expect(at(ben)).toHaveLength(252);
		expect(await listed()).toEqual({ files: [], folders: [] });
		put({ 'Journal/8/new.md': 'written there later\n' });
		await tell([], ['Journal/8/new.md'], 'made');
		expect(at(ben)).toContain('Journal/8/new.md');
	}, 60_000);

	test('she keeps the mark: it’s her own then, and not in the list any more', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		await closed(() => rename('Diary', 'Journal'));
		expect((await listed()).folders).toEqual([{ folder: 'Journal', was: 'Diary' }]);
		await hide('Journal');
		expect((await listed()).folders).toEqual([]);
		expect(await marks()).toEqual(['Journal']);
	});

	test('a picture that only a Private note shows is in a folder with another name: there is nothing to tell', async () => {
		await start({ 'Diary/1.md': '![[secret.png]]\nplum\n', 'Pictures/secret.png': 'PNG plum secret', ...OPEN });
		await hide('Diary');
		await world.settle();
		await closed(() => rename('Pictures', 'Photos'));
		expect(at(ben)).toEqual(Object.keys(OPEN));
		expect(await listed()).toEqual({ files: [], folders: [] });
		expect(told).toBe(0);
	});

	test('somebody else moves files of hers: she is told, and they aren’t', async () => {
		await start({ 'Team/x.csv': 'plum;team;and;what;it;does\n', 'Team/y.md': 'plum of the team and what it does\n', ...OPEN });
		const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team")', who: [carl.info.personId], level: 'hidden' }]);
		await world.settle();
		let toldHim = 0;
		ben.engine.on('waits-to-be-shared', () => void toldHim++);
		await offline(ben);
		rename('Team', 'Group', ben);
		await online(ben);
		await world.settle();
		expect(at(carl as TestDevice)).toEqual(Object.keys(OPEN));
		expect(at(ben)).toEqual(['Group/x.csv', 'Group/y.md', ...Object.keys(OPEN)]);
		expect(Object.keys(await held())).toEqual(['Group/x.csv', 'Group/y.md']);
		expect(toldHim).toBe(0);
		expect(told).toBeGreaterThan(0);
	});

	test('somebody else moves one of hers with a device that says nothing of what is missing there', async () => {
		await start({ 'Team/y.md': 'plum of the team and what it does\n', ...OPEN });
		const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
		await online(carl);
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team")', who: [carl.info.personId], level: 'hidden' }]);
		await world.settle();
		await offline(ben);
		const [fileId] = [...(await ids())].find(([, path]) => path === 'Team/y.md')!;
		await ben.engine.api.commit([{ op: 'note', path: 'Group/z.md', update: noteOf('plum of the team and what it does\n'), mtime: 1 }], 0);
		world.server.advance(10_000);
		await carl.engine.syncNow();
		expect(at(carl as TestDevice)).toEqual(Object.keys(OPEN));
		await ben.engine.api.commit([{ op: 'delete', fileId, base: 1 }]);
		await world.settle();
		expect(at(carl as TestDevice)).toEqual(Object.keys(OPEN));
		expect(at(pc)).toContain('Group/z.md');
	});

	test('a device that says nothing of what is missing there tells of the new files first', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		await offline(pc);
		fromHere();
		const notes = { 'Diary/1.md': DIARY['Diary/1.md'], 'Diary/2024/3.md': DIARY['Diary/2024/3.md'] };
		const files = [...(await ids(phone))].filter(([, path]) => path.startsWith('Diary/'));
		await phone.engine.api.commit(Object.entries(under(notes, 'Diary', 'Journal')).map(([path, text]): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 })), 0);
		// (Others get its new files a little later than those of a device that looked.)
		world.server.advance(10_000);
		await ben.engine.syncNow();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		await phone.engine.api.commit(files.map(([fileId]): CommitOp => ({ op: 'delete', fileId, base: 1 })));
		await world.settle();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		nothingTold();
		expect(Object.keys(await held())).toEqual(['Journal/1.md', 'Journal/2024/3.md']);
	});
});

test('who leaves the vault leaves nothing of what was written down', async () => {
	await start(OPEN);
	put({ 'His/a.md': 'plum of Ben, and whatever he has to say of it\n', 'His/stays.md': 'plum\n' }, ben);
	await world.settle();
	await ben.engine.api.setPathSetting('folder', 'His', 'hidden');
	move('His/a.md', 'Open/his.md', ben);
	await world.settle();
	expect(rows()).toEqual({ left_closed: 0, came_from: 1, came_closed: 1 });
	ben.fs.files.delete('His/stays.md');
	await world.settle();
	expect(rows()).toEqual({ left_closed: 1, came_from: 1, came_closed: 1 });
	await pc.engine.api.removePerson(ben.info.personId);
	expect(rows()).toMatchObject({ left_closed: 0, came_from: 0 });
});

test('nothing is written down while nothing is Private, nor later for a new file that is none of those', async () => {
	await start({ ...DIARY, ...OPEN });
	const none = { left_closed: 0, came_from: 0, came_closed: 0 };
	pc.fs.files.delete('Open/a.md');
	move('Open/b.csv', 'Open/c.csv');
	put({ 'Open/d.md': 'new, and for all\n' });
	await world.settle();
	await closed(() => rename('Open', 'Work'));
	await phone.engine.api.commit([{ op: 'note', path: 'Work/old.md', update: noteOf('of a device from before\n'), mtime: 1 }], 0);
	expect(rows()).toEqual(none);

	await hide('Diary');
	put({ 'Work/e.md': 'new, now that something is Private\n' });
	await world.settle();
	expect(rows()).toEqual(none);
	await phone.engine.api.commit([{ op: 'note', path: 'Work/older.md', update: noteOf('of a device from before, again\n'), mtime: 1 }], 0);
	expect(rows()).toEqual({ ...none, came_from: 1 });
});

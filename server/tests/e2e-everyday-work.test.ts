import { afterEach, describe, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import { noteOf } from './agent-harness';
import { offline, online, type TestDevice } from './harness';
import { at, ben, closed, fromHere, held, hide, hideFile, ids, listed, marks, move, OPEN, pc, phone, put, rename, start, stop, tell, texts, told, toldBen, under, world } from './renaming';

/**
 * A file waits only for a closed one that is gone or missing, and it's known for which. So ordinary work goes on as ever in a vault where
 * something is Private: nothing of it waits, nobody is told anything, and everybody has it.
 */
afterEach(stop);

const remove = (...paths: readonly string[]) => paths.forEach((path) => pc.fs.files.delete(path));
const from = <T>(n: number, one: (i: number) => [string, T]): Record<string, T> => Object.fromEntries(Array.from({ length: n }, (_, i) => one(i)));
/** Words of its own for each file. */
const words = (n: number, of: string) => Array.from({ length: n }, (_, i) => `${of}${(i * 7919) % 9973}`).join(' ');
/** What the server has written down of the files that wait: for which closed one each does. */
const waitsFor = async () => {
	const { sql } = world.server.core(world.vault) as unknown as { sql: { all<T>(text: string): T[] } };
	const now = await ids();
	return Object.fromEntries(sql.all<{ path: string; was: string }>('SELECT w.path AS path, f.path AS was FROM came_closed c JOIN files w ON w.file_id = c.file_id JOIN files f ON f.file_id = c.was').map(({ path, was }) => [path, was]).filter(([path]) => [...now.values()].includes(path)));
};

describe('an ordinary day beside a Private folder', () => {
	const page = (version: string) => from(60, (i) => [`Site/${i}/index.html`, `<html>page ${i} of the site, ${version}</html>`]);
	const day = (date: string, own = '') => `---\ntype: daily\nmood:\n---\n# ${date}\n\n## Plan\n\n## What came of it\n\n## Notes\n${own}`;
	const SECRET = { 'Private/plan.md': 'plum plan, and what is to come of it\n', 'Private/index.html': '<html>plum, a page of her own</html>', 'Private/tool/main.js': 'plum, the code of a tool of her own', 'Private/2026-12-21.md': day('2026-12-21', 'plum, and the ring is under the stairs\n') };

	/** Everything that is there is there for him too, but for what is Private; and nothing was made of it. */
	async function allWell(): Promise<void> {
		const open = Object.fromEntries(Object.entries(texts(pc)).filter(([path]) => !path.startsWith('Private/')));
		expect(texts(ben)).toEqual(open);
		expect(toldBen()).not.toContain('plum');
		expect(await held()).toEqual({});
		expect(await marks()).toEqual(['Private']);
		expect(told).toBe(0);
	}
	/** Some of it goes, also when that is much at once. */
	async function gone(...paths: readonly string[]): Promise<void> {
		remove(...paths);
		await world.settle(2);
		if (pc.events.some((e) => e.type === 'paused')) pc.engine.confirmDeletes();
		await world.settle(2);
	}

	test('builds, a checkout, daily notes, an archive, folders copied and moved, a plugin', async () => {
		await start({ ...SECRET, ...OPEN, 'Templates/day.md': day('{{date}}'), 'Days/2026-12-22.md': day('2026-12-22', 'a walk\n'), ...page('one') });
		await hide('Private');
		await world.settle();
		fromHere();

		for (const version of ['two', 'three']) {
			await gone(...Object.keys(page('one')));
			put(page(version));
			await world.settle();
			await allWell();
		}

		// Some of her own went within this hour as well, a day among them.
		await gone('Private/index.html', 'Private/tool/main.js', 'Private/2026-12-21.md');
		put({ 'Days/2026-12-23.md': day('2026-12-23', 'the bank, at nine\n'), 'Days/2026-12-24.md': day('2026-12-24') });
		await world.settle();
		await allWell();

		const branch = (name: string, n: number) => from(n, (i) => [`Repo/${name}/${i}.md`, `${words(300, name)} ${i}\n`]);
		put(branch('old', 300));
		await world.settle(6);
		await gone(...Object.keys(branch('old', 300)));
		put(branch('new', 40));
		await world.settle(6);
		await allWell();

		put(from(30, (i) => [`Archive/${i % 3}/file ${i}.txt`, `from the archive, ${i}\n`]));
		put(under(OPEN, 'Open', 'Open copy'));
		put({ '.obsidian/plugins/calendar/main.js': 'the code of a calendar, for everybody', '.obsidian/plugins/calendar/manifest.json': '{"id":"calendar","version":"1.0.0","name":"Calendar"}' });
		await world.settle();
		rename('Archive', 'Old archive');
		await world.settle();
		await allWell();
		expect([...ben.fs.files.keys()].filter((path) => path.includes('calendar'))).toHaveLength(2);
	}, 120_000);

	test('the same with Obsidian closed', async () => {
		await start({ ...SECRET, ...OPEN, ...page('one') });
		await hide('Private');
		await world.settle();
		await closed(() => {
			remove(...Object.keys(page('one')), 'Private/index.html');
			put(from(60, (i) => [`Site/new ${i}/index.html`, `<html>page ${i}, all new and in another place</html>`]));
		});
		if (pc.events.some((e) => e.type === 'paused')) pc.engine.confirmDeletes();
		await world.settle(6);
		// Her own page went meanwhile, and which one of these it may be nobody can say.
		expect(new Set(Object.values(await waitsFor()))).toEqual(new Set(['Private/index.html']));
		expect(at(ben)).toEqual(Object.keys(OPEN));
	}, 60_000);
});

describe('a build of a Private project and of an open one', () => {
	const built = (folder: string, version: string) => ({ [`${folder}/dist/index.html`]: `<html>${folder}, ${version}, and quite some text in it</html>`, [`${folder}/dist/lib.js`]: `the same for both, ${version}, and quite some code in it` });
	async function build(folder: string, version: string): Promise<void> {
		remove(...Object.keys(built(folder, version)));
		await world.settle(2);
		put(built(folder, version));
		await world.settle();
	}

	test('the open one is written anew at its place, by names that a Private one had within the hour', async () => {
		await start({ ...built('Secret', '1'), 'Secret/a.txt': 'plum', ...built('Site', '1'), ...OPEN });
		await hide('Secret');
		await world.settle();
		for (const version of ['2', '3', '4']) {
			await build('Secret', version);
			await build('Site', version);
			expect(texts(ben)).toEqual({ ...built('Site', version), ...OPEN });
			expect(await held()).toEqual({});
		}
		expect(told).toBe(0);
	});

	test('one built for the first time waits until she says so, which holds for the next builds at that place', async () => {
		await start({ ...built('Secret', '1'), 'Secret/a.txt': 'plum', ...OPEN });
		await hide('Secret');
		await world.settle();
		await build('Secret', '2');
		await build('Site', '2');
		expect(await waitsFor()).toEqual({ 'Site/dist/index.html': 'Secret/dist/index.html', 'Site/dist/lib.js': 'Secret/dist/lib.js' });
		await build('Site', '3');
		expect(Object.keys(await waitsFor()).sort()).toEqual(['Site/dist/index.html', 'Site/dist/lib.js']);
		for (const { fileId } of await pc.engine.api.heldFiles()) await pc.engine.api.release(fileId);
		await world.settle();
		for (const version of ['4', '5']) {
			await build('Secret', version);
			await build('Site', version);
			expect(texts(ben)).toEqual({ ...built('Site', version), ...OPEN });
		}
		expect(await held()).toEqual({});
	});

	test('what the Private one has again just as it was may be copied from there', async () => {
		await start({ ...built('Secret', '1'), 'Secret/a.txt': 'plum', ...OPEN });
		await hide('Secret');
		await world.settle();
		await build('Secret', '1');
		put({ 'Open/lib.js': built('Secret', '1')['Secret/dist/lib.js'] });
		await world.settle();
		expect(at(ben)).toEqual([...Object.keys(OPEN), 'Open/lib.js']);
		expect(await held()).toEqual({});
	});

	test('a file marked Private by itself stays so at its place', async () => {
		await start({ 'Site/pay.html': '<html>plum, what everybody earns</html>', ...OPEN });
		await hideFile('Site/pay.html');
		await world.settle();
		remove('Site/pay.html');
		await world.settle();
		put({ 'Site/pay.html': '<html>what everybody earns, plum, new</html>' });
		await world.settle();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		expect(await waitsFor()).toEqual({ 'Site/pay.html': 'Site/pay.html' });
	});
});

test('a folder made by a tool as a Private one was that went days ago is no other name of it', async () => {
	const project = (folder: string) => ({ [`${folder}/README.md`]: `# ${folder}\n\nTo install what it needs, run the installer.\n`, [`${folder}/index.ts`]: 'console.log("Hello, it is nice to be here.");\n', [`${folder}/tsconfig.json`]: '{"compilerOptions":{"strict":true,"target":"es2024"}}\n' });
	await start({ 'Private/plan.md': 'plum plan\n', ...project('Private/try'), ...OPEN });
	await hide('Private');
	await world.settle();
	remove(...Object.keys(project('Private/try')));
	await world.settle();
	world.server.advance(5 * 24 * 60 * 60_000);
	put(project('Open/shop'));
	await world.settle();
	expect(await marks()).toEqual(['Private']);
	// What is just as it was there is asked about, file by file. The rest is like any other new file.
	expect(await waitsFor()).toEqual({ 'Open/shop/index.ts': 'Private/try/index.ts', 'Open/shop/tsconfig.json': 'Private/try/tsconfig.json' });
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Open/shop/README.md']);
});

test('a Private note goes, and one that says nearly the same comes while Obsidian is open: it waits', async () => {
	const DAY = 'plum of the diary, a long day, and what everybody said of it in the evening by the sea\n';
	await start({ 'Diary/day.md': DAY, 'Diary/c.md': 'plum c\n', ...OPEN });
	await hide('Diary');
	await world.settle();
	fromHere();
	remove('Diary/day.md');
	await world.settle();
	put({ 'Open/evening.md': `${DAY}and more\n`, 'Open/other.md': 'something else, for all of us\n' });
	await world.settle();
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Open/other.md']);
	expect(toldBen()).not.toContain('plum');
	expect(await waitsFor()).toEqual({ 'Open/evening.md': 'Diary/day.md' });
});

describe('renamed and written to while Obsidian is closed', () => {
	for (const [kind, was, is] of [
		['csv', 'plum;pay;of;every;one\n1;2;3;4;5\n', 'plum;pay;of;every;one\n1;2;3;4;5\n6;7;8;9;10\n'],
		['canvas', '{"nodes":[{"id":"1","type":"text","text":"plum plan for the summer"}],"edges":[]}', '{"nodes":[{"id":"1","type":"text","text":"plum plan for the summer"},{"id":"2","type":"text","text":"more"}],"edges":[]}'],
		['xlsx', 'PK plum binary one of some length', 'PK plum binary one of some length, two'],
		['md', 'plum pay of every one, and what each of them gets\n', 'plum pay of every one, and what each of them gets\nand more\n']
	] as const)
		test(`a ${kind} file marked Private waits, and others of its folder don't`, async () => {
			await start({ [`Plans/pay.${kind}`]: was, 'Plans/a.md': 'for all\n' });
			await hideFile(`Plans/pay.${kind}`);
			await world.settle();
			await closed(() => {
				remove(`Plans/pay.${kind}`);
				put({ [`Plans/pay 2027.${kind}`]: is, 'Plans/b.md': 'something else, for all of us\n', 'Plans/cat.png': 'PNG a cat' });
			});
			expect(at(ben)).toEqual(['Plans/a.md', 'Plans/b.md', 'Plans/cat.png']);
			expect(toldBen()).not.toContain('plum');
			expect(await waitsFor()).toEqual({ [`Plans/pay 2027.${kind}`]: `Plans/pay.${kind}` });
			expect(told).toBeGreaterThan(0);
		});

	test('though an open file of its new name went too', async () => {
		const DAY = 'plum of the diary, a long day, and what everybody said of it in the evening by the sea\n';
		await start({ 'Diary/day.md': DAY, 'Diary/c.md': 'plum c\n', 'Open/old/README.md': 'read me, all of you, before you begin\n', ...OPEN });
		await hide('Diary');
		await world.settle();
		await closed(() => {
			remove('Diary/day.md', 'Open/old/README.md');
			put({ 'Open/new/README.md': `${DAY}and more\n` });
		});
		expect(at(ben)).toEqual(Object.keys(OPEN));
		expect(await waitsFor()).toEqual({ 'Open/new/README.md': 'Diary/day.md' });
	});
});

test('a program copies a Private folder, and deletes the old one some seconds later', async () => {
	const DIARY = { 'Diary/1.md': 'plum on Monday, and a walk by the sea\n', 'Diary/2.csv': 'plum;anvil;the numbers of this week\n' };
	await start({ ...DIARY, ...OPEN });
	await hide('Diary');
	await world.settle();
	const journal = under(DIARY, 'Diary', 'Journal');
	put({ ...journal, 'Open/c.md': 'an ordinary one\n' });
	for (const path of [...Object.keys(journal), 'Open/c.md']) pc.engine.fileCreated(path, 40);
	await pc.engine.idle();
	world.server.advance(10_000);
	await ben.engine.syncNow();
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Open/c.md']);
	remove(...Object.keys(DIARY));
	await tell(Object.keys(DIARY), [], 'gone');
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Open/c.md']);
	expect(await marks()).toContain('Journal');
});

test('a copy of a Private file that stays there is for everybody half a minute later', async () => {
	await start({ 'Diary/1.md': 'plum on Monday, and a walk by the sea\n', ...OPEN });
	await hide('Diary');
	await world.settle();
	put({ 'Open/walk.md': 'plum on Monday, and a walk by the sea\n' });
	pc.engine.fileCreated('Open/walk.md', 40);
	await pc.engine.idle();
	world.server.advance(40_000);
	await world.settle();
	expect(at(ben)).toContain('Open/walk.md');
	expect(await held()).toEqual({});
});

for (const [what, there] of [['and what is new in it is closed to them too', {}], ['a name of one in which they have a file: what is new there is for them as well', { 'Group/a.md': 'for Carl, too\n' }]] as const)
	test(`a folder that a rule closes to one person gets another name, ${what}`, async () => {
		await start({ 'Team/x.csv': 'plum;team;and;what;it;does\n', 'Team/y.md': 'plum of the team and what it does\n', ...there, ...OPEN });
		const carl = (await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl')) as TestDevice;
		await online(carl);
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team")', who: [carl.info.personId], level: 'hidden' }]);
		await world.settle();
		await closed(() => {
			rename('Team', 'Group');
			put({ 'Group/new.md': 'new in the folder that has files of the team now\n' });
		});
		const isTheirs = 'Group/a.md' in there;
		expect(at(carl)).toEqual([...(isTheirs ? ['Group/a.md', 'Group/new.md'] : []), ...Object.keys(OPEN)]);
		expect(at(ben)).toEqual([...Object.keys(there), 'Group/new.md', 'Group/x.csv', 'Group/y.md', ...Object.keys(OPEN)]);
		expect(Object.keys(await held())).toEqual([...(isTheirs ? [] : ['Group/new.md']), 'Group/x.csv', 'Group/y.md']);
	});

test('a note that says itself that it is Private goes, and another gets its name: it waits for those alone who were kept from the old one by its place', async () => {
	await start({ 'Team/list.md': '---\nPrivate: true\n---\nplum, and what else is to be bought\n', ...OPEN });
	const carl = (await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl')) as TestDevice;
	await online(carl);
	await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team")', who: [carl.info.personId], level: 'hidden' }]);
	await world.settle();
	expect(at(ben)).toEqual(Object.keys(OPEN));
	remove('Team/list.md');
	await world.settle();
	put({ 'Work/list.md': 'what the team is to do\n' });
	await world.settle();
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Work/list.md']);
	expect(at(carl)).toEqual(Object.keys(OPEN));
	expect(await waitsFor()).toEqual({ 'Work/list.md': 'Team/list.md' });
});

test('a note that says itself that it is Private is written anew without that: it goes up, though another closed one had its name', async () => {
	await start({ 'Private/list.md': 'plum, and what else is to be bought\n', 'Private/a.md': 'plum\n', 'Work/list.md': '---\nPrivate: true\n---\nplum of work\n', ...OPEN });
	await hide('Private');
	await world.settle();
	remove('Private/list.md', 'Work/list.md');
	await world.settle();
	put({ 'Work/list.md': 'what the team is to do\n' });
	await world.settle();
	expect(at(ben)).toEqual([...Object.keys(OPEN), 'Work/list.md']);
	expect(await held()).toEqual({});
});

test('only the capitals of a Private folder’s name change: there is nothing to tell', async () => {
	await start({ 'Diary/1.md': 'plum on Monday, and a walk by the sea\n', ...OPEN });
	await hide('Diary');
	await world.settle();
	await closed(() => rename('Diary', 'diary'));
	put({ 'diary/new.md': 'plum new\n' });
	await world.settle();
	expect(at(ben)).toEqual(Object.keys(OPEN));
	expect(await listed()).toEqual({ files: [], folders: [] });
	expect(told).toBe(0);
});

test('what began to wait while none of her devices was there is told once she is back', async () => {
	await start({ 'Team/x.csv': 'plum;team;and;what;it;does\n', ...OPEN });
	const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(carl);
	await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team")', who: [carl.info.personId], level: 'hidden' }]);
	await world.settle();
	for (const device of [pc, phone, ben]) await offline(device);
	rename('Team', 'Group', ben);
	await online(ben);
	await world.settle();
	expect(told).toBe(0);
	await online(pc);
	await world.settle();
	expect(told).toBe(1);
	expect(Object.keys(await held())).toEqual(['Group/x.csv']);
});

test('a Private file is put over an open one of hers that Ben wrote in meanwhile: his work stays', async () => {
	const FILES = { 'Diary/a.md': 'plum of the diary, and nowhere else\n', 'Diary/b.csv': 'plum;what;is;in;the;diary\n', 'Diary/c.md': 'plum c\n' };
	const his = { 'Open/a.md': 'for all\nwork of Ben, of a whole day\n', 'Open/b.csv': 'for;all\nwork;of;a;whole;day\n' };
	await start({ ...FILES, ...OPEN });
	await hide('Diary');
	await world.settle();
	await closed(async () => {
		put(his, ben);
		await world.settle();
		move('Diary/a.md', 'Open/a.md');
		move('Diary/b.csv', 'Open/b.csv');
	});
	expect(texts(ben)).toEqual(his);
	expect(toldBen()).not.toContain('plum');
	expect(texts(pc)).toEqual({ ...his, 'Diary/c.md': 'plum c\n', 'Open/a 2.md': FILES['Diary/a.md'], 'Open/b 2.csv': FILES['Diary/b.csv'] });
	expect(Object.keys(await held())).toEqual(['Open/a 2.md', 'Open/b 2.csv']);
});

test('a closed file goes, somebody joins, and it comes again under another name: they wait for it as well', async () => {
	const DAY = 'plum;of;the;diary;a;long;day\n';
	await start({ 'Diary/day.csv': DAY, 'Diary/c.md': 'plum c\n', ...OPEN });
	await hide('Diary');
	await world.settle();
	remove('Diary/day.csv');
	await world.settle();
	const carl = await world.join(await pc.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl');
	await online(carl);
	put({ 'Open/evening.csv': DAY });
	await world.settle();
	expect(at(carl as TestDevice)).toEqual(Object.keys(OPEN));
	expect(at(ben)).toEqual(Object.keys(OPEN));
});

test('closed tables are sent as changes to open ones by a device that asks nothing: hers is replaced, and his isn’t touched', async () => {
	await start({ 'Diary/day.csv': 'plum;of;the;diary;a;long;day;by;the;sea\n', 'Diary/c.md': 'plum c\n', ...OPEN });
	put({ 'His/list.csv': 'his;list;for;all\n' }, ben);
	await hide('Diary');
	await world.settle();
	fromHere();
	const { files } = await pc.engine.api.snapshot();
	const [day, hers, his] = ['Diary/day.csv', 'Open/b.csv', 'His/list.csv'].map((path) => files.find((file) => file.path === path)!);
	await offline(pc);
	const { chunks } = (await phone.engine.api.versions(day.fileId)).versions[0];
	await phone.engine.api.commit([{ op: 'delete', fileId: day.fileId, base: day.version }]);
	const over = await phone.engine.api.commit([hers, his].map((file): CommitOp => ({ op: 'put', path: file.path, fileId: file.fileId, base: file.version, hash: day.hash, size: day.size, mtime: 2, chunks })));
	await world.settle();
	expect(over.map((answer) => (answer.ok ? answer.fileId !== hers.fileId : answer.code))).toEqual([true, 'forbidden']);
	expect(texts(ben)).toEqual({ 'His/list.csv': 'his;list;for;all\n', 'Open/a.md': OPEN['Open/a.md'] });
	expect(toldBen()).not.toContain('plum');
	expect(await held()).toEqual({ 'Open/b.csv': 'was-closed' });
});

test('a file whose name somebody else’s closed one has, said to be that one, says nothing of it', async () => {
	await start(OPEN);
	put({ 'His/pay.md': 'plum of Ben, what he earns and what he owes\n' }, ben);
	await world.settle();
	await ben.engine.api.setPathSetting('folder', 'His', 'hidden');
	await world.settle();
	const [fileId] = [...(await ids(ben))].find(([, path]) => path === 'His/pay.md')!;
	const make: CommitOp = { op: 'note', path: 'Work/pay.md', update: noteOf('what the team earns\n'), mtime: 1, mayBe: [fileId] };
	await pc.engine.api.commit([make]);
	await world.settle();
	expect(await pc.engine.api.closed([fileId])).toEqual([]);
	expect(at(ben)).toContain('Work/pay.md');
	expect(await held()).toEqual({});
});

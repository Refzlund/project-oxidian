import { afterEach, describe, expect, test } from 'bun:test';
import { online, offline } from './harness';
import { at, ben, closed, DIARY, fromHere, held, hide, ids, later, marks, move, OPEN, pc, phone, put, rename, same, start, stop, texts, toldBen, under, world } from './renaming';

/**
 * Folders and files that got another name while Oxidian wasn't running, or by another program: nothing told of it, neither the vault nor
 * the store. At the next start each is the file it was, for everybody, with its id, its marks and those who may see it.
 */
afterEach(stop);

describe('a Private folder', () => {
	for (const [what, from, to] of [
		['renamed', 'Diary', 'Journal'],
		['moved into another folder', 'Diary', 'Open/Diary'],
		['another spelling', 'Diary', 'DIARY'],
		['one inside it', 'Diary/2024', 'Diary/Last year'],
		['one inside it moved out', 'Diary/2024', 'Open/2024']
	] as const)
		test(what, async () => {
			await start({ ...DIARY, ...OPEN });
			await hide('Diary');
			await world.settle();
			const before = await ids();
			await closed(() => rename(from, to));
			await same(before, { ...under(DIARY, from, to), ...OPEN }, Object.keys(OPEN), what === 'another spelling' ? { ...DIARY, ...OPEN } : undefined);
			expect(await held()).toEqual({});
			// What is written there later is closed as well.
			put({ [`${to}/later.md`]: 'plum\n' }, phone);
			await world.settle();
			expect(at(ben)).toEqual(Object.keys(OPEN));
		});

	test('the folder above it, and both', async () => {
		const files = { ...under(DIARY, 'Diary', 'Life/Diary'), 'Life/c.md': 'for all, too\n', ...OPEN };
		await start(files);
		await hide('Life/Diary');
		await world.settle();
		const before = await ids();
		await closed(() => rename('Life', 'Me'));
		await same(before, under(files, 'Life', 'Me'), ['Me/c.md', ...Object.keys(OPEN)]);
		expect(await marks()).toEqual(['Me/Diary']);
		await closed(() => {
			rename('Me/Diary', 'Me/Journal');
			rename('Me', 'Us');
		});
		await same(before, under(under(files, 'Life/Diary', 'Life/Journal'), 'Life', 'Us'), ['Us/c.md', ...Object.keys(OPEN)]);
		expect(await marks()).toEqual(['Us/Journal']);
	});

	test('swapped with an open one, with files of the same names in both', async () => {
		await start({ 'A/i.md': 'plum\n', 'A/x.md': 'plum too\n', 'B/i.md': 'for all\n', 'B/y.md': 'for all, too\n' });
		await hide('A');
		await world.settle();
		const before = await ids();
		await closed(() => {
			rename('A', 'Z');
			rename('B', 'A');
			rename('Z', 'B');
		});
		await same(before, { 'B/i.md': 'plum\n', 'B/x.md': 'plum too\n', 'A/i.md': 'for all\n', 'A/y.md': 'for all, too\n' }, ['A/i.md', 'A/y.md']);
		expect(await marks()).toEqual(['B']);
		expect(ben.fs.text('A/i.md')).toBe('for all\n');
	});

	test('with files edited, deleted and new in it', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		const before = await ids();
		await closed(() => {
			rename('Diary', 'Journal');
			put({ 'Journal/1.md': 'plum on Monday\nand on Tuesday\n', 'Journal/2.csv': 'plum;anvil;more\n', 'Journal/new.md': 'plum\n' });
			pc.fs.files.delete('Journal/2024/4.png');
		});
		const expected = { 'Journal/1.md': 'plum on Monday\nand on Tuesday\n', 'Journal/2.csv': 'plum;anvil;more\n', 'Journal/2024/3.md': DIARY['Diary/2024/3.md'], 'Journal/new.md': 'plum\n', ...OPEN };
		expect(texts(pc)).toEqual(expected);
		expect(texts(phone)).toEqual(expected);
		expect(at(ben)).toEqual(Object.keys(OPEN));
		const now = await ids();
		const idOf = (map: Map<string, string>, path: string) => [...map].find(([, p]) => p === path)?.[0];
		for (const name of ['1.md', '2.csv', '2024/3.md']) expect(idOf(now, `Journal/${name}`)).toBe(idOf(before, `Diary/${name}`)!);
		expect(await marks()).toEqual(['Journal']);
	});

	test('while others wrote in it, and made a file there', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		fromHere();
		await offline(pc);
		put({ 'Diary/1.md': 'plum on Monday\nfrom the phone\n', 'Diary/2.csv': 'plum;phone\n', 'Diary/2024/phone.md': 'plum\n' }, phone);
		await world.settle();
		const before = await ids();
		await online(phone);
		rename('Diary', 'Journal');
		await online(pc);
		await world.settle();
		await same(before, { 'Journal/1.md': 'plum on Monday\nfrom the phone\n', 'Journal/2.csv': 'plum;phone\n', 'Journal/2024/3.md': DIARY['Diary/2024/3.md'], 'Journal/2024/4.png': DIARY['Diary/2024/4.png'], 'Journal/2024/phone.md': 'plum\n', ...OPEN }, Object.keys(OPEN));
		expect(await marks()).toEqual(['Journal']);
	});

	test('its files copied and deleted by a program that keeps no times', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		const before = await ids();
		await closed(() => {
			rename('Diary', 'Journal');
			for (const [path, file] of pc.fs.files) if (path.startsWith('Journal/')) file.mtime = later();
		});
		await same(before, { ...under(DIARY, 'Diary', 'Journal'), ...OPEN }, Object.keys(OPEN));
		expect(await marks()).toEqual(['Journal']);
	});

	test('its files put among others: each waits until she shares it', async () => {
		await start({ ...DIARY, ...OPEN });
		await hide('Diary');
		await world.settle();
		const before = await ids();
		await closed(() => {
			for (const name of ['1.md', '2.csv']) move(`Diary/${name}`, `Open/${name}`);
			rename('Diary/2024', 'Open/2024');
		});
		await same(before, { ...under(DIARY, 'Diary', 'Open'), ...OPEN }, Object.keys(OPEN));
		expect(await held()).toEqual({ 'Open/1.md': 'was-closed', 'Open/2.csv': 'was-closed' });
		// (The folder in it is one still, and closed as one.)
		expect(await marks()).toEqual(['Diary', 'Open/2024']);
		const [id] = [...before].find(([, path]) => path === 'Diary/1.md')!;
		await phone.engine.api.release(id);
		await world.settle();
		expect(at(ben)).toEqual(['Open/1.md', ...Object.keys(OPEN)].sort());
		expect(await held()).toEqual({ 'Open/2.csv': 'was-closed' });
	});

	test('closed by a rule for its place', async () => {
		await start({ ...DIARY, ...OPEN });
		await pc.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Diary")', who: 'everyone', level: 'hidden' }]);
		await world.settle();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		const before = await ids();
		await closed(() => rename('Diary', 'Journal'));
		await same(before, { ...under(DIARY, 'Diary', 'Journal'), ...OPEN }, Object.keys(OPEN));
		expect(await marks()).toEqual(['Journal']);
	});

	test('some of its files not kept here', async () => {
		await start(OPEN);
		await hide('Diary');
		await phone.engine.setDeviceMode('Diary/2024', 'demand');
		put(DIARY);
		await world.settle();
		expect(phone.engine.placeholders().length).toBeGreaterThan(0);
		const before = await ids();
		await offline(phone);
		rename('Diary', 'Journal', phone);
		await online(phone);
		await world.settle();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		expect(texts(pc)).toEqual({ ...under(DIARY, 'Diary', 'Journal'), ...OPEN });
		expect([...(await ids()).keys()].sort()).toEqual([...before.keys()].sort());
		expect(phone.engine.placeholders().every((path) => path.startsWith('Journal/2024/'))).toBe(true);
		expect(await marks()).toEqual(['Journal']);
	});

	test('one that isn’t kept here goes to an open folder: it waits', async () => {
		await start(OPEN);
		await hide('Diary');
		await phone.engine.setDeviceMode('Diary/2024', 'demand');
		put(DIARY);
		await world.settle();
		const before = await ids();
		fromHere();
		await offline(phone);
		for (const name of ['3.md', '4.png']) move(`Diary/2024/${name}`, `Open/${name}`, phone);
		await online(phone);
		await world.settle();
		expect(at(ben)).toEqual(Object.keys(OPEN));
		expect(toldBen()).not.toContain('plum');
		expect([...(await ids()).keys()].sort()).toEqual([...before.keys()].sort());
		expect(Object.keys(await held())).toEqual(['Open/3.md', 'Open/4.png']);
	});

	test('two hundred and fifty files', async () => {
		const many = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`Diary/${i % 7}/${i}.md`, `plum ${i}\n`]));
		await start({ ...many, ...OPEN });
		await hide('Diary');
		await world.settle();
		const before = await ids();
		await closed(() => rename('Diary', 'Journal'));
		await same(before, { ...under(many, 'Diary', 'Journal'), ...OPEN }, Object.keys(OPEN));
	});
});

describe('a file marked Private by itself', () => {
	const GIFT = { 'Plans/gift.md': 'plum for her birthday, a surprise, and nobody knows of it\n', 'Plans/a.md': 'for all\n' };

	for (const [what, change, to] of [
		['renamed', () => move('Plans/gift.md', 'Plans/idea.md'), 'Plans/idea.md'],
		['moved', () => move('Plans/gift.md', 'Open/gift.md'), 'Open/gift.md'],
		['moved and renamed', () => move('Plans/gift.md', 'Open/idea.md'), 'Open/idea.md']
	] as const)
		test(what, async () => {
			await start({ ...GIFT, ...OPEN });
			await pc.engine.api.setPathSetting('file', [...(await ids())].find(([, path]) => path === 'Plans/gift.md')![0], 'hidden');
			await world.settle();
			const before = await ids();
			await closed(change);
			await same(before, { [to]: GIFT['Plans/gift.md'], 'Plans/a.md': 'for all\n', ...OPEN }, ['Plans/a.md', ...Object.keys(OPEN)]);
			expect(await held()).toEqual({});
		});

	test('renamed and written to: it can’t be told for certain, and waits', async () => {
		await start({ ...GIFT, ...OPEN });
		await pc.engine.api.setPathSetting('file', [...(await ids())].find(([, path]) => path === 'Plans/gift.md')![0], 'hidden');
		await world.settle();
		await closed(() => {
			pc.fs.files.delete('Plans/gift.md');
			put({ 'Plans/idea.md': 'plum for her birthday, a surprise, and nobody knows of it but me\n', 'Plans/other.md': 'the usual things on a list\n' });
		});
		expect(at(ben)).toEqual(['Open/a.md', 'Open/b.csv', 'Plans/a.md', 'Plans/other.md']);
		expect(await held()).toEqual({ 'Plans/idea.md': 'was-closed' });
	});

	test('swapped with an open one', async () => {
		await start({ ...GIFT, ...OPEN });
		await pc.engine.api.setPathSetting('file', [...(await ids())].find(([, path]) => path === 'Plans/gift.md')![0], 'hidden');
		await world.settle();
		const before = await ids();
		await closed(() => {
			move('Plans/gift.md', 'Plans/z.md');
			move('Plans/a.md', 'Plans/gift.md');
			move('Plans/z.md', 'Plans/a.md');
		});
		await same(before, { 'Plans/a.md': GIFT['Plans/gift.md'], 'Plans/gift.md': 'for all\n', ...OPEN }, ['Plans/gift.md', ...Object.keys(OPEN)]);
		expect(ben.fs.text('Plans/gift.md')).toBe('for all\n');
	});
});

describe('what stays as it was', () => {
	test('a new file and an edit go up at once, a delete goes', async () => {
		await start({ ...DIARY, ...OPEN });
		await closed(() => {
			put({ 'Open/new.md': 'hello\n', 'Open/a.md': 'for all, and more\n' });
			pc.fs.files.delete('Open/b.csv');
			pc.fs.files.delete('Diary/2024/3.md');
		});
		const expected = { 'Diary/1.md': DIARY['Diary/1.md'], 'Diary/2.csv': DIARY['Diary/2.csv'], 'Diary/2024/4.png': DIARY['Diary/2024/4.png'], 'Open/a.md': 'for all, and more\n', 'Open/new.md': 'hello\n' };
		for (const device of [pc, phone, ben]) expect(texts(device)).toEqual(expected);
		expect(await held()).toEqual({});
	});

	test('an open folder with another name is there for everybody, as the files it had', async () => {
		await start({ ...DIARY, ...OPEN });
		const before = await ids();
		await closed(() => rename('Diary', 'Journal'));
		const expected = { ...under(DIARY, 'Diary', 'Journal'), ...OPEN };
		await same(before, expected, Object.keys(expected));
		expect(await marks()).toEqual([]);
	});

	test('a folder of somebody else’s, renamed by one who may write there', async () => {
		await start({ ...DIARY, ...OPEN });
		const before = await ids();
		fromHere();
		await offline(ben);
		rename('Diary', 'Journal', ben);
		await online(ben);
		await world.settle();
		const expected = { ...under(DIARY, 'Diary', 'Journal'), ...OPEN };
		await same(before, expected, Object.keys(expected));
	});
});

describe('another program, while Oxidian is running', () => {
	for (const order of ['deletes', 'new files', 'both by turns'] as const)
		test(`it's told of ${order}${order === 'both by turns' ? '' : ' first'}`, async () => {
			await start({ ...DIARY, ...OPEN });
			await hide('Diary');
			await world.settle();
			fromHere();
			rename('Diary', 'Journal');
			const [gone, come] = [Object.keys(DIARY), Object.keys(under(DIARY, 'Diary', 'Journal'))];
			const tell = { deletes: () => (gone.forEach((p) => pc.engine.fileDeleted(p)), come.forEach((p) => pc.engine.fileCreated(p, 9))), 'new files': () => (come.forEach((p) => pc.engine.fileCreated(p, 9)), gone.forEach((p) => pc.engine.fileDeleted(p))), 'both by turns': () => gone.forEach((p, i) => (pc.engine.fileDeleted(p), pc.engine.fileCreated(come[i], 9))) };
			tell[order]();
			await pc.engine.idle();
			await world.settle();
			expect(at(ben)).toEqual(Object.keys(OPEN));
			const told = toldBen();
			for (const said of ['plum', 'Journal', 'Diary']) expect(told).not.toContain(said);
			expect(texts(phone)).toEqual({ ...under(DIARY, 'Diary', 'Journal'), ...OPEN });
			// The folder is Private as one: nothing in it waits by itself.
			expect(await marks()).toContain('Journal');
			expect(await held()).toEqual({});
		});
});

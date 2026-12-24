import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { OLD, PART } from '@oxidian/sync-client';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * What a write that was cut short leaves on a disk (the app closed, or a disk that refused the last step): a new version
 * or an old one beside the file's place, and at worst nothing in it. Nobody deleted that file, so it is never deleted for
 * everyone; and the files of a write are never files of the vault.
 */
// Well past what each takes, for a busy computer.
setDefaultTimeout(30_000);
let world: World;
let owner: TestDevice;
let phone: TestDevice;
/** The server's id of the picture: a file deleted and sent again is another file, without its history and sharing. */
let id: string;
const PIC = 'Pics/a.png';
beforeEach(async () => {
	world = new World();
	owner = await world.setup('Arthur');
	await online(owner);
	owner.fs.put(PIC, 'the picture');
	owner.fs.put('Pics/other.png', 'another');
	phone = await world.join(await owner.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	await world.settle();
	expect(phone.fs.text(PIC)).toBe('the picture');
	id = await idOf(PIC);
});
afterEach(() => world.stop());

const files = async () => (await owner.engine.api.snapshot()).files.filter((f) => !f.deleted);
const vault = async () => (await files()).map((f) => f.path).sort();
const idOf = async (path: string) => (await files()).find((f) => f.path === path)!.fileId;
/** The picture gone from its place on the phone, with `beside` lying next to it: the old one with the time it had there, as a file moved aside keeps it. */
const lost = (beside: Record<string, string>) => {
	const { mtime } = phone.fs.files.get(PIC)!;
	phone.fs.files.delete(PIC);
	for (const [suffix, text] of Object.entries(beside)) phone.fs.put(PIC + suffix, text);
	const old = phone.fs.files.get(PIC + OLD);
	if (old) old.mtime = mtime;
};
/** The two ways the engine hears of it: Obsidian reports a delete, or the next pass finds it gone. */
const heard = {
	'reported as deleted': async () => {
		phone.engine.fileDeleted(PIC);
		await phone.engine.idle();
	},
	'found by a pass': () => phone.engine.syncNow()
};

for (const [how, hear] of Object.entries(heard))
	describe(how, () => {
		test('the old one beside its place: it goes back, and is nobody\'s delete', async () => {
			lost({ [OLD]: 'the picture' });
			await hear();
			await world.settle();
			expect(phone.fs.text(PIC)).toBe('the picture');
			expect(await vault()).toEqual([PIC, 'Pics/other.png']);
			expect(await idOf(PIC)).toBe(id);
			expect([...phone.fs.files.keys()].filter((p) => p.endsWith(OLD) || p.endsWith(PART))).toEqual([]);
		});

		test("only the new one beside it: it may not be whole, so it comes down again; nobody's delete either", async () => {
			lost({ [PART]: 'the pic' });
			await hear();
			await world.settle();
			expect(phone.fs.text(PIC)).toBe('the picture');
			expect(await vault()).toEqual([PIC, 'Pics/other.png']);
			expect(await idOf(PIC)).toBe(id);
		});

		test('both, as the vault has moved on meanwhile: the vault\'s is what ends there', async () => {
			await offline(phone);
			owner.fs.put(PIC, 'a new picture');
			await owner.engine.syncNow();
			lost({ [OLD]: 'the picture', [PART]: 'a new pic' });
			await online(phone);
			await hear();
			await world.settle();
			expect(phone.fs.text(PIC)).toBe('a new picture');
			expect(await vault()).toEqual([PIC, 'Pics/other.png']);
			expect([...phone.fs.files.keys()].filter((p) => p.endsWith(OLD) || p.endsWith(PART))).toEqual([]);
		});

		test('both, the old one with another time (copied aside, on an Obsidian that can\'t move it): the old one goes back all the same', async () => {
			lost({ [OLD]: 'the picture', [PART]: 'a new pic' });
			phone.fs.files.get(PIC + OLD)!.mtime += 60_000;
			const { files: fetched } = phone.engine.progress.downloaded;
			await hear();
			await world.settle();
			expect(phone.fs.text(PIC)).toBe('the picture');
			expect(phone.engine.progress.downloaded.files).toBe(fetched);
			expect(await idOf(PIC)).toBe(id);
		});

		test("the old one of a write that was finished, which couldn't be cleared: the person deleted the new one, for everyone, and the old one doesn't come back", async () => {
			owner.fs.put(PIC, 'a new picture');
			await world.settle();
			expect(phone.fs.text(PIC)).toBe('a new picture');
			phone.fs.put(PIC + OLD, 'the picture');
			phone.fs.files.delete(PIC);
			await hear();
			await world.settle();
			expect(await vault()).toEqual(['Pics/other.png']);
			for (const d of [owner, phone]) expect([...d.fs.files.keys()].filter((p) => p.startsWith('Pics/'))).toEqual(['Pics/other.png']);
		});

		test('nothing beside it: the person deleted it, for everyone', async () => {
			lost({});
			await hear();
			await world.settle();
			expect(await vault()).toEqual(['Pics/other.png']);
			expect(owner.fs.files.has(PIC)).toBe(false);
		});

		test("a placeholder's old one beside it, empty: it stays a placeholder, and its emptiness goes nowhere", async () => {
			await phone.engine.setDeviceMode('Pics', 'demand');
			await phone.engine.evictIdle(0);
			await phone.engine.syncNow();
			expect(phone.engine.placeholderOf(PIC)).toEqual({ size: 11 });
			lost({ [OLD]: '' });
			await hear();
			// (A placeholder reported as deleted is looked for a moment later, in case it was moved.)
			await until(() => phone.fs.files.has(PIC), 10_000);
			expect(phone.fs.files.has(PIC + OLD)).toBe(false);
			await world.settle();
			expect(phone.engine.placeholderOf(PIC)).toEqual({ size: 11 });
			expect(phone.fs.text(PIC)).toBe('');
			expect(owner.fs.text(PIC)).toBe('the picture');
		});
	});

test('every file here moved aside at once: they go back, and nobody is told that the folder was emptied', async () => {
	const told: string[] = [];
	for (const event of ['folder-reset', 'paused'] as const) phone.engine.on(event, () => told.push(event));
	for (const path of [PIC, 'Pics/other.png']) await phone.fs.rename(path, path + OLD);
	await phone.engine.syncNow();
	expect([phone.fs.text(PIC), phone.fs.text('Pics/other.png')]).toEqual(['the picture', 'another']);
	expect(told).toEqual([]);
});

for (const n of [2, 8])
	test(`only the new version beside the place of each of ${n} files here: they come down again, and nobody is told or asked`, async () => {
		const paths = [PIC, 'Pics/other.png', ...Array.from({ length: n - 2 }, (_, i) => `Pics/${i}.png`)];
		for (const path of paths.slice(2)) owner.fs.put(path, `text of ${path}`);
		await world.settle();
		await offline(phone);
		const texts = paths.map((path) => phone.fs.text(path));
		const told: string[] = [];
		for (const event of ['folder-reset', 'paused'] as const) phone.engine.on(event, () => told.push(event));
		for (const path of paths) await phone.fs.rename(path, path + PART);
		await online(phone);
		await world.settle();
		expect([paths.map((path) => phone.fs.text(path)), (await vault()).length, told]).toEqual([texts, n, []]);
	});

test("all files taken away, where the disk won't say whether something lies beside their places: that is an emptied vault like any", async () => {
	await offline(phone);
	const told: string[] = [];
	phone.engine.on('folder-reset', ({ files }) => told.push(`emptied: ${files}`));
	for (const path of [PIC, 'Pics/other.png']) phone.fs.files.delete(path);
	const { stat } = phone.fs;
	phone.fs.stat = (path) => (path.endsWith(OLD) || path.endsWith(PART) ? Promise.reject(new Error('ENAMETOOLONG')) : stat.call(phone.fs, path));
	await online(phone);
	await world.settle();
	expect([phone.fs.text(PIC), await vault(), told]).toEqual(['the picture', [PIC, 'Pics/other.png'], ['emptied: 2']]);
});

test('the files of a write never sync, however the engine hears of them, and are cleared once their file is in its place', async () => {
	for (const suffix of [PART, OLD]) {
		phone.fs.put(PIC + suffix, 'half');
		phone.engine.fileCreated(PIC + suffix, 4);
		phone.engine.fileChanged(PIC + suffix);
	}
	// A new file's, that never came whole and nothing here knows of.
	phone.fs.put(`Pics/new.png${PART}`, 'half');
	phone.engine.fileCreated(`Pics/new.png${PART}`, 4);
	await phone.engine.idle();
	expect(await vault()).toEqual([PIC, 'Pics/other.png']);
	await phone.engine.syncNow();
	expect(await vault()).toEqual([PIC, 'Pics/other.png']);
	expect([...phone.fs.files.keys()].filter((p) => p.startsWith('Pics/')).sort()).toEqual([PIC, 'Pics/other.png']);
	expect(phone.fs.text(PIC)).toBe('the picture');
});

test('an old one stays while the file in its place is empty, which a save cut short leaves; it goes once the file has something in it', async () => {
	phone.fs.put(PIC + OLD, 'the picture');
	phone.fs.put('Pics/other.png', '');
	phone.fs.put(`Pics/other.png${OLD}`, 'another');
	await phone.engine.syncNow();
	expect(phone.fs.files.has(PIC + OLD)).toBe(false);
	expect(phone.fs.text('Pics/other.png')).toBe('');
	expect(phone.fs.text(`Pics/other.png${OLD}`)).toBe('another');
	expect(await vault()).toEqual([PIC, 'Pics/other.png']);

	phone.fs.put('Pics/other.png', 'drawn again');
	await phone.engine.syncNow();
	expect(phone.fs.files.has(`Pics/other.png${OLD}`)).toBe(false);
	expect(phone.fs.text('Pics/other.png')).toBe('drawn again');

	// Nothing to keep: the old one is empty too, or the file is empty because it only comes down when it's opened.
	phone.fs.put('Pics/other.png', '');
	phone.fs.put(`Pics/other.png${OLD}`, '');
	await phone.engine.syncNow();
	expect(phone.fs.files.has(`Pics/other.png${OLD}`)).toBe(false);
	await phone.engine.setDeviceMode('Pics', 'demand');
	await phone.engine.evictIdle(0);
	await phone.engine.syncNow();
	expect(phone.engine.placeholderOf(PIC)).toEqual({ size: 11 });
	phone.fs.put(PIC + OLD, 'the picture');
	await phone.engine.syncNow();
	expect(phone.fs.files.has(PIC + OLD)).toBe(false);
	expect(phone.engine.placeholderOf(PIC)).toEqual({ size: 11 });
});

test("one that can't be cleared is told, and stops nothing", async () => {
	phone.fs.put(PIC + PART, 'half');
	phone.fs.put(`Pics/other.png${PART}`, 'half');
	const remove = phone.fs.remove.bind(phone.fs);
	phone.fs.remove = async (path, trash) => {
		if (path === PIC + PART) throw new Error('EPERM');
		return remove(path, trash);
	};
	phone.fs.put('Pics/mine.png', 'mine');
	await phone.engine.syncNow();
	expect(await vault()).toEqual([PIC, 'Pics/mine.png', 'Pics/other.png']);
	expect(phone.fs.files.has(`Pics/other.png${PART}`)).toBe(false);
	expect(phone.events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', value: { message: "Couldn't clear what an interrupted write left: EPERM", path: PIC + PART } }]);
});

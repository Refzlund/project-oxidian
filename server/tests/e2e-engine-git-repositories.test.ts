import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { generateKeys, keysFrom, MemoryFs, MemoryStore, setupVault, type EngineEvents } from '@oxidian/sync-client';
import { offline, online, World, type TestDevice } from './harness';

/**
 * A folder synced on people's devices that becomes a Git repository is left alone there: its files aren't missing, whatever is
 * asked about files that are, and nothing that others do to them reaches it. (What the plugin takes for a repository is tested
 * beside its own file system.)
 */
let world: World;
afterEach(() => world.stop());

/** What Git writes into the `.git` file of a worktree. */
const POINTER = 'gitdir: C:/Work/app/.git/worktrees/code\n';
const many = (folder: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${i}.txt`, `${folder} ${i}`]));

/** A synced laptop with these files, and every question its engine asks from then on. */
async function laptopWith(files: Record<string, string>): Promise<{ laptop: TestDevice; asked: EngineEvents['paused'][] }> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	const asked: EngineEvents['paused'][] = [];
	laptop.engine.on('paused', (question) => asked.push(question));
	return { laptop, asked };
}

const onServer = async (device: TestDevice) => (await device.engine.api.snapshot()).files.map((f) => f.path).sort();

test('its files are not missing: nothing is asked or deleted, and a file deleted beside it goes', async () => {
	const { laptop, asked } = await laptopWith({ 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n', ...many('Code', 40) });
	laptop.fs.put('Code/.git/HEAD', 'ref: refs/heads/main\n');
	await laptop.engine.syncNow();
	await laptop.fs.remove('a.md', false);
	await laptop.engine.syncNow();
	expect(asked).toEqual([]);
	const left = await onServer(laptop);
	expect(left).toHaveLength(42);
	expect(left).not.toContain('a.md');
});

test('beside it, many files that are really gone are asked about, and only those', async () => {
	const { laptop, asked } = await laptopWith({ ...many('Notes', 30), ...many('Code', 100) });
	laptop.fs.put('Code/.git', POINTER);
	await laptop.engine.syncNow();
	for (let i = 0; i < 25; i++) await laptop.fs.remove(`Notes/${i}.txt`, false);
	await laptop.engine.syncNow();
	expect(asked).toEqual([{ reason: 'delete-brake', deletes: 25 }]);
	expect(await onServer(laptop)).toHaveLength(130);
	laptop.engine.confirmDeletes();
	await laptop.engine.syncNow();
	expect(await onServer(laptop)).toHaveLength(105);
});

test('removed whole, its .git too, it is gone like any folder: many files are asked about', async () => {
	const { laptop, asked } = await laptopWith({ 'a.md': 'a\n', ...many('Code', 40) });
	laptop.fs.put('Code/.git', POINTER);
	await laptop.engine.syncNow();
	expect(asked).toEqual([]);
	for (const path of [...laptop.fs.files.keys()].filter((p) => p.startsWith('Code/'))) await laptop.fs.remove(path, false);
	await laptop.engine.syncNow();
	expect(asked).toEqual([{ reason: 'delete-brake', deletes: 40 }]);
	expect(await onServer(laptop)).toHaveLength(41);
});

test('a pass that is sending many new files stops at a repository that turns out to be one meanwhile', async () => {
	const { laptop, asked } = await laptopWith({ 'a.md': 'a\n' });
	for (const [path, text] of Object.entries(many('Code', LIMITS.commitBatch * 2))) laptop.fs.put(path, text);
	const { api } = laptop.engine;
	const commit = api.commit.bind(api);
	// Copied in file by file, its `.git` comes last: here while the first batch is on its way.
	api.commit = (...args) => {
		laptop.fs.put('Code/.git/HEAD', 'ref: refs/heads/main\n');
		return commit(...args);
	};
	await world.settle(2);
	expect(await onServer(laptop)).toHaveLength(1 + LIMITS.commitBatch);
	expect(asked).toEqual([]);
});

// ── What others do to the folder elsewhere ──

const APP: Record<string, string> = {
	'App/1.txt': 'one\n',
	'App/2.txt': 'two\n',
	'App/3.txt': 'three\n',
	'App/note.md': 'a note\n',
	'App/plan.md': 'a plan\n',
	'App/src/deep.ts': 'deep\n',
	'Plan.md': 'plan\n'
};
/** What the person did in the repository since: neither is any other device's to have. */
const WORK: Record<string, string> = { 'App/2.txt': 'work in the repository, committed there\n', 'App/new.md': 'made in the repository\n' };
/** What the laptop must have whatever others did: every file as it left it. */
const KEPT = { ...APP, ...WORK };

/** A laptop whose synced folder App became a repository, and a phone without one. `again` starts the laptop anew, on its own disk. */
async function twoDevices(git: Record<string, string> = { 'App/.git': POINTER }): Promise<{ laptop: TestDevice; phone: TestDevice; again: () => Promise<TestDevice> }> {
	world = new World();
	const keys = keysFrom(await generateKeys());
	const info = await setupVault(fetch, world.server.url, world.vault, { setupKey: 'setup-key', personName: 'Ada', deviceName: 'Laptop' }, keys);
	const options = { fs: new MemoryFs(), store: new MemoryStore() };
	const laptop = await world.joined('Ada', info, keys, options);
	await online(laptop);
	for (const [path, text] of Object.entries(APP)) laptop.fs.put(path, text);
	await world.settle(2);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Ada', 'Phone');
	await online(phone);
	await world.settle(2);
	expect(filesOf(phone)).toEqual(APP);
	for (const [path, text] of Object.entries({ ...git, ...WORK })) laptop.fs.put(path, text);
	const again = async () => {
		const started = await world.joined('Ada', info, keys, options);
		await online(started);
		await world.settle(2);
		return started;
	};
	return { laptop, phone, again };
}

/** A device's files, less what Git and Oxidian keep for themselves. */
const filesOf = ({ fs }: { fs: MemoryFs }) => Object.fromEntries([...fs.files.keys()].filter((p) => !/(^|\/)\.(git|oxidian)(\/|$)/.test(p)).sort().map((p) => [p, fs.text(p)]));

/** Someone deletes a folder's files on the phone, but for one that they write to. */
async function clearOut(phone: TestDevice, folder: string, but?: string): Promise<void> {
	for (const path of Object.keys(filesOf(phone)).filter((p) => p.startsWith(`${folder}/`) && p !== but)) await phone.fs.remove(path, false);
	if (but) phone.fs.put(but, 'changed on the phone\n');
	await phone.engine.syncNow();
	phone.engine.confirmDeletes();
	await phone.engine.syncNow();
}

for (const [how, git] of [['the `.git` file of a worktree', { 'App/.git': POINTER }], ['a `.git` folder', { 'App/.git/HEAD': 'ref: refs/heads/main\n' }]] as const) {
	test(`closed while its files are deleted and changed elsewhere, a device starts and leaves the repository as it is: ${how}`, async () => {
		const { laptop, phone, again } = await twoDevices(git);
		await offline(laptop);
		await clearOut(phone, 'App', 'App/1.txt');
		const started = await again();
		expect(filesOf(started)).toEqual(KEPT);
		// Nothing of it went up either, and the rest of the vault syncs.
		expect(filesOf(phone)).toEqual({ 'App/1.txt': 'changed on the phone\n', 'Plan.md': 'plan\n' });
		expect(started.events).toEqual([]);
		started.fs.put('Plan.md', 'plan, changed\n');
		await world.settle(2);
		expect(phone.fs.text('Plan.md')).toBe('plan, changed\n');
		// And so it stays, at the next start too.
		await offline(started);
		expect(filesOf(await again())).toEqual({ ...KEPT, 'Plan.md': 'plan, changed\n' });
	});
}

test('what others move out of the folder comes down where it is now, and the repository keeps its own; the same when the folder is renamed', async () => {
	const { laptop, phone, again } = await twoDevices();
	await offline(laptop);
	// Two that change places, one that goes elsewhere, a note too.
	for (const [from, to] of [['App/1.txt', 'App/x'], ['App/3.txt', 'App/1.txt'], ['App/x', 'App/3.txt'], ['App/2.txt', 'Out/2.txt'], ['App/note.md', 'Out/note.md']]) {
		await phone.fs.rename(from, to);
		phone.engine.fileRenamed(from, to);
	}
	await world.settle(2);
	// Nor is one of them set aside for a moment, where it would stay were Obsidian to end just then.
	const renamed: string[] = [];
	const rename = laptop.fs.rename.bind(laptop.fs);
	laptop.fs.rename = (from, to) => (renamed.push(from), rename(from, to));
	const started = await again();
	expect(renamed).toEqual([]);
	expect(filesOf(started)).toEqual({ ...KEPT, 'Out/2.txt': 'two\n', 'Out/note.md': 'a note\n' });
	await offline(started);
	for (const path of Object.keys(filesOf(phone)).filter((p) => p.startsWith('App/'))) {
		await phone.fs.rename(path, path.replace('App', 'Web'));
		phone.engine.fileRenamed(path, path.replace('App', 'Web'));
	}
	await world.settle(2);
	const files = filesOf(await again());
	expect(files).toMatchObject({ 'Web/plan.md': 'a plan\n', 'Web/src/deep.ts': 'deep\n' });
	expect(files).toEqual({ ...KEPT, ...filesOf(phone) });
});

test('a folder that turns into a repository while the log is read counts from that file on', async () => {
	const { laptop, phone, again } = await twoDevices({});
	await offline(laptop);
	await clearOut(phone, 'App');
	const { fs } = laptop;
	const remove = fs.remove.bind(fs);
	fs.remove = async (path, trash) => {
		await remove(path, trash);
		fs.put('App/.git', POINTER);
	};
	// One of the six went before it was one.
	expect(Object.keys(filesOf(await again())).filter((p) => p in APP && p.startsWith('App/'))).toHaveLength(5);
});

test('while the disk won’t say whether it is a repository, nothing in it is deleted or written over; once it does, that is made up for', async () => {
	const { laptop, phone, again } = await twoDevices({});
	const { fs } = laptop;
	await offline(laptop);
	await clearOut(phone, 'App', 'App/1.txt');
	const isRepo = fs.isRepo.bind(fs);
	fs.isRepo = async (folder) => {
		if (folder === 'App') throw new Error('EIO: i/o error');
		return isRepo(folder);
	};
	const started = await again();
	expect(filesOf(started)).toEqual(KEPT);
	fs.isRepo = isRepo;
	await world.settle(2);
	const files = filesOf(started);
	expect(files['App/1.txt']).toBe('changed on the phone\n');
	for (const path of ['App/3.txt', 'App/plan.md', 'App/src/deep.ts']) expect([path, path in files]).toEqual([path, false]);
});

test('what is changed and deleted in it goes nowhere, told of before anything has looked at the disk', async () => {
	const { laptop, phone } = await twoDevices({});
	// A clone put in the folder's place: each file is told of, its `.git` never.
	laptop.fs.put('App/.git/HEAD', 'ref: refs/heads/main\n');
	laptop.fs.put('App/plan.md', 'the plan as Git has it\n');
	await laptop.fs.remove('App/3.txt', false);
	laptop.engine.fileChanged('App/plan.md');
	laptop.engine.fileChanged('App/2.txt');
	laptop.engine.fileDeleted('App/3.txt');
	await world.settle(2);
	expect(filesOf(phone)).toEqual(APP);
	// Nor is a note in it opened live: what is typed there is the repository's.
	expect(await laptop.engine.openNote('App/note.md')).toBeNull();
	expect(await laptop.engine.openNote('Plan.md')).not.toBeNull();
});

test('the folder of the repository renamed on its device, told of file by file or as a folder: it moves for others, and nothing is deleted', async () => {
	for (const whole of [false, true]) {
		const { laptop, phone } = await twoDevices();
		await world.settle(2);
		const paths = [...laptop.fs.files.keys()].filter((p) => p.startsWith('App/'));
		for (const path of paths) await laptop.fs.rename(path, path.replace('App', 'Web'));
		if (whole) laptop.engine.folderRenamed('App', 'Web');
		for (const path of paths) if (!path.includes('.git')) laptop.engine.fileRenamed(path, path.replace('App', 'Web'));
		await world.settle(3);
		expect(filesOf(phone)).toEqual(Object.fromEntries(Object.entries(APP).map(([path, text]) => [path.replace('App/', 'Web/'), text])));
		await world.stop();
	}
	world = new World();
});

/** Ada's files, her folder a repository at Basia's, who changed two of them there, and Carl beside them. */
async function shared(): Promise<{ ada: TestDevice; basia: TestDevice; carl: TestDevice }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const [path, text] of Object.entries(APP)) ada.fs.put(path, text);
	await world.settle(2);
	const [basia, carl] = [await world.join(await ada.engine.api.invite('person'), 'Basia', 'b', 'Basia'), await world.join(await ada.engine.api.invite('person'), 'Carl', 'c', 'Carl')];
	for (const d of [basia, carl]) await online(d);
	await world.settle(3);
	expect(filesOf(carl)).toEqual(APP);
	for (const [path, text] of Object.entries({ 'App/.git': POINTER, 'App/2.txt': 'her own work\n', 'App/note.md': 'a note, and hers\n' })) basia.fs.put(path, text);
	await world.settle(2);
	return { ada, basia, carl };
}
const HERS = { 'App/2.txt': 'her own work\n', 'App/note.md': 'a note, and hers\n' };
const close = (ada: TestDevice) => ada.engine.api.setRules([{ id: 'app', filter: 'file.inFolder("App")', who: 'everyone', level: 'hidden' }]);

test('what somebody else shares no more goes from the repository too, but for what was changed there; none of it ever comes back to others', async () => {
	const { ada, basia, carl } = await shared();
	await close(ada);
	await world.settle(3);
	expect(filesOf(basia)).toEqual({ ...HERS, 'Plan.md': 'plan\n' });
	expect(filesOf(carl)).toEqual({ 'Plan.md': 'plan\n' });
	// Changed further, and then no repository any more: told of at once, before any look.
	basia.fs.put('App/2.txt', 'her own work, more\n');
	await basia.fs.remove('App/.git', false);
	basia.engine.fileChanged('App/2.txt');
	basia.engine.fileChanged('App/note.md');
	await world.settle(4);
	expect(filesOf(carl)).toEqual({ 'Plan.md': 'plan\n' });
	expect(filesOf(ada)).toEqual(APP);
	// Hers are kept on her device, where nothing syncs, and she is told.
	expect(filesOf(basia)).toEqual({ 'Plan.md': 'plan\n' });
	const aside = [...basia.fs.files.keys()].filter((p) => p.startsWith('.oxidian/unsaved/')).map((p) => basia.fs.text(p)).sort();
	expect(aside).toEqual(['a note, and hers\n', 'her own work, more\n']);
	expect(basia.events.filter((e) => e.type === 'unsaved')).toHaveLength(2);
});

test('shared again while it is a repository, a file changed there is an ordinary one once it is none', async () => {
	const { ada, basia, carl } = await shared();
	await close(ada);
	await world.settle(3);
	await ada.engine.api.setRules([]);
	await world.settle(3);
	await basia.fs.remove('App/.git', false);
	await world.settle(4);
	expect(basia.events.filter((e) => e.type === 'unsaved')).toEqual([]);
	expect(Object.values(filesOf(basia))).toEqual(expect.arrayContaining(Object.values(HERS)));
	expect(Object.values(filesOf(carl))).toEqual(expect.arrayContaining(Object.values(HERS)));
});

test('moved out by others, a file’s old copy doesn’t come back for everyone once the folder is no repository', async () => {
	const { laptop, phone } = await twoDevices();
	await world.settle(2);
	for (const [from, to] of [['App/1.txt', 'Out/1.txt'], ['App/note.md', 'Out/note.md'], ['App/2.txt', 'Out/2.txt']]) {
		await phone.fs.rename(from, to);
		phone.engine.fileRenamed(from, to);
	}
	await world.settle(2);
	expect(filesOf(laptop)).toEqual({ ...KEPT, 'Out/1.txt': 'one\n', 'Out/note.md': 'a note\n', 'Out/2.txt': 'two\n' });
	await laptop.fs.remove('App/.git', false);
	await world.settle(3);
	const { 'App/1.txt': _one, 'App/note.md': _note, ...rest } = KEPT;
	// The one changed in the repository is this person's own, and goes up like any new file.
	const now = { ...rest, 'Out/1.txt': 'one\n', 'Out/note.md': 'a note\n', 'Out/2.txt': 'two\n' };
	expect(filesOf(laptop)).toEqual(now);
	expect(filesOf(phone)).toEqual(now);
});

test('a folder kept again with a repository in it: the rest comes down, and the whole list isn’t asked for at every pass', async () => {
	const { laptop } = await twoDevices({});
	await laptop.engine.setDeviceMode('App', 'skip');
	await world.settle(2);
	expect(Object.keys(filesOf(laptop))).not.toContain('App/1.txt');
	laptop.fs.put('App/src/.git', POINTER);
	await laptop.engine.setDeviceMode('App', 'keep');
	await world.settle(2);
	expect(filesOf(laptop)).toMatchObject({ 'App/1.txt': 'one\n', 'App/note.md': 'a note\n' });
	expect(laptop.fs.text('App/src/deep.ts')).toBeUndefined();
	const { api } = laptop.engine;
	const snapshot = api.snapshot.bind(api);
	let asked = 0;
	api.snapshot = () => (asked++, snapshot());
	await world.settle(3);
	expect(asked).toBe(0);
	// No repository any more: what it kept away comes down.
	await laptop.fs.remove('App/src/.git', false);
	await world.settle(3);
	expect(laptop.fs.text('App/src/deep.ts')).toBe('deep\n');
});

test('a repository is neither emptied to free space nor taken off the device', async () => {
	const { laptop, phone } = await twoDevices();
	await laptop.engine.setDeviceMode('App', 'demand');
	await laptop.engine.setDeviceMode('Plan.md', 'demand');
	await world.settle(1);
	await laptop.engine.evictIdle(0);
	const { 'Plan.md': plan, ...app } = KEPT;
	expect(filesOf(laptop)).toEqual({ ...app, 'Plan.md': '' });
	await laptop.engine.setDeviceMode('App', 'skip');
	await world.settle(2);
	expect(filesOf(laptop)).toMatchObject(app);
	expect(filesOf(phone)).toEqual({ ...APP, 'Plan.md': plan });
});

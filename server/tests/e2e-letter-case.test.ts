import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { MemoryFs } from '@oxidian/sync-client';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/*
	One file, spelled in two ways. On Windows and macOS `Plans/a.md` and `plans/a.md` are the same file, as they are for the
	server. A folder keeps the letters it was made with, so the vault may know a file in it by other letters than the disk lists.
*/

/** A disk of Windows: a file goes into the folder that is there, however whoever writes it spells that. */
class WindowsFs extends MemoryFs {
	constructor(private folder: string) {
		super(undefined, true);
		const inner = this as unknown as { key(path: string): string };
		inner.key = (path) => {
			const lower = path.toLowerCase();
			for (const name of this.files.keys()) if (name.toLowerCase() === lower) return name;
			return lower.startsWith(`${this.folder.toLowerCase()}/`) ? this.folder + path.slice(this.folder.length) : path;
		};
	}

	/** In Explorer, say: with all that is in it. */
	renameFolder(name: string, from = this.folder): void {
		this.folder = name;
		const inIt = [...this.files].filter(([path]) => path.startsWith(`${from}/`));
		for (const [path] of inIt) this.files.delete(path);
		for (const [path, file] of inIt) this.files.set(name + path.slice(from.length), file);
	}

	/** The folder keeps its letters, whatever a file in it is moved to. */
	override async rename(from: string, to: string): Promise<void> {
		await super.rename(from, to.toLowerCase().startsWith(`${this.folder.toLowerCase()}/`) ? this.folder + to.slice(this.folder.length) : to);
	}
}

let world: World;
let laptop: TestDevice;
let phone: TestDevice;
/** What the laptop sent. */
let sent: string[];

async function devices(caseInsensitive: boolean, fs?: MemoryFs, onPhone?: MemoryFs): Promise<void> {
	world = new World(undefined, caseInsensitive);
	sent = [];
	const options: JoinOptions = { ...(fs ? { fs } : {}), trace: (event, fields) => void (event === 'send' && sent.push(JSON.stringify(fields))) };
	laptop = await world.setup('Arthur', options);
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, onPhone ? { fs: onPhone } : undefined);
	await online(phone);
}

afterEach(() => world.stop());

const names = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => !path.startsWith('.')).sort();
const page = (stamp: string) => `# Plan\n\nWhere it stands (as of ${stamp}).\n\nThe rest of the page stays.\n`;

describe('a folder that the disk spells in another way than the vault', () => {
	const moved = ['Docs/Plans/move.md', 'Docs/Plans/move/step.md'];
	const onLaptop = ['Docs/plans/build.md', 'Docs/plans/move.md', 'Docs/plans/move/step.md'];

	beforeEach(async () => {
		await devices(true, new WindowsFs('Docs/plans'));
		laptop.fs.put('Docs/plans/build.md', page('build'));
		await world.settle();
		for (const path of moved) phone.fs.put(path, page('start'));
		await world.settle();
		expect(names(laptop)).toEqual(onLaptop);
	});

	for (const folder of ['Docs/plans', 'Docs/Plans'])
		for (const wait of [0, 30, 'a pass'] as const)
			test(`a program writes two pages twice, the second time after ${wait}, told of in ${folder}: the last text stays, with no copy`, async () => {
				const write = (stamp: string) => {
					for (const path of moved) {
						laptop.fs.put(path, page(stamp));
						laptop.engine.fileChanged(path.replace('Docs/Plans', folder));
					}
				};
				for (const round of ['1', '2', '3']) {
					write(`first ${round}`);
					await (wait === 'a pass' ? world.settle() : Bun.sleep(wait));
					write(`second ${round}`);
					await world.settle();
					for (const d of [laptop, phone]) for (const path of moved) expect(d.fs.text(path)).toBe(page(`second ${round}`));
				}
				expect(names(laptop)).toEqual(onLaptop);
				expect(laptop.events).toEqual([]);
			}, 30_000);

	test('written while nothing told of it, it goes too, and a look with nothing new does nothing about it', async () => {
		laptop.fs.put('Docs/plans/move.md', page('unseen'));
		await world.settle();
		expect(phone.fs.text('Docs/Plans/move.md')).toBe(page('unseen'));
		sent.length = 0;
		await world.settle();
		expect(sent).toEqual([]);
		expect(names(phone)).toEqual([...moved, 'Docs/plans/build.md']);
	});

	test('who asks by the name on the disk hears that the server has it', async () => {
		const asked = 'Docs/plans/move.md';
		const sha256 = () => {
			const hash = createHash('sha256');
			return { update: (bytes: Uint8Array) => hash.update(bytes), digest: () => hash.digest('hex') };
		};
		expect((await laptop.engine.atServer([asked], sha256)).get(asked)?.state).toBe('synced');
		laptop.fs.put(asked, page('not sent yet'));
		expect((await laptop.engine.atServer([asked], sha256)).get(asked)?.state).toBe('waiting');
	});
});

test('two devices whose disks spell the folder differently: each writes, both have all of it, and nothing is deleted or sent again and again', async () => {
	await devices(true, new WindowsFs('Docs/plans'), new WindowsFs('Docs/Plans'));
	laptop.fs.put('Docs/plans/build.md', page('laptop'));
	await world.settle();
	phone.fs.put('Docs/Plans/move.md', page('phone'));
	await world.settle();
	for (const round of ['1', '2', '3']) {
		// (What a program writes within a second of what came from elsewhere may be a change of what it had read before that.)
		await Bun.sleep(1_100);
		const [from, spelled] = round === '2' ? [phone, 'Docs/Plans'] as const : [laptop, 'Docs/plans'] as const;
		for (const name of ['build.md', 'move.md']) {
			from.fs.put(`${spelled}/${name}`, page(`${name} ${round}`));
			if (round !== '3') from.engine.fileChanged(`${spelled}/${name}`);
		}
		await world.settle();
		for (const d of [laptop, phone]) for (const name of ['build.md', 'move.md']) expect(d.fs.text(`Docs/plans/${name}`)).toBe(page(`${name} ${round}`));
	}
	sent.length = 0;
	const last = () => world.server.core(world.vault)['sql'].all<{ n: number }>('SELECT MAX(seq) AS n FROM log')[0].n;
	const before = last();
	await world.settle();
	expect(last()).toBe(before);
	for (const d of [laptop, phone]) {
		expect(d.events).toEqual([]);
		expect(d.fs.trash).toEqual([]);
		expect(names(d).map((path) => path.toLowerCase()).sort()).toEqual(['docs/plans/build.md', 'docs/plans/move.md']);
	}
}, 30_000);

test('a folder renamed in letter case on one of two such disks: the other one keeps its letters, and the name goes round no more than once', async () => {
	const [here, there] = [new WindowsFs('docs'), new WindowsFs('docs')];
	await devices(true, here, there);
	for (const name of ['a', 'b']) here.put(`docs/${name}.md`, `${name}\n`);
	await world.settle();
	here.renameFolder('Docs');
	for (let i = 0; i < 2; i++) await world.settle();
	sent.length = 0;
	const paths = () => world.server.core(world.vault)['sql'].all<{ path: string; n: number }>('SELECT path, (SELECT MAX(seq) FROM log) AS n FROM files ORDER BY path');
	const before = paths();
	expect(before.map((f) => f.path)).toEqual(['Docs/a.md', 'Docs/b.md']);
	for (let i = 0; i < 3; i++) await world.settle();
	expect(paths()).toEqual(before);
	expect(names(laptop)).toEqual(['Docs/a.md', 'Docs/b.md']);
	expect(names(phone)).toEqual(['docs/a.md', 'docs/b.md']);
	// Written on either side after that, it stays one file.
	there.put('docs/a.md', 'a, from there\n');
	here.put('Docs/b.md', 'b, from here\n');
	await world.settle();
	for (const d of [laptop, phone]) {
		expect([d.fs.text('docs/a.md'), d.fs.text('docs/b.md')]).toEqual(['a, from there\n', 'b, from here\n']);
		expect(d.events).toEqual([]);
		expect(names(d)).toHaveLength(2);
	}
}, 30_000);

test('the first start of this version, over a vault that knows some of such a folder by either name: nothing is renamed, deleted or sent', async () => {
	await devices(true, new WindowsFs('Docs/plans'));
	for (const name of ['build', 'log']) laptop.fs.put(`Docs/plans/${name}.md`, page(name));
	await world.settle();
	for (const name of ['move', 'step']) phone.fs.put(`Docs/Plans/${name}.md`, page(name));
	await world.settle();
	const files = () => world.server.core(world.vault)['sql'].all<{ path: string; deleted: number }>('SELECT path, deleted FROM files ORDER BY path');
	const before = files();
	expect(before).toHaveLength(4);
	expect(before.map((f) => f.path)).toEqual(['Docs/Plans/move.md', 'Docs/Plans/step.md', 'Docs/plans/build.md', 'Docs/plans/log.md']);
	for (const old of [laptop, phone]) {
		await old.engine.stop();
		// (The old one may have had any of them by the server's letters just then.)
		for (const [key, value] of [...old.store.data]) {
			if (key !== 'tree:Docs/plans/move.md') continue;
			const rec = { ...(value as { fileId: string }), path: 'Docs/Plans/move.md' };
			old.store.data.delete(key);
			old.store.data.set('tree:Docs/Plans/move.md', rec);
			old.store.data.set(`fid:${rec.fileId}`, rec.path);
		}
		world.devices.splice(world.devices.indexOf(old), 1);
		const now = await world.joined(old.name, old.info, old.engine['ports'].keys, { fs: old.fs, store: old.store });
		await online(now);
	}
	for (let i = 0; i < 3; i++) await world.settle();
	expect(files()).toEqual(before);
	expect([...world.devices[0].store.data.keys()].filter((key) => key.startsWith('tree:')).sort()).toEqual(['build', 'log', 'move', 'step'].map((name) => `tree:Docs/plans/${name}.md`));
	for (const d of world.devices) {
		expect(names(d).map((path) => path.toLowerCase()).sort()).toEqual(['build', 'log', 'move', 'step'].map((name) => `docs/plans/${name}.md`));
		expect(d.events).toEqual([]);
		expect(d.fs.trash).toEqual([]);
	}
}, 30_000);

describe('Obsidian, started anew, names such a page as the disk does', () => {
	const ids = () => world.server.core(world.vault)['sql'].all<{ file_id: string; path: string; deleted: number }>('SELECT file_id, path, deleted FROM files ORDER BY file_id');

	beforeEach(async () => {
		await devices(true, new WindowsFs('Docs/plans'));
		laptop.fs.put('Docs/plans/build.md', page('build'));
		await world.settle();
		for (const name of ['move', 'step']) phone.fs.put(`Docs/Plans/${name}.md`, page(name));
		await world.settle();
	});

	for (const folder of ['Docs/plans', 'Docs/Plans'])
		test(`renamed there, told of in ${folder}, a page stays the file it is`, async () => {
			const before = ids();
			await laptop.fs.rename('Docs/plans/move.md', 'Docs/plans/moved.md');
			laptop.engine.fileRenamed(`${folder}/move.md`, `${folder}/moved.md`);
			await world.settle();
			await world.settle();
			expect(ids().map((f) => [f.file_id, f.deleted, f.path.toLowerCase()])).toEqual(before.map((f) => [f.file_id, 0, f.path.toLowerCase().replace('/move.md', '/moved.md')]));
			for (const d of [laptop, phone]) {
				expect(d.fs.text('Docs/plans/moved.md')).toBe(page('move'));
				expect(names(d)).toHaveLength(3);
				expect(d.fs.trash).toEqual([]);
			}
		}, 30_000);

	for (const [folder, files] of [['Docs/plans', true], ['Docs/Plans', true], ['Docs/Plans', false]] as const)
		test(`the folder renamed there, told of as ${folder}${files ? '' : ', and its files not one by one'}: every page stays the file it is`, async () => {
			const before = ids();
			(laptop.fs as WindowsFs).renameFolder('Docs/later', 'Docs/plans');
			laptop.engine.folderRenamed(folder, 'Docs/later');
			if (files) for (const name of ['build', 'move', 'step']) laptop.engine.fileRenamed(`${folder}/${name}.md`, `Docs/later/${name}.md`);
			await world.settle();
			await world.settle();
			expect(ids()).toEqual(before.map((f) => ({ ...f, path: f.path.replace(/Docs\/plans/i, 'Docs/later') })));
			for (const d of [laptop, phone]) {
				expect(names(d)).toEqual(['build', 'move', 'step'].map((name) => `Docs/later/${name}.md`));
				expect(d.fs.trash).toEqual([]);
			}
		}, 30_000);

	test('renamed there while a scan lists the disk and its record still has the letters it came with, a page stays the file it is', async () => {
		phone.fs.put('Docs/Plans/new.md', page('new'));
		await phone.engine.syncNow();
		await until(() => !!laptop.engine['tree'].get('Docs/Plans/new.md'));
		const before = ids();
		const list = laptop.fs.list.bind(laptop.fs);
		laptop.fs.list = async () => {
			laptop.fs.list = list;
			const entries = await list();
			await laptop.fs.rename('Docs/plans/new.md', 'Docs/plans/named.md');
			laptop.engine.fileRenamed('Docs/plans/new.md', 'Docs/plans/named.md');
			return entries;
		};
		for (let i = 0; i < 2; i++) await world.settle();
		expect(ids().map((f) => [f.file_id, f.deleted, f.path.toLowerCase()])).toEqual(before.map((f) => [f.file_id, 0, f.path.toLowerCase().replace('/new.md', '/named.md')]));
		expect(phone.fs.trash).toEqual([]);
		expect(phone.fs.text('Docs/plans/named.md')).toBe(page('new'));
	}, 30_000);

	test('a picture is changed on either side, and renamed here while it is changed there', async () => {
		phone.fs.put('Docs/Plans/pic.png', 'the picture');
		await world.settle();
		for (const [from, text] of [[laptop, 'from here'], [phone, 'from there']] as const) {
			from.fs.put('Docs/plans/pic.png', text);
			await world.settle();
			for (const d of [laptop, phone]) expect(d.fs.text('Docs/plans/pic.png')).toBe(text);
		}
		await offline(laptop);
		phone.fs.put('Docs/Plans/pic.png', 'from there, later');
		await world.settle();
		await laptop.fs.rename('Docs/plans/pic.png', 'Docs/plans/drawn.png');
		laptop.engine.fileRenamed('Docs/plans/pic.png', 'Docs/plans/drawn.png');
		await online(laptop);
		for (let i = 0; i < 2; i++) await world.settle();
		for (const d of [laptop, phone]) {
			expect(d.fs.text('Docs/plans/drawn.png')).toBe('from there, later');
			expect(names(d)).toHaveLength(4);
			expect(d.events.filter((e) => e.type === 'conflict')).toEqual([]);
		}
	}, 30_000);

	test('a stand-in that is opened while a scan gives its record the letters of the disk comes down', async () => {
		await laptop.engine.setDeviceMode('Docs/plans', 'demand');
		phone.fs.put('Docs/Plans/later.png', 'the picture');
		await phone.engine.syncNow();
		await until(() => !!laptop.engine.placeholderOf('Docs/Plans/later.png'));
		const pass = laptop.engine.syncNow();
		expect(await laptop.engine.downloadNow('Docs/Plans/later.png')).toBe(true);
		await pass;
		expect(laptop.fs.text('Docs/plans/later.png')).toBe('the picture');
	}, 30_000);

	test('deleted there, it goes; opened there, it is live', async () => {
		for (const folder of ['Docs/plans', 'Docs/Plans']) {
			const live = await laptop.engine.openNote(`${folder}/step.md`);
			expect(live?.text.toString()).toBe(page('step'));
			live!.close();
			expect(laptop.engine.kindOf(`${folder}/move.md`)).toBe('note');
		}
		await laptop.fs.remove('Docs/plans/move.md', true);
		laptop.engine.fileDeleted('Docs/plans/move.md');
		await world.settle();
		expect(names(phone).map((path) => path.toLowerCase()).sort()).toEqual(['docs/plans/build.md', 'docs/plans/step.md']);
	}, 30_000);
});

test('a device that was closed while a folder was renamed in letter case doesn’t send the old name back', async () => {
	await devices(true, new WindowsFs('docs'), new WindowsFs('docs'));
	for (const name of ['a', 'b']) laptop.fs.put(`docs/${name}.md`, `${name}\n`);
	await world.settle();
	await offline(phone);
	(laptop.fs as WindowsFs).renameFolder('Docs');
	await world.settle();
	const paths = () => world.server.core(world.vault)['sql'].all<{ path: string; n: number }>('SELECT path, (SELECT MAX(seq) FROM log) AS n FROM files ORDER BY path');
	const before = paths();
	expect(before.map((f) => f.path)).toEqual(['Docs/a.md', 'Docs/b.md']);
	await offline(laptop);
	await online(phone);
	for (let i = 0; i < 2; i++) await world.settle();
	await online(laptop);
	for (let i = 0; i < 2; i++) await world.settle();
	expect(paths()).toEqual(before);
}, 30_000);

// (The other device has a disk that tells letters apart: there the new name shows.)
describe('a name spelled anew while nothing looked', () => {
	for (const [what, from, to] of [['file', 'plan.md', 'Plan.md'], ['folder', 'Docs/plan.md', 'docs/plan.md']] as const)
		for (const isWritten of [false, true])
			test(`of a ${what}${isWritten ? ', and written into' : ''}: every device has the new name and the last text`, async () => {
				await devices(true, undefined, new MemoryFs());
				laptop.fs.put(from, 'the plan\n');
				await world.settle();
				await laptop.fs.rename(from, to);
				if (isWritten) laptop.fs.put(to, 'the plan, longer\n');
				for (let i = 0; i < 2; i++) await world.settle();
				for (const d of [laptop, phone]) {
					expect(names(d)).toEqual([to]);
					expect(d.fs.text(to)).toBe(isWritten ? 'the plan, longer\n' : 'the plan\n');
				}
			}, 30_000);

	test('of a folder with several notes, one of them written into: it moves as one', async () => {
		await devices(true, undefined, new MemoryFs());
		for (const name of ['a', 'b', 'c', 'sub/d']) laptop.fs.put(`docs/${name}.md`, `${name}\n`);
		await world.settle();
		for (const name of ['a', 'b', 'c', 'sub/d']) await laptop.fs.rename(`docs/${name}.md`, `Docs/${name}.md`);
		laptop.fs.put('Docs/b.md', 'b, longer\n');
		laptop.fs.put('Docs/sub/d.md', 'd, longer\n');
		for (let i = 0; i < 3; i++) await world.settle();
		for (const d of [laptop, phone]) {
			expect(names(d)).toEqual(['Docs/a.md', 'Docs/b.md', 'Docs/c.md', 'Docs/sub/d.md']);
			expect(['Docs/b.md', 'Docs/sub/d.md'].map((path) => d.fs.text(path))).toEqual(['b, longer\n', 'd, longer\n']);
			expect(d.events).toEqual([]);
		}
	}, 30_000);

	test('what a write that was cut short left beside an empty file in such a folder stays', async () => {
		await devices(true, new WindowsFs('Docs/plans'));
		laptop.fs.put('Docs/plans/build.md', page('build'));
		await world.settle();
		phone.fs.put('Docs/Plans/pic.png', 'the picture');
		await world.settle();
		laptop.fs.put('Docs/plans/pic.png', '');
		laptop.fs.put('Docs/plans/pic.png.oxidian-old', 'the picture');
		await world.settle();
		expect(laptop.fs.text('Docs/plans/pic.png.oxidian-old')).toBe('the picture');
	}, 30_000);
});

test('where the disk tells letters apart, a second file spelled like another is one of its own: neither text is lost', async () => {
	await devices(false);
	laptop.fs.put('plan.md', 'the one plan\n');
	await world.settle();
	laptop.fs.put('Plan.md', 'another plan\n');
	// (Of one size and one time with the first, as a program may write two.)
	laptop.fs.files.get('Plan.md')!.mtime = laptop.fs.files.get('plan.md')!.mtime;
	laptop.engine.fileCreated('Plan.md', 13);
	await world.settle();
	expect(laptop.fs.text('plan.md')).toBe('the one plan\n');
	for (const d of [laptop, phone]) expect(names(d).map((path) => d.fs.text(path)).sort()).toEqual(['another plan\n', 'the one plan\n']);
}, 30_000);

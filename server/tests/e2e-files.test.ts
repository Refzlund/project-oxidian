import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { offline, online, randomBytes, snapshot, until, World, type TestDevice } from './harness';

/**
 * Several devices, three people, one local server (the same router and vault code the Worker runs),
 * real HTTP and real WebSockets.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(phone);
	await online(basia);
	await world.settle();
});

afterAll(() => world.stop());

describe('every file syncs', () => {
	test('notes, text files, binaries and personal hidden folders reach the right devices', async () => {
		laptop.fs.put('Notes/Plan.md', '# Plan\n\n- [ ] Write the sync\n');
		laptop.fs.put('Data/table.csv', 'a,b\n1,2\n');
		laptop.fs.put('Pics/big.bin', randomBytes(400_000, 7));
		laptop.fs.put('.hidden/config.yaml', 'x: 1\n');
		laptop.fs.put('.git/HEAD', 'ref: main');
		laptop.fs.put('Code/app/.git/HEAD', 'ref: main');
		laptop.fs.put('Code/app/src/index.ts', 'export {}');
		laptop.fs.put('Code/app/node_modules/x/index.js', '');
		laptop.fs.put('.oxidian/unsaved/a.md', 'local only');
		await world.settle();
		for (const d of [phone, basia]) {
			expect(d.fs.text('Notes/Plan.md')).toBe('# Plan\n\n- [ ] Write the sync\n');
			expect(d.fs.text('Data/table.csv')).toBe('a,b\n1,2\n');
			expect(d.fs.files.get('Pics/big.bin')?.bytes).toEqual(randomBytes(400_000, 7));
			expect(d.fs.files.has('.git/HEAD')).toBe(false);
			// A git repository inside the vault is git's to sync, not ours.
			expect(d.fs.files.has('Code/app/src/index.ts')).toBe(false);
			expect(d.fs.files.has('Code/app/node_modules/x/index.js')).toBe(false);
			expect(d.fs.files.has('.oxidian/unsaved/a.md')).toBe(false);
		}
		// Plugins' hidden folders belong to their person: Arthur's phone has it, Basia doesn't.
		expect(phone.fs.text('.hidden/config.yaml')).toBe('x: 1\n');
		expect(basia.fs.files.has('.hidden/config.yaml')).toBe(false);
	});

	test('a large binary is stored as chunks, and an edit re-uploads only the changed ones', async () => {
		const before = world.server.blobs.size;
		const data = randomBytes(400_000, 7);
		const edited = new Uint8Array(data.length + 5);
		edited.set(data.subarray(0, 1000));
		edited.set([1, 2, 3, 4, 5], 1000);
		edited.set(data.subarray(1000), 1005);
		phone.fs.put('Pics/big.bin', edited);
		await world.settle();
		expect(world.server.blobs.size - before).toBeLessThanOrEqual(3);
		expect(laptop.fs.files.get('Pics/big.bin')?.bytes).toEqual(edited);
		expect(basia.fs.files.get('Pics/big.bin')?.bytes).toEqual(edited);
	});

	test('edits, renames and deletes travel both ways', async () => {
		basia.fs.put('Notes/Plan.md', '# Plan\n\n- [x] Write the sync\n');
		await world.settle();
		expect(laptop.fs.text('Notes/Plan.md')).toBe('# Plan\n\n- [x] Write the sync\n');

		await laptop.fs.rename('Data/table.csv', 'Data/renamed.csv');
		laptop.engine.fileRenamed('Data/table.csv', 'Data/renamed.csv');
		await world.settle();
		for (const d of [phone, basia]) {
			expect(d.fs.text('Data/renamed.csv')).toBe('a,b\n1,2\n');
			expect(d.fs.files.has('Data/table.csv')).toBe(false);
		}

		await phone.fs.remove('Data/renamed.csv', false);
		await world.settle();
		expect(laptop.fs.files.has('Data/renamed.csv')).toBe(false);
		expect(basia.fs.trash).toContain('Data/renamed.csv');
	});

	test('a note renamed while another device edits it keeps both changes', async () => {
		laptop.fs.put('Notes/Ideas.md', 'one\ntwo\nthree\n');
		await world.settle();
		await offline(phone);
		await laptop.fs.rename('Notes/Ideas.md', 'Notes/Ideas 2.md');
		laptop.engine.fileRenamed('Notes/Ideas.md', 'Notes/Ideas 2.md');
		phone.fs.put('Notes/Ideas.md', 'one\ntwo!\nthree\n');
		await world.settle();
		await online(phone);
		await world.settle();
		for (const d of [laptop, phone, basia]) {
			expect(d.fs.text('Notes/Ideas 2.md')).toBe('one\ntwo!\nthree\n');
			expect(d.fs.files.has('Notes/Ideas.md')).toBe(false);
		}
	});
});

describe('offline edits and conflicts', () => {
	test('two people editing different lines of a note offline both keep their edits', async () => {
		laptop.fs.put('Notes/Shared.md', 'a\nb\nc\nd\n');
		await world.settle();
		await offline(basia);
		laptop.fs.put('Notes/Shared.md', 'A\nb\nc\nd\n');
		basia.fs.put('Notes/Shared.md', 'a\nb\nc\nD\n');
		await world.settle();
		await online(basia);
		await world.settle();
		for (const d of [laptop, phone, basia]) expect(d.fs.text('Notes/Shared.md')).toBe('A\nb\nc\nD\n');
	});

	test('the same line typed differently on two devices merges character by character', async () => {
		laptop.fs.put('Notes/Line.md', 'hello world\n');
		await world.settle();
		await offline(basia);
		laptop.fs.put('Notes/Line.md', 'hello brave world\n');
		basia.fs.put('Notes/Line.md', 'hello world!\n');
		await world.settle();
		await online(basia);
		await world.settle();
		for (const d of [laptop, basia]) expect(d.fs.text('Notes/Line.md')).toBe('hello brave world!\n');
	});

	test('text files merge line by line', async () => {
		laptop.fs.put('Data/list.txt', '1\n2\n3\n4\n');
		await world.settle();
		await offline(basia);
		laptop.fs.put('Data/list.txt', 'one\n2\n3\n4\n');
		basia.fs.put('Data/list.txt', '1\n2\n3\nfour\n');
		await world.settle();
		await online(basia);
		await world.settle();
		for (const d of [laptop, phone, basia]) expect(d.fs.text('Data/list.txt')).toBe('one\n2\n3\nfour\n');
	});

	test('a binary changed on two devices keeps both, one as a conflict copy', async () => {
		laptop.fs.put('Pics/photo.png', randomBytes(5000, 1));
		await world.settle();
		await offline(basia);
		laptop.fs.put('Pics/photo.png', randomBytes(5000, 2));
		basia.fs.put('Pics/photo.png', randomBytes(5000, 3));
		await world.settle();
		await online(basia);
		await world.settle();
		const copies = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => p.startsWith('Pics/photo (conflict'));
		expect(laptop.fs.files.get('Pics/photo.png')?.bytes).toEqual(randomBytes(5000, 2));
		expect(basia.fs.files.get('Pics/photo.png')?.bytes).toEqual(randomBytes(5000, 2));
		expect(copies(basia)).toHaveLength(1);
		expect(copies(laptop)).toHaveLength(1);
		expect(laptop.fs.files.get(copies(laptop)[0])?.bytes).toEqual(randomBytes(5000, 3));
		expect(basia.events.some((e) => e.type === 'conflict')).toBe(true);
	});

	test('an edit wins over a delete', async () => {
		laptop.fs.put('Notes/Keep.md', 'keep me\n');
		await world.settle();
		await offline(basia);
		await laptop.fs.remove('Notes/Keep.md', true);
		basia.fs.put('Notes/Keep.md', 'keep me, edited\n');
		await world.settle();
		await online(basia);
		await world.settle();
		expect(laptop.fs.text('Notes/Keep.md')).toBe('keep me, edited\n');
	});
});

describe('settings and admin-only files', () => {
	test('each person has their own settings; shared plugin code reaches everyone', async () => {
		laptop.fs.put('.obsidian/appearance.json', '{"theme":"obsidian"}');
		basia.fs.put('.obsidian/appearance.json', '{"theme":"moonstone"}');
		laptop.fs.put('.obsidian/plugins/dataview/main.js', 'console.log(1)');
		laptop.fs.put('.obsidian/workspace.json', '{"layout":"laptop"}');
		await world.settle();
		expect(phone.fs.text('.obsidian/appearance.json')).toBe('{"theme":"obsidian"}');
		expect(basia.fs.text('.obsidian/appearance.json')).toBe('{"theme":"moonstone"}');
		expect(basia.fs.text('.obsidian/plugins/dataview/main.js')).toBe('console.log(1)');
		expect(phone.fs.files.has('.obsidian/workspace.json')).toBe(false);
	});

	test("someone who isn't an admin can't change shared plugin code", async () => {
		basia.fs.put('.obsidian/plugins/dataview/main.js', 'steal()');
		await world.settle();
		expect(laptop.fs.text('.obsidian/plugins/dataview/main.js')).toBe('console.log(1)');
		expect(basia.events.some((e) => e.type === 'refused')).toBe(true);
	});
});

describe('sanity', () => {
	test('all of Arthur’s devices agree on the vault', async () => {
		await world.settle();
		const a = snapshot(laptop.fs);
		const p = snapshot(phone.fs);
		delete a['.obsidian/workspace.json'];
		delete a['.oxidian/unsaved/a.md'];
		delete a['.git/HEAD'];
		for (const k of Object.keys(a)) if (k.startsWith('Code/app/')) delete a[k];
		expect(p).toEqual(a);
		expect(laptop.events.filter((e) => e.type === 'error')).toEqual([]);
		await until(() => laptop.engine.connected && basia.engine.connected);
	});
});

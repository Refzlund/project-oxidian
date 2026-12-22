import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { offline, online, sentText, until, World, type TestDevice } from './harness';

/** Cases an independent review found, each reproduced first and then fixed. */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;

beforeAll(async () => {
	// Arthur's devices run Windows: letter case doesn't tell files apart.
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(phone);
	await online(basia);
	await until(() => laptop.engine.connected && phone.engine.connected && basia.engine.connected);
});

afterAll(() => world.stop());

const sentToBasia = () => sentText(world, basia);
const fileIdOf = (d: TestDevice, path: string) =>
	[...d.store.data.entries()].find(([k]) => k === `tree:${path}`)?.[1] as { fileId: string } | undefined;

describe('deletions', () => {
	test('a pure deletion in a live note reaches the other editor and is stored', async () => {
		laptop.fs.put('Del.md', 'Hello world\n');
		await world.settle();
		const a = (await laptop.engine.openNote('Del.md'))!;
		const b = (await basia.engine.openNote('Del.md'))!;
		await until(() => b.text.toString() === 'Hello world\n');
		a.text.delete(5, 6);
		await until(() => b.text.toString() === 'Hello\n');
		a.close();
		b.close();
		await world.settle();
		// The server forgets its loaded copy (as after hibernation) and reads the note back from storage.
		world.server.core(world.vault).notes.forget(fileIdOf(laptop, 'Del.md')!.fileId);
		phone.fs.put('Del.md', 'Hello\nagain\n');
		await world.settle();
		expect(basia.fs.text('Del.md')).toBe('Hello\nagain\n');
		expect(laptop.fs.text('Del.md')).toBe('Hello\nagain\n');
	});

	test('deleting lines on disk reaches others after the server reloads', async () => {
		laptop.fs.put('Lines.md', 'keep\nremove me\n');
		await world.settle();
		laptop.fs.put('Lines.md', 'keep\n');
		await world.settle();
		world.server.core(world.vault).notes.forget(fileIdOf(laptop, 'Lines.md')!.fileId);
		await offline(basia);
		await online(basia);
		await world.settle();
		expect(basia.fs.text('Lines.md')).toBe('keep\n');
		const state = world.server.core(world.vault).notes.text(fileIdOf(laptop, 'Lines.md')!.fileId);
		expect(state).toBe('keep\n');
	});
});

describe('Private: the waits', () => {
	test('editing the Private line in passing never shares the note', async () => {
		laptop.fs.put('Plans.md', '---\nPrivate: true\n---\nsecret plan zebra\n');
		await world.settle();
		expect(basia.fs.files.has('Plans.md')).toBe(false);
		const a = (await laptop.engine.openNote('Plans.md'))!;
		const at = a.text.toString().indexOf('true');
		a.text.delete(at + 3, 1);
		a.text.insert(at + 3, 'x');
		await Bun.sleep(100);
		a.text.delete(at + 3, 1);
		a.text.insert(at + 3, 'e');
		a.close();
		await world.settle();
		expect(basia.fs.files.has('Plans.md')).toBe(false);
		expect(sentToBasia()).not.toContain('zebra');
	});

	test('a note the owner makes public opens up only after 30 quiet seconds', async () => {
		laptop.fs.put('Plans.md', '---\nPrivate: false\n---\nsecret plan zebra\n');
		await world.settle(2, false);
		expect(basia.fs.files.has('Plans.md')).toBe(false);
		world.server.advance(31_000);
		await world.settle();
		expect(basia.fs.text('Plans.md')).toContain('zebra');
	});

	test('a new note is held from others for a moment (`LIMITS.newFileHoldMs`)', async () => {
		laptop.fs.put('Fresh.md', 'just made\n');
		await world.settle(2, false);
		expect(phone.fs.text('Fresh.md')).toBe('just made\n');
		expect(basia.fs.files.has('Fresh.md')).toBe(false);
		await world.settle();
		expect(basia.fs.text('Fresh.md')).toBe('just made\n');
	});
});

describe('losing access while offline', () => {
	test("Basia's offline edits to a note that became private are kept on her device", async () => {
		laptop.fs.put('Shared.md', 'a\nb\n');
		await world.settle();
		expect(basia.fs.text('Shared.md')).toBe('a\nb\n');
		await offline(basia);
		basia.fs.put('Shared.md', 'a\nb\nmy offline thought\n');
		laptop.fs.put('Shared.md', '---\nPrivate: true\n---\na\nb\n');
		await world.settle();
		await online(basia);
		await world.settle();
		expect(basia.fs.files.has('Shared.md')).toBe(false);
		expect(basia.fs.text('.oxidian/unsaved/Shared.md')).toBe('a\nb\nmy offline thought\n');
		expect(basia.events.some((e) => e.type === 'unsaved')).toBe(true);
	});
});

describe('open notes', () => {
	test("the editor's own saves while a note is open make no conflict copies and lose no keystrokes", async () => {
		laptop.fs.put('Open.md', 'line one\n');
		await world.settle();
		const a = (await laptop.engine.openNote('Open.md'))!;
		a.text.insert(a.text.length, 'abc');
		// Obsidian saves what the editor had a moment ago, then the user types on.
		laptop.fs.put('Open.md', 'line one\nabc');
		a.text.insert(a.text.length, 'd');
		laptop.engine.fileChanged('Open.md');
		await world.settle();
		// (As the app's editors do: they always say what was saved last.)
		a.close(() => 'line one\nabc');
		await world.settle();
		expect([...laptop.fs.files.keys()].filter((p) => p.startsWith('Open (conflict'))).toEqual([]);
		expect(laptop.fs.text('Open.md')).toBe('line one\nabcd');
		expect(basia.fs.text('Open.md')).toBe('line one\nabcd');
	});
});

describe('open notes: deletes and renames', () => {
	const copies = (d: TestDevice, base: string) => [...d.fs.files.keys()].filter((p) => p.startsWith(`${base} (conflict`));

	test('a note deleted while its editor is open stays deleted everywhere', async () => {
		laptop.fs.put('Gone.md', 'bye\n');
		await world.settle();
		const a = (await laptop.engine.openNote('Gone.md'))!;
		await laptop.fs.remove('Gone.md', true);
		laptop.engine.fileDeleted('Gone.md');
		await laptop.engine.idle();
		a.close();
		await world.settle();
		for (const d of [laptop, phone, basia]) expect(d.fs.files.has('Gone.md')).toBe(false);
	});

	test('a note whose editor closes just before the delete is handled stays deleted too', async () => {
		laptop.fs.put('Gone2.md', 'bye\n');
		await world.settle();
		const a = (await laptop.engine.openNote('Gone2.md'))!;
		await laptop.fs.remove('Gone2.md', true);
		a.close();
		laptop.engine.fileDeleted('Gone2.md');
		await world.settle();
		for (const d of [laptop, phone, basia]) expect(d.fs.files.has('Gone2.md')).toBe(false);
	});

	test('renaming an open note keeps it held: lagging saves at the new path make no conflict copies', async () => {
		laptop.fs.put('R.md', 'start\n');
		await world.settle();
		const a = (await laptop.engine.openNote('R.md'))!;
		await laptop.fs.rename('R.md', 'R2.md');
		laptop.engine.fileRenamed('R.md', 'R2.md');
		a.text.insert(a.text.length, 'ab');
		laptop.fs.put('R2.md', 'start\na');
		a.text.insert(a.text.length, 'c');
		laptop.engine.fileChanged('R2.md');
		await world.settle();
		a.close(() => 'start\na');
		await world.settle();
		expect(copies(laptop, 'R2')).toEqual([]);
		expect(laptop.fs.text('R2.md')).toBe('start\nabc');
		expect(phone.fs.text('R2.md')).toBe('start\nabc');
	});

	test('a change on disk not yet read when the note opens is kept, not overwritten', async () => {
		laptop.fs.put('Ext.md', 'old\n');
		await world.settle();
		// Another app changes the note; the engine hasn't looked yet when the editor opens it.
		laptop.fs.put('Ext.md', 'old\nadded by another app\n');
		const a = (await laptop.engine.openNote('Ext.md'))!;
		expect(a.text.toString()).toBe('old\nadded by another app\n');
		a.close();
		await world.settle();
		expect(laptop.fs.text('Ext.md')).toBe('old\nadded by another app\n');
		expect(phone.fs.text('Ext.md')).toBe('old\nadded by another app\n');
	});

	test('typing on in a brand-new note: the words saved before it binds live are kept', async () => {
		laptop.fs.put('Brand new.md', 'first');
		await world.settle();
		laptop.fs.put('Brand new.md', 'first second');
		const a = (await laptop.engine.openNote('Brand new.md'))!;
		expect(a.text.toString()).toBe('first second');
		a.text.insert(a.text.length, ' third');
		a.close();
		await world.settle();
		expect(laptop.fs.text('Brand new.md')).toBe('first second third');
		expect(phone.fs.text('Brand new.md')).toBe('first second third');
	});

	test('a rename that only changes letter case makes no conflict copy on Windows', async () => {
		laptop.fs.put('plan.md', 'the plan\n');
		await world.settle();
		await laptop.fs.rename('plan.md', 'Plan.md');
		laptop.engine.fileRenamed('plan.md', 'Plan.md');
		await world.settle();
		for (const d of [laptop, phone, basia]) {
			expect(copies(d, 'Plan')).toEqual([]);
			expect(copies(d, 'plan')).toEqual([]);
			expect([...d.fs.files.keys()].filter((p) => p.toLowerCase() === 'plan.md')).toEqual(['Plan.md']);
		}
	});
});

describe('paths', () => {
	test("a path held by someone else's hidden note: both exist, each keeps theirs there, and nothing about the hidden one is revealed", async () => {
		laptop.fs.put('Journal.md', '---\nPrivate: true\n---\nArthur only\n');
		await world.settle();
		basia.fs.put('Journal.md', "Basia's journal\n");
		await world.settle();
		expect(basia.fs.text('Journal.md')).toBe("Basia's journal\n");
		expect(basia.events.filter((e) => e.type === 'conflict')).toEqual([]);
		// Arthur sees both: his at the path, hers with her name.
		expect(laptop.fs.text('Journal (Basia).md')).toBe("Basia's journal\n");
		expect(laptop.fs.text('Journal.md')).toContain('Arthur only');
		expect(sentToBasia()).not.toContain('Arthur only');
	});
});

describe('large notes', () => {
	const big = (n: number) => Array.from({ length: n }, (_, i) => `line ${i} ${'x'.repeat(60)}`).join('\n') + '\n';

	test('a note too large for live editing syncs whole, and the server still reads Private from it', async () => {
		const text = big(80_000); // about 5.5 MB
		laptop.fs.put('Big public.md', text);
		laptop.fs.put('Big private.md', '---\nPrivate: true\n---\n' + text);
		await world.settle();
		expect(basia.fs.text('Big public.md')).toBe(text);
		expect(phone.fs.text('Big private.md')).toBe('---\nPrivate: true\n---\n' + text);
		expect(basia.fs.files.has('Big private.md')).toBe(false);
	}, 20_000);

	test('a 3 MB live note is stored in segments, each in parts no larger than 1 MB, and reads back whole', async () => {
		const text = big(45_000);
		laptop.fs.put('Medium.md', text);
		await world.settle();
		expect(basia.fs.text('Medium.md')).toBe(text);
		const core = world.server.core(world.vault);
		const id = fileIdOf(laptop, 'Medium.md')!.fileId;
		const keys = core.segments.layout(id).keys;
		expect(keys.length).toBeGreaterThan(5);
		const sizes = core['sql'].all<{ n: number }>('SELECT length(data) AS n FROM note_parts WHERE file_id LIKE ?', id + '%');
		expect(Math.max(...sizes.map((s) => s.n))).toBeLessThanOrEqual(1024 * 1024);
		core.segments.forget(id);
		expect(core.segments.text(id)).toBe(text);
	});
});

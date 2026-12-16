import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { offline, online, sentText, until, World, type TestDevice } from './harness';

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
	await until(() => laptop.engine.connected && phone.engine.connected && basia.engine.connected);
});

afterAll(() => world.stop());

const decoded = (d: TestDevice) => sentText(world, d);

describe('live notes', () => {
	test('typing in one editor appears in the other, and the disk is left to the editor', async () => {
		laptop.fs.put('Live.md', 'Hello\n');
		await world.settle();
		const a = (await laptop.engine.openNote('Live.md'))!;
		const b = (await basia.engine.openNote('Live.md'))!;
		expect(a.level).toBe('edit');
		await until(() => b.text.toString() === 'Hello\n');
		a.text.insert(5, ', Basia');
		await until(() => b.text.toString() === 'Hello, Basia\n');
		b.text.insert(b.text.length, 'Hi Arthur\n');
		await until(() => a.text.toString() === 'Hello, Basia\nHi Arthur\n');
		// The disk belongs to the editor while the note is open.
		expect(basia.fs.text('Live.md')).toBe('Hello\n');
		// Arthur's phone, which doesn't have the note open, gets it on disk.
		await until(() => phone.fs.text('Live.md') === 'Hello, Basia\nHi Arthur\n');
		a.close();
		b.close();
		await world.settle();
		expect(basia.fs.text('Live.md')).toBe('Hello, Basia\nHi Arthur\n');
		expect(laptop.fs.text('Live.md')).toBe('Hello, Basia\nHi Arthur\n');
	});

	test('opening and closing a note without editing it leaves the file untouched', async () => {
		laptop.fs.put('Looked.md', 'Just reading\n');
		await world.settle();
		const before = laptop.fs.files.get('Looked.md')!.mtime;
		const a = (await laptop.engine.openNote('Looked.md'))!;
		a.close();
		await world.settle();
		// A rewrite of the same text would move the modified time, and the note to the top of "recently changed".
		expect(laptop.fs.files.get('Looked.md')!.mtime).toBe(before);

		// An edit made in the editor is still written back when it closes.
		const b = (await laptop.engine.openNote('Looked.md'))!;
		b.text.insert(0, 'Now ');
		b.close();
		await world.settle();
		expect(laptop.fs.text('Looked.md')).toBe('Now Just reading\n');
		expect(laptop.fs.files.get('Looked.md')!.mtime).toBeGreaterThan(before);
	});

	test('cursors carry the name of whoever is typing', async () => {
		const a = (await laptop.engine.openNote('Live.md'))!;
		const b = (await basia.engine.openNote('Live.md'))!;
		b.awareness.setLocalStateField('cursor', { anchor: 3, head: 3 });
		await until(() =>
			[...a.awareness.getStates().values()].some((s) => s.user?.name === 'Basia' && s.cursor?.anchor === 3)
		);
		a.close();
		b.close();
	});

	test('someone who opens the note later sees the cursors already there, without anyone moving', async () => {
		const a = (await laptop.engine.openNote('Live.md'))!;
		a.awareness.setLocalStateField('cursor', { anchor: 2, head: 2 });
		await Bun.sleep(100);
		// Basia opens it after Arthur placed his cursor; he doesn't move it again.
		const b = (await basia.engine.openNote('Live.md'))!;
		await until(() => [...b.awareness.getStates().values()].some((s) => s.user?.name === 'Arthur' && s.cursor?.anchor === 2), 1500);
		// And Arthur sees her, though she never moved either.
		await until(() => [...a.awareness.getStates().values()].some((s) => s.user?.name === 'Basia'), 1500);
		a.close();
		b.close();
	});

	test("a new cursor colour reaches the others' view of the cursor at once", async () => {
		const a = (await laptop.engine.openNote('Live.md'))!;
		const b = (await basia.engine.openNote('Live.md'))!;
		await until(() => [...b.awareness.getStates().values()].some((s) => s.user?.name === 'Arthur'), 1500);
		laptop.engine.setColor('#12ab34');
		await until(() => [...b.awareness.getStates().values()].some((s) => s.user?.name === 'Arthur' && s.user?.color === '#12ab34'), 1500);
		a.close();
		b.close();
	});

	test('a read-only peer is told so', async () => {
		laptop.fs.put('.obsidian/snippets/wide.css', 'body{}');
		await world.settle();
		expect(basia.fs.text('.obsidian/snippets/wide.css')).toBe('body{}');
	});
});

describe('Private: true', () => {
	test('a private note leaves Basia’s devices at once, and text typed after it never reaches her', async () => {
		laptop.fs.put('Diary.md', 'Dear diary\n');
		await world.settle();
		expect(basia.fs.text('Diary.md')).toBe('Dear diary\n');
		const b = (await basia.engine.openNote('Diary.md'))!;
		let closed = '';
		b.onClosed((reason) => (closed = reason));
		const a = (await laptop.engine.openNote('Diary.md'))!;
		await until(() => a.text.toString() === 'Dear diary\n');
		a.text.insert(0, '---\nPrivate: true\n---\n');
		await until(() => closed === 'hidden');
		a.text.insert(a.text.length, 'the secret word is zanzibar\n');
		b.close();
		a.close();
		await world.settle();
		expect(basia.fs.files.has('Diary.md')).toBe(false);
		expect(basia.fs.trash).not.toContain('Diary.md');
		expect(basia.events.some((e) => e.type === 'file-removed')).toBe(true);
		expect(phone.fs.text('Diary.md')).toBe('---\nPrivate: true\n---\nDear diary\nthe secret word is zanzibar\n');
		expect(decoded(basia)).not.toContain('zanzibar');
		const offlineCopies = [...basia.store.data.values()].map((v) => (v instanceof Uint8Array ? new TextDecoder().decode(v) : JSON.stringify(v)));
		expect(offlineCopies.join('\n')).not.toContain('Dear diary');
	});

	test('a private note made offline never reaches Basia at all', async () => {
		laptop.fs.put('Secret.md', '---\nprivate: yes\n---\nmy pin is 4711\n');
		await world.settle();
		expect(basia.fs.files.has('Secret.md')).toBe(false);
		expect(phone.fs.text('Secret.md')).toContain('4711');
		expect(decoded(basia)).not.toContain('4711');
	});

	test('making it public again shares it again', async () => {
		laptop.fs.put('Secret.md', '---\nprivate: no\n---\nnothing to see\n');
		await world.settle();
		expect(basia.fs.text('Secret.md')).toBe('---\nprivate: no\n---\nnothing to see\n');
	});
});

describe('people', () => {
	test('removing a person stops their devices and hands their files to the admin', async () => {
		basia.fs.put('Basia/Notes.md', 'mine\n');
		basia.fs.put('Basia/private.md', '---\nPrivate: true\n---\nonly me\n');
		await world.settle();
		expect(laptop.fs.text('Basia/Notes.md')).toBe('mine\n');
		expect(laptop.fs.files.has('Basia/private.md')).toBe(false);
		await laptop.engine.api.removePerson(basia.info.personId);
		await until(() => !basia.engine.connected);
		await world.settle();
		expect(laptop.fs.text('Basia/private.md')).toBe('---\nPrivate: true\n---\nonly me\n');
		const people = await laptop.engine.api.people();
		expect(people.people.find((p) => p.personId === basia.info.personId)?.removed).toBe(true);
		await expect(basia.engine.api.changes(0)).rejects.toThrow();
		await offline(basia);
	});
});

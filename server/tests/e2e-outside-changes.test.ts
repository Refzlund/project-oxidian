import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, randomBytes, snapshot, World, type TestDevice } from './harness';

/**
 * What happens in a real vault: Obsidian makes new notes (Untitled, then renamed by the title), other plugins and
 * AI agents write straight to the files, sometimes many in a burst, sometimes the same file over and over. None of
 * that may make conflict copies, mix one note's text into another, or leave devices disagreeing. And every kind
 * of file syncs, byte for byte.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
const conflicts = (d: TestDevice) => [...d.fs.files.keys()].filter((p) => /conflict/i.test(p));
const live = (d: TestDevice) => d.engine as unknown as { notes: { isLive(id: string): boolean } };

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	laptop.fs.put('Projects/Plan.md', '# Plan\nThe previous note, with its own text.\n');
	await world.settle();
});
afterAll(() => world.stop());

test("a new note made while another is open: no conflict copy, and none of the other note's text in it", async () => {
	// Plan.md is open and being typed in.
	const plan = (await laptop.engine.openNote('Projects/Plan.md'))!;
	plan.text.insert(plan.text.length, 'typing in the previous note\n');
	// Obsidian makes "Untitled.md" (empty) and switches the tab to it: the old note's editor closes, the new one opens.
	laptop.fs.put('Projects/Untitled.md', '');
	laptop.engine.fileChanged('Projects/Untitled.md');
	plan.close();
	await laptop.engine.syncNow();
	const fresh = (await laptop.engine.openNote('Projects/Untitled.md'))!;
	expect(fresh.text.toString()).toBe('');
	// The title is typed: Obsidian renames the file, then the body is typed.
	await laptop.fs.rename('Projects/Untitled.md', 'Projects/My idea.md');
	laptop.engine.fileRenamed('Projects/Untitled.md', 'Projects/My idea.md');
	fresh.text.insert(0, 'A brand new idea\n');
	fresh.close();
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(conflicts(d)).toEqual([]);
		expect(d.fs.text('Projects/My idea.md')).toBe('A brand new idea\n');
		expect(d.fs.files.has('Projects/Untitled.md')).toBe(false);
		expect(d.fs.text('Projects/Plan.md')).toBe('# Plan\nThe previous note, with its own text.\ntyping in the previous note\n');
	}
});

test('ten new notes in a row, each made and switched to right away, stay separate', async () => {
	for (let i = 0; i < 10; i++) {
		const path = i === 0 ? 'Inbox/Untitled.md' : `Inbox/Untitled ${i}.md`;
		laptop.fs.put(path, '');
		laptop.engine.fileChanged(path);
		const note = await laptop.engine.openNote(path);
		if (note) {
			note.text.insert(0, `note ${i}\n`);
			note.close();
		} else {
			// Not synced yet when the editor asked: the editor saves to disk instead, as Obsidian does.
			laptop.fs.put(path, `note ${i}\n`);
			laptop.engine.fileChanged(path);
		}
	}
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(conflicts(d)).toEqual([]);
		for (let i = 0; i < 10; i++) expect(d.fs.text(i === 0 ? 'Inbox/Untitled.md' : `Inbox/Untitled ${i}.md`)).toBe(`note ${i}\n`);
	}
});

test('an AI agent writing a burst of files, editing some twice, renaming and deleting others, while the phone edits another note', async () => {
	const phoneNote = (await phone.engine.openNote('Projects/Plan.md'))!;
	for (let i = 0; i < 60; i++) laptop.fs.put(`Agent/note ${i}.md`, `draft ${i}\n`);
	for (let i = 0; i < 60; i += 3) laptop.fs.put(`Agent/note ${i}.md`, `draft ${i}\nrevised by the agent\n`);
	laptop.fs.put('Agent/data.json', JSON.stringify({ items: [1, 2, 3] }, null, 2));
	laptop.fs.put('Agent/chart.png', randomBytes(30_000, 5));
	phoneNote.text.insert(phoneNote.text.length, 'phone adds a line meanwhile\n');
	await laptop.engine.syncNow();
	for (let i = 0; i < 60; i += 10) await laptop.fs.rename(`Agent/note ${i}.md`, `Agent/renamed ${i}.md`);
	for (let i = 5; i < 60; i += 10) await laptop.fs.remove(`Agent/note ${i}.md`, false);
	phoneNote.close();
	await world.settle();
	await world.settle();
	expect(conflicts(laptop)).toEqual([]);
	expect(conflicts(phone)).toEqual([]);
	expect(snapshot(phone.fs)).toEqual(snapshot(laptop.fs));
	expect(laptop.fs.text('Agent/renamed 30.md')).toBe('draft 30\nrevised by the agent\n');
	expect(laptop.fs.files.has('Agent/note 15.md')).toBe(false);
	expect(laptop.fs.text('Projects/Plan.md')).toContain('phone adds a line meanwhile');
});

test('a program rewriting the same file over and over while sync runs ends with its last write everywhere', async () => {
	for (let i = 0; i < 40; i++) {
		laptop.fs.put('Logs/progress.md', `step ${i}\n`);
		laptop.fs.put('Logs/progress.bin', randomBytes(5000, i));
		laptop.engine.fileChanged('Logs/progress.md');
		laptop.engine.fileChanged('Logs/progress.bin');
		if (i % 7 === 0) await Bun.sleep(5);
	}
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(conflicts(d)).toEqual([]);
		expect(d.fs.text('Logs/progress.md')).toBe('step 39\n');
		expect(d.fs.files.get('Logs/progress.bin')?.bytes).toEqual(randomBytes(5000, 39));
	}
});

test('a rewrite in the same clock tick, same size, is still noticed (time and size alone would miss it)', async () => {
	for (const [path, a, b] of [
		['Ticks/same.bin', randomBytes(4000, 1), randomBytes(4000, 2)],
		['Ticks/same.md', new TextEncoder().encode('version A\n'), new TextEncoder().encode('version B\n')]
	] as const) {
		laptop.fs.put(path, a);
		await laptop.engine.syncNow();
		// Another program writes again with the same size, and the file system keeps the same time.
		const f = laptop.fs.files.get(path)!;
		laptop.fs.files.set(path, { bytes: b, mtime: f.mtime });
		await world.settle();
		expect(phone.fs.files.get(path)?.bytes).toEqual(b);
	}
});

test("an out-of-date log entry for a file this device already sent a newer version of doesn't make a conflict copy", async () => {
	laptop.fs.put('Stale/x.bin', randomBytes(3000, 1));
	await laptop.engine.syncNow();
	const v1 = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Stale/x.bin')!;
	laptop.fs.put('Stale/x.bin', randomBytes(3000, 2));
	await laptop.engine.syncNow();
	// Changed again on disk, and now an entry read before version 2 arrives (as from one page naming it twice).
	laptop.fs.put('Stale/x.bin', randomBytes(3000, 3));
	await (laptop.engine as unknown as { apply(e: unknown): Promise<void> }).apply({ seq: 0, action: 'put', file: v1 });
	await world.settle();
	expect(conflicts(laptop)).toEqual([]);
	expect(phone.fs.files.get('Stale/x.bin')?.bytes).toEqual(randomBytes(3000, 3));
});

test('a program editing a note on disk while the phone types in it: both kept, merged, no conflict copy', async () => {
	laptop.fs.put('Projects/Shared.md', 'one\ntwo\nthree\n');
	await world.settle();
	const typing = (await phone.engine.openNote('Projects/Shared.md'))!;
	typing.text.insert(0, 'phone: ');
	laptop.fs.put('Projects/Shared.md', 'one\ntwo\nthree\nagent appended\n');
	await world.settle();
	typing.close();
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(conflicts(d)).toEqual([]);
		expect(d.fs.text('Projects/Shared.md')).toBe('phone: one\ntwo\nthree\nagent appended\n');
	}
});

test('every kind of file syncs byte for byte: documents, archives, video, images, odd names, no extension', async () => {
	const files: Record<string, Uint8Array> = {
		'Files/report.pdf': randomBytes(120_000, 1),
		'Files/archive.zip': randomBytes(250_000, 2),
		'Files/clip.mp4': randomBytes(3_000_000, 3),
		'Files/photo.jpeg': randomBytes(80_000, 4),
		'Files/drawing.excalidraw.md': new TextEncoder().encode('# Drawing\n```json\n{}\n```\n'),
		'Files/board.canvas': new TextEncoder().encode('{"nodes":[],"edges":[]}'),
		'Files/LICENSE': new TextEncoder().encode('no extension at all'),
		'Files/Æblegrød og ünïcödé 🍎.docx': randomBytes(40_000, 6),
		'Files/deep/er/and/deeper/data.sqlite': randomBytes(64_000, 7),
		'Files/empty.bin': new Uint8Array(0)
	};
	for (const [path, bytes] of Object.entries(files)) laptop.fs.put(path, bytes);
	await world.settle();
	for (const [path, bytes] of Object.entries(files)) expect(phone.fs.files.get(path)?.bytes).toEqual(bytes);
	expect(conflicts(phone)).toEqual([]);
}, 60_000);

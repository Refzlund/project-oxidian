import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/**
 * On demand (selective sync wave 2). The phone keeps `Library` as placeholders: a note is its frontmatter, any other
 * file is empty. They download when used, and go back to placeholders after a quiet period. The laptop and the
 * server must never see a placeholder as the file's content, nor a cleared file as a deletion.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;

const BOOK = '---\ntitle: Dune\nrating: 5\n---\nA long review of the book.\n';
const BOOK_HEAD = '---\ntitle: Dune\nrating: 5\n---\n';

beforeAll(async () => {
	world = new World(undefined, true);
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	await world.settle();
});

afterAll(() => world.stop());

const has = (d: TestDevice, path: string) => d.fs.files.has(path);
const placeholder = (path: string) => phone.engine.placeholderOf(path);

describe('on demand', () => {
	test('files kept here become placeholders after the quiet period, and nothing else changes', async () => {
		laptop.fs.put('Library/Dune.md', BOOK);
		laptop.fs.put('Library/cover.png', 'PNG cover-bytes');
		for (let i = 0; i < 25; i++) laptop.fs.put(`Library/Shelf/Book ${i}.md`, `book ${i}\n`);
		await world.settle();
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK);

		await phone.engine.setDeviceMode('Library', 'demand');
		// Just chosen: each file's quiet period starts now, so nothing goes yet.
		expect(await phone.engine.evictIdle(60_000)).toBe(0);
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK);

		expect(await phone.engine.evictIdle(0)).toBe(27);
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK_HEAD);
		expect(phone.fs.text('Library/cover.png')).toBe('');
		expect(phone.fs.text('Library/Shelf/Book 3.md')).toBe('');
		expect(placeholder('Library/cover.png')).toEqual({ size: 15 });

		await world.settle();
		// Never an edit, never a deletion: the laptop keeps everything whole and nothing paused.
		expect(phone.engine.progress.state).not.toBe('paused');
		expect(laptop.fs.text('Library/Dune.md')).toBe(BOOK);
		expect(laptop.fs.text('Library/cover.png')).toBe('PNG cover-bytes');
		expect(laptop.fs.text('Library/Shelf/Book 3.md')).toBe('book 3\n');
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK_HEAD);
	});

	test('a new file arrives as a placeholder, and its properties stay current', async () => {
		laptop.fs.put('Library/Arrival.md', '---\nstatus: new\n---\nBody stays on the server.\n');
		await world.settle();
		expect(phone.fs.text('Library/Arrival.md')).toBe('---\nstatus: new\n---\n');
		expect(laptop.fs.text('Library/Arrival.md')).toBe('---\nstatus: new\n---\nBody stays on the server.\n');

		laptop.fs.put('Library/Arrival.md', '---\nstatus: read\n---\nBody stays on the server.\n');
		await world.settle();
		expect(phone.fs.text('Library/Arrival.md')).toBe('---\nstatus: read\n---\n');

		// A change to the body only leaves the placeholder as it is.
		laptop.fs.put('Library/Arrival.md', '---\nstatus: read\n---\nBody stays on the server, longer now.\n');
		await world.settle();
		expect(phone.fs.text('Library/Arrival.md')).toBe('---\nstatus: read\n---\n');
		expect(laptop.fs.text('Library/Arrival.md')).toBe('---\nstatus: read\n---\nBody stays on the server, longer now.\n');
	});

	test('a note without frontmatter is an empty placeholder', async () => {
		laptop.fs.put('Library/Plain.md', 'just text\n');
		await world.settle();
		expect(phone.fs.text('Library/Plain.md')).toBe('');
		expect(placeholder('Library/Plain.md')).not.toBeNull();
	});

	test('a rename elsewhere moves the placeholder', async () => {
		await laptop.fs.rename('Library/Plain.md', 'Library/Renamed.md');
		await world.settle();
		expect(has(phone, 'Library/Plain.md')).toBe(false);
		expect(placeholder('Library/Renamed.md')).not.toBeNull();
		expect(laptop.fs.text('Library/Renamed.md')).toBe('just text\n');
	});

	test('an empty placeholder renamed outside Obsidian is a rename, not a delete', async () => {
		await phone.fs.rename('Library/Renamed.md', 'Library/Elsewhere.md');
		await world.settle();
		// Its modified time came along with it, which a new empty note wouldn't have.
		expect(placeholder('Library/Elsewhere.md')).not.toBeNull();
		expect(laptop.fs.text('Library/Elsewhere.md')).toBe('just text\n');
		expect(has(laptop, 'Library/Renamed.md')).toBe(false);
	});

	test('a rename made on the phone moves the file on the server, which keeps its content', async () => {
		await phone.fs.rename('Library/Elsewhere.md', 'Library/Renamed again.md');
		phone.engine.fileRenamed('Library/Elsewhere.md', 'Library/Renamed again.md');
		await world.settle();
		expect(laptop.fs.text('Library/Renamed again.md')).toBe('just text\n');
		expect(has(laptop, 'Library/Renamed.md')).toBe(false);
		expect(placeholder('Library/Renamed again.md')).not.toBeNull();
		// The server's version moved on with the rename: a later edit there still reaches the placeholder.
		laptop.fs.put('Library/Renamed again.md', '---\nseen: yes\n---\njust text\n');
		await world.settle();
		expect(phone.fs.text('Library/Renamed again.md')).toBe('---\nseen: yes\n---\n');
	});

	test('opening a placeholder note downloads it, and it syncs as usual from then on', async () => {
		const live = (await phone.engine.openNote('Library/Dune.md'))!;
		expect(live).not.toBeNull();
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK);
		expect(placeholder('Library/Dune.md')).toBeNull();
		live.close();
		await world.settle();
		laptop.fs.put('Library/Dune.md', BOOK + 'Second read.\n');
		await world.settle();
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK + 'Second read.\n');
		expect(laptop.fs.text('Library/Dune.md')).toBe(BOOK + 'Second read.\n');
	});

	test('download now brings any file down whole', async () => {
		expect(await phone.engine.downloadNow('Library/cover.png')).toBe(true);
		expect(phone.fs.text('Library/cover.png')).toBe('PNG cover-bytes');
		expect(placeholder('Library/cover.png')).toBeNull();
		await world.settle();
		expect(laptop.fs.text('Library/cover.png')).toBe('PNG cover-bytes');
	});

	test("changing a placeholder's properties here merges into the whole note", async () => {
		phone.fs.put('Library/Arrival.md', '---\nstatus: done\n---\n');
		await world.settle();
		const whole = '---\nstatus: done\n---\nBody stays on the server, longer now.\n';
		expect(laptop.fs.text('Library/Arrival.md')).toBe(whole);
		expect(phone.fs.text('Library/Arrival.md')).toBe(whole);
		expect(placeholder('Library/Arrival.md')).toBeNull();
	});

	test('a changed blob placeholder is an edit, and goes up', async () => {
		await phone.engine.evictIdle(0);
		expect(phone.fs.text('Library/cover.png')).toBe('');
		phone.fs.put('Library/cover.png', 'PNG new cover');
		await world.settle();
		expect(laptop.fs.text('Library/cover.png')).toBe('PNG new cover');
		expect(placeholder('Library/cover.png')).toBeNull();
	});

	test('deleting a placeholder here is a real delete', async () => {
		expect(placeholder('Library/Shelf/Book 7.md')).not.toBeNull();
		phone.fs.files.delete('Library/Shelf/Book 7.md');
		await world.settle();
		expect(has(laptop, 'Library/Shelf/Book 7.md')).toBe(false);
	});

	test('a placeholder deleted elsewhere goes here too', async () => {
		laptop.fs.files.delete('Library/Shelf/Book 8.md');
		await world.settle();
		expect(has(phone, 'Library/Shelf/Book 8.md')).toBe(false);
	});

	test('a file changed here, or open in an editor, is not cleared', async () => {
		await phone.engine.downloadNow('Library/Shelf/Book 1.md');
		await phone.engine.downloadNow('Library/Shelf/Book 2.md');
		expect(phone.fs.text('Library/Shelf/Book 1.md')).toBe('book 1\n');
		const live = (await phone.engine.openNote('Library/Shelf/Book 2.md'))!;
		phone.fs.put('Library/Shelf/Book 1.md', 'book 1, changed on the phone\n');
		await phone.engine.evictIdle(0);
		expect(phone.fs.text('Library/Shelf/Book 1.md')).toBe('book 1, changed on the phone\n');
		expect(phone.fs.text('Library/Shelf/Book 2.md')).toBe('book 2\n');
		live.close();
		await world.settle();
		expect(laptop.fs.text('Library/Shelf/Book 1.md')).toBe('book 1, changed on the phone\n');
	});

	test('placeholders last through a restart, and nothing goes up', async () => {
		await phone.engine.evictIdle(0);
		expect(phone.fs.text('Library/Shelf/Book 1.md')).toBe('');
		expect(phone.engine.demandDays()).toBe(7);
		await expect(phone.engine.setDemandDays(91)).rejects.toThrow();
		await expect(phone.engine.setDemandDays(1.5)).rejects.toThrow();
		await phone.engine.setDemandDays(3);
		await phone.engine.stop();
		(phone.engine as unknown as { modes: unknown[]; quietDays: number }).modes = [];
		(phone.engine as unknown as { quietDays: number }).quietDays = 7;
		await phone.engine.start();
		await world.settle();
		expect(phone.engine.deviceModeOf('Library')).toBe('demand');
		expect(phone.engine.demandDays()).toBe(3);
		expect(phone.engine.placeholders()).toContain('Library/Shelf/Book 1.md');
		expect(phone.engine.placeholders()).not.toContain('Notes/Keep.md');
		expect(placeholder('Library/Shelf/Book 1.md')).not.toBeNull();
		expect(laptop.fs.text('Library/Shelf/Book 1.md')).toBe('book 1, changed on the phone\n');
		expect(laptop.fs.text('Library/Shelf/Book 4.md')).toBe('book 4\n');
	});

	test('keeping the folder again downloads every placeholder', async () => {
		await phone.engine.setDeviceMode('Library/Shelf', 'keep');
		expect(phone.fs.text('Library/Shelf/Book 4.md')).toBe('book 4\n');
		expect(phone.fs.text('Library/Shelf/Book 1.md')).toBe('book 1, changed on the phone\n');
		expect(phone.engine.placeholdersIn('Library/Shelf')).toEqual([]);
	});

	test('from on demand to not on this device: placeholders leave, and it is no deletion', async () => {
		// Back to what Library says (on demand): the shelf's own "keep" is dropped, as it now matches nothing.
		await phone.engine.setDeviceMode('Library/Shelf', 'demand');
		expect(phone.engine.deviceModes()).toEqual([{ path: 'Library', mode: 'demand' }]);
		await phone.engine.evictIdle(0);
		expect(phone.engine.placeholdersIn('Library').length).toBeGreaterThan(0);
		const result = await phone.engine.setDeviceMode('Library', 'skip');
		expect(result.kept).toEqual([]);
		expect([...phone.fs.files.keys()].some((p) => p.startsWith('Library/'))).toBe(false);
		await world.settle();
		expect(phone.engine.progress.state).not.toBe('paused');
		expect(laptop.fs.text('Library/Dune.md')).toBe(BOOK + 'Second read.\n');
		expect(laptop.fs.text('Library/Shelf/Book 4.md')).toBe('book 4\n');
		expect(laptop.fs.text('Library/Renamed again.md')).toBe('---\nseen: yes\n---\njust text\n');
	});

	test('and back to on demand: placeholders come back, not whole files', async () => {
		await phone.engine.setDeviceMode('Library', 'demand');
		await world.settle();
		expect(phone.fs.text('Library/Dune.md')).toBe(BOOK_HEAD);
		expect(phone.fs.text('Library/Shelf/Book 4.md')).toBe('');
		expect(laptop.fs.text('Library/Shelf/Book 4.md')).toBe('book 4\n');
	});
});

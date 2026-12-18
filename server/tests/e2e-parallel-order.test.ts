import { afterEach, expect, test } from 'bun:test';
import { offline, online, randomBytes, World, type TestDevice } from './harness';

/**
 * A read of the log applies several files at once (`KeyedPool`); a move or delete waits for what came before it and
 * runs alone. These are the orders that must still come out as if everything ran one by one: the phone is away while
 * the laptop works, then reads it all in one page, next to enough other files that the pool is really in use.
 */
let world: World;
afterEach(() => world?.stop());

/** Added to every chunk download, so files of one page really overlap. */
const SLOW_MS = 20;

/** Counts the most chunk downloads in flight at once. */
function overlapping() {
	let now = 0;
	let most = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const chunk = (init?.method ?? 'GET') === 'GET' && String(input).includes('/chunks/');
		if (chunk) most = Math.max(most, ++now);
		try {
			if (chunk) await Bun.sleep(SLOW_MS);
			return await fetch(input, init);
		} finally {
			if (chunk) now--;
		}
	}) as typeof fetch;
	return { fetch: fetcher, most: () => most };
}

/** Laptop and phone with `files` synced; the phone then goes away. `noise` files change alongside the test's own. */
async function away(files: Record<string, string>): Promise<{ laptop: TestDevice; phone: TestDevice; most: () => number }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	for (let i = 0; i < 12; i++) laptop.fs.put(`Noise/${i}.bin`, randomBytes(2000, i + 1));
	await online(laptop);
	const net = overlapping();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch });
	await online(phone);
	await world.settle();
	await offline(phone);
	// Every noise file changes too, so the page the phone reads has other files to apply beside the test's.
	for (let i = 0; i < 12; i++) {
		laptop.fs.put(`Noise/${i}.bin`, randomBytes(3000, 100 + i));
		laptop.engine.fileChanged(`Noise/${i}.bin`);
	}
	return { laptop, phone, most: net.most };
}

/** The phone comes back and reads everything; both devices settle. */
async function back(laptop: TestDevice, phone: TestDevice): Promise<void> {
	await laptop.engine.idle();
	await online(phone);
	await phone.engine.syncNow();
	await world.settle(2);
}

const conflicts = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict');
const errors = (d: TestDevice) => d.events.filter((e) => e.type === 'error');

test('a file edited, renamed and edited again elsewhere: the phone ends with the last edit at the new name', async () => {
	const { laptop, phone, most } = await away({ 'Docs/x.csv': 'one\n' });
	laptop.fs.put('Docs/x.csv', 'two\n');
	laptop.engine.fileChanged('Docs/x.csv');
	await laptop.fs.rename('Docs/x.csv', 'Docs/y.csv');
	laptop.engine.fileRenamed('Docs/x.csv', 'Docs/y.csv');
	laptop.fs.put('Docs/y.csv', 'three\n');
	laptop.engine.fileChanged('Docs/y.csv');
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('Docs/y.csv')).toBe('three\n');
		expect(d.fs.files.has('Docs/x.csv')).toBe(false);
		expect(conflicts(d)).toEqual([]);
	}
	expect(most()).toBeGreaterThan(1);
}, 60_000);

test('a rename elsewhere racing an edit here: the edit lands in the renamed file', async () => {
	const { laptop, phone } = await away({ 'Docs/x.md': 'one\n', 'Docs/z.csv': 'a\n' });
	await laptop.fs.rename('Docs/x.md', 'Docs/renamed.md');
	laptop.engine.fileRenamed('Docs/x.md', 'Docs/renamed.md');
	await laptop.fs.rename('Docs/z.csv', 'Docs/zz.csv');
	laptop.engine.fileRenamed('Docs/z.csv', 'Docs/zz.csv');
	// Edited on the phone while it was away.
	phone.fs.put('Docs/x.md', 'one\nfrom the phone\n');
	phone.fs.put('Docs/z.csv', 'a\nb\n');
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('Docs/renamed.md')).toBe('one\nfrom the phone\n');
		expect(d.fs.text('Docs/zz.csv')).toBe('a\nb\n');
		expect(d.fs.files.has('Docs/x.md')).toBe(false);
		expect(d.fs.files.has('Docs/z.csv')).toBe(false);
	}
}, 60_000);

test('a delete elsewhere racing an edit here: the edit is kept, as it was before files went several at once', async () => {
	const { laptop, phone } = await away({ 'Docs/d.md': 'keep me\n', 'Docs/e.csv': 'keep\n' });
	await laptop.fs.remove('Docs/d.md', true);
	laptop.engine.fileDeleted('Docs/d.md');
	await laptop.fs.remove('Docs/e.csv', true);
	laptop.engine.fileDeleted('Docs/e.csv');
	phone.fs.put('Docs/d.md', 'keep me\nedited on the phone\n');
	phone.fs.put('Docs/e.csv', 'keep\nedited\n');
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('Docs/d.md')).toBe('keep me\nedited on the phone\n');
		expect(d.fs.text('Docs/e.csv')).toBe('keep\nedited\n');
	}
	expect(errors(phone)).toEqual([]);
}, 60_000);

test('a folder moved, with a file added to it after: every file at the new place, none left behind', async () => {
	const files: Record<string, string> = {};
	for (let i = 0; i < 8; i++) files[`Old/${i}.md`] = `note ${i}\n`;
	files['Old/pic.png'] = 'PNG';
	const { laptop, phone } = await away(files);
	for (const path of Object.keys(files)) await laptop.fs.rename(path, path.replace(/^Old\//, 'New/'));
	laptop.engine.folderRenamed('Old', 'New');
	laptop.fs.put('New/added.md', 'added after the move\n');
	laptop.engine.fileChanged('New/added.md');
	laptop.fs.put('New/0.md', 'note 0, edited after the move\n');
	laptop.engine.fileChanged('New/0.md');
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect([...d.fs.files.keys()].filter((p) => p.startsWith('Old/'))).toEqual([]);
		for (let i = 1; i < 8; i++) expect(d.fs.text(`New/${i}.md`)).toBe(`note ${i}\n`);
		expect(d.fs.text('New/0.md')).toBe('note 0, edited after the move\n');
		expect(d.fs.text('New/added.md')).toBe('added after the move\n');
		expect(d.fs.text('New/pic.png')).toBe('PNG');
		expect(conflicts(d)).toEqual([]);
	}
}, 60_000);

test("two files renamed into each other's names: swapped on the phone, nothing lost", async () => {
	const { laptop, phone } = await away({ 'a.md': 'I was a\n', 'b.md': 'I was b\n', 'p.csv': 'p\n', 'q.csv': 'q\n' });
	const ids = { a: laptop.engine.fileIdOf('a.md'), b: laptop.engine.fileIdOf('b.md') };
	for (const [one, two, ext] of [
		['a', 'b', 'md'],
		['p', 'q', 'csv']
	]) {
		await laptop.fs.rename(`${one}.${ext}`, `tmp.${ext}`);
		laptop.engine.fileRenamed(`${one}.${ext}`, `tmp.${ext}`);
		await laptop.fs.rename(`${two}.${ext}`, `${one}.${ext}`);
		laptop.engine.fileRenamed(`${two}.${ext}`, `${one}.${ext}`);
		await laptop.fs.rename(`tmp.${ext}`, `${two}.${ext}`);
		laptop.engine.fileRenamed(`tmp.${ext}`, `${two}.${ext}`);
	}
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('a.md')).toBe('I was b\n');
		expect(d.fs.text('b.md')).toBe('I was a\n');
		expect(d.fs.text('p.csv')).toBe('q\n');
		expect(d.fs.text('q.csv')).toBe('p\n');
		expect(d.fs.files.has('tmp.md')).toBe(false);
		expect(d.fs.files.has('tmp.csv')).toBe(false);
	}
	// The same notes, not copies: each kept its id (its history and sharing), now at the other's name.
	for (const d of [laptop, phone]) {
		expect(d.engine.fileIdOf('b.md')).toBe(ids.a);
		expect(d.engine.fileIdOf('a.md')).toBe(ids.b);
	}
}, 60_000);

test("several placeholder notes' properties changed while the phone was away: every one rewritten, none lost", async () => {
	const notes: Record<string, string> = {};
	for (let i = 0; i < 8; i++) notes[`Lib/${i}.md`] = `---\nk: ${i}\n---\nbody ${i}\n`;
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(notes)) laptop.fs.put(path, text);
	await online(laptop);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone");
	await online(phone);
	await world.settle();
	await phone.engine.setDeviceMode('Lib', 'demand');
	expect(await phone.engine.evictIdle(0)).toBe(8);
	await offline(phone);

	for (let i = 0; i < 8; i++) {
		laptop.fs.put(`Lib/${i}.md`, `---\nk: ${i * 10}\n---\nbody ${i}\n`);
		laptop.engine.fileChanged(`Lib/${i}.md`);
	}
	await laptop.engine.idle();
	await online(phone);
	await phone.engine.syncNow();

	for (let i = 0; i < 8; i++) expect(phone.fs.text(`Lib/${i}.md`)).toBe(`---\nk: ${i * 10}\n---\n`);
}, 60_000);

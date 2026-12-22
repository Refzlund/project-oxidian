import { afterEach, expect, test } from 'bun:test';
import { MemoryFs } from '@oxidian/sync-client';
import { offline, online, randomBytes, World, type TestDevice } from './harness';

/**
 * The orders of `e2e-parallel-order`, on a phone whose disk takes a while to rename, write and remove, as a real one
 * does. `MemoryFs` does each at once, so two applies of one page that cross (a swap, a chain of renames, a folder
 * move) almost never interleave there, and a page applied with no order at all still passes most runs. Here every
 * move or write yields long enough that applies running together really overlap: only the page's order (a move
 * waits for what came before it and runs alone, and no two entries touch one path at once) keeps them right.
 */
let world: World;
afterEach(() => world?.stop());

/** How long each rename, write and remove of the phone's disk takes. */
const DISK_MS = 15;

/** A vault whose renames, writes and removes take `DISK_MS`, each yielding before it lands. */
class SlowDisk extends MemoryFs {
	override async rename(from: string, to: string): Promise<void> {
		await Bun.sleep(DISK_MS);
		return super.rename(from, to);
	}
	override async write(...[path, pieces, where]: Parameters<MemoryFs['write']>): Promise<string | null> {
		await Bun.sleep(DISK_MS);
		return super.write(path, pieces, where);
	}
	override async remove(path: string, trash: boolean): Promise<void> {
		await Bun.sleep(DISK_MS);
		return super.remove(path, trash);
	}
}

/** Counts the most chunk downloads in flight at once, each made a little slower so files of one page overlap. */
function overlapping() {
	let now = 0;
	let most = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const chunk = (init?.method ?? 'GET') === 'GET' && String(input).includes('/chunks/');
		if (chunk) most = Math.max(most, ++now);
		try {
			if (chunk) await Bun.sleep(10);
			return await fetch(input, init);
		} finally {
			if (chunk) now--;
		}
	}) as typeof fetch;
	return { fetch: fetcher, most: () => most };
}

/**
 * Laptop and a slow-disk phone with `files` synced; the phone then goes away, and 12 other files change meanwhile,
 * so the page it reads on its return has other files to apply beside the test's.
 */
async function away(files: Record<string, string>): Promise<{ laptop: TestDevice; phone: TestDevice; most: () => number }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	for (let i = 0; i < 12; i++) laptop.fs.put(`Noise/${i}.bin`, randomBytes(2000, i + 1));
	await online(laptop);
	const net = overlapping();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch, fs: new SlowDisk() });
	await online(phone);
	await world.settle();
	await offline(phone);
	for (let i = 0; i < 12; i++) {
		laptop.fs.put(`Noise/${i}.bin`, randomBytes(3000, 100 + i));
		laptop.engine.fileChanged(`Noise/${i}.bin`);
	}
	return { laptop, phone, most: net.most };
}

/** Renames `from` to `to` on the laptop and tells its engine. */
async function move(laptop: TestDevice, from: string, to: string): Promise<void> {
	await laptop.fs.rename(from, to);
	laptop.engine.fileRenamed(from, to);
}

/** The phone comes back and reads everything; both devices settle. */
async function back(laptop: TestDevice, phone: TestDevice): Promise<void> {
	await laptop.engine.idle();
	await online(phone);
	await phone.engine.syncNow();
	await world.settle(2);
}

const conflicts = (d: TestDevice) => d.events.filter((e) => e.type === 'conflict');

test("two files renamed into each other's names: swapped on the phone, each keeping its id, nothing lost", async () => {
	const { laptop, phone, most } = await away({ 'a.md': 'I was a\n', 'b.md': 'I was b\n', 'p.csv': 'p\n', 'q.csv': 'q\n' });
	const ids = { a: laptop.engine.fileIdOf('a.md'), b: laptop.engine.fileIdOf('b.md'), p: laptop.engine.fileIdOf('p.csv'), q: laptop.engine.fileIdOf('q.csv') };
	for (const [one, two, ext] of [
		['a', 'b', 'md'],
		['p', 'q', 'csv']
	]) {
		await move(laptop, `${one}.${ext}`, `tmp.${ext}`);
		await move(laptop, `${two}.${ext}`, `${one}.${ext}`);
		await move(laptop, `tmp.${ext}`, `${two}.${ext}`);
	}
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('a.md')).toBe('I was b\n');
		expect(d.fs.text('b.md')).toBe('I was a\n');
		expect(d.fs.text('p.csv')).toBe('q\n');
		expect(d.fs.text('q.csv')).toBe('p\n');
		expect(d.fs.files.has('tmp.md')).toBe(false);
		expect(d.fs.files.has('tmp.csv')).toBe(false);
		expect([d.engine.fileIdOf('b.md'), d.engine.fileIdOf('a.md'), d.engine.fileIdOf('q.csv'), d.engine.fileIdOf('p.csv')]).toEqual([ids.a, ids.b, ids.p, ids.q]);
		// Each entry of a page carries its file as it is when the page is read, so the phone meets "a is now at b.md"
		// while b still sits there: the page's crossing moves go through a free name first (`stageCrossingMoves`).
		expect([...d.fs.files.keys()].filter((p) => p.includes('(conflict'))).toEqual([]);
		expect(conflicts(d)).toEqual([]);
	}
	expect(most()).toBeGreaterThan(1);
}, 60_000);

test('a chain of renames (x to y, then z to x): each file at its new name, none overwritten', async () => {
	const { laptop, phone, most } = await away({ 'x.md': 'I was x\n', 'z.md': 'I was z\n', 'x.csv': 'x\n', 'z.csv': 'z\n' });
	for (const ext of ['md', 'csv']) {
		await move(laptop, `x.${ext}`, `y.${ext}`);
		await move(laptop, `z.${ext}`, `x.${ext}`);
	}
	await back(laptop, phone);

	for (const d of [laptop, phone]) {
		expect(d.fs.text('y.md')).toBe('I was x\n');
		expect(d.fs.text('x.md')).toBe('I was z\n');
		expect(d.fs.text('y.csv')).toBe('x\n');
		expect(d.fs.text('x.csv')).toBe('z\n');
		expect(d.fs.files.has('z.md')).toBe(false);
		expect(d.fs.files.has('z.csv')).toBe(false);
		expect(conflicts(d)).toEqual([]);
	}
	expect(most()).toBeGreaterThan(1);
}, 60_000);

test('a file edited, renamed and edited again elsewhere: the phone ends with the last edit at the new name', async () => {
	const { laptop, phone, most } = await away({ 'Docs/x.csv': 'one\n' });
	laptop.fs.put('Docs/x.csv', 'two\n');
	laptop.engine.fileChanged('Docs/x.csv');
	await move(laptop, 'Docs/x.csv', 'Docs/y.csv');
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

test('a folder moved, with a file added to it after: every file at the new place, none left behind', async () => {
	const files: Record<string, string> = {};
	for (let i = 0; i < 8; i++) files[`Old/${i}.md`] = `note ${i}\n`;
	files['Old/pic.png'] = 'PNG';
	const { laptop, phone, most } = await away(files);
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
	expect(most()).toBeGreaterThan(1);
}, 60_000);

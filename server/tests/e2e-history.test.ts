import { afterAll, beforeAll, expect, test } from 'bun:test';
import { online, randomBytes, World, type TestDevice } from './harness';

/**
 * Versions of files that aren't notes are kept for 30 days after they're replaced, and can be restored. A daily
 * clean-up then drops expired versions, and deletes chunks no version uses once they've been unused (and not
 * offered to an upload) for a day.
 */
let world: World;
let laptop: TestDevice;
let phone: TestDevice;
let basia: TestDevice;
const DAY = 86_400_000;
const v = [randomBytes(20_000, 1), randomBytes(20_000, 2), randomBytes(20_000, 3)];
const chunkKeys = () => [...world.server.blobs.keys()].filter((k) => k.startsWith(world.vault + '/'));

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	for (const d of [phone, basia]) await online(d);
	for (const bytes of v) {
		laptop.fs.put('Pics/photo.png', bytes);
		await world.settle(1);
	}
	await world.settle();
});
afterAll(() => world.stop());

const fileId = async () => (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Pics/photo.png')!.fileId;

test("the owner sees the file's versions, newest first; others may not", async () => {
	const versions = (await laptop.engine.api.versions(await fileId())).versions;
	expect(versions.map((x) => [x.size, x.current])).toEqual([
		[20_000, true],
		[20_000, false],
		[20_000, false]
	]);
	expect(versions.every((x) => x.chunks.length > 0)).toBe(true);
	expect((await basia.engine.api.versions(await fileId()).catch((e) => e)).code).toBe('forbidden');
});

test('restoring the first version: every device gets it, and the history keeps all of them', async () => {
	const id = await fileId();
	const first = ((await laptop.engine.api.versions(id)).versions).at(-1)!;
	await laptop.engine.restoreVersion(id, first.version);
	await world.settle();
	for (const d of [laptop, phone, basia]) expect(d.fs.files.get('Pics/photo.png')?.bytes).toEqual(v[0]);
	const after = (await laptop.engine.api.versions(id)).versions;
	expect(after).toHaveLength(4);
	expect(after[0].current).toBe(true);
	expect(after[0].hash).toBe(first.hash);
});

test('the daily clean-up drops versions after 30 days, then the chunks only they used, a day later', async () => {
	const id = await fileId();
	const before = chunkKeys().length;
	const current = ((await laptop.engine.api.versions(id)).versions)[0].chunks.map((c) => `${world.vault}/${c.hash}`);
	// 29 days: everything is still kept.
	world.server.advance(29 * DAY);
	expect(((await laptop.engine.api.versions(id)).versions).length).toBe(4);
	// Past 30 days: the replaced versions go; their chunks start counting, and go a day after that.
	world.server.advance(2 * DAY);
	world.server.advance(DAY + 1000);
	world.server.advance(DAY + 1000);
	const kept = (await laptop.engine.api.versions(id)).versions;
	expect(kept.map((x) => x.current)).toEqual([true]);
	const keys = chunkKeys();
	expect(keys.length).toBeLessThan(before);
	for (const k of current) expect(keys).toContain(k);
	// The current file still downloads whole on a new device.
	const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet');
	await online(tablet);
	await world.settle();
	expect(tablet.fs.files.get('Pics/photo.png')?.bytes).toEqual(v[0]);
});

test("a chunk being deleted counts as missing, so uploading the same content again stores it again", async () => {
	// v[1] was only in a dropped version: its chunks are gone; uploading it again must store them again.
	laptop.fs.put('Pics/again.png', v[1]);
	await world.settle();
	const phoneCopy = phone.fs.files.get('Pics/again.png')?.bytes;
	expect(phoneCopy).toEqual(v[1]);
	// And while a clean-up has handed a chunk out but storage hasn't confirmed it, it's missing, not present.
	const core = world.server.core(world.vault);
	const hash = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Pics/again.png')!.chunks![0].hash;
	core['sql'].run('INSERT INTO gc_pending (hash) VALUES (?)', hash);
	expect(await laptop.engine.api.missing([hash])).toEqual([hash]);
	core['sql'].run('DELETE FROM gc_pending WHERE hash = ?', hash);
	expect(await laptop.engine.api.missing([hash])).toEqual([]);
});

test('restoring keeps a change made here but not sent yet: it goes first, into the history', async () => {
	const unsent = randomBytes(20_000, 99);
	laptop.fs.put('Pics/again.png', unsent);
	const id = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Pics/again.png')!.fileId;
	const before = (await laptop.engine.api.versions(id)).versions;
	await laptop.engine.restoreVersion(id, before.at(-1)!.version);
	const after = (await laptop.engine.api.versions(id)).versions;
	// The unsent change became a version before the restore made the old one current.
	expect(after.length).toBe(before.length + 2);
	expect(after[1].size).toBe(20_000);
	const restoredFrom = after[1].chunks.map((c) => c.hash).join();
	expect(restoredFrom).not.toBe(before[0].chunks.map((c) => c.hash).join());
});

test('a deleted file can be brought back from "recently deleted", at its old path', async () => {
	const bytes = randomBytes(15_000, 77);
	laptop.fs.put('Docs/report.pdf', bytes);
	await world.settle();
	await laptop.fs.remove('Docs/report.pdf', true);
	await world.settle();
	expect(phone.fs.files.has('Docs/report.pdf')).toBe(false);
	const deleted = await laptop.engine.api.deletedFiles();
	const entry = deleted.find((d) => d.path === 'Docs/report.pdf')!;
	expect(entry.size).toBe(15_000);
	expect((await basia.engine.api.deletedFiles()).map((d) => d.path)).not.toContain('Docs/report.pdf');
	const newest = (await laptop.engine.api.versions(entry.fileId)).versions[0];
	const path = await laptop.engine.restoreVersion(entry.fileId, newest.version);
	expect(path).toBe('Docs/report.pdf');
	await world.settle();
	for (const d of [laptop, phone]) expect(d.fs.files.get('Docs/report.pdf')?.bytes).toEqual(bytes);
	// A path taken since gets the restored file beside it.
	await laptop.fs.remove('Docs/report.pdf', true);
	await world.settle();
	laptop.fs.put('Docs/report.pdf', randomBytes(100, 1));
	await world.settle();
	const again = (await laptop.engine.api.deletedFiles()).find((d) => d.path === 'Docs/report.pdf' && d.size === 15_000)!;
	const v = (await laptop.engine.api.versions(again.fileId)).versions[0];
	expect(await laptop.engine.restoreVersion(again.fileId, v.version)).toBe('Docs/report 2.pdf');
});

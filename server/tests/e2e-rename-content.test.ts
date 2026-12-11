import { afterAll, expect, test } from 'bun:test';
import { online, randomBytes, World } from './harness';

/** A renamed file keeps its content for everyone, including a device that first sees it after the rename. */
const world = new World();
afterAll(() => world.stop());

test('a device joining after a rename gets the renamed file with its content', async () => {
	const laptop = await world.setup('Arthur');
	await online(laptop);
	const bytes = randomBytes(50_000, 42);
	laptop.fs.put('Pics/a.png', bytes);
	await world.settle();
	await laptop.fs.rename('Pics/a.png', 'Pics/b.png');
	laptop.engine.fileRenamed('Pics/a.png', 'Pics/b.png');
	await world.settle();
	const meta = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Pics/b.png')!;
	expect(meta.chunks?.length).toBeGreaterThan(0);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	await world.settle();
	expect(phone.fs.files.get('Pics/b.png')?.bytes).toEqual(bytes);
});

test("a removed person's files keep their content for devices that first see them after the hand-over", async () => {
	const [laptop] = world.devices;
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', "Basia's laptop", 'Basia');
	await online(basia);
	const bytes = randomBytes(30_000, 7);
	basia.fs.put('B/scan.png', bytes);
	await world.settle();
	await laptop.engine.api.removePerson(basia.info.personId);
	basia.online = false;
	await basia.engine.stop();
	await world.settle();
	const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet');
	await online(tablet);
	await world.settle();
	expect(tablet.fs.files.get('B/scan.png')?.bytes).toEqual(bytes);
});

test('a file emptied on purpose stays empty everywhere, also after a rename', async () => {
	const [laptop] = world.devices;
	const phone = world.devices.find((d) => d.name === 'Arthur' && d !== laptop && d.online)!;
	laptop.fs.put('Data/log.txt', 'fourteen bytes');
	laptop.fs.put('Data/blob.bin', randomBytes(3000, 3));
	await world.settle();
	expect(phone.fs.files.get('Data/blob.bin')?.bytes.length).toBe(3000);
	laptop.fs.put('Data/log.txt', '');
	laptop.fs.put('Data/blob.bin', new Uint8Array(0));
	await world.settle();
	for (const d of [laptop, phone]) {
		expect(d.fs.files.get('Data/log.txt')?.bytes.length).toBe(0);
		expect(d.fs.files.get('Data/blob.bin')?.bytes.length).toBe(0);
	}
	await laptop.fs.rename('Data/blob.bin', 'Data/empty.bin');
	laptop.engine.fileRenamed('Data/blob.bin', 'Data/empty.bin');
	await world.settle();
	const late = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Late');
	await online(late);
	await world.settle();
	for (const d of [laptop, phone, late]) {
		expect(d.fs.files.get('Data/empty.bin')?.bytes.length).toBe(0);
		expect(d.fs.files.get('Data/log.txt')?.bytes.length).toBe(0);
	}
	const meta = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Data/empty.bin')!;
	expect(meta.size).toBe(0);
	expect(meta.chunks).toEqual([]);
});

test("a device never writes content that doesn't add up to the file's recorded size and hash", async () => {
	const { Transfers } = await import('../../packages/sync-client/src/transfers');
	const { MemoryFs } = await import('@oxidian/sync-client');
	const fs = new MemoryFs();
	const t = new Transfers({ getChunk: async () => new Uint8Array(0) } as never, fs);
	const err = await t.download({ fileId: 'f', path: 'a.bin', kind: 'blob', scope: 'vault', owner: 'p', version: 2, hash: 'h', size: 14, mtime: 0, deleted: false, level: 'edit', chunks: [] }, 'a.bin').catch((e) => e);
	expect(err.code).toBe('bad-hash');
	expect(fs.files.has('a.bin')).toBe(false);
});

test('a device left with an empty copy by the old bug fetches the file again, and never uploads it empty', async () => {
	const [laptop] = world.devices;
	const phone = world.devices.find((d) => d.name === 'Arthur' && d !== laptop && d.online)!;
	const bytes = randomBytes(8000, 11);
	laptop.fs.put('Pics/damaged.png', bytes);
	await world.settle();
	const tree = (phone.engine as unknown as { tree: { get(p: string): Record<string, unknown>; set(r: unknown): Promise<void> } }).tree;
	const rec = tree.get('Pics/damaged.png');
	expect(rec.size).toBe(8000);
	// What a server before 0.1.11 left: an empty file written, recorded with the real size and hash and its own mtime.
	phone.fs.put('Pics/damaged.png', new Uint8Array(0));
	const stat = (await phone.fs.stat('Pics/damaged.png'))!;
	await tree.set({ ...rec, mtime: stat.mtime });
	await world.settle();
	expect(phone.fs.files.get('Pics/damaged.png')?.bytes).toEqual(bytes);
	expect(laptop.fs.files.get('Pics/damaged.png')?.bytes).toEqual(bytes);
	// Emptying it on purpose (a new modified time) still goes through.
	await Bun.sleep(5);
	phone.fs.put('Pics/damaged.png', new Uint8Array(0));
	await world.settle();
	expect(laptop.fs.files.get('Pics/damaged.png')?.bytes.length).toBe(0);
});

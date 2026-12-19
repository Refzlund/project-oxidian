import { afterEach, expect, test } from 'bun:test';
import { online, World } from './harness';

/**
 * New files go up in batches. A file rewritten while its chunks go up, to the same size, must not be recorded as
 * synced with the bytes read before the rewrite: the record would carry the new time and size, so every later look
 * would take the disk as already synced and the edit would never go up.
 */
let world: World;
afterEach(() => world?.stop());

/** Counts chunk uploads, so a test can act once one has gone up. */
function counting() {
	let puts = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		if (init?.method === 'PUT' && String(input).includes('/chunks/')) puts++;
		return fetch(input, init);
	}) as typeof fetch;
	return { fetch: fetcher, puts: () => puts };
}

test('a new file of a batch rewritten to the same size while it goes up: the rewrite reaches the other device', async () => {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	const net = counting();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch });
	await online(phone);
	await world.settle();

	// The upload's own look at x.csv's disk, after its chunk went up, finds it rewritten: same size, new bytes, a
	// later time. The upload already read the old bytes.
	const stat = phone.fs.stat.bind(phone.fs);
	let rewritten = false;
	phone.fs.stat = async (path: string) => {
		if (path === 'In/x.csv' && net.puts() > 0 && !rewritten) {
			rewritten = true;
			const before = phone.fs.files.get(path)!;
			phone.fs.put(path, 'X,2\n');
			phone.fs.files.get(path)!.mtime = before.mtime + 5_000;
		}
		return stat(path);
	};
	phone.fs.put('In/x.csv', 'x,1\n');
	phone.fs.put('In/y.csv', 'y,1\n');
	phone.fs.put('In/z.csv', 'z,1\n');
	await phone.engine.syncNow();
	expect(rewritten).toBe(true);
	await world.settle(2);

	expect(laptop.fs.text('In/x.csv')).toBe('X,2\n');
	expect(phone.fs.text('In/x.csv')).toBe('X,2\n');
	for (const name of ['y', 'z']) expect(laptop.fs.text(`In/${name}.csv`)).toBe(`${name},1\n`);
}, 60_000);

import { afterEach, expect, test } from 'bun:test';
import { offline, online, randomBytes, World } from './harness';

/**
 * A read of the log applies a page several files at once; a network failure on one of them must stop the read with
 * the position left where it was, so the page is read again. If the failure were swallowed, the position would move
 * past the page and the files it never applied would stay at their old version here for good: disk and record still
 * agree, so no later pass looks at the server for them.
 */
let world: World;
afterEach(() => world?.stop());

/**
 * A network that fails one chunk download, once, after `arm()`: the `nth` chunk GET from then on throws as `fetch`
 * does when the connection drops.
 */
function flaky(nth: number) {
	let armed = false;
	let gets = 0;
	let failed = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const chunkGet = (init?.method ?? 'GET') === 'GET' && String(input).includes('/chunks/');
		if (armed && chunkGet && ++gets === nth) {
			failed++;
			throw new TypeError('fetch failed');
		}
		return fetch(input, init);
	}) as typeof fetch;
	return { fetch: fetcher, arm: () => (armed = true), failed: () => failed };
}

test('a chunk download that fails mid-page leaves no file of the page behind: the page is read again once the network is back', async () => {
	world = new World();
	const laptop = await world.setup('Arthur');
	for (let i = 0; i < 12; i++) laptop.fs.put(`Data/${i}.bin`, randomBytes(2000, i + 1));
	await online(laptop);
	const net = flaky(3);
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch });
	await online(phone);
	await world.settle();
	await offline(phone);

	// Every file changes while the phone is away, so it reads them all in one page.
	for (let i = 0; i < 12; i++) {
		laptop.fs.put(`Data/${i}.bin`, randomBytes(3000, 100 + i));
		laptop.engine.fileChanged(`Data/${i}.bin`);
	}
	await laptop.engine.idle();

	net.arm();
	await online(phone);
	await phone.engine.syncNow();
	expect(net.failed()).toBe(1);
	// The network is fine again: the next passes read the page again.
	await world.settle(2);

	for (let i = 0; i < 12; i++) expect(phone.fs.files.get(`Data/${i}.bin`)?.bytes).toEqual(randomBytes(3000, 100 + i));
}, 60_000);

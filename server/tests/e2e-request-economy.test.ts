import { afterEach, expect, test } from 'bun:test';
import { online, World, type TestDevice } from './harness';

/**
 * Requests a device needn't make. The server's free plan counts every request, so a pass that asks about files
 * whose content didn't change, or a burst of new files sent one commit each, uses up the day's allowance for nothing.
 */
let world: World;
afterEach(() => world?.stop());

/** A network that counts requests by method and path (a file's or chunk's id left out). */
function counting() {
	const seen: string[] = [];
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const rest = new URL(String(input)).pathname.replace(/^.*\/api\/vaults\/[^/]+\//, '').replace(/\/[^/]{12,}$/, '/<id>');
		seen.push(`${init?.method ?? 'GET'} ${rest}`);
		return fetch(input, init);
	}) as typeof fetch;
	return { fetch: fetcher, count: (kind: string) => seen.filter((s) => s === kind).length, reset: () => void (seen.length = 0) };
}

async function pair(): Promise<{ laptop: TestDevice; phone: TestDevice; net: ReturnType<typeof counting> }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	const net = counting();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: net.fetch });
	await online(phone);
	await world.settle();
	return { laptop, phone, net };
}

test("a pass right after files came down doesn't ask the server about them again", async () => {
	const { laptop, phone, net } = await pair();
	for (let i = 0; i < 20; i++) laptop.fs.put(`Data/${i}.csv`, `${i}\n`);
	await laptop.engine.syncNow();
	await phone.engine.syncNow();
	expect(phone.fs.text('Data/7.csv')).toBe('7\n');

	// Within seconds of being written, a file's time and size alone don't prove it unchanged, so it's read again;
	// its content is what was recorded, so there is nothing to ask the server.
	net.reset();
	await phone.engine.syncNow();
	expect(net.count('GET files/<id>')).toBe(0);
	// And an edit made then still goes up.
	phone.fs.put('Data/7.csv', 'seven\n');
	await phone.engine.syncNow();
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Data/7.csv')).toBe('seven\n');
}, 60_000);

test('many files made at once (one paste, one sync tool) go up in a batch, not one commit each', async () => {
	const { laptop, phone, net } = await pair();
	net.reset();
	for (let i = 0; i < 40; i++) {
		phone.fs.put(`Pasted/${i}.csv`, `row ${i}\n`);
		phone.fs.put(`Pasted/${i}.md`, `note ${i}\n`);
		phone.engine.fileChanged(`Pasted/${i}.csv`);
		phone.engine.fileChanged(`Pasted/${i}.md`);
	}
	await phone.engine.idle();
	// The first file goes at once, on its own; the rest gathered behind it, as one batch.
	expect(net.count('POST commit')).toBeLessThanOrEqual(3);
	expect(net.count('POST chunks/missing')).toBeLessThanOrEqual(3);
	await laptop.engine.syncNow();
	for (let i = 0; i < 40; i++) {
		expect(laptop.fs.text(`Pasted/${i}.csv`)).toBe(`row ${i}\n`);
		expect(laptop.fs.text(`Pasted/${i}.md`)).toBe(`note ${i}\n`);
	}
}, 60_000);

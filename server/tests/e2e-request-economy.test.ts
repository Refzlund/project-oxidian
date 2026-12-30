import { afterEach, expect, test } from 'bun:test';
import { offline, online, until, World, type TestDevice } from './harness';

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

/** Writes a file again just as it is (a copy put back, a tool that writes all its files anew), so that only its time is new. */
function writtenAgain(d: TestDevice, path: string, ago: number): void {
	const file = d.fs.files.get(path)!;
	d.fs.files.set(path, { bytes: file.bytes.slice(), mtime: Date.now() - ago });
}

test('files written again just as they were are asked about once, not at every pass', async () => {
	const { laptop, phone, net } = await pair();
	for (let i = 0; i < 20; i++) laptop.fs.put(`Data/${i}.csv`, `${i}\n`);
	await laptop.engine.syncNow();
	await phone.engine.syncNow();
	// Long since they came: their times say by themselves that nothing changed.
	const engine = phone.engine as unknown as { tree: { byPath: Map<string, { seen: number }> } };
	for (const rec of engine.tree.byPath.values()) rec.seen += 60_000;
	for (let i = 0; i < 20; i++) writtenAgain(phone, `Data/${i}.csv`, 30_000);

	net.reset();
	await phone.engine.syncNow();
	expect(net.count('GET files/<id>')).toBe(20);
	net.reset();
	await phone.engine.syncNow();
	expect(net.count('GET files/<id>')).toBe(0);

	// Nor does it need another start; and changes still come and go.
	await offline(phone);
	await online(phone);
	await phone.engine.syncNow();
	expect(net.count('GET files/<id>')).toBe(0);
	phone.fs.put('Data/7.csv', 'seven\n');
	laptop.fs.put('Data/8.csv', 'eight\n');
	await laptop.engine.syncNow();
	await phone.engine.syncNow();
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Data/7.csv')).toBe('seven\n');
	expect(phone.fs.text('Data/8.csv')).toBe('eight\n');
}, 60_000);

test('…also with a time that lies ahead: a camera\'s clock, an archive from another time zone', async () => {
	const { laptop, phone, net } = await pair();
	laptop.fs.put('photo.jpg', 'pixels');
	await laptop.engine.syncNow();
	await phone.engine.syncNow();
	writtenAgain(phone, 'photo.jpg', -5 * 3_600_000);

	await phone.engine.syncNow();
	net.reset();
	await phone.engine.syncNow();
	expect(net.count('GET files/<id>')).toBe(0);

	phone.fs.put('photo.jpg', 'others');
	await phone.engine.syncNow();
	await laptop.engine.syncNow();
	expect(laptop.fs.text('photo.jpg')).toBe('others');
}, 60_000);

test('…but one written twice within a tick of the disk\'s clock, as the server was asked about the first, still goes up', async () => {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	let meanwhile: (() => Promise<void>) | null = null;
	const slow = (async (input: string | URL | Request, init?: RequestInit) => {
		if (/\/files\/[^/]+$/.test(String(input)) && !init?.method?.match(/^(PUT|POST)$/) && meanwhile) {
			const then = meanwhile;
			meanwhile = null;
			await then();
		}
		return fetch(input, init);
	}) as typeof fetch;
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { fetch: slow });
	await online(phone);
	laptop.fs.put('x.bin', 'version one');
	await world.settle();
	expect(phone.fs.text('x.bin')).toBe('version one');

	writtenAgain(phone, 'x.bin', 0);
	const { mtime } = phone.fs.files.get('x.bin')!;
	let asked = 0;
	meanwhile = async () => {
		asked++;
		// Other words of the same length, in the same tick. The server takes long to answer.
		phone.fs.files.set('x.bin', { bytes: new TextEncoder().encode('version two'), mtime });
		await Bun.sleep(2_500);
	};
	await phone.engine.syncNow();
	expect(asked).toBe(1);
	await phone.engine.syncNow();
	await laptop.engine.syncNow();
	expect(laptop.fs.text('x.bin')).toBe('version two');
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

/**
 * The phone's next stat of `path` as a change from elsewhere is applied to it sees the disk as it is, then the file is
 * saved again with the same bytes (an app re-saving it unchanged): a download planned before that puts itself off
 * (`again`). Returns how many touches ran.
 * → GOTCHA: not at any stat of it. The look for what was taken away comes before, and so does the one whether it's just
 *   being emptied (`whileEmpty`). Touched there, the file is only planned from its new time: nothing is put off.
 */
function touchOnce(d: TestDevice, path: string): () => number {
	const engine = d.engine as unknown as { apply(entry: { file?: { path: string } }, ...rest: unknown[]): Promise<void> };
	const apply = engine.apply.bind(d.engine);
	const realStat = d.fs.stat.bind(d.fs);
	let applying = false;
	let looks = 0;
	let touched = 0;
	engine.apply = (entry, ...rest) => {
		applying ||= entry.file?.path === path;
		return apply(entry, ...rest);
	};
	d.fs.stat = async (p: string) => {
		const s = await realStat(p);
		if (p === path && applying && ++looks === 2) {
			touched++;
			d.fs.put(path, d.fs.text(path)!);
		}
		return s;
	};
	return () => touched;
}

test('a download put off by a same-bytes save still comes down: skipping the check never loses a server change', async () => {
	const { laptop, phone } = await pair();
	laptop.fs.put('x.bin', 'version one');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	await world.settle();
	expect(phone.fs.text('x.bin')).toBe('version one');

	const touches = touchOnce(phone, 'x.bin');
	laptop.fs.put('x.bin', 'version two');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	await world.settle(2);
	// Premise: the download really was put off by the touch.
	expect(touches()).toBe(1);
	expect(phone.fs.text('x.bin')).toBe('version two');
}, 60_000);

test('…and when the put-off look never runs (the app closed first), the next scan still asks for it', async () => {
	const { laptop, phone } = await pair();
	laptop.fs.put('x.bin', 'version one');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	await world.settle();
	expect(phone.fs.text('x.bin')).toBe('version one');

	// The put-off look is lost, as when the app closes before it runs (it's kept in memory only).
	await offline(phone);
	const drop = phone.engine as unknown as { drainAgain(): void };
	const drain = drop.drainAgain.bind(phone.engine);
	let dropped = 0;
	drop.drainAgain = () => {
		dropped += (phone.engine as unknown as { again: Set<string> }).again.size;
		(phone.engine as unknown as { again: Set<string> }).again.clear();
	};
	const touches = touchOnce(phone, 'x.bin');
	laptop.fs.put('x.bin', 'version two');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	await online(phone);
	await phone.engine.idle();
	drop.drainAgain = drain;
	// Premise: the download was put off, and its look dropped.
	expect(touches()).toBe(1);
	expect(dropped).toBeGreaterThan(0);
	// The file was saved again (a new time, the same bytes): the scan reads it as changed, and asks the server.
	await phone.engine.syncNow();
	expect(phone.fs.text('x.bin')).toBe('version two');
}, 60_000);

test('…and when the disk is then put back to its recorded time and bytes (a backup restore), it still comes down', async () => {
	const { laptop, phone } = await pair();
	laptop.fs.put('x.bin', 'aaaa');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	await world.settle();
	expect(phone.fs.text('x.bin')).toBe('aaaa');

	const engine = phone.engine as unknown as { drainAgain(): void; again: Set<string> };
	const drain = engine.drainAgain.bind(phone.engine);
	let dropped = 0;
	engine.drainAgain = () => {
		dropped += engine.again.size;
		engine.again.clear();
	};
	const recorded = phone.fs.files.get('x.bin')!.mtime;
	const touches = touchOnce(phone, 'x.bin');
	laptop.fs.put('x.bin', 'cccc');
	laptop.engine.fileChanged('x.bin');
	await laptop.engine.idle();
	// The phone hears of it by the push, maybe only now: until then its `idle` has nothing to wait for.
	await until(() => touches() > 0);
	await phone.engine.idle();
	// Premise: the download was put off, and its look dropped (as by a restart).
	expect(touches()).toBe(1);
	expect(dropped).toBeGreaterThan(0);
	// A writer that keeps times (rsync -a, a backup restore) puts the recorded time back.
	phone.fs.files.get('x.bin')!.mtime = recorded;
	engine.drainAgain = drain;
	await phone.engine.syncNow();
	expect(phone.fs.text('x.bin')).toBe('cccc');
}, 60_000);

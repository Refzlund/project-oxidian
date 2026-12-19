import { afterEach, expect, test } from 'bun:test';
import { online, randomBytes, World, type JoinOptions, type TestDevice } from './harness';

/**
 * How long a first sync of ~200 small files and a few large ones takes, and how many requests it costs, over a
 * network with a round trip like a real one (`LATENCY_MS` each request: on localhost a request is free, and doing
 * several at once would show nothing). The laptop sends the files up (a scan), the phone brings them down (a read
 * of the log). Prints the numbers; asserts what the limits promise.
 */
let world: World;
afterEach(() => world?.stop());

/** Added to every request, as a network's round trip would. */
const LATENCY_MS = 30;

/** A network that delays and counts every request, by kind, and the most chunk transfers ever in flight at once. */
function network() {
	const counts = new Map<string, number>();
	let inFlight = 0;
	let most = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		const rest = url.pathname.replace(/^.*\/api\/vaults\/[^/]+\//, '');
		const kind = `${init?.method ?? 'GET'} ${rest.replace(/^chunks\/[0-9a-f]{64}$/, 'chunks/<hash>').replace(/^files\/.*/, 'files/<id>').replace(/^notes\/[^/]+.*/, 'notes/<id>')}`;
		counts.set(kind, (counts.get(kind) ?? 0) + 1);
		const chunk = kind.endsWith('chunks/<hash>');
		if (chunk) most = Math.max(most, ++inFlight);
		try {
			await Bun.sleep(LATENCY_MS);
			return await fetch(input, init);
		} finally {
			if (chunk) inFlight--;
		}
	}) as typeof fetch;
	return {
		fetch: fetcher,
		total: () => [...counts.values()].reduce((a, b) => a + b, 0),
		counts,
		most: () => most
	};
}

/** The vault: 100 notes, 100 small files and 3 large ones (each many chunks at the tests' chunk sizes). */
function fill(d: TestDevice): void {
	for (let i = 0; i < 100; i++) d.fs.put(`Notes/note ${i}.md`, `# Note ${i}\n\nSome text for note ${i}.\n`);
	for (let i = 0; i < 100; i++) d.fs.put(`Data/row ${i}.csv`, `id,value\n${i},${i * 7}\n`);
	for (let i = 0; i < 3; i++) d.fs.put(`Media/big ${i}.bin`, randomBytes(1024 * 1024, i + 1));
}

/** Runs the first sync both ways and reports it. */
async function measure(options: JoinOptions = {}) {
	world = new World();
	const upNet = network();
	const laptop = await world.setup('Arthur', { ...options, fetch: upNet.fetch });
	fill(laptop);
	const upStart = performance.now();
	await online(laptop);
	await laptop.engine.idle();
	const up = { ms: Math.round(performance.now() - upStart), requests: upNet.total(), most: upNet.most(), counts: upNet.counts };

	const downNet = network();
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', "Arthur's phone", undefined, { ...options, fetch: downNet.fetch });
	const downStart = performance.now();
	await online(phone);
	await phone.engine.idle();
	const down = { ms: Math.round(performance.now() - downStart), requests: downNet.total(), most: downNet.most(), counts: downNet.counts };

	// (Each folder has its own `.oxidian/folder-id`.)
	expect(phone.fs.files.size).toBe(laptop.fs.files.size);
	const differ = [...laptop.fs.files].filter(([path, f]) => !path.startsWith(".oxidian/") && !Bun.deepEquals(phone.fs.files.get(path)?.bytes, f.bytes)).map(([p, f]) => `${p} ${f.bytes.length} vs ${phone.fs.files.get(p)?.bytes.length}`);
	expect(differ).toEqual([]);
	const line = (side: string, r: typeof up) =>
		`${side.padEnd(6)}${String(r.ms).padStart(7)} ms${String(r.requests).padStart(7)} requests   most chunks at once ${r.most}   ${[...r.counts]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([k, n]) => `${k}: ${n}`)
			.join(', ')}`;
	console.log(`\n${options.transfers ?? 'default'} at once:\n${line('up', up)}\n${line('down', down)}`);
	return { up, down };
}

test('a first sync of ~200 small files and 3 large ones, up and down', async () => {
	const { up, down } = await measure();
	// Never more chunk transfers at once than files synced at once (the default, 4).
	expect(up.most).toBeLessThanOrEqual(4);
	expect(down.most).toBeLessThanOrEqual(4);
}, 300_000);

test('a phone syncs at most 2 files at once', async () => {
	const { up, down } = await measure({ transfers: 2 });
	expect(up.most).toBeLessThanOrEqual(2);
	expect(down.most).toBeLessThanOrEqual(2);
	expect(down.most).toBe(2);
}, 300_000);

test('200 files made at once on a device that is already syncing (a paste, a sync tool): sent as a burst', async () => {
	world = new World();
	const net = network();
	const laptop = await world.setup('Arthur', { fetch: net.fetch });
	await online(laptop);
	await laptop.engine.idle();
	const before = new Map(net.counts);
	const start = performance.now();
	for (let i = 0; i < 100; i++) {
		laptop.fs.put(`Paste/${i}.md`, `# Pasted ${i}\n`);
		laptop.engine.fileChanged(`Paste/${i}.md`);
		laptop.fs.put(`Paste/${i}.csv`, `id\n${i}\n`);
		laptop.engine.fileChanged(`Paste/${i}.csv`);
	}
	await laptop.engine.idle();
	const ms = Math.round(performance.now() - start);
	const used = [...net.counts].map(([k, n]) => [k, n - (before.get(k) ?? 0)] as const).filter(([, n]) => n > 0);
	const total = used.reduce((a, [, n]) => a + n, 0);
	console.log(`\nburst  ${String(ms).padStart(7)} ms${String(total).padStart(7)} requests   ${used.map(([k, n]) => `${k}: ${n}`).join(', ')}`);
	// The first file alone, the rest in batches of up to 200: not a commit per file.
	expect(used.find(([k]) => k === 'POST commit')?.[1]).toBeLessThanOrEqual(3);
}, 300_000);

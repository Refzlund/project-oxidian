import { afterAll, beforeAll, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { SyncProgress } from '@oxidian/sync-client';
import { offline, online, randomBytes, until, World, type TestDevice } from './harness';

/**
 * `progress.pull`: how many files a device is bringing down from the server, counted per file as each is written.
 * A first sync knows its total from the start (the server's whole list), files this device leaves out aren't
 * counted, files on demand count as files of 0 bytes, and it's null whenever nothing comes down.
 */
let world: World;
let laptop: TestDevice;
/** Joins for the catch-up tests. */
let phone: TestDevice;

/** Kept pictures: more than a page of the log on their own, so a first sync reads several pages. */
const KEEP = LIMITS.changesPage + 20;
const NOTES = 8;
const SKIPPED = 12;
const DEMAND = 15;
/** Each kept picture's size (they differ, so a size counted twice or dropped shows). */
const size = (i: number) => 200 + i;
const KEEP_BYTES = Array.from({ length: KEEP }, (_, i) => size(i)).reduce((a, b) => a + b, 0);
/** What a joining device that leaves out `Archive` and keeps `Later` on demand brings down at first. */
const COUNTED = KEEP + NOTES + DEMAND;
const choices = { folders: [{ path: 'Archive', mode: 'skip' as const }, { path: 'Later', mode: 'demand' as const }] };
/** The catch-up tests' new files: three, then a batch of more than a page, then one more page's worth. */
const NEW = 3;
const BATCH = LIMITS.changesPage + 10;
const EXTRA = LIMITS.changesPage;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	for (let i = 0; i < KEEP; i++) laptop.fs.put(`Pics/${i}.png`, randomBytes(size(i), i));
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `note ${i}\n`);
	for (let i = 0; i < SKIPPED; i++) laptop.fs.put(`Archive/${i}.png`, randomBytes(300, 1000 + i));
	for (let i = 0; i < DEMAND; i++) laptop.fs.put(`Later/${i}.png`, randomBytes(400, 2000 + i));
	await online(laptop);
	await world.settle(2);
	expect(laptop.engine.progress.synced).toBe(KEEP + NOTES + SKIPPED + DEMAND);
}, 120_000);

afterAll(() => world.stop());

/** The laptop's changes sent, and past the server's wait before other devices may have new files. */
async function sent(): Promise<void> {
	await laptop.engine.syncNow();
	world.server.advance(31_000);
}

type Pull = NonNullable<SyncProgress['pull']>;

/**
 * Every non-null `pull` of `d` seen while `run` goes, sampled every few milliseconds and at each file written;
 * `atFile` holds `done` at each file written (placeholders included, notes not: they're written another way).
 */
async function watch(d: TestDevice, run: () => Promise<void>): Promise<{ seen: Pull[]; atFile: number[] }> {
	const seen: Pull[] = [];
	const atFile: number[] = [];
	const off = d.engine.on('remote-file', ({ deleted }) => {
		const pull = d.engine.progress.pull;
		if (deleted || !pull) return;
		atFile.push(pull.done);
		seen.push(pull);
	});
	const timer = setInterval(() => {
		const pull = d.engine.progress.pull;
		if (pull) seen.push(pull);
	}, 2);
	try {
		await run();
	} finally {
		clearInterval(timer);
		off();
	}
	return { seen, atFile };
}

test('a first sync counts every file it will bring down from the start, per file, and none it leaves out', async () => {
	const desktop = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Desktop', undefined, { joinChoices: choices });
	expect(desktop.engine.progress.pull).toBeNull();

	const { seen, atFile } = await watch(desktop, async () => {
		await online(desktop);
		await desktop.engine.syncNow();
	});

	// The whole total from the first look: the server's list, not the pages read so far.
	expect(seen.length).toBeGreaterThan(0);
	for (const p of seen) {
		expect(p.total).toBe(COUNTED);
		expect(p.more).toBe(false);
		// Pictures by size; notes and the on-demand placeholders count no bytes.
		expect(p.bytesTotal).toBe(KEEP_BYTES);
	}
	// Per file, not per page: each file written finds the count further on than the one before.
	expect(atFile.length).toBe(KEEP + DEMAND);
	for (let i = 1; i < atFile.length; i++) expect(atFile[i]).toBeGreaterThan(atFile[i - 1]);
	expect(atFile[0]).toBeLessThan(NOTES + 1);

	// Done: nothing coming down, and the files left out never counted nor written.
	const after = desktop.engine.progress;
	expect(after.pull).toBeNull();
	expect(after.state).toBe('idle');
	expect(after.synced).toBe(COUNTED);
	expect([...desktop.fs.files.keys()].some((p) => p.startsWith('Archive/'))).toBe(false);
	await offline(desktop);
}, 120_000);

test('catching up counts only files whose content comes down; a move counts none', async () => {
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { joinChoices: choices });
	await online(phone);
	await world.settle(2);
	expect(phone.engine.progress.pull).toBeNull();

	// Away while the laptop works, so the changes arrive as one catch-up rather than one by one, live.
	await offline(phone);

	// A move only: the content is already here.
	await laptop.fs.rename('Pics/0.png', 'Pics/moved.png');
	laptop.engine.fileRenamed('Pics/0.png', 'Pics/moved.png');
	await sent();
	const moved = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
		await offline(phone);
	});
	expect(phone.fs.files.has('Pics/moved.png')).toBe(true);
	expect(moved.seen).toEqual([]);

	// New files and one changed: counted, by their sizes, one by one.
	for (let i = 0; i < NEW; i++) laptop.fs.put(`New/${i}.png`, randomBytes(500, 3000 + i));
	laptop.fs.put('Pics/1.png', randomBytes(700, 4000));
	await sent();
	const changed = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
	});
	expect(phone.fs.files.get('Pics/1.png')!.bytes.length).toBe(700);
	expect(changed.seen.length).toBeGreaterThan(0);
	// Null again the moment the last is written, so the last seen is the count just before it.
	for (const p of changed.seen) expect(p).toMatchObject({ total: NEW + 1, bytesTotal: NEW * 500 + 700, more: false });
	expect(changed.atFile).toEqual([0, 1, 2, 3]);
	expect(phone.engine.progress.pull).toBeNull();

	// Live: a change heard over the socket is read on its own, with no pass after it; the count still goes.
	const live = await watch(phone, async () => {
		laptop.fs.put('Pics/2.png', randomBytes(600, 4001));
		await sent();
		await until(() => phone.fs.files.get('Pics/2.png')?.bytes.length === 600, 10_000);
		await phone.engine.idle();
	});
	expect(live.atFile).toEqual([0]);
	expect(phone.engine.progress.pull).toBeNull();
	await offline(phone);
}, 120_000);

test('a catch-up longer than a page grows its total page by page, and says more may come', async () => {
	for (let i = 0; i < BATCH; i++) laptop.fs.put(`Batch/${i}.png`, randomBytes(150, 5000 + i));
	await sent();

	const { seen } = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
	});
	// The first page alone: a lower bound, and more to come.
	expect(seen[0].more).toBe(true);
	expect(seen[0].total).toBeLessThanOrEqual(LIMITS.changesPage);
	// The last page read: all of them, and nothing more to come.
	const last = seen[seen.length - 1];
	expect(last.more).toBe(false);
	expect(last.total).toBe(BATCH);
	for (let i = 1; i < seen.length; i++) expect(seen[i].total).toBeGreaterThanOrEqual(seen[i - 1].total);
	expect(phone.engine.progress.pull).toBeNull();
	await offline(phone);
}, 120_000);

test('a first sync a restart cut short counts what is left from the server list again', async () => {
	// Four pages of log: closed once the first is read (the second goes on to its end), more than a page is
	// left for the restart, which then can't count it from its first page alone.
	for (let i = 0; i < EXTRA; i++) laptop.fs.put(`Extra/${i}.png`, randomBytes(150, 7000 + i));
	await sent();
	const all = COUNTED + NEW + BATCH + EXTRA;
	const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet', undefined, { joinChoices: choices });
	const before = await watch(tablet, async () => {
		await online(tablet);
		const end = Date.now() + 60_000;
		while (tablet.engine.progress.log.position === 0 && Date.now() < end) await Bun.sleep(1);
		await offline(tablet);
	});
	expect(tablet.engine.progress.log.position).toBeGreaterThan(0);
	expect(before.seen[0].total).toBe(all);
	const already = tablet.engine.progress.synced;
	expect(already).toBeGreaterThan(0);
	expect(already).toBeLessThan(all);

	const { seen } = await watch(tablet, async () => {
		await online(tablet);
		await tablet.engine.syncNow();
	});
	expect(seen.length).toBeGreaterThan(0);
	for (const p of seen) {
		expect(p.total).toBe(all - already);
		expect(p.more).toBe(false);
	}
	expect(tablet.engine.progress.pull).toBeNull();
	expect(tablet.engine.progress.synced).toBe(all);
	await offline(tablet);
}, 120_000);

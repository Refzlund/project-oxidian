import { afterAll, beforeAll, expect, test } from 'bun:test';
import { LIMITS, SyncError } from '@oxidian/protocol';
import { claimInvite, FOLDER_ID_FILE, generateKeys, keysFrom, MemoryFs, MemoryStore, SyncEngine, type SocketLike, type SyncProgress } from '@oxidian/sync-client';
import { offline, online, randomBytes, until, World, type TestDevice } from './harness';

/**
 * `progress.pull`: how many files a device is bringing down from the server, counted per file as each is written.
 * A first sync knows its total from the start (the server's whole list), files this device leaves out aren't
 * counted, files on demand count as files of 0 bytes, a device's own uploads never count as coming down, and it's
 * null whenever nothing comes down.
 */
let world: World;
let laptop: TestDevice;
/** Joins for the catch-up tests. */
let phone: TestDevice;
/** What the laptop's own first sync (its uploads, then its read of the log) showed as coming down. */
let laptopOwn: Pull[];
/** How often the laptop asked for the server's whole list of files. */
let laptopLists = 0;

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
/** Notes the laptop uploads later, into `Archive` (left out by the joining devices, so their counts stay put). */
const OWN_NOTES = 60;
/** The catch-up tests' new files: three, one more after a note's edit, a batch of more than a page, one more page. */
const NEW = 3;
/**
 * The devices that bring files down here sync one file at a time: these tests read the count at each file written,
 * in order, which files synced several at once reach in no fixed order (the totals are the same either way).
 */
const ONE_AT_A_TIME = 1;
const LATE = 1;
const BATCH = LIMITS.changesPage + 10;
const EXTRA = LIMITS.changesPage;

beforeAll(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	for (let i = 0; i < KEEP; i++) laptop.fs.put(`Pics/${i}.png`, randomBytes(size(i), i));
	for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `note ${i}\n`);
	for (let i = 0; i < SKIPPED; i++) laptop.fs.put(`Archive/${i}.png`, randomBytes(300, 1000 + i));
	for (let i = 0; i < DEMAND; i++) laptop.fs.put(`Later/${i}.png`, randomBytes(400, 2000 + i));
	const list = laptop.engine.api.snapshot;
	laptop.engine.api.snapshot = () => (laptopLists++, list());
	laptopOwn = (
		await watch(laptop, async () => {
			await online(laptop);
			await world.settle(2);
			// Edited by a deletion: from then on the server's answer for each carries that deletion, every time.
			for (let i = 0; i < NOTES; i++) laptop.fs.put(`Notes/${i}.md`, `not ${i}\n`);
			await world.settle(2);
		})
	).seen;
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
async function watch(d: { engine: SyncEngine }, run: () => Promise<void>): Promise<{ seen: Pull[]; atFile: number[] }> {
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

/**
 * Makes `d`'s disk refuse writes `refuse` says no to (as a full disk would), until the returned function is called.
 * `refuse` sees each written path, and how many writes there were before it.
 */
function refuseWrites(d: TestDevice, refuse: (path: string, before: number) => boolean): () => void {
	const write = d.fs.write.bind(d.fs);
	let writes = 0;
	d.fs.write = async (path, pieces, where) => {
		if (refuse(path, writes++)) throw new Error('No space left on the device');
		return write(path, pieces, where);
	};
	return () => void (d.fs.write = write);
}

test("a device's own uploads never count as coming down", async () => {
	// Its first sync: everything went up, and its read of the log brought back only its own uploads.
	expect(laptopOwn).toEqual([]);
	// Nor did it ask for the whole list to count them: reading back more than a page of its own uploads from the
	// log's start is no first sync of a device holding nothing.
	expect(laptopLists).toBe(0);
	// Notes especially: the log names each note this device sent, with nothing to tell its own from another's.
	const own = await watch(laptop, async () => {
		for (let i = 0; i < OWN_NOTES; i++) laptop.fs.put(`Archive/own-${i}.md`, `my note ${i}\n`);
		await sent();
		// Each edited by a deletion, then by an insertion: read back, neither is anything new here.
		for (let i = 0; i < OWN_NOTES; i++) laptop.fs.put(`Archive/own-${i}.md`, `my ${i}\n`);
		await sent();
		for (let i = 0; i < OWN_NOTES; i++) laptop.fs.put(`Archive/own-${i}.md`, `my own ${i}\n`);
		await sent();
		await laptop.engine.syncNow();
	});
	expect(own.seen).toEqual([]);
	expect(laptop.engine.progress.downloaded.files).toBe(0);
	expect(laptop.engine.progress.pull).toBeNull();
}, 120_000);

test('a first sync counts every file it will bring down from the start, per file, and none it leaves out', async () => {
	const desktop = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Desktop', undefined, { joinChoices: choices, transfers: ONE_AT_A_TIME });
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
	phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { joinChoices: choices, transfers: ONE_AT_A_TIME });
	await online(phone);
	await world.settle(2);
	expect(phone.engine.progress.pull).toBeNull();

	// Away while the laptop works, so the changes arrive as one catch-up rather than one by one, live.
	await offline(phone);

	// Moves only, a picture and a note edited by a deletion: the content is already here.
	await laptop.fs.rename('Pics/0.png', 'Pics/moved.png');
	laptop.engine.fileRenamed('Pics/0.png', 'Pics/moved.png');
	await laptop.fs.rename('Notes/1.md', 'Notes/moved-1.md');
	laptop.engine.fileRenamed('Notes/1.md', 'Notes/moved-1.md');
	await sent();
	const moved = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
		await offline(phone);
	});
	expect(phone.fs.files.has('Pics/moved.png')).toBe(true);
	expect(phone.fs.text('Notes/moved-1.md')).toBe('not 1\n');
	expect(moved.seen).toEqual([]);

	// New files and one changed: counted, by their sizes, one by one. The second fails once (a full disk): it's
	// still done, set aside for its retry, so the files after it count on from it.
	for (let i = 0; i < NEW; i++) laptop.fs.put(`New/${i}.png`, randomBytes(500, 3000 + i));
	laptop.fs.put('Pics/1.png', randomBytes(700, 4000));
	await sent();
	const allow = refuseWrites(phone, (_path, before) => before === 1);
	const changed = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
	});
	allow();
	expect(phone.fs.files.get('Pics/1.png')!.bytes.length).toBe(700);
	for (let i = 0; i < NEW; i++) expect(phone.fs.files.has(`New/${i}.png`)).toBe(true);
	expect(changed.seen.length).toBeGreaterThan(0);
	// Null again the moment the last is written, so the last seen is the count just before it.
	for (const p of changed.seen) expect(p).toMatchObject({ total: NEW + 1, bytesTotal: NEW * 500 + 700, more: false });
	expect(changed.atFile).toEqual([0, 2, 3]);
	expect(phone.engine.progress.pull).toBeNull();

	// A note edited elsewhere counts once its change has come down: the picture after it finds it done.
	await offline(phone);
	laptop.fs.put('Notes/0.md', 'note 0, edited on the laptop\n');
	await sent();
	laptop.fs.put('Late/0.png', randomBytes(500, 4500));
	await sent();
	const edited = await watch(phone, async () => {
		await online(phone);
		await phone.engine.syncNow();
	});
	expect(phone.fs.text('Notes/0.md')).toBe('note 0, edited on the laptop\n');
	expect(edited.atFile).toEqual([1]);
	expect(edited.seen.at(-1)).toMatchObject({ done: 1, total: 2, bytesTotal: 500 });

	// Live: a change heard over the socket is read on its own, with no pass after it; the count still goes.
	const live = await watch(phone, async () => {
		laptop.fs.put('Pics/2.png', randomBytes(600, 4001));
		await sent();
		await until(() => phone.fs.files.get('Pics/2.png')?.bytes.length === 600, 10_000);
		await phone.engine.idle();
	});
	expect(live.atFile).toEqual([0]);
	expect(phone.engine.progress.pull).toBeNull();
}, 120_000);

test('a folder kept again counts its downloads: files left out, and placeholders', async () => {
	// Left out: the pictures and the laptop's own notes there come down (notes with no size).
	const archive = await watch(phone, async () => {
		await phone.engine.setDeviceMode('Archive', 'keep');
	});
	expect(phone.fs.files.has('Archive/0.png')).toBe(true);
	expect(archive.seen.length).toBeGreaterThan(0);
	for (const p of archive.seen) expect(p).toMatchObject({ total: SKIPPED + OWN_NOTES, bytesTotal: SKIPPED * 300, more: false });
	expect(phone.engine.progress.pull).toBeNull();

	// On demand: the placeholders' files come down whole, by their sizes.
	const later = await watch(phone, async () => {
		await phone.engine.setDeviceMode('Later', 'keep');
	});
	expect(phone.fs.files.get('Later/0.png')!.bytes.length).toBe(400);
	expect(later.seen.length).toBeGreaterThan(0);
	for (const p of later.seen) expect(p).toMatchObject({ total: DEMAND, bytesTotal: DEMAND * 400, more: false });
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

test('a first sync a restart cut short counts what is left from the server list again, less files set aside', async () => {
	// Four pages of log: closed once two are read, more than a page is left for the restart, which then can't count it from
	// its first page alone. (Not sooner: the log names the file set aside twice, and what is left mustn't name it again.)
	for (let i = 0; i < EXTRA; i++) laptop.fs.put(`Extra/${i}.png`, randomBytes(150, 7000 + i));
	await sent();
	const all = COUNTED + NEW + LATE + BATCH + EXTRA;
	const tablet = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Tablet', undefined, { joinChoices: choices, transfers: ONE_AT_A_TIME });
	// Its first file can't be written: set aside, retried each pass, and no part of the restart's read.
	let broken = '';
	const allow = refuseWrites(tablet, (path) => (broken ||= path) === path);
	const before = await watch(tablet, async () => {
		await online(tablet);
		const end = Date.now() + 60_000;
		while (tablet.engine.progress.log.position < 2 * LIMITS.changesPage && Date.now() < end) await Bun.sleep(1);
		await offline(tablet);
	});
	expect(tablet.engine.progress.log.position).toBeGreaterThan(0);
	expect(before.seen[0].total).toBe(all);
	expect(tablet.engine.progress.incomplete.sample.map((f) => f.path)).toContain(broken);
	const already = tablet.engine.progress.synced;
	expect(already).toBeGreaterThan(0);
	expect(already).toBeLessThan(all);

	const { seen } = await watch(tablet, async () => {
		await online(tablet);
		await tablet.engine.syncNow();
	});
	expect(seen.length).toBeGreaterThan(0);
	for (const p of seen) {
		expect(p.total).toBe(all - already - 1);
		expect(p.more).toBe(false);
	}
	expect(tablet.engine.progress.pull).toBeNull();
	expect(tablet.engine.progress.synced).toBe(all - 1);
	allow();
	await tablet.engine.syncNow();
	expect(tablet.engine.progress.synced).toBe(all);
	await offline(tablet);
}, 120_000);

test("a first sync's read the server stops is taken up again with the same total, the list asked for once", async () => {
	const pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Second desktop', undefined, { joinChoices: choices, transfers: ONE_AT_A_TIME });
	const api = pc.engine.api;
	const list = api.snapshot;
	let lists = 0;
	api.snapshot = () => (lists++, list());
	// The second page is refused once (the server's request limit), so the read stops part-way.
	const changes = api.changes;
	let reads = 0;
	api.changes = (since) => (++reads === 2 ? Promise.reject(new SyncError('rate-limited')) : changes(since));

	const { seen } = await watch(pc, async () => {
		await online(pc);
		await pc.engine.syncNow();
		await until(async () => (await pc.engine.syncNow(), pc.engine.progress.incomplete.pullFailed === null), 60_000);
	});
	expect(reads).toBeGreaterThan(2);
	expect(lists).toBe(1);
	expect(seen.length).toBeGreaterThan(0);
	for (const p of seen) {
		expect(p.total).toBe(seen[0].total);
		expect(p.more).toBe(false);
	}
	expect(pc.engine.progress.pull).toBeNull();
	expect(pc.engine.progress.synced).toBe(seen[0].total);
	await offline(pc);
}, 120_000);

test("a first sync whose list of files can't be had counts page by page instead", async () => {
	const pc = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Third desktop', undefined, { joinChoices: choices, transfers: ONE_AT_A_TIME });
	let lists = 0;
	pc.engine.api.snapshot = () => (lists++, Promise.reject(new SyncError('server-error')));
	const { seen } = await watch(pc, async () => {
		await online(pc);
		await pc.engine.syncNow();
	});
	expect(lists).toBe(1);
	// The first page alone: a lower bound, more to come; all of it by the last.
	expect(seen[0].more).toBe(true);
	expect(seen[0].total).toBeLessThanOrEqual(LIMITS.changesPage);
	expect(seen.at(-1)!.more).toBe(false);
	expect(pc.engine.progress.pull).toBeNull();
	expect(pc.engine.progress.synced).toBe(seen.at(-1)!.total);
	await offline(pc);
}, 120_000);

test('a store started over for another folder counts its download again from the list, its proven files kept', async () => {
	// As the plugin runs a device: its own disk and store, and a new engine at every start.
	const keys = keysFrom(await generateKeys());
	const device = await claimInvite(fetch, world.server.url, world.vault, { code: await laptop.engine.api.invite('device'), deviceName: 'Old PC' }, keys);
	const fs = new MemoryFs();
	const store = new MemoryStore();
	const engine = () => new SyncEngine({ fs, store, keys, device, fetch, socket: (url) => new WebSocket(url) as unknown as SocketLike, presence: { name: 'Arthur', color: '#f00' } });
	const first = engine();
	await first.start();
	await first.syncNow();
	await first.stop();
	expect(fs.files.has('Pics/100.png')).toBe(true);

	// Pictures gone from the folder, and the folder now another's (its id says so): the store starts over, keeping
	// only the records the disk proves, and reads the log from its start, with many records still there.
	const gone = Array.from({ length: 120 }, (_, i) => 100 + i);
	for (const i of gone) await fs.remove(`Pics/${i}.png`, false);
	fs.put(FOLDER_ID_FILE, 'AnotherFolder12345');
	const again = engine();
	const resets: unknown[] = [];
	again.on('folder-reset', (r) => resets.push(r));
	const { seen } = await watch({ engine: again }, async () => {
		await again.start();
		await again.syncNow();
	});
	expect(resets).toHaveLength(1);
	// Counted from the whole list from the first look: the pictures gone, by their sizes (the notes, whose live
	// state a store starting over fetches again, join the count as each changes here: no bytes).
	expect(seen.length).toBeGreaterThan(0);
	for (const p of seen) expect(p).toMatchObject({ more: false, bytesTotal: gone.reduce((n, i) => n + size(i), 0) });
	expect(seen[0].total).toBeGreaterThanOrEqual(gone.length);
	for (const i of gone) expect(fs.files.has(`Pics/${i}.png`)).toBe(true);
	expect(again.progress.pull).toBeNull();
	await again.stop();
}, 120_000);

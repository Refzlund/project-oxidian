import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { MemoryFs } from '@oxidian/sync-client';
import { offline, online, randomBytes, until, type TestDevice, type World } from './harness';
import { bytesAt, canvas, cardsOf, copies, holding, sharing as share, told, WatchedNet, type Shared } from './saved-meanwhile';

/**
 * A file that isn't a note, saved here while another device's version of it comes down. The download takes as long as
 * the network does, and until 0.8.0 the file was looked at only before it: a save in between was written over, with no
 * copy and nobody told. Both versions must survive on every device, whenever the save lands and however often.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
let pairing: Shared['pairing'];
afterEach(() => world?.stop());

async function sharing(path: string, content: Uint8Array | string): Promise<void> {
	({ world, arthur, basia, net, pairing } = await share(path, content));
}

const PIC = 'Pics/plan.png';
const FIRST = randomBytes(400_000, 1);
const HIS = randomBytes(400_000, 2);
const HERS = randomBytes(90_000, 3);

describe('a picture saved here while a new version of it comes down', () => {
	for (const when of ['start', 'middle', 'end'] as const) {
		test(`at the ${when}: hers stays the file, his is the conflict copy, on both devices, and she is told`, async () => {
			await sharing(PIC, FIRST);
			const chunks = Math.ceil(HIS.length / 64_000);
			let saved = false;
			net.watch(async (n) => {
				const total = (await arthur.engine.api.snapshot()).files.find((f) => f.path === PIC)!.chunks!.length;
				expect(total).toBeGreaterThan(chunks);
				if (saved || n !== { start: 1, middle: Math.ceil(total / 2), end: total }[when]) return;
				saved = true;
				basia.fs.put(PIC, HERS);
			});
			arthur.fs.put(PIC, HIS);
			await world.settle();
			expect(saved).toBe(true);
			for (const d of [arthur, basia]) {
				expect(holding(d, HERS)).toEqual([PIC]);
				expect(holding(d, HIS)).toEqual(copies(d));
				expect(copies(d)).toHaveLength(1);
			}
			expect(copies(basia)[0]).toMatch(/^Pics\/plan \(conflict with Basia /);
			expect(told(basia)).toEqual([{ path: PIC, copy: copies(basia)[0] }]);
			// What came down was used, not thrown away and fetched again.
			expect(new Set(net.asked).size).toBe(net.asked.length);
		});
	}

	test('by copying an older picture of the same size over it, date and all: hers goes up all the same', async () => {
		await sharing(PIC, FIRST);
		const older = randomBytes(HIS.length, 13);
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.files.set(PIC, { bytes: older, mtime: Date.now() - 3_600_000 });
			saved = true;
		});
		arthur.fs.put(PIC, HIS);
		// (Only his device looks at its files: hers hears of the change from the server.)
		await arthur.engine.syncNow();
		await until(() => holding(arthur, older).length > 0);
		expect(holding(arthur, older)).toEqual([PIC]);
	});

	test('twice within what the disk tells apart, at the same size: the second save is found all the same', async () => {
		await sharing(PIC, FIRST);
		const stat = basia.fs.stat.bind(basia.fs);
		// A card whose times are kept to two seconds (FAT).
		basia.fs.stat = async (path) => {
			const found = await stat(path);
			return found && { ...found, mtime: Math.floor(found.mtime / 2000) * 2000 };
		};
		await Bun.sleep(2050 - (Date.now() % 2000));
		const [one, two] = [randomBytes(90_000, 11), randomBytes(90_000, 12)];
		basia.fs.put(PIC, one);
		await world.settle(2);
		expect(bytesAt(arthur, PIC)).toEqual(one);
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(PIC, two);
			saved = true;
		});
		arthur.fs.put(PIC, HIS);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(holding(d, two)).toEqual([PIC]);
			expect(holding(d, HIS)).toEqual(copies(d));
		}
	});

	test('again and again, all through it and after: his is kept once, fetched once, and her last save is the file', async () => {
		await sharing(PIC, FIRST);
		let n = 0;
		let last = HERS;
		const save = () => {
			last = randomBytes(60_000, 100 + n++);
			basia.fs.put(PIC, last);
		};
		let saver: Timer | null = null;
		net.watch(() => {
			save();
			saver ??= setInterval(save, 15);
		});
		arthur.fs.put(PIC, HIS);
		await Promise.all([arthur.engine.syncNow(), basia.engine.syncNow()]);
		const until = Date.now() + 1500;
		while (Date.now() < until) await basia.engine.syncNow();
		clearInterval(saver!);
		net.onChunk = null;
		await world.settle(6);
		expect(n).toBeGreaterThan(50);
		for (const d of [arthur, basia]) {
			expect(bytesAt(d, PIC)).toEqual(last);
			expect(holding(d, HIS)).toEqual(copies(d));
			expect(copies(d)).toHaveLength(1);
		}
		expect(told(basia)).toHaveLength(1);
		expect(new Set(net.asked).size).toBe(net.asked.length);
	}, 20_000);

	test('she changed it before it came too, and once more while it did: one copy, and both survive', async () => {
		await sharing(PIC, FIRST);
		await offline(basia);
		arthur.fs.put(PIC, HIS);
		await world.settle();
		basia.fs.put(PIC, randomBytes(70_000, 4));
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(PIC, HERS);
			saved = true;
		});
		await online(basia);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(holding(d, HERS)).toEqual([PIC]);
			expect(holding(d, HIS)).toEqual(copies(d));
			expect(copies(d)).toHaveLength(1);
		}
		expect(told(basia)).toHaveLength(1);
	});

	// A guard: true before too.
	test('she changed it before it came, and not since: hers is the conflict copy, as for any clash', async () => {
		await sharing(PIC, FIRST);
		await offline(basia);
		arthur.fs.put(PIC, HIS);
		await world.settle();
		basia.fs.put(PIC, HERS);
		await online(basia);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(holding(d, HIS)).toEqual([PIC]);
			expect(holding(d, HERS)).toEqual(copies(d));
		}
		expect(copies(basia)[0]).toMatch(/^Pics\/plan \(conflict Basia /);
		expect(told(basia)).toEqual([{ path: PIC, copy: copies(basia)[0] }]);
	});

	test('the file stays in place until his has arrived, so a clash whose download breaks off leaves nothing missing', async () => {
		await sharing(PIC, FIRST);
		await offline(basia);
		arthur.fs.put(PIC, HIS);
		await world.settle();
		basia.fs.put(PIC, HERS);
		const seen: boolean[] = [];
		net.watch(() => {
			seen.push(basia.fs.files.has(PIC));
			if (seen.length < 4) throw new Error('the connection broke');
		});
		await online(basia);
		await world.settle(6);
		expect(seen.length).toBeGreaterThan(4);
		expect(seen).not.toContain(false);
		for (const d of [arthur, basia]) {
			expect(holding(d, HIS)).toEqual([PIC]);
			expect(holding(d, HERS)).toEqual(copies(d));
			expect(copies(d)).toHaveLength(1);
		}
		expect(told(basia)).toHaveLength(1);
	});

	test('a file of that name made here while a new one comes down: his has the name, hers is the copy', async () => {
		await sharing('Other.png', FIRST);
		let made = false;
		net.watch(() => {
			if (!made) basia.fs.put(PIC, HERS);
			made = true;
		});
		arthur.fs.put(PIC, HIS);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(holding(d, HIS)).toEqual([PIC]);
			expect(holding(d, HERS)).toEqual(copies(d));
			expect(copies(d)).toHaveLength(1);
		}
		expect(told(basia)).toEqual([{ path: PIC, copy: copies(basia)[0] }]);
	});

	test('past the day’s conflict copies it waits as it is, and is not fetched at every pass', async () => {
		await sharing(PIC, FIRST);
		const ctx = (basia.engine as unknown as { ctx: { conflictLog: { path: string; at: number }[]; conflictAllowed: Set<string> } }).ctx;
		for (let i = 0; i < LIMITS.conflictsPerFileDay; i++) ctx.conflictLog.push({ path: PIC, at: Date.now() });
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(PIC, HERS);
			saved = true;
		});
		arthur.fs.put(PIC, HIS);
		await world.settle();
		expect(bytesAt(basia, PIC)).toEqual(HERS);
		expect(bytesAt(arthur, PIC)).toEqual(HIS);
		expect(basia.events.some((e) => e.type === 'conflict-cap')).toBe(true);
		const asked = net.asked.length;
		await world.settle();
		expect(net.asked.length).toBe(asked);
		basia.engine.allowConflicts();
		await world.settle();
		for (const d of [arthur, basia]) expect([holding(d, HERS).length, holding(d, HIS).length]).toEqual([1, 1]);
		// Allowed once: the next clash asks again.
		expect(ctx.conflictAllowed.size).toBe(0);
	});
});

describe('what happens to the file here meanwhile, other than a save', () => {
	/** He saves `path`, and only his device looks at its files: hers hears of it from the server. */
	async function sent(path: string, content: Uint8Array): Promise<void> {
		arthur.fs.put(path, content);
		await arthur.engine.syncNow();
	}

	// Guards, the first three: true before too.
	test('deleted: his version comes back, as the newer', async () => {
		await sharing(PIC, FIRST);
		net.watch(async (n) => (n === 2 ? basia.fs.remove(PIC, true) : undefined));
		arthur.fs.put(PIC, HIS);
		await world.settle();
		for (const d of [arthur, basia]) expect([...d.fs.files.keys()].filter((p) => p.startsWith('Pics/'))).toEqual([PIC]);
		expect(bytesAt(basia, PIC)).toEqual(HIS);
		expect(told(basia)).toEqual([]);
	});

	test('touched, with nothing changed in it: his version lands, with no copy', async () => {
		await sharing(PIC, FIRST);
		net.watch((n) => (n === 2 ? basia.fs.put(PIC, FIRST) : undefined));
		arthur.fs.put(PIC, HIS);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(bytesAt(d, PIC)).toEqual(HIS);
			expect(copies(d)).toEqual([]);
		}
	});

	test('brought up to his version by another program: no copy', async () => {
		await sharing(PIC, FIRST);
		net.watch((n) => (n === 2 ? basia.fs.put(PIC, HIS) : undefined));
		arthur.fs.put(PIC, HIS);
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(bytesAt(d, PIC)).toEqual(HIS);
			expect(copies(d)).toEqual([]);
		}
		expect(told(basia)).toEqual([]);
	});

	test('renamed in the vault: his version is at the new name, and nothing at the old', async () => {
		await sharing(PIC, FIRST);
		net.watch(async (n) => {
			if (n !== 2) return;
			await basia.fs.rename(PIC, 'Pics/renamed.png');
			basia.engine.fileRenamed(PIC, 'Pics/renamed.png');
		});
		await sent(PIC, HIS);
		// (A pass that was waiting before the move would send the file as a new one: 0.8.0 does that too.)
		await until(() => basia.fs.files.has('Pics/renamed.png'));
		await world.settle(6);
		for (const d of [arthur, basia]) {
			expect([...d.fs.files.keys()].filter((p) => p.startsWith('Pics/'))).toEqual(['Pics/renamed.png']);
			expect(bytesAt(d, 'Pics/renamed.png')).toEqual(HIS);
		}
	});

	test('renamed in the vault with a pass waiting before the move: his version is not fetched in between, only to be dropped again', async () => {
		await sharing(PIC, FIRST);
		net.watch(async (n) => {
			if (n !== 2) return;
			void basia.engine.syncNow();
			await basia.fs.rename(PIC, 'Pics/renamed.png');
			basia.engine.fileRenamed(PIC, 'Pics/renamed.png');
		});
		arthur.fs.put(PIC, HIS);
		await world.settle(6);
		for (const d of [arthur, basia]) expect(holding(d, HIS)).toHaveLength(1);
		expect(net.asked.length).toBe(2 * new Set(net.asked).size);
	});

	test('its folder renamed in the vault: the same', async () => {
		await sharing(PIC, FIRST);
		net.watch(async (n) => {
			if (n !== 2) return;
			await basia.fs.rename(PIC, 'Album/plan.png');
			basia.engine.folderRenamed('Pics', 'Album');
			basia.engine.fileRenamed(PIC, 'Album/plan.png');
		});
		await sent(PIC, HIS);
		// (A pass that was waiting before the move would send the file as a new one: 0.8.0 does that too.)
		await until(() => basia.fs.files.has('Album/plan.png'));
		await world.settle(6);
		for (const d of [arthur, basia]) {
			expect([...d.fs.files.keys()].filter((p) => p.endsWith('.png'))).toEqual(['Album/plan.png']);
			expect(bytesAt(d, 'Album/plan.png')).toEqual(HIS);
		}
	});

	test('renamed and then saved: both versions at the new name, and nothing at the old', async () => {
		await sharing(PIC, FIRST);
		net.watch(async (n) => {
			if (n !== 2) return;
			await basia.fs.rename(PIC, 'Pics/renamed.png');
			basia.engine.fileRenamed(PIC, 'Pics/renamed.png');
			basia.fs.put('Pics/renamed.png', HERS);
		});
		await sent(PIC, HIS);
		// (A pass that was waiting before the move would send the file as a new one: 0.8.0 does that too.)
		await until(() => basia.fs.files.has('Pics/renamed.png'));
		await world.settle(6);
		for (const d of [arthur, basia]) {
			expect([...d.fs.files.keys()].filter((p) => p.startsWith('Pics/')).length).toBe(2);
			expect([holding(d, HERS).length, holding(d, HIS).length]).toEqual([1, 1]);
			expect(d.fs.files.has(PIC)).toBe(false);
		}
		expect(told(basia)).toHaveLength(1);
	});
});

describe('a canvas both have, saved here while his version comes down', () => {
	const BOARD = 'Board.canvas';
	const CARDS = { a: 'one', b: 'two', c: 'three', d: 'four' };

	test('in another card: both cards are in it, with no copy', async () => {
		await sharing(BOARD, canvas(CARDS));
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(BOARD, canvas({ ...CARDS, d: 'hers' }));
			saved = true;
		});
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: 'his', d: 'hers' });
			expect(copies(d)).toEqual([]);
		}
	});

	test('in the same card: both versions are kept, one as a conflict copy, and she is told', async () => {
		await sharing(BOARD, canvas(CARDS));
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(BOARD, canvas({ ...CARDS, a: 'hers' }));
			saved = true;
		});
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
		await world.settle();
		for (const d of [arthur, basia]) {
			expect(copies(d)).toHaveLength(1);
			expect([cardsOf(d, BOARD).a, cardsOf(d, copies(d)[0]).a].sort()).toEqual(['hers', 'his']);
		}
		expect(told(basia)).toEqual([{ path: BOARD, copy: copies(basia)[0] }]);
	});

	test('in the same card, again and again: his is kept, and it ends', async () => {
		await sharing(BOARD, canvas(CARDS));
		// (Each save longer than the last: two of one size in one millisecond look the same, and are then kept the other way round.)
		let n = 0;
		net.watch(() => basia.fs.put(BOARD, canvas({ ...CARDS, a: `hers${'!'.repeat(n++)}` })));
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
		await world.settle(6);
		// Once as it came, once to merge, once for the copy: no more, however often she saves.
		expect(net.asked.length).toBeLessThanOrEqual(3);
		for (const d of [arthur, basia]) {
			expect(cardsOf(d, BOARD).a).toBe(`hers${'!'.repeat(n - 1)}`);
			expect(copies(d).map((p) => cardsOf(d, p).a)).toEqual(['his']);
		}
		expect(told(basia)).toHaveLength(1);
	});

	test('and he saves once more before hers has gone up: the two are merged from his version, not over hers', async () => {
		await sharing(BOARD, canvas(CARDS));
		let n = 0;
		net.watch(() => basia.fs.put(BOARD, canvas({ ...CARDS, a: `hers${'!'.repeat(n++)}` })));
		let more = true;
		net.onCommit = async (body) => {
			if (!more || !body.includes(`"path":"${BOARD}"`)) return;
			more = false;
			net.onChunk = null;
			arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his', d: 'his later' }));
			await arthur.engine.syncNow();
		};
		arthur.fs.put(BOARD, canvas({ ...CARDS, a: 'his' }));
		await world.settle(6);
		expect(more).toBe(false);
		for (const d of [arthur, basia]) {
			expect(cardsOf(d, BOARD)).toEqual({ ...CARDS, a: `hers${'!'.repeat(n - 1)}`, d: 'his later' });
			expect(copies(d).map((c) => cardsOf(d, c).a)).toEqual(['his']);
		}
	});
});

for (const before of [false, true])
	test(`a canvas kept on demand, a card added to the empty page ${before ? 'before and ' : ''}while it comes down: the whole canvas keeps the name, hers is the copy, and she is told`, async () => {
		const BOARD = 'Boards/Plan.canvas';
		const CARDS = { a: 'one', b: 'two', c: 'three', d: 'four' };
		await sharing(BOARD, canvas(CARDS));
		await basia.engine.setDeviceMode('Boards', 'demand');
		await basia.engine.markUsed(BOARD);
		await basia.engine.evictIdle(0);
		expect(basia.engine.placeholders()).toEqual([BOARD]);
		if (before) basia.fs.put(BOARD, canvas({ mine: 'her first' }));
		let saved = false;
		net.watch(() => {
			if (!saved) basia.fs.put(BOARD, canvas({ mine: 'her first card' }));
			saved = true;
		});
		await basia.engine.downloadNow(BOARD);
		await world.settle(6);
		expect(saved).toBe(true);
		for (const d of [arthur, basia]) {
			expect(cardsOf(d, BOARD)).toEqual(CARDS);
			expect(copies(d).map((p) => cardsOf(d, p))).toEqual([{ mine: 'her first card' }]);
		}
		expect(told(basia)).toHaveLength(1);
	});

test('an old version restored while the file is saved here goes beside it', async () => {
	await sharing(PIC, FIRST);
	arthur.fs.put(PIC, HIS);
	await world.settle();
	const file = (await arthur.engine.api.snapshot()).files.find((f) => f.path === PIC)!;
	const old = (await arthur.engine.api.versions(file.fileId)).versions.at(-1)!;
	const download = arthur.fs.write.bind(arthur.fs);
	arthur.fs.write = async (path, pieces, ...rest: never[]) => {
		async function* saving() {
			for await (const piece of pieces) {
				if (bytesAt(arthur, PIC) !== undefined && !holding(arthur, HERS).length) arthur.fs.put(PIC, HERS);
				yield piece;
			}
		}
		return (download as (...args: unknown[]) => Promise<never>)(path, saving(), ...rest);
	};
	const at = await arthur.engine.restoreVersion(file.fileId, old.version);
	arthur.fs.write = download;
	expect(at).toBe('Pics/plan 2.png');
	await world.settle();
	for (const d of [arthur, basia]) {
		expect(holding(d, HERS)).toEqual([PIC]);
		expect(holding(d, FIRST)).toEqual([at]);
	}
});

// A guard: true before too.
test('an old version restored while the file is renamed here: both are there', async () => {
	await sharing(PIC, FIRST);
	arthur.fs.put(PIC, HIS);
	await world.settle();
	const file = (await arthur.engine.api.snapshot()).files.find((f) => f.path === PIC)!;
	const old = (await arthur.engine.api.versions(file.fileId)).versions.at(-1)!;
	const download = arthur.fs.write.bind(arthur.fs);
	arthur.fs.write = async (path, pieces, ...rest: never[]) => {
		await arthur.fs.rename(PIC, 'Pics/renamed.png');
		arthur.engine.fileRenamed(PIC, 'Pics/renamed.png');
		arthur.fs.write = download;
		return (download as (...args: unknown[]) => Promise<never>)(path, pieces, ...rest);
	};
	const at = await arthur.engine.restoreVersion(file.fileId, old.version);
	await world.settle();
	for (const d of [arthur, basia]) {
		expect(holding(d, HIS)).toEqual(['Pics/renamed.png']);
		expect(holding(d, FIRST)).toEqual([at]);
	}
});

test('three people: what Basia and Carl each saved while his came down survives beside his, on every device', async () => {
	await sharing(PIC, FIRST);
	const carlNet = new WatchedNet();
	const carl = await world.join(await arthur.engine.api.invite('person'), 'Carl', "Carl's laptop", 'Carl', { fetch: carlNet.fetch });
	await online(carl);
	await world.settle();
	const carls = randomBytes(80_000, 5);
	let [saved, savedToo] = [false, false];
	net.watch(() => {
		if (!saved) basia.fs.put(PIC, HERS);
		saved = true;
	});
	carlNet.watch(() => {
		if (!savedToo) carl.fs.put(PIC, carls);
		savedToo = true;
	});
	arthur.fs.put(PIC, HIS);
	await world.settle(8);
	expect([saved, savedToo]).toEqual([true, true]);
	for (const d of [arthur, basia, carl]) {
		for (const version of [HIS, HERS, carls]) expect(holding(d, version).length).toBeGreaterThan(0);
		expect([...d.fs.files.keys()].sort()).toEqual([...arthur.fs.files.keys()].sort());
		expect(bytesAt(d, PIC)).toEqual(bytesAt(arthur, PIC));
	}
}, 20_000);

describe('Obsidian closed between the removal of the old file and the arrival of the new one', () => {
	/** The moment `act` has just removed the file at `PIC` to put another there, the app is gone; then it's started again. */
	async function closedAsItLands(d: TestDevice, info: typeof pairing, act: () => Promise<unknown> | void): Promise<TestDevice> {
		const write = d.fs.write.bind(d.fs) as (path: string, pieces: AsyncIterable<Uint8Array>, where?: () => Promise<{ path: string } | null>) => Promise<string | null>;
		let closed = false;
		d.fs.write = async (path, pieces, where?: () => Promise<{ path: string; over: unknown } | null>) => {
			for await (const _ of pieces);
			await where?.();
			d.fs.files.delete(path);
			closed = true;
			return new Promise<never>(() => {});
		};
		void act();
		await until(() => closed);
		d.fs.write = write as typeof d.fs.write;
		d.online = false;
		// (Not stopped: a closed app stops nothing. Its engine waits for ever, writing no more.)
		world.devices.splice(world.devices.indexOf(d), 1);
		const again = await world.joined(d.name, info.info, info.keys, { fs: d.fs, store: d.store });
		await online(again);
		await world.settle(6);
		return again;
	}

	// Guards, the first two: true before too.
	test('his version comes down again', async () => {
		await sharing(PIC, FIRST);
		basia = await closedAsItLands(basia, pairing, () => {
			arthur.fs.put(PIC, HIS);
			return arthur.engine.syncNow();
		});
		for (const d of [arthur, basia]) expect([...d.fs.files.keys()].filter((p) => p.startsWith('Pics/')).map((p) => [p, holding(d, HIS).includes(p)])).toEqual([[PIC, true]]);
	});

	test('after a clash too, and hers is still there', async () => {
		await sharing(PIC, FIRST);
		await offline(basia);
		arthur.fs.put(PIC, HIS);
		await world.settle();
		basia.fs.put(PIC, HERS);
		basia = await closedAsItLands(basia, pairing, () => online(basia));
		for (const d of [arthur, basia]) {
			expect(holding(d, HIS)).toEqual([PIC]);
			expect(holding(d, HERS)).toEqual(copies(d));
			expect(copies(d)).toHaveLength(1);
		}
	});

	/** An old version of `PIC` on Basia's device, whose newest is `HERS`, and how to bring it back. */
	async function withOldVersion(): Promise<() => Promise<string>> {
		await sharing('Other.png', FIRST);
		basia.fs.put(PIC, FIRST);
		await world.settle();
		basia.fs.put(PIC, HERS);
		await world.settle();
		const file = (await basia.engine.api.snapshot()).files.find((f) => f.path === PIC)!;
		const old = (await basia.engine.api.versions(file.fileId)).versions.at(-1)!;
		return () => basia.engine.restoreVersion(file.fileId, old.version);
	}

	/** The next landing at `PIC` fails as Windows has it fail while another program has the file open; `gone`: it was removed, and goes once that program closes it. */
	function heldOpen(gone: boolean): () => void {
		const write = basia.fs.write.bind(basia.fs);
		basia.fs.write = async (path, pieces, where?: () => Promise<unknown>) => {
			for await (const _ of pieces);
			await where?.();
			throw new Error(`EPERM: ${path}`);
		};
		return () => {
			basia.fs.write = write;
			if (gone) basia.fs.files.delete(PIC);
		};
	}

	for (const gone of [true, false])
		test(`an old version restored while another program has the file open, ${gone ? 'which goes once it is closed: it comes back, and is not deleted for everyone' : 'and stays: it is as it was'}`, async () => {
			const restore = await withOldVersion();
			const closed = heldOpen(gone);
			await expect(restore()).rejects.toThrow('EPERM');
			closed();
			await world.settle(6);
			for (const d of [arthur, basia]) {
				expect(holding(d, HERS)).toEqual([PIC]);
				expect(copies(d)).toEqual([]);
			}
		});

	test('as an old version of it is restored: the file comes back, and is not deleted for everyone', async () => {
		const restore = await withOldVersion();
		basia = await closedAsItLands(basia, pairing, restore);
		for (const d of [arthur, basia]) expect(holding(d, HERS)).toEqual([PIC]);
	});
});

test('someone who may only read the file and saved it anyway: the shared version is the file, and what they wrote is kept', async () => {
	await sharing(PIC, FIRST);
	await arthur.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Pics")', who: 'everyone', level: 'read' }]);
	await world.settle();
	let saved = false;
	net.watch(() => {
		if (!saved) basia.fs.put(PIC, HERS);
		saved = true;
	});
	arthur.fs.put(PIC, HIS);
	await world.settle();
	expect(saved).toBe(true);
	expect(bytesAt(arthur, PIC)).toEqual(HIS);
	// And no copy of the shared version as a file of hers.
	expect(holding(basia, HIS)).toEqual([PIC]);
	expect(holding(basia, HERS)).toHaveLength(1);
	expect(told(basia)).toHaveLength(1);
});

test("a device that joins and takes the vault's settings: one saved as they come down goes to the backup, however often", async () => {
	const settings = '.obsidian/app.json';
	await sharing(PIC, FIRST);
	arthur.fs.put(settings, '{"theme":"his"}');
	await world.settle();
	const joining = new WatchedNet();
	world.adoptConfig = true;
	const fs = new MemoryFs();
	fs.put(settings, '{"theme":"hers"}');
	const phone = await world.join(await arthur.engine.api.invite('device'), 'Arthur', 'Phone', undefined, { fs, fetch: joining.fetch });
	let n = 0;
	const chunk = (await arthur.engine.api.snapshot()).files.find((f) => f.path === settings)!.chunks![0].hash;
	joining.watch(() => (joining.asked.at(-1) === chunk ? fs.put(settings, `{"theme":"hers ${n++}"}`) : undefined));
	await online(phone);
	await world.settle();
	expect(n).toBe(1);
	expect(fs.text(settings)).toBe('{"theme":"his"}');
	expect(fs.text(`.oxidian/config-backup/${settings}`)).toBe('{"theme":"hers 0"}');
	expect(copies(phone)).toEqual([]);
});

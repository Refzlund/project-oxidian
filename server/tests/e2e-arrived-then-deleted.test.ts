import { afterEach, describe, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { until, type TestDevice, type World } from './harness';
import { canvas, heldLine, sharing as share, type WatchedNet } from './saved-meanwhile';

/**
 * What Arthur makes, changes or moves reaches Basia's device, and she deletes it while sync is still busy with the rest:
 * with a large vault, a large video or a slow disk that takes minutes. A deletion is hers to make, and stays.
 */
let world: World;
let arthur: TestDevice;
let basia: TestDevice;
let net: WatchedNet;
afterEach(() => world?.stop());

const CANVAS = canvas({ a: 'one' });
const KINDS = { note: ['plan.md', 'A line.\n'], canvas: ['plan.canvas', CANVAS], picture: ['plan.png', 'not really a picture'] } as const;
const PHOTO = 'Photo.png';
const FIRST = 'First.png';

async function sharing(socket?: ReturnType<typeof heldLine>['socket']): Promise<void> {
	({ world, arthur, basia, net } = await share('Other.md', 'Other.\n', socket));
}
/** What a device has besides `Other.md` and the pictures that keep sync busy, path → text. */
const has = (d: TestDevice) => Object.fromEntries([...d.fs.files.keys()].filter((p) => !p.startsWith('.') && ![FIRST, 'Other.md', PHOTO].includes(p)).map((p) => [p, d.fs.text(p)!]));

function removes(d: TestDevice, ...paths: string[]): void {
	for (const path of paths) d.fs.files.delete(path);
	for (const path of paths) d.engine.fileDeleted(path);
}

/**
 * Arthur puts files in the vault, a large picture last, which reach Basia in one reading of the server's log: he does while her
 * device is busy with another. `act` runs once she has the files and is getting the picture.
 * → GOTCHA: with her Obsidian just opened it would be a whole pass, whose look at her disk finds what is gone by itself.
 */
async function arrives(files: Record<string, string>, act: () => Promise<void> | void): Promise<void> {
	let done = false;
	const there = () => Object.entries(files).every(([path, text]) => basia.fs.text(path) === text);
	net.watch(async () => {
		// (Not at the pieces of the others: held up here, they'd never be there.)
		await until(() => done || there(), 400).catch(() => {});
		if (done || !there()) return;
		done = true;
		await act();
	});
	const put = async (path: string, content: string | Uint8Array) => {
		arthur.fs.put(path, content);
		arthur.engine.fileCreated(path, content.length);
		await arthur.engine.idle();
	};
	let ready = false;
	let busy = false;
	net.onAnswer = async (url) => {
		if (ready || !url.includes('/changes')) return;
		busy = true;
		await until(() => ready, 10_000);
	};
	await put(FIRST, 'x');
	await until(() => busy);
	for (const [path, text] of Object.entries(files)) await put(path, text);
	await put(PHOTO, crypto.getRandomValues(new Uint8Array(900_000)));
	world.server.advance(LIMITS.holdMs + 1_000);
	ready = true;
	await until(() => done, 5_000);
	await basia.engine.idle();
	await world.settle(4);
	expect(basia.fs.files.has(PHOTO)).toBe(true);
}

describe('new from Arthur, and she deletes it while the rest is still coming', () => {
	// A canvas and a picture never came back: guards.
	for (const [kind, [name, text]] of Object.entries(KINDS))
		test(`a ${kind}: it stays deleted, on both`, async () => {
			await sharing();
			await arrives({ [name]: text }, () => removes(basia, name));
			for (const d of [arthur, basia]) expect(has(d)).toEqual({});
		});

	test('a folder with all three and more: it stays deleted, on both', async () => {
		await sharing();
		const files = Object.fromEntries([...Object.values(KINDS), ['more.md', 'More.\n'], ['deep/last.md', 'Last.\n']].map(([name, text]) => [`New/${name}`, text]));
		await arrives(files, () => removes(basia, ...Object.keys(files)));
		for (const d of [arthur, basia]) expect(has(d)).toEqual({});
	});

	test('a note he changed, which she had before: it stays deleted, on both', async () => {
		await sharing();
		arthur.fs.put('plan.md', 'A line.\n');
		await world.settle();
		await arrives({ 'plan.md': 'His line.\n' }, () => removes(basia, 'plan.md'));
		for (const d of [arthur, basia]) expect(has(d)).toEqual({});
	});

	for (const [kind, [name]] of Object.entries(KINDS))
		test(`and makes a ${kind} anew under that name at once: hers stays, on both`, async () => {
			await sharing();
			const hers = name.endsWith('.canvas') ? canvas({ b: 'hers' }) : 'Hers.\n';
			await arrives({ [name]: KINDS[kind as keyof typeof KINDS][1] }, () => {
				removes(basia, name);
				basia.fs.put(name, hers);
				basia.engine.fileCreated(name, hers.length);
			});
			for (const d of [arthur, basia]) expect(has(d)).toEqual({ [name]: hers });
		});

	test('and makes one anew once sync has said it is gone: hers stays, on both', async () => {
		await sharing();
		await arrives({ 'plan.md': 'A line.\n' }, () => removes(basia, 'plan.md'));
		basia.fs.put('plan.md', 'Hers.\n');
		basia.engine.fileCreated('plan.md', 6);
		await world.settle(3);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ 'plan.md': 'Hers.\n' });
	});
});

describe('he moves a file, and she deletes it as soon as it is at its new place', () => {
	/** Her disk moves `from` to `to` as the move arrives; `act` runs `ms` later. */
	function asItMoves(to: string, ms: number, act: () => void): () => boolean {
		let ran = false;
		const { rename } = basia.fs;
		basia.fs.rename = async (from, at) => {
			await rename.call(basia.fs, from, at);
			if (at === to && !ran) setTimeout(() => ((ran = true), act()), ms);
		};
		return () => ran;
	}

	for (const [kind, [name, text]] of Object.entries(KINDS))
		for (const ms of [0, 5, 40])
			test(`a ${kind}, ${ms} ms after it, on a slow disk and connection: it stays deleted, on both`, async () => {
				await sharing();
				const [from, to] = [`Old/${name}`, `New/${name}`];
				arthur.fs.put(from, text);
				await world.settle();
				expect(basia.fs.text(from)).toBe(text);
				// (A store takes a few ms a write, and what is asked of the server some more.)
				const { set } = basia.store;
				basia.store.set = async (key, value) => (await Bun.sleep(3), set.call(basia.store, key, value));
				net.onAnswer = () => Bun.sleep(30);
				const deleted = asItMoves(to, ms, () => removes(basia, to));
				await arthur.fs.rename(from, to);
				arthur.engine.fileRenamed(from, to);
				await until(deleted);
				await world.settle(4);
				for (const d of [arthur, basia]) expect(has(d)).toEqual({});
			});
});

describe('he moves a note she has open, and she deletes it much later: it stays deleted, on both', () => {
	for (const [how, back, apart] of [['once', false, false], ['there and back', true, false], ['there and back, which she hears of at once', true, true]] as const)
		for (const closes of ['as she deletes it', 'before'] as const)
			test(`${how}; its tab closes ${closes}`, async () => {
				await sharing();
				const [from, to] = ['Old.md', 'New/plan.md'];
				arthur.fs.put(from, 'A line.\n');
				await world.settle();
				const live = (await basia.engine.openNote(from))!;
				const move = async (a: string, b: string) => {
					await arthur.fs.rename(a, b);
					arthur.engine.fileRenamed(a, b);
					await arthur.engine.idle();
					if (!apart) await world.settle(2);
				};
				let free = !apart;
				net.onAsk = async (url) => {
					if (url.includes('/changes')) await until(() => free, 10_000);
				};
				await move(from, to);
				if (back) await move(to, from);
				free = true;
				await world.settle(3);
				const at = back ? from : to;
				expect(basia.fs.text(at)).toBe('A line.\n');

				if (closes === 'before') {
					live.close(() => 'A line.\n');
					await world.settle();
				}
				removes(basia, at);
				if (closes !== 'before') live.close(() => 'A line.\n');
				await world.settle(4);
				for (const d of [arthur, basia]) expect(has(d)).toEqual({});
			});
});

/** A device moves a file, as Obsidian tells of it. */
async function moves(d: TestDevice, from: string, to: string): Promise<void> {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
}

describe('he moves a note she has open and writes in it, and her connection has died without her device knowing', () => {
	const [FROM, TO] = ['Plan.md', 'New/plan.md'];
	/** Her laptop slept: what others type doesn't come. Then the log is read, and says that the note moved. Returns what lets it come. */
	async function asSheWakes(): Promise<{ line: ReturnType<typeof heldLine>; text: () => string; close: () => void }> {
		const line = heldLine();
		await sharing(line.socket);
		arthur.fs.put(FROM, 'A line.\n');
		await world.settle();
		const live = (await basia.engine.openNote(FROM))!;
		// (As every view does once it shows the note.)
		live.onClosed(() => {});
		await until(() => basia.engine.connected);
		line.hold();
		await moves(arthur, FROM, TO);
		await arthur.engine.idle();
		arthur.fs.put(TO, 'A line.\nHis words.\n');
		arthur.engine.fileChanged(TO);
		await arthur.engine.idle();
		return { line, text: () => live.segments().map(String).join(''), close: () => live.close(() => 'A line.\n') };
	}

	test('his words are in her open note before the move counts: what she then deletes, she has seen', async () => {
		const { line, text, close } = await asSheWakes();
		await basia.engine.syncNow();
		expect(basia.fs.files.has(TO)).toBe(true);
		expect(text()).toBe('A line.\nHis words.\n');
		removes(basia, TO);
		close();
		await basia.engine.syncNow();
		line.release();
		await world.settle(4);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({});
	});

	test("they can't be fetched, and she deletes it: it is there for both, with his words", async () => {
		const { line, text, close } = await asSheWakes();
		let gone = false;
		net.onAsk = (url) => {
			if (url.includes('/notes/')) throw ((gone = true), new TypeError('no connection'));
		};
		await basia.engine.syncNow().catch(() => {});
		await until(() => gone && basia.fs.files.has(TO));
		expect(text()).toBe('A line.\n');
		removes(basia, TO);
		close();
		await basia.engine.syncNow().catch(() => {});
		net.onAsk = null;
		line.release();
		await world.settle(4);
		for (const d of [arthur, basia]) expect(has(d)).toEqual({ [TO]: 'A line.\nHis words.\n' });
	});
});

describe('what he moved is not hers to delete, when she never had it at its new place', () => {
	const [FROM, HIS, HERS] = ['Plan.md', 'His.md', 'Hers.md'];

	for (const open of [false, true])
		for (const when of ['before her device has heard of it', 'as her device reads of it'] as const)
			test(`a note${open ? ' she has open' : ''}, deleted at its old name ${when}: it is there for both, at his`, async () => {
				await sharing();
				arthur.fs.put(FROM, 'A line.\n');
				await world.settle();
				const live = open ? await basia.engine.openNote(FROM) : null;
				let deleted = false;
				let heard = false;
				const act = () => {
					deleted = true;
					removes(basia, FROM);
					live?.close();
				};
				const early = when.startsWith('before');
				net.onAsk = async (url) => {
					if (early && url.includes('/changes')) await until(() => heard, 5_000);
				};
				net.onAnswer = (url) => {
					if (!early && !deleted && url.includes('/changes')) act();
				};
				await moves(arthur, FROM, HIS);
				await arthur.engine.idle();
				if (early) act();
				heard = true;
				await until(() => deleted);
				await world.settle(4);
				for (const d of [arthur, basia]) expect(has(d)).toEqual({ [HIS]: 'A line.\n' });
			});

	test('a note she has open and renames as his rename is read: his stays with him, whether her tab closes or not', async () => {
		await sharing();
		arthur.fs.put(FROM, 'A line.\n');
		await world.settle();
		const live = (await basia.engine.openNote(FROM))!;
		let renamed = false;
		net.onAnswer = async (url) => {
			if (renamed || !url.includes('/changes')) return;
			renamed = true;
			await moves(basia, FROM, HERS);
		};
		await moves(arthur, FROM, HIS);
		await until(() => renamed);
		await world.settle(3);
		expect(has(arthur)[HIS]).toBe('A line.\n');
		live.close();
		await world.settle(4);
		expect(has(arthur)[HIS]).toBe('A line.\n');
		for (const d of [arthur, basia]) expect(has(d)[HERS]).toBe('A line.\n');
	});
});

import { afterEach, expect, test } from 'bun:test';
import { DEFAULT_CHUNKING } from '@oxidian/content';
import { editMuch, laptopWith, long } from './fetching';
import { online, randomBytes, until, type TestDevice, type World } from './harness';
import { pairingOf, startFrom, stateOf, type DeviceState } from './kill-at-every-step';
import { Line } from './line';

/*
	A device that has Obsidian open for a few seconds at a time, on a line that carries little. What came of a file that isn't here whole, or of
	many that are brought before their turns, is fetched again at the next start. So no more may be on its way at once than comes in that time:
	each start would begin the same anew, and nothing would ever come. (`bringer.test.ts` has a great many more of these, without a server.)
*/
let last: { world: World };
afterEach(() => last.world.stop());

const OPEN_MS = 10_000;
const STARTS = 4;

/** What a device has of `Work` after each of its starts: how many files, and how many of them are large. */
interface Has {
	files: number[];
	large: number[];
}
interface Way {
	bytesPerSecond: number;
	transfers: number;
	/** Its server gives one file with each request. */
	older?: boolean;
	/** How long it has Obsidian open each time, but for ten seconds. */
	openMs?: number;
}

/** Starts a device so many times, the first one being asked to keep that folder. */
async function eachStart(device: TestDevice, from: DeviceState, { bytesPerSecond, transfers, older, openMs = OPEN_MS }: Way): Promise<Has> {
	const has: Has = { files: [], large: [] };
	for (let state = from; has.files.length < STARTS; ) {
		const line = new Line(bytesPerSecond, (url) => (older && /\/(notes\/states|chunks\/bundle)$/.test(url) ? Response.json({ error: 'not-found' }, { status: 404 }) : undefined));
		const run = startFrom(state, pairingOf(device), { ports: { fetch: line.fetch, clock: line.clock, transfers, chunking: undefined } });
		const through = run.engine
			.start()
			.then(() => (has.files.length ? undefined : run.engine.setDeviceMode('Work', 'keep')))
			.then(() => until(() => run.engine.connected, 10_000))
			.then(() => run.engine.syncNow());
		await Promise.race([line.run(openMs), through]);
		// (What came is written, as nothing of the line's time goes by.)
		await Bun.sleep(100);
		state = stateOf(run);
		run.kill();
		const here = [...state.files].filter(([path]) => path.startsWith('Work/'));
		has.files.push(here.length);
		has.large.push(here.filter(([, { bytes }]) => bytes.length >= LARGE).length);
	}
	return has;
}

const MB = 1_000_000;
const LARGE = MB / 2;
const times = <T>(n: number, ...what: T[]) => Array.from({ length: n }, () => what).flat();
/** Files of these sizes, in this order. */
const sized = (...sizes: number[]) => Object.fromEntries(sizes.map((size, i) => [`Work/${String(i).padStart(3, '0')}.png`, randomBytes(size, i + 1)]));
const written = (...letters: number[]) => Object.fromEntries(letters.map((n, i) => [`Work/${String(i).padStart(3, '0')}.md`, n ? long(`${i}`, n) : `${i}\n`]));
const notes = (n: number, letters = 0) => written(...times(n, letters));

interface Story {
	what: string;
	files: Record<string, string | Uint8Array>;
	on: Way;
	editedMuch?: boolean;
	/** The least that is to come of what comes one after the other: all of it, or a part where the first round trips are most of the time. */
	share?: number;
}
const stories: Story[] = [
	{ what: 'small files', files: sized(...times(600, 4000)), on: { bytesPerSecond: 50_000, transfers: 2 } },
	{ what: 'notes with little text that were edited a great deal', files: notes(200), on: { bytesPerSecond: 40_000, transfers: 2 }, editedMuch: true },
	{ what: 'large notes, each of which takes most of that time', files: notes(6, 500_000), on: { bytesPerSecond: 100_000, transfers: 2 } },
	{ what: 'files of a megabyte', files: sized(...times(16, MB)), on: { bytesPerSecond: 500_000, transfers: 2 } },
	{ what: 'large files, each of which takes most of that time', files: sized(...times(6, 3.5 * MB)), on: { bytesPerSecond: 500_000, transfers: 2 } },
	{ what: 'large files, a few of which come in that time', files: sized(...times(14, 5 * MB)), on: { bytesPerSecond: 2 * MB, transfers: 4 } },
	{ what: 'large files, with small ones before, between and behind them', files: sized(...times(150, 4000), ...times(4, 3.5 * MB, ...times(60, 4000, 40_000))), on: { bytesPerSecond: 500_000, transfers: 2 } },
	{ what: 'the same on an agent’s machine', files: sized(...times(150, 4000), ...times(4, 3.5 * MB, ...times(60, 4000, 40_000))), on: { bytesPerSecond: 500_000, transfers: 8 } },
	{ what: 'a note that takes most of that time, before small ones', files: written(60_000, ...times(30, 2000)), on: { bytesPerSecond: 12_000, transfers: 2 }, share: 1 / 2 },
	{ what: 'the same on an agent’s machine', files: written(60_000, ...times(30, 2000)), on: { bytesPerSecond: 12_000, transfers: 8 }, share: 1 / 2 },
	{ what: 'one among small ones', files: written(...times(15, 2000), 60_000, ...times(30, 2000)), on: { bytesPerSecond: 12_000, transfers: 2 }, share: 1 / 2 },
	{ what: 'notes of which seven come in that time', files: notes(12, 3000), on: { bytesPerSecond: 4000, transfers: 2 }, share: 1 / 2 },
	{ what: 'the same, open for four seconds', files: notes(12, 3000), on: { bytesPerSecond: 10_000, transfers: 2, openMs: 4000 }, share: 1 / 2 },
	{ what: 'small pictures, open for four seconds', files: sized(...times(16, 3000)), on: { bytesPerSecond: 10_000, transfers: 2, openMs: 4000 }, share: 1 / 2 }
];
/** A device that has the vault but for the folder `Work`, with these files in it, and is closed. */
async function closedWithout(files: Story['files'], editedMuch = false): Promise<{ device: TestDevice; from: DeviceState }> {
	const { laptop, world } = (last = await laptopWith({}));
	// (As Obsidian cuts them. The tests' own pieces are a hundredth of that, and each would be a wait for an answer.)
	(laptop.engine as unknown as { ctx: { transfers: { chunking: unknown } } }).ctx.transfers.chunking = DEFAULT_CHUNKING;
	for (const [path, content] of Object.entries(files)) {
		laptop.fs.put(path, content);
		laptop.engine.fileChanged(path);
	}
	await laptop.engine.syncNow();
	if (editedMuch) await editMuch(laptop, Object.keys(files), 1000);
	await world.settle(2);
	const device = await world.join(await laptop.engine.api.invite('device'), 'Ada', "Ada's phone", undefined, { joinChoices: { folders: [{ path: 'Work', mode: 'skip' }] } });
	await online(device);
	await device.engine.syncNow();
	await device.engine.stop();
	return { device, from: stateOf(device) };
}

for (const { what, files, on, editedMuch, share = 1 } of stories)
	test(`a device that is open for seconds at a time gets on with each start: ${what}`, async () => {
		const { device, from } = await closedWithout(files, editedMuch);
		const oneByOne = await eachStart(device, from, { ...on, transfers: 1, older: true });
		const all = Object.keys(files).length;
		for (const older of [false, true]) {
			const has = await eachStart(device, from, { ...on, older });
			if (Bun.env.SHOW) console.log(what, older, JSON.stringify([has, oneByOne]));
			for (const [i, n] of has.files.entries()) {
				expect(n).toBeGreaterThan(Math.min(has.files[i - 1] ?? 0, all - 1));
				expect(n).toBeGreaterThanOrEqual(oneByOne.files[i] * share);
				expect(has.large[i]).toBeGreaterThanOrEqual(oneByOne.large[i]);
			}
		}
	}, 60_000);

/*
	What was brought may wait a minute for its turn. After some minutes of a fetch a portion may take that long itself: the notes that came first
	were let go of before the last of it was here, or while a few large files among them had their turns, and were fetched once more one by one.
*/
/** So many notes of 6,000 letters, and behind each `every`th one a picture of so many bytes. */
const mixed = (n: number, every: number, bytes: number) => ({ ...notes(n, 6000), ...Object.fromEntries([...times(Math.floor(n / every), 0)].map((_, i) => [`Work/${String(i * every).padStart(3, '0')}.png`, randomBytes(bytes, i + 1)])) });
for (const { what, files, on } of [
	{ what: 'notes', files: notes(600, 6000), on: { bytesPerSecond: 8000, transfers: 2 } },
	{ what: 'notes and small pictures', files: mixed(60, 1, 100_000), on: { bytesPerSecond: 8000, transfers: 2 } },
	{ what: 'notes and large pictures', files: mixed(120, 2, 150_000), on: { bytesPerSecond: 8000, transfers: 4 } }
] as Story[])
	test(`a fetch that goes on for minutes gets nothing twice: ${what}`, async () => {
		const { device, from } = await closedWithout(files);
		const line = new Line(on.bytesPerSecond);
		/** What came, by the note's id or the chunk's hash: each as often as it did. */
		const came: string[] = [];
		const answers = (async (url: string, init?: RequestInit) => {
			const res = await line.fetch(url, init);
			const [, one] = /\/(?:notes|chunks)\/([^/?]{10,})(?:\?.*)?$/.exec(url) ?? [];
			if (one && res.ok && (init?.method ?? 'GET') === 'GET') came.push(one);
			else if (/\/notes\/states$/.test(url)) came.push(...((await res.clone().json()) as { notes: { fileId: string }[] }).notes.map(({ fileId }) => fileId));
			else if (/\/chunks\/bundle$/.test(url)) came.push(...(JSON.parse(init!.body as string) as { hashes: string[] }).hashes);
			return res;
		}) as typeof fetch;
		const run = startFrom(from, pairingOf(device), { ports: { fetch: answers, clock: line.clock, transfers: on.transfers, chunking: undefined } });
		const began = line.clock.now();
		let took = 0;
		const through = run.engine.start().then(() => run.engine.setDeviceMode('Work', 'keep')).then(() => (took = line.clock.now() - began));
		await Promise.race([line.run(3_600_000), through]);
		const here = [...stateOf(run).files.keys()].filter((path) => path.startsWith('Work/'));
		run.kill();
		if (Bun.env.SHOW) console.log(what, took, came.length, new Set(came).size);
		expect(here.length).toBe(Object.keys(files).length);
		expect(came.length - new Set(came).size).toBe(0);
		// (Else nothing would be said by it.)
		expect(took).toBeGreaterThan(5 * 60_000);
	}, 60_000);

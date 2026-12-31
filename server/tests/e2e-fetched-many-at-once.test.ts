import { afterEach, expect, test } from 'bun:test';
import { MOBILE_DATA_DEFAULTS, type FileMeta } from '@oxidian/protocol';
import { MemoryStore, realClock } from '@oxidian/sync-client';
import { add, deviceOf, Disk, editMuch, filesOn, laptopWith, long, machineOf, Net, some, waiting } from './fetching';
import { offline, online, randomBytes, until, type TestDevice, type World } from './harness';

/*
	A folder that a device keeps from now on, from a server that gives many files with one request: they are brought a portion at a time,
	before each one's turn. How many requests that takes, and that nothing else is asked for than what comes.
*/
let last: { world: World };
afterEach(() => last.world.stop());

/** Bytes a device holds of what was brought and nobody took yet. */
function heldOf(d: TestDevice): { notes: number; files: number } {
	type Ahead = { ahead: { bytes: number } };
	const { notes, ctx } = d.engine as unknown as { notes: Ahead; ctx: { transfers: Ahead } };
	return { notes: notes.ahead.bytes, files: ctx.transfers.ahead.bytes };
}
const held = (d: TestDevice): number => heldOf(d).notes + heldOf(d).files;
/** How many files of a folder a device has. */
const here = (d: TestDevice, folder = 'Work/') => [...d.fs.files.keys()].filter((path) => path.startsWith(folder)).length;

for (const person of [false, true])
	test(`${person ? 'a person’s device' : 'an agent’s machine'}: 200 notes and 200 small files take some ten requests`, async () => {
		const files = some('Work', 400);
		const { laptop } = (last = await laptopWith(files));
		const net = new Net(true);
		const d = await (person ? deviceOf : machineOf)(laptop, net, { clock: net.clock });
		expect((await add(d, 'Work')).sort()).toEqual(Object.keys(files));
		expect(filesOn(d)).toEqual(files);
		// The first goes by itself. Behind it there are four portions, each a good deal larger than the one before.
		// Of notes one request each. Of the others one for each 32, and the last one of each portion isn't full.
		expect([net.lists, net.asked.length]).toEqual([1, 1]);
		expect(net.together.length).toBeLessThanOrEqual(4 + (Math.floor(200 / 32) + 4));
		expect(new Set(net.together.flat()).size).toBe(399);
		expect(held(d)).toBe(0);
		expect(waiting(d)).toEqual([]);
	}, 60_000);

test.each([2000, 5000])('400 notes of %d letters: next to none asks for itself', async (letters) => {
	const files = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.md`, long(`${i}`, letters)]));
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	expect((await add(agent, 'Work')).length).toBe(400);
	expect(filesOn(agent)).toEqual(files);
	// The first, and what there is room for: twice, and two times all that one may name.
	expect(net.asked.length).toBe(1);
	expect(net.together.length).toBeLessThanOrEqual(6);
}, 60_000);

test('notes that were edited a great deal among others: they are asked for together too, by how much came for those before them', async () => {
	const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.md`, long(`${i}`, 2000)]));
	const { laptop, world } = (last = await laptopWith(files));
	// (Nearly 60 KB each, the first one, and one here and there.)
	const much = Object.keys(files).filter((_, i) => i % 20 === 0);
	await editMuch(laptop, much, 6000);
	await world.settle(2);
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	net.takes = () => 2000;
	expect((await add(agent, 'Work')).length).toBe(200);
	expect(filesOn(agent)).toEqual(filesOn(laptop));
	expect(net.asked.length).toBeLessThanOrEqual(5);
	expect(net.together.length).toBeLessThanOrEqual(10);
}, 60_000);

// (`small`: but for each so-manieth.)
for (const [slow, small] of [
	[true, 0],
	[true, 5],
	[false, 0],
	[false, 5]
] as const)
	test(`a folder of notes that were ${small ? 'nearly all' : 'all'} edited a great deal, on a ${slow ? 'slow' : 'fast'} line: they come together once that is known`, async () => {
		const files = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.md`, `${i}\n`]));
		const { laptop, world } = (last = await laptopWith(files));
		await editMuch(laptop, Object.keys(files).filter((_, i) => !small || i % small), 6000);
		await world.settle(2);
		const net = new Net(true);
		const agent = await machineOf(laptop, net, { clock: net.clock });
		if (slow) net.takes = () => 1000;
		expect((await add(agent, 'Work')).length).toBe(130);
		expect(filesOn(agent)).toEqual(filesOn(laptop));
		// (One after the other, four at once, it would be thirty waits.)
		expect(net.asked.length).toBeLessThanOrEqual(8);
		expect(net.together.length).toBeLessThanOrEqual(8);
	}, 60_000);

test('what waits for Wi-Fi isn’t asked for, and the notes among it come together all the same', async () => {
	const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Work/${String(i).padStart(3, '0')}`, i]).map(([path, i]) => (Number(i) % 10 ? [`${path}.md`, long(`${i}`, 2000)] : [`${path}.png`, randomBytes(20_000, Number(i) + 1)])));
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const phone = await deviceOf(laptop, net, {
		clock: net.clock,
		network: () => ({ mobile: true, roaming: false }),
		mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, home: { maxFileBytes: 10_000, bytesPerHour: 'unlimited', waitAboveFiles: 'never' } })
	});
	net.takes = () => 2000;
	const came = await add(phone, 'Work');
	expect([came.length, here(phone)]).toEqual([180, 200]);
	expect(net.asked.filter((asked) => !asked.startsWith('notes/'))).toEqual([]);
	// (With such long waits a few go by themselves until there's room for two: the first is a picture that doesn't come.)
	expect(net.asked.length).toBeLessThanOrEqual(8);
	expect(net.together.length).toBeLessThanOrEqual(12);
}, 60_000);

test('the line became slow, and the log was read: what is left of a large portion is brought again by what the line carries now', async () => {
	const files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.${i % 3 ? 'png' : 'md'}`, i % 3 ? randomBytes(10_000, i) : long(`${i}`, 2000)]));
	const { laptop } = (last = await laptopWith(files));
	const [net, fs] = [new Net(true), new Disk()];
	const agent = await machineOf(laptop, net, { fs, clock: net.clock });
	fs.ms = 10;
	const isLarge = () => net.room.some((most) => most > 400_000);
	net.takes = () => (isLarge() ? 6000 : 40);
	const kept = add(agent, 'Work');
	await until(isLarge, 20_000);
	const before = here(agent);
	await until(() => here(agent) > before + 20, 20_000);
	const asked = net.room.length;
	await agent.engine.api.changes(agent.engine.progress.log.position);
	await until(() => net.room.length > asked, 20_000);
	net.takes = () => 40;
	expect((await kept).length).toBe(300);
	expect(filesOn(agent)).toEqual(filesOn(laptop));
	expect(net.room[asked]).toBeLessThan(200_000);
	// (A server refuses to give less than a byte, and is then taken for one that gives no notes together.)
	expect(Math.min(...net.room)).toBeGreaterThanOrEqual(1);
}, 60_000);

test('one file alone is asked for by itself', async () => {
	const { laptop } = (last = await laptopWith({ 'Work/one.md': 'one\n' }));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	expect(await add(agent, 'Work')).toEqual(['Work/one.md']);
	expect([net.asked.length, net.together]).toEqual([1, []]);
});

test('an older server is asked once in each fetch whether it gives many, and then for one after the other', async () => {
	const files = some('Work', 300);
	const { laptop } = (last = await laptopWith(files));
	const net = new Net();
	const agent = await machineOf(laptop, net, { clock: net.clock });
	expect((await add(agent, 'Work')).sort()).toEqual(Object.keys(files));
	expect(filesOn(agent)).toEqual(files);
	expect([net.asked.length, new Set(net.asked).size]).toEqual([300, 300]);
	// (For notes one, for the others as many as are asked for at once.)
	expect(net.together.length).toBeLessThanOrEqual(1 + 4);
	expect(agent.events.filter((e) => e.type === 'error')).toEqual([]);
}, 60_000);

test('a flush beside it has its turn after the whole folder, and what was changed and made meanwhile is on the server then', async () => {
	const files = some('Work', 400);
	const { laptop } = (last = await laptopWith(files));
	const [net, fs] = [new Net(true), new Disk()];
	const agent = await machineOf(laptop, net, { fs });
	let through = false;
	const kept = add(agent, 'Work').finally(() => (through = true));
	await until(() => here(agent) > 10, 20_000);
	const mine = { ...Object.fromEntries([...fs.files.keys()].filter((path) => path in files).slice(0, 4).map((path) => [path, `changed ${path}\n`])), 'Work/mine.txt': 'mine\n', 'Work/mine.md': 'mine\n' };
	for (const [path, text] of Object.entries(mine)) fs.put(path, text);
	const report = await agent.engine.flush();
	expect([report.done, through]).toEqual([true, true]);
	await laptop.engine.syncNow();
	expect(filesOn(laptop)).toEqual({ ...files, ...mine });
	expect((await kept).length).toBe(400);
	expect(filesOn(agent)).toEqual({ ...files, ...mine });
}, 60_000);

test('the log read for a question alone, once or all the time: what is left is brought again, but not for ever', async () => {
	const files = some('Work', 200);
	const { laptop, world } = (last = await laptopWith(files));
	for (const often of [false, true]) {
		const [net, fs] = [new Net(true), new Disk()];
		const agent = await machineOf(laptop, net, { fs, clock: net.clock });
		const { api } = agent.engine;
		const { log } = agent.engine.progress;
		fs.ms = 10;
		let through = false;
		const kept = add(agent, 'Work').finally(() => (through = true));
		await until(() => here(agent) > 40, 20_000);
		await api.changes(log.position);
		while (often && !through) await api.changes(log.position);
		await kept;
		expect(filesOn(agent)).toEqual(files);
		// (Each portion three times at most: one of the first notes, one of what 128 KB have room for, and one of the rest.)
		if (often) expect(net.together.length).toBeLessThanOrEqual(3 * 3 * (1 + Math.ceil(100 / 32)));
		else expect(net.asked.length).toBeLessThan(10);
		await offline(agent);
	}
	await world.settle(1);
}, 60_000);

test('nothing is brought that doesn’t come whole: what is on demand, off the device, in a Git repository, or lies there already', async () => {
	const files = { ...some('Work/kept', 20), ...some('Work/rare', 20), ...some('Work/off', 20), ...some('Work/there', 20), ...some('Work/repo', 20) };
	const { laptop } = (last = await laptopWith(files));
	const [net, fs] = [new Net(true), new Disk()];
	const d = await deviceOf(laptop, net, { fs, clock: net.clock });
	fs.put('Work/repo/.git/HEAD', 'ref: refs/heads/main\n');
	await d.engine.syncNow();
	const listed = new Map<string, FileMeta>();
	for (const file of (await laptop.engine.api.snapshot()).files) for (const key of file.kind === 'note' ? [file.fileId] : file.chunks!.map((c) => c.hash)) listed.set(key, file);
	for (const [path, text] of Object.entries(some('Work/there', 20))) fs.put(path, text);
	net.asked.length = net.together.length = 0;
	await d.engine.setDeviceMode('Work/rare', 'demand');
	await d.engine.setDeviceMode('Work', 'keep', ['Work/off']);
	// (The first goes by itself, and the note behind it: after one small file there isn't room yet for two of those, as nobody knows what they have.)
	expect(net.asked.map((asked) => listed.get(asked.split('/')[1])!.path)).toEqual(['Work/kept/000.txt', 'Work/kept/001.md']);
	const brought = [...new Set([...net.asked.map((asked) => asked.split('/')[1]), ...net.together.flat()])].map((key) => listed.get(key)!.path).sort();
	// (A note that lies there is still to be known: its state is fetched, and then it is the same.)
	expect(brought).toEqual(Object.keys({ ...some('Work/kept', 20), ...some('Work/there', 20) }).filter((path) => path.startsWith('Work/kept/') || path.endsWith('.md')).sort());
	expect(here(d, 'Work/kept/') + here(d, 'Work/there/')).toBe(40);
	expect(here(d, 'Work/off/')).toBe(0);
	expect(here(d, 'Work/repo/')).toBe(1);
	expect(d.fs.text('Work/rare/000.txt')).toBe('');
	expect(held(d)).toBe(0);
}, 60_000);

test('a file that came in part and then failed says nothing of the line: the next has it for itself still', async () => {
	const pictures = Object.fromEntries([1, 2].map((i) => [`Work/0${i}.png`, randomBytes(3_000_000, i)]));
	const { laptop } = (last = await laptopWith({ ...pictures, ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`Work/1${i}.txt`, `${i}\n`])) }));
	const { files } = await laptop.engine.api.snapshot();
	const lasts = files.filter(({ path }) => path in pictures).map(({ chunks }) => `chunks/${chunks!.at(-1)!.hash}`);
	const small = files.filter(({ path }) => path.endsWith('.txt')).map(({ chunks }) => `chunks/${chunks![0].hash}`);
	const net = new Net();
	const agent = await machineOf(laptop, net, { clock: net.clock });
	/** How many of the small ones were under way as each of them was asked for, itself among them. */
	const beside: number[] = [];
	let under = 0;
	net.instead = async (asked) => {
		if (lasts.includes(asked)) return Response.json({ error: 'server-error' }, { status: 500 });
		if (!small.includes(asked)) return;
		beside.push(++under);
		await Bun.sleep(20);
		under--;
	};
	expect((await add(agent, 'Work')).length).toBe(9);
	expect(net.asked.filter((asked) => !small.includes(asked)).length).toBeGreaterThan(lasts.length);
	// (Behind the first one that came, some go together.)
	expect([beside.slice(0, 2), Math.max(...beside) > 1]).toEqual([[1, 1], true]);
}, 60_000);

test('those that came together are written before a large one among them is asked for', async () => {
	const files = { ...some('Work', 40), 'Work/005.png': randomBytes(3_000_000, 1) };
	const { laptop } = (last = await laptopWith(files));
	const picture = (await laptop.engine.api.snapshot()).files.find(({ path }) => path === 'Work/005.png')!.chunks!.map(({ hash }) => `chunks/${hash}`);
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { transfers: 1, clock: net.clock });
	const here: string[][] = [];
	net.instead = (asked) => void (picture.includes(asked) && here.push(Object.keys(filesOn(agent)).sort()));
	expect((await add(agent, 'Work')).length).toBe(41);
	expect(here.length).toBe(picture.length);
	// (Some of them stand behind it in the server's list.)
	expect(here[0].filter((path) => path > 'Work/005.png')).not.toEqual([]);
}, 60_000);

for (const read of ['later', 'for a question alone'])
	test(`what others change of a portion that was brought and not taken yet counts, the log being read ${read}`, async () => {
		const files = some('Work', 200);
		const { laptop, world } = (last = await laptopWith(files));
		const [net, fs] = [new Net(true), new Disk()];
		const agent = await machineOf(laptop, net, { fs });
		// (Slow, until all that follows is on the server.)
		fs.ms = 250;
		const { log } = agent.engine.progress;
		let through = false;
		const kept = add(agent, 'Work').finally(() => (through = true));
		await until(() => here(agent) > 8, 20_000);
		const { engine } = laptop;
		for (let i = 140; i < 200; i++) {
			const path = Object.keys(files)[i];
			if (i % 5 === 0) {
				await laptop.fs.remove(path, true);
				engine.fileDeleted(path);
			} else if (i % 5 === 1) {
				await laptop.fs.rename(path, path.replace('Work/', 'Work/moved '));
				engine.fileRenamed(path, path.replace('Work/', 'Work/moved '));
			} else {
				laptop.fs.put(path, `${files[path]}and more\n`);
				engine.fileChanged(path);
			}
		}
		await engine.syncNow();
		expect(through).toBe(false);
		expect(here(agent)).toBeLessThan(140);
		fs.ms = 3;
		if (read === 'for a question alone') await agent.engine.api.changes(log.position);
		await kept;
		await world.settle(2);
		expect(filesOn(agent)).toEqual(filesOn(laptop));
		expect(Object.values(filesOn(agent)).filter((text) => String(text).endsWith('and more\n')).length).toBe(36);
	}, 60_000);

for (const person of [false, true])
	test(`notes that came in a portion are deleted on ${person ? 'a person’s device' : 'an agent’s machine'}: they go at once, but for those that somebody wrote in after the portion left`, async () => {
		const paths = Array.from({ length: 200 }, (_, i) => `Work/${String(i).padStart(3, '0')}.md`);
		// (Told of what is written in a note as seldom as by a real server.)
		const { laptop, world } = (last = await laptopWith(Object.fromEntries(paths.map((path) => [path, long(path, 2000)])), false, { noteLogMs: undefined }));
		const writes = async (path: string, word: string) => {
			laptop.fs.put(path, `${laptop.fs.text(path)}${word}\n`);
			laptop.engine.fileChanged(path);
			await laptop.engine.syncNow();
		};
		const [written, left] = [paths.slice(180, 184), paths.slice(184, 200)];
		for (const path of written) await writes(path, 'told');
		const [net, fs] = [new Net(true), new Disk()];
		const d = await (person ? deviceOf : machineOf)(laptop, net, { fs, clock: net.clock });
		fs.ms = 100;
		const kept = add(d, 'Work');
		const { files } = await laptop.engine.api.snapshot();
		const ids = files.filter((f) => written.includes(f.path)).map((f) => f.fileId);
		const { ahead } = (d.engine as unknown as { notes: { ahead: { get(fileId: string): unknown } } }).notes;
		await until(() => ids.every((id) => ahead.get(id)), 20_000);
		for (const path of written) await writes(path, 'NOT TOLD');
		// (Here already, but in no file.)
		expect(ids.filter((id) => !ahead.get(id))).toEqual([]);
		fs.ms = 0;
		await kept;
		for (const path of written) expect(d.fs.text(path)).toEndWith('told\n');
		expect(ids.filter((id) => net.asked.includes(`notes/${id}`))).toEqual([]);

		const commits: string[] = [];
		const { api } = d.engine;
		const commit = api.commit.bind(api);
		api.commit = (ops, marker) => (commits.push(...ops.map((op) => op.op)), commit(ops, marker));
		for (const path of [...written, ...left]) d.fs.files.delete(path);
		if (person) {
			for (const path of [...written, ...left]) d.engine.fileDeleted(path);
			await d.engine.syncNow();
		} else expect((await d.engine.flush({ allowDeletes: true })).refused.map((r) => r.path).sort()).toEqual(written);
		await world.settle(2);
		// (Each once: of none was asked again.)
		expect(commits).toEqual(Array(20).fill('delete'));
		for (const on of [d, laptop]) {
			expect(left.map((path) => on.fs.text(path))).toEqual(left.map(() => undefined));
			for (const path of written) expect(on.fs.text(path)).toEndWith('told\nNOT TOLD\n');
			expect(here(on)).toBe(184);
		}
	}, 60_000);

test('a computer that slept with a portion half taken, and woke without a connection, writes no more of it: it may have been closed to this person since', async () => {
	const { laptop, world } = (last = await laptopWith({ ...some('Work', 60), ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Work/${i}.txt`, `row ${i}\n`])) }));
	const [net, fs] = [new Net(true), new Disk()];
	let [slept, isAway] = [0, false];
	const line = (async (url: string, init?: RequestInit) => {
		const answer = isAway ? null : await net.fetch(url, init);
		// (Nor does the answer come to what was asked for before.)
		if (!answer || isAway) throw new TypeError('no connection');
		return answer;
	}) as typeof fetch;
	const agent = await machineOf(laptop, net, { fs, fetch: line, clock: { now: () => Date.now() + slept, after: realClock.after } });
	fs.ms = 100;
	const kept = add(agent, 'Work').catch(() => {});
	await until(() => heldOf(agent).notes > 10_000 && heldOf(agent).files > 200, 20_000);
	const byThen = here(agent);
	[slept, isAway] = [5 * 3600_000, true];
	await kept;
	// (Those that were being written.)
	expect(here(agent) - byThen).toBeLessThanOrEqual(8);
	expect(held(agent)).toBe(0);

	isAway = false;
	fs.ms = 3;
	await add(agent, 'Work');
	await world.settle(2);
	expect(filesOn(agent)).toEqual(filesOn(laptop));
}, 60_000);

test('files that fill what may be held come in several portions, once the first ones, by themselves, have shown that the line carries them', async () => {
	// (24 MB, and three times what may be held.)
	const files = Object.fromEntries(Array.from({ length: 48 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.png`, randomBytes(500_000, i + 1)]));
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	// (For each of the hundred pieces of a file.)
	net.takes = () => 1;
	expect((await add(agent, 'Work')).length).toBe(48);
	expect(filesOn(agent)).toEqual(filesOn(laptop));
	const { files: listed } = await laptop.engine.api.snapshot();
	const alone = listed.filter((file) => file.chunks!.some(({ hash }) => net.asked.includes(`chunks/${hash}`))).map((file) => file.path).sort();
	// (With each of them the next portion may be four times as large, and one of 512 KB has no room for two. The very last may be all that is
	// left for a portion.)
	expect(alone.slice(0, 3)).toEqual(Object.keys(files).slice(0, 3));
	expect(alone.length).toBeLessThanOrEqual(4);
	const chunks = listed.reduce((n, file) => n + file.chunks!.length, 0);
	expect([net.asked.length + net.together.flat().length, new Set([...net.asked, ...net.together.flat().map((hash) => `chunks/${hash}`)]).size]).toEqual([chunks, chunks]);
}, 60_000);

test('a large file has the line for itself: it waits for those before it, and those behind it wait', async () => {
	const { laptop } = (last = await laptopWith({ ...some('Work', 40), 'Work/020.png': randomBytes(200_000, 1) }));
	const net = new Net();
	const agent = await machineOf(laptop, net, { clock: net.clock });
	net.takes = () => 1000;
	const large = new Set((await laptop.engine.api.snapshot()).files.find((file) => file.path === 'Work/020.png')!.chunks!.map(({ hash }) => `chunks/${hash}`));
	const [underWay, beside] = [new Set<string>(), new Set<string>()];
	net.instead = async (asked) => {
		underWay.add(asked);
		if (large.has(asked)) for (const other of underWay) if (!large.has(other)) beside.add(other);
		if (!large.has(asked) && [...underWay].some((other) => large.has(other))) beside.add(asked);
		await Bun.sleep(large.has(asked) ? 2 : 50);
		underWay.delete(asked);
	};
	expect((await add(agent, 'Work')).length).toBe(41);
	expect([net.most, [...beside]]).toEqual([4, []]);
}, 60_000);

test('a large file goes before those behind it are asked for: that would be one wait more for it', async () => {
	const { laptop } = (last = await laptopWith({ 'Work/000.png': randomBytes(200_000, 1), ...some('Work', 40) }));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	const before: number[] = [];
	net.instead = () => void before.push(net.together.length);
	expect((await add(agent, 'Work')).length).toBe(41);
	expect([before.length > 1, new Set(before), net.together.length > 0]).toEqual([true, new Set([0]), true]);
}, 60_000);

test('each portion that came soon lets the next one be larger: 200 files of ten kilobytes take some fifteen requests', async () => {
	const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Work/${String(i).padStart(3, '0')}.png`, randomBytes(10_000, i + 1)]));
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	expect((await add(agent, 'Work')).length).toBe(200);
	expect(filesOn(agent)).toEqual(filesOn(laptop));
	expect(net.asked.length).toBeLessThanOrEqual(3);
	// (One request for each 32 chunks. With portions of three files each it would be some seventy.)
	expect(net.together.length).toBeLessThan(25);
}, 60_000);

test('the notes of a portion that can’t be brought for a failure of this device’s own store come one by one', async () => {
	const files = some('Work', 300);
	const { laptop } = (last = await laptopWith(files));
	const store = new (class extends MemoryStore {
		fails = 0;
		override async get<T>(key: string): Promise<T | undefined> {
			if (this.fails && key.startsWith('doc:') && this.fails--) throw new Error('the disk is busy');
			return super.get<T>(key);
		}
	})();
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { store, clock: net.clock });
	store.fails = 1;
	expect((await add(agent, 'Work')).sort()).toEqual(Object.keys(files));
	expect(store.fails).toBe(0);
	expect(filesOn(agent)).toEqual(files);
	// Those of the first portion. The ones behind it are asked for together.
	expect(net.asked.filter((asked) => asked.startsWith('notes/')).length).toBeWithin(2, 10);
	expect(waiting(agent)).toEqual([]);
}, 60_000);

test('what was brought for a file that this disk refuses isn’t held any longer than the fetch', async () => {
	const files = some('Work', 40);
	const { laptop } = (last = await laptopWith(files));
	const [net, fs] = [new Net(true), new Disk()];
	const agent = await machineOf(laptop, net, { fs });
	fs.refuses = 'Work/002.txt';
	expect((await add(agent, 'Work')).length).toBe(39);
	expect(held(agent)).toBe(0);
	expect(agent.engine.progress.incomplete.sample).toEqual([{ path: 'Work/002.txt', message: 'locked by another program' }]);
	fs.refuses = null;
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual(files);
}, 60_000);

test('sync stopped while a portion is on its way asks for nothing more, and begins no file', async () => {
	// (The first by itself, and seven requests, of which four are under way at once.)
	const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`Work/${i}.txt`, `${i}\n`]));
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	net.ms = () => 200;
	const kept = add(agent, 'Work');
	await until(() => net.together.length === 4, 10_000);
	await offline(agent);
	expect(await kept).toHaveLength(1);
	expect([net.asked.length, net.together.length, here(agent), held(agent)]).toEqual([1, 4, 1, 0]);
	expect(waiting(agent)).toEqual(['Work']);
	net.ms = () => 0;
	await online(agent);
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual(files);
}, 60_000);

test('over the request limit right before the next portion has its turn: that one isn’t asked for', async () => {
	// (A large picture has the line for itself, and what is behind it waits.)
	const files = { 'Work/000.md': '0\n', 'Work/001.png': randomBytes(200_000, 1), ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Work/${i + 10}.md`, `${i}\n`])) };
	const { laptop } = (last = await laptopWith(files));
	const net = new Net(true);
	const agent = await machineOf(laptop, net, { clock: net.clock });
	net.instead = async (_, nth) => {
		if (nth === 1) return;
		await Bun.sleep(300);
		return Response.json({ error: 'rate-limited' }, { status: 429 });
	};
	expect(await add(agent, 'Work')).toEqual(['Work/000.md']);
	expect([net.asked.length, net.together]).toEqual([2, []]);
	expect(waiting(agent)).toEqual(['Work']);
}, 60_000);

for (const [what, content] of [
	['notes', (i: number) => `${i}\n`],
	['pictures', (i: number) => randomBytes(10_000, i + 1)]
] as const)
	for (const [how, held, most] of [
		['cut off', () => Promise.reject(new TypeError('cut off')), 2],
		['answered with an error of its own by something on the way', () => new Response('', { status: 502 }), 2],
		['refused by a server that has too much to do', () => Response.json({ error: 'server-error' }, { status: 503 }), 2],
		['refused as one that isn’t known', () => Response.json({ error: 'bad-request' }, { status: 400 }), 1]
	] as const)
		test(`the question for many ${what} is always ${how}: it is asked ${most === 1 ? 'once' : 'twice'}, and by the next fetch anew`, async () => {
			// (A portion has 200 notes at most.)
			const n = what === 'notes' ? 450 : 100;
			const folder = (name: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Work/${name}/${String(i).padStart(3, '0')}.${what === 'notes' ? 'md' : 'png'}`, content(i)]));
			const { laptop } = (last = await laptopWith({ ...folder('one'), ...folder('two') }));
			const net = new Net(true);
			const agent = await machineOf(laptop, net, { clock: net.clock });
			net.many = held;
			expect((await add(agent, 'Work/one')).length).toBe(n);
			// (The second one is for more pictures, up to four bundles.)
			if (what === 'notes' || most === 1) expect(net.together.length).toBe(most);
			else expect(net.together.length).toBeLessThanOrEqual(1 + 4);
			// Each once, by itself.
			expect(net.asked.length).toBeGreaterThanOrEqual(n);
			expect(new Set(net.asked).size).toBe(net.asked.length);
			net.many = true;
			net.asked.length = 0;
			expect((await add(agent, 'Work/two')).length).toBe(n);
			expect(net.asked.length).toBeLessThanOrEqual(3);
			expect(Object.keys(filesOn(agent)).length).toBe(2 * n);
		}, 60_000);

test('sync stopped with a portion half taken holds nothing of it, and the next start fetches the rest', async () => {
	const files = some('Work', 200);
	const { laptop } = (last = await laptopWith(files));
	const [net, fs] = [new Net(true), new Disk()];
	const agent = await machineOf(laptop, net, { fs, clock: net.clock });
	fs.ms = 10;
	const kept = add(agent, 'Work');
	await until(() => here(agent) > 40, 20_000);
	expect(held(agent)).toBeGreaterThan(0);
	await offline(agent);
	await kept;
	expect(held(agent)).toBe(0);
	expect(here(agent)).toBeLessThan(200);
	expect(net.asked.length).toBeLessThan(8);
	await online(agent);
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual(files);
}, 60_000);

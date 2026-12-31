import { afterEach, expect, test } from 'bun:test';
import type { Outgoing } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * Where others write all the time and the server takes its time to answer, there is always one more read of the log to do. It mustn't come between any
 * two files of a pass that has nothing to send of them, nor keep a `flush` from ever being answered.
 */
let world: World;
afterEach(() => world.stop());

/** How long the server takes to tell what is new. */
const READ_MS = 100;
const FILES = 60;
const names = Array.from({ length: FILES }, (_, i) => `Work/${i}.csv`);

/** The reads of a device's log, slow, with something new told of during each of them for as long as `busy`. */
class Reads {
	busy = false;
	device: TestDevice | null = null;
	begun: number[] = [];
	ended: number[] = [];

	readonly fetch = (async (url: string, init?: RequestInit) => {
		if (!/\/changes\?/.test(url) || !this.device) return fetch(url, init);
		this.begun.push(performance.now());
		await Bun.sleep(READ_MS);
		const answer = await fetch(url, init);
		if (this.busy) (this.device.engine as unknown as { pull(): void }).pull();
		this.ended.push(performance.now());
		return answer;
	}) as typeof fetch;

	/** From now on, somebody writes all the time. */
	from(device: TestDevice): void {
		[this.device, this.begun, this.ended, this.busy] = [device, [], [], true];
	}

	get underWay(): number {
		return this.begun.length - this.ended.length;
	}
}

async function place(reads: Reads, outgoing?: (path: string) => Promise<Outgoing>): Promise<{ ada: TestDevice; agent: AgentDevice }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const path of names) ada.fs.put(path, 'one\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { fetch: reads.fetch, ...(outgoing && { agent: { outgoing } }) });
	await agent.engine.syncNow();
	return { ada, agent };
}

/** Something here writes a file, and the vault tells of it. */
const edit = (device: TestDevice, path: string, text: string): void => {
	device.fs.put(path, text);
	device.engine.fileChanged(path);
};

const within = async <T>(ms: number, what: Promise<T>): Promise<T | 'never'> => Promise.race([what, Bun.sleep(ms).then(() => 'never' as const)]);

test('a flush is answered, and with done, though something new is told of during each read of the log', async () => {
	const reads = new Reads();
	const { ada, agent } = await place(reads);
	reads.from(agent);
	// (The others were synced a moment ago, and are looked at again.)
	agent.fs.put(names[0]!, 'two\n');
	const answer = await within(15_000, agent.engine.flush());
	const underWay = reads.underWay;
	// Not one for each file it looked at.
	const begun = reads.begun.length;
	reads.busy = false;
	expect(answer).toMatchObject({ done: true, waiting: [], refused: [] });
	expect(begun).toBeGreaterThan(1);
	expect(begun).toBeLessThan(FILES / 3);
	// Not told in the middle of a read: what that finds could still concern a file from here.
	expect(underWay).toBe(0);
	await ada.engine.syncNow();
	expect(names.map((path) => ada.fs.text(path))).toEqual(names.map((_, i) => (i ? 'one\n' : 'two\n')));
}, 30_000);

test('what others wrote comes down all the same, by itself, and between the files of a long pass', async () => {
	const reads = new Reads();
	const { ada, agent } = await place(reads);
	reads.from(agent);
	ada.fs.put('Work/theirs.csv', 'theirs\n');
	await ada.engine.syncNow();
	for (let i = 0; i < 100 && !agent.fs.text('Work/theirs.csv'); i++) await Bun.sleep(50);
	expect(agent.fs.text('Work/theirs.csv')).toBe('theirs\n');

	// Each file takes a while: what is written meanwhile doesn't wait until the last one is through.
	const engine = agent.engine as unknown as { syncPath(path: string, ...rest: unknown[]): Promise<unknown> };
	const syncPath = engine.syncPath.bind(agent.engine);
	let looked = 0;
	let cameAfter = 0;
	engine.syncPath = async (path, ...rest) => {
		if (++looked === 5) {
			ada.fs.put('Work/theirs.csv', 'theirs, later\n');
			await ada.engine.syncNow();
		}
		await Bun.sleep(100);
		if (!cameAfter && agent.fs.text('Work/theirs.csv') === 'theirs, later\n') cameAfter = looked;
		return syncPath(path, ...rest);
	};
	for (const path of names) agent.fs.put(path, 'two\n');
	const answer = await within(25_000, agent.engine.flush());
	reads.busy = false;
	expect(answer).toMatchObject({ done: true });
	expect(cameAfter).toBeGreaterThan(5);
	expect(cameAfter).toBeLessThan(FILES);
}, 60_000);

for (const busy of [false, true])
	test(`twenty-five at once are all answered with done${busy ? ', though others write all the time' : ''}`, async () => {
		const reads = new Reads();
		const { ada, agent } = await place(reads);
		reads.from(agent);
		reads.busy = busy;
		agent.fs.put(names[0]!, 'two\n');
		const answers = await within(20_000, Promise.all(Array.from({ length: 25 }, () => agent.engine.flush({ waitMs: 0 }))));
		reads.busy = false;
		expect(answers === 'never' ? answers : answers.map(({ done }) => done)).toEqual(Array.from({ length: 25 }, () => true));
		await ada.engine.syncNow();
		expect(ada.fs.text(names[0]!)).toBe('two\n');
	}, 40_000);

for (const [ext, known] of [['csv', true], ['md', true], ['csv', false], ['md', false]] as const)
	test(`${known ? 'known' : 'new'} files (${ext}) that something here still writes to have no read before each look at them, and go up once it has ended`, async () => {
		const writing = new Set<string>();
		const reads = new Reads();
		const { ada, agent } = await place(reads, async (path) => (writing.has(path) ? 'wait' : 'send'));
		const mine = Array.from({ length: 12 }, (_, i) => `Work/log ${i}.${ext}`);
		if (known) for (const path of mine) agent.fs.put(path, 'one\n');
		expect(await agent.engine.flush()).toMatchObject({ done: true });

		const engine = agent.engine as unknown as { syncPath(path: string, ...rest: unknown[]): Promise<unknown> };
		const syncPath = engine.syncPath.bind(agent.engine);
		// How many reads there had been when each of them was looked at that may go up.
		const readBefore: number[] = [];
		engine.syncPath = async (path, ...rest) => {
			if (mine.includes(path) && !writing.has(path)) readBefore.push(reads.ended.length);
			return syncPath(path, ...rest);
		};
		for (const path of mine) {
			writing.add(path);
			agent.fs.put(path, 'two\n');
		}
		reads.from(agent);
		const cut = await within(20_000, agent.engine.flush({ waitMs: 2_000 }));
		const begun = reads.begun.length;
		const flush = agent.engine.flush({ waitMs: 20_000 });
		await Bun.sleep(1_000);
		writing.clear();
		const answer = await within(20_000, flush);
		reads.busy = false;
		expect(cut).toMatchObject({ done: false });
		expect((cut as { waiting: { path: string }[] }).waiting.map(({ path }) => path).sort()).toEqual([...mine].sort());
		// (Some four or five looks at the twelve of them.)
		expect(begun).toBeLessThan(30);
		expect(answer).toMatchObject({ done: true, waiting: [] });
		// (Something new is told of during each read, so each of them has one of its own. New ones go up together.)
		expect(readBefore.length).toBeGreaterThanOrEqual(known ? mine.length : 0);
		expect(new Set(readBefore).size).toBe(readBefore.length);
		await ada.engine.syncNow();
		expect(mine.map((path) => ada.fs.text(path))).toEqual(mine.map(() => 'two\n'));
	}, 60_000);

for (const readsLater of [0, 5, 15])
	test(`a flush ${readsLater} reads after a syncNow is answered soon, and with done`, async () => {
		const reads = new Reads();
		const { ada, agent } = await place(reads);
		reads.from(agent);
		const pass = agent.engine.syncNow();
		await Bun.sleep(readsLater * READ_MS);
		const before = reads.begun.length;
		agent.fs.put(names[0]!, 'two\n');
		const answer = await within(15_000, agent.engine.flush({ waitMs: 0 }));
		const took = reads.begun.length - before;
		reads.busy = false;
		expect(answer).toMatchObject({ done: true, waiting: [], refused: [] });
		expect(took).toBeLessThan(12);
		await pass;
		await ada.engine.syncNow();
		expect(ada.fs.text(names[0]!)).toBe('two\n');
	}, 40_000);

test('a syncNow ends too, once a read is through that began after its pass', async () => {
	const reads = new Reads();
	const { agent } = await place(reads);
	reads.from(agent);
	const engine = agent.engine as unknown as { fullPass(): Promise<void> };
	const fullPass = engine.fullPass.bind(agent.engine);
	let passed = 0;
	engine.fullPass = () => fullPass().finally(() => (passed = reads.begun.length));
	expect(await within(15_000, agent.engine.syncNow().then(() => 'ended' as const))).toBe('ended');
	const ended = reads.ended.length;
	reads.busy = false;
	expect(ended).toBeGreaterThan(passed);
	expect(ended).toBeLessThan(12);
}, 40_000);

test('whoever waits for everything waits for the next reads too, where it comes to an end', async () => {
	const reads = new Reads();
	const { agent } = await place(reads);
	reads.from(agent);
	(agent.engine as unknown as { pull(): void }).pull();
	const idle = agent.engine.idle();
	// (Something is told of during the first three.)
	while (reads.begun.length < 4) await Bun.sleep(5);
	reads.busy = false;
	await idle;
	expect([reads.begun.length, reads.ended.length]).toEqual([4, 4]);
}, 30_000);

test('a flush isn’t done while something is still to be done here', async () => {
	const { agent } = await place(new Reads());
	const engine = agent.engine as unknown as { enqueue(task: () => Promise<void>): void };
	let goesOn = true;
	const more = async () => {
		await Bun.sleep(5);
		if (goesOn) engine.enqueue(more);
	};
	engine.enqueue(more);
	const report = await agent.engine.flush();
	goesOn = false;
	expect(report).toMatchObject({ done: false, stopped: null, waiting: [], refused: [] });
}, 30_000);

for (const waitMs of [0, 3_000])
	test(`a flush that waits ${waitMs / 1000} s is answered though files here are written to all the time, and names them`, async () => {
		const reads = new Reads();
		const { agent } = await place(reads, async (path) => (/log/.test(path) && Math.random() < 0.5 ? 'wait' : 'send'));
		reads.from(agent);
		const mine = Array.from({ length: 5 }, (_, i) => `Work/log ${i}.csv`);
		let writes = true;
		const writer = (async () => {
			for (let n = 0; writes; n++) {
				for (const path of mine) edit(agent, path, `${n}\n`);
				await Bun.sleep(150);
			}
		})();
		await Bun.sleep(1_000);
		const began = performance.now();
		const answer = await within(25_000, agent.engine.flush({ waitMs }));
		const took = performance.now() - began;
		reads.busy = writes = false;
		await writer;
		expect(answer).toMatchObject({ done: false, stopped: null });
		// (What it waits for at least, and a pass before that.)
		expect(took).toBeLessThan(16_000);
		expect(await within(20_000, agent.engine.flush())).toMatchObject({ done: true });
	}, 60_000);

test('a file told of while its burst waits its turn is looked at once, and in its place where something was renamed since', async () => {
	const reads = new Reads();
	const { ada, agent } = await place(reads);
	const engine = agent.engine as unknown as { enqueue(task: () => Promise<void>, reads?: boolean): void; flushBurst(): void; look(path: string, ...rest: unknown[]): Promise<unknown>; queued: number };
	const look = engine.look.bind(agent.engine);
	const looked: string[] = [];
	engine.look = async (path, ...rest) => {
		looked.push(path);
		return look(path, ...rest);
	};
	const [first, a, b] = names as [string, string, string];
	let goOn = () => {};
	engine.enqueue(() => new Promise<void>((resolve) => void (goOn = resolve)));
	edit(agent, first, 'two\n');
	const before = engine.queued;
	for (const text of ['two\n', 'three\n', 'four\n']) {
		edit(agent, a, text);
		engine.flushBurst();
	}
	expect(engine.queued).toBe(before + 1);
	// Its name is another file's from here on: that one mustn't be taken for an edit of it.
	await agent.fs.rename(a, 'Work/renamed.csv');
	agent.engine.fileRenamed(a, 'Work/renamed.csv');
	edit(agent, a, 'another file\n');
	edit(agent, b, 'five\n');
	engine.flushBurst();
	goOn();
	await agent.engine.idle();
	expect(looked.filter((path) => path === b)).toHaveLength(1);
	await ada.engine.syncNow();
	expect([a, b, 'Work/renamed.csv'].map((path) => ada.fs.text(path))).toEqual(['another file\n', 'five\n', 'four\n']);
}, 30_000);

test('a flush whose time is up is answered before what is queued, but not with done before a read that is', async () => {
	const { agent } = await place(new Reads());
	const engine = agent.engine as unknown as { enqueue(task: () => Promise<void>, reads?: boolean): void; enqueueRead(read: () => Promise<void>): void; reportInTurn(before: number, until: number): Promise<{ done: boolean }>; queueLookAtHeld(): void; queued: number };
	for (const [what, done] of [['a read', true], ['something else', false]] as const) {
		const order: unknown[] = [];
		const task = async () => {
			await Bun.sleep(100);
			order.push(what);
		};
		if (what === 'a read') engine.enqueueRead(task);
		else {
			engine.enqueue(async () => {});
			engine.enqueue(task);
		}
		await engine.reportInTurn(0, 0).then((report) => order.push(report.done));
		await agent.engine.idle();
		expect(order).toEqual(done ? [what, true] : [false, what]);
	}
	// And files told to wait have one look queued, however often they are asked about.
	const before = engine.queued;
	for (let i = 0; i < 3; i++) engine.queueLookAtHeld();
	expect(engine.queued).toBe(before + 1);
	await agent.engine.idle();
}, 30_000);

test('a file that was being written to and is as it was again isn’t waited for any more', async () => {
	let writing = false;
	const reads = new Reads();
	const { agent } = await place(reads, async (path) => (writing && path === names[0] ? 'wait' : 'send'));
	const { fs } = agent;
	const { mtime } = fs.files.get(names[0]!)!;
	writing = true;
	fs.put(names[0]!, 'two\n');
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path: names[0] }] });
	reads.from(agent);
	fs.put(names[0]!, 'one\n');
	fs.files.get(names[0]!)!.mtime = mtime;
	const answer = await within(20_000, agent.engine.flush({ waitMs: 0 }));
	reads.busy = false;
	expect(answer).toMatchObject({ done: true, waiting: [] });
}, 40_000);

test('files that are written to without a pause go to the others again and again meanwhile', async () => {
	const { ada, agent } = await place(new Reads());
	const mine = names.slice(0, 2);
	const texts = new Set<string>();
	const end = performance.now() + 4_000;
	let n = 0;
	for (; performance.now() < end; n++) {
		for (const path of mine) {
			agent.fs.put(path, `${n}\n`);
			agent.engine.fileChanged(path);
		}
		await Bun.sleep(20);
		texts.add(ada.fs.text(mine[1]!)!);
	}
	await agent.engine.idle();
	await ada.engine.syncNow();
	expect(texts.size).toBeGreaterThan(5);
	expect(mine.map((path) => ada.fs.text(path))).toEqual(mine.map(() => `${n - 1}\n`));
}, 30_000);

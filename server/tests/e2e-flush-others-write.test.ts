import { afterEach, expect, test } from 'bun:test';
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

async function place(reads: Reads): Promise<{ ada: TestDevice; agent: AgentDevice }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const path of names) ada.fs.put(path, 'one\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { fetch: reads.fetch });
	await agent.engine.syncNow();
	return { ada, agent };
}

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

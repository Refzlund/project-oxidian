import { afterEach, expect, test } from 'bun:test';
import type { Outgoing } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * What others write while a pass goes over its files is read before the next thing that this machine has to send, and not before a file that it has nothing
 * to send of: where others write all the time, every one of those took as long as a read.
 */
let world: World;
afterEach(() => world.stop());

/** What a test reaches into the engine for: to say when something happens, and in which order. */
interface Inside {
	pullWanted: boolean;
	queue: Promise<void>;
	notes: { unsent(fileId: string): boolean };
	tree: { get(path: string): { fileId: string } | undefined };
	ctx: { transfers: { upload(path: string, ...rest: unknown[]): Promise<unknown> }; leaving: { mayGo(path: string, ...rest: unknown[]): Promise<boolean> } };
	pull(): void;
	queuePass(): void;
	keepTold(): Promise<void>;
	lookAtHeld(): Promise<void>;
	enqueue(task: () => Promise<void>): void;
	syncPath(path: string, ...rest: unknown[]): Promise<void>;
	sendNewFiles(...args: unknown[]): Promise<unknown>;
}
const inside = (device: TestDevice): Inside => device.engine as unknown as Inside;

/** The reads of a device's log: `during` says what happens while one is under way, and whether the server then fails. */
class Log {
	during: (() => Promise<'fails' | void> | 'fails' | void) | null = null;
	begun = 0;

	readonly fetch = (async (url: string, init?: RequestInit) => {
		if (!/\/changes\?/.test(url)) return fetch(url, init);
		this.begun++;
		if ((await this.during?.()) === 'fails') return Response.json({ error: 'server-error' }, { status: 500 });
		return fetch(url, init);
	}) as typeof fetch;
}

async function place(files: number, ext = 'csv', ports: { outgoing?(path: string): Promise<Outgoing> } = {}): Promise<{ ada: TestDevice; agent: AgentDevice; names: string[]; log: Log }> {
	world = new World();
	const log = new Log();
	const ada = await world.setup('Ada');
	await online(ada);
	const names = Array.from({ length: files }, (_, i) => `Work/${String(i).padStart(2, '0')}.${ext}`);
	for (const path of [...names, 'Work/keep.csv']) ada.fs.put(path, 'first\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { fetch: log.fetch, transfers: 1, agent: ports });
	await world.settle(1);
	return { ada, agent, names, log };
}

/** Something more is told of during each read. */
const alwaysNews = (device: TestDevice, log: Log): void => void (log.during = () => inside(device).pull());

/** `what` happens, and the device is told that there is something new, when its next pass has begun and before it looks at its first file. */
function onceItLooks(device: TestDevice, what: () => Promise<void>): void {
	const engine = inside(device);
	const syncPath = engine.syncPath.bind(engine);
	let done: Promise<void> | null = null;
	engine.syncPath = async (path, ...rest) => {
		await (done ??= what().then(() => until(() => engine.pullWanted, 5_000)));
		return syncPath(path, ...rest);
	};
}

/** Something new is told of once the next pass has listed the disk, and `then` happens. */
function onceListed(device: TestDevice, then: () => void = () => {}): void {
	const { fs } = device;
	const list = fs.list.bind(fs);
	fs.list = async () => {
		fs.list = list;
		const entries = await list();
		inside(device).pull();
		then();
		return entries;
	};
}

/** Which files a device looked at with something told of and not read yet. */
function lookedUnread(device: TestDevice): Map<string, boolean> {
	const engine = inside(device);
	const syncPath = engine.syncPath.bind(engine);
	const unread = new Map<string, boolean>();
	engine.syncPath = async (path, ...rest) => {
		unread.set(path, engine.pullWanted);
		return syncPath(path, ...rest);
	};
	return unread;
}

test('what somebody writes into a note while an agent’s delete of it and others is under way isn’t deleted with it', async () => {
	const { ada, agent, names, log } = await place(12, 'md');
	log.during = () => Bun.sleep(400);
	const last = names.at(-1)!;
	onceItLooks(agent, async () => {
		ada.fs.put(last, 'first\n\nJust written.\n');
		await ada.engine.syncNow();
	});
	for (const path of names) await agent.fs.remove(path, false);
	await agent.engine.flush({ allowDeletes: true });
	await agent.engine.syncNow();
	await ada.engine.syncNow();
	expect(names.filter((path) => ada.fs.text(path) !== undefined)).toEqual([last]);
	expect(ada.fs.text(last)).toBe('first\n\nJust written.\n');
}, 60_000);

test('a file that somebody renames while an agent’s delete of it and others is under way is still there, and flush says so', async () => {
	const { ada, agent, names, log } = await place(12);
	log.during = () => Bun.sleep(400);
	const last = names.at(-1)!;
	onceItLooks(agent, async () => {
		await ada.fs.rename(last, 'Work/renamed.csv');
		ada.engine.fileRenamed(last, 'Work/renamed.csv');
		await ada.engine.syncNow();
	});
	for (const path of names) await agent.fs.remove(path, false);
	const report = await agent.engine.flush({ allowDeletes: true });
	expect(report).toMatchObject({ done: false, refused: [{ path: last }] });
	await ada.engine.syncNow();
	expect(ada.fs.text('Work/renamed.csv')).toBe('first\n');
}, 60_000);

for (const ext of ['csv', 'md'])
	test(`a file (${ext}) that somebody deletes after it was moved here behind a pass doesn’t come back for everybody`, async () => {
		const { ada, agent, names, log } = await place(6, ext);
		const moved = `Work/moved.${ext}`;
		log.during = () => Bun.sleep(800);
		onceItLooks(agent, async () => {
			await agent.fs.rename(names[1]!, moved);
			agent.engine.fileRenamed(names[1]!, moved);
			await ada.fs.remove(names[1]!, false);
			ada.engine.fileDeleted(names[1]!);
			await ada.engine.flush({ allowDeletes: true, waitMs: 0 });
		});
		for (const path of names) if (path !== names[1]) agent.fs.put(path, 'mine\n');
		await agent.engine.flush({ waitMs: 0 });
		await Bun.sleep(5_000);
		log.during = null;
		for (let i = 0; i < 2; i++) for (const device of [agent, ada]) await device.engine.syncNow();
		expect(ada.fs.text(moved)).toBeUndefined();
		expect(ada.fs.text(names[1]!)).toBeUndefined();
	}, 60_000);

test('a file that was changed here and renamed by somebody meanwhile goes up under its new name', async () => {
	const { ada, agent, names, log } = await place(3);
	log.during = () => Bun.sleep(300);
	const last = names.at(-1)!;
	onceItLooks(agent, async () => {
		await ada.fs.rename(last, 'Work/renamed.csv');
		ada.engine.fileRenamed(last, 'Work/renamed.csv');
		await ada.engine.syncNow();
	});
	for (const path of names) agent.fs.put(path, 'mine\n');
	expect(await agent.engine.flush()).toMatchObject({ done: true, refused: [] });
	await ada.engine.syncNow();
	expect([ada.fs.text(last), ada.fs.text('Work/renamed.csv')]).toEqual([undefined, 'mine\n']);
}, 60_000);

for (const ext of ['csv', 'md'])
	test(`files (${ext}) that are as last synced have no read before each of them`, async () => {
		const { agent, log } = await place(40, ext);
		alwaysNews(agent, log);
		// (Synced a moment ago: a pass looks at them again.)
		const before = log.begun;
		inside(agent).queuePass();
		await inside(agent).queue;
		log.during = null;
		expect(log.begun - before).toBeLessThan(6);
	}, 30_000);

test('one that is changed once the pass has listed the files isn’t looked at before what is new is read', async () => {
	const { agent, names } = await place(6);
	const unread = lookedUnread(agent);
	onceListed(agent, () => agent.fs.put(names[3]!, 'second\n'));
	inside(agent).queuePass();
	await inside(agent).queue;
	expect(unread.get(names[3]!)).toBe(false);
	expect([...unread.values()]).not.toContain(true);
}, 30_000);

test('nor is one that is gone by then', async () => {
	const { agent, names } = await place(6);
	const unread = lookedUnread(agent);
	onceListed(agent, () => void agent.fs.files.delete(names[3]!));
	inside(agent).queuePass();
	await inside(agent).queue;
	expect(unread.get(names[3]!)).toBe(false);
}, 30_000);

test('nor a note of which something still has to go up', async () => {
	const { agent, names } = await place(4, 'md');
	const { notes } = inside(agent);
	const unsent = notes.unsent.bind(notes);
	const { fileId } = inside(agent).tree.get(names[2]!)!;
	notes.unsent = (id) => id === fileId || unsent(id);
	const unread = lookedUnread(agent);
	onceListed(agent);
	inside(agent).queuePass();
	await inside(agent).queue;
	expect([...unread]).toContainEqual([names[2]!, false]);
}, 30_000);

for (const ext of ['csv', 'md'])
	test(`one (${ext}) that was changed in the same moment as it was synced, and is as large as before, goes up all the same`, async () => {
		const { ada, agent, names, log } = await place(4, ext);
		alwaysNews(agent, log);
		const file = agent.fs.files.get(names[2]!)!;
		agent.fs.files.set(names[2]!, { ...file, bytes: new TextEncoder().encode('FIRST\n') });
		inside(agent).pull();
		expect(await agent.engine.flush()).toMatchObject({ done: true });
		log.during = null;
		await ada.engine.syncNow();
		expect(ada.fs.text(names[2]!)).toBe('FIRST\n');
	}, 30_000);

/** A pass over files that are as last synced, something told of during it, and then something queued: what is read, and what comes next. */
async function behindAPass(agent: AgentDevice, log: Log, fails: (read: number) => boolean): Promise<string[]> {
	const order: string[] = [];
	const engine = inside(agent);
	onceListed(agent, () => {
		engine.enqueue(async () => void order.push('what was queued'));
		log.during = () => {
			const failed = fails(order.length);
			order.push(failed ? 'a read that fails' : 'a read');
			return failed ? 'fails' : undefined;
		};
	});
	// (The one that is told of now is queued behind it.)
	const pull = engine.pull.bind(engine);
	engine.pull = () => {
		engine.pull = pull;
		engine.pullWanted = true;
		setTimeout(pull);
	};
	engine.queuePass();
	await until(() => order.includes('what was queued'), 10_000);
	log.during = null;
	return order;
}

test('what was told of during a pass is read before what is queued behind it', async () => {
	const { agent, log } = await place(6);
	expect(await behindAPass(agent, log, () => false)).toEqual(['a read', 'what was queued']);
}, 30_000);

test('also when the pass is cut short', async () => {
	const { agent, log } = await place(6);
	const engine = inside(agent);
	const keepTold = engine.keepTold.bind(engine);
	engine.keepTold = async () => {
		engine.keepTold = keepTold;
		throw new Error('The disk is full.');
	};
	expect(await behindAPass(agent, log, () => false)).toEqual(['a read', 'what was queued']);
}, 30_000);

test('and once more, when that read fails', async () => {
	const { agent, log } = await place(6);
	expect(await behindAPass(agent, log, (read) => read === 0)).toEqual(['a read that fails', 'a read', 'what was queued']);
}, 30_000);

for (const queued of ['something', 'something that fails'])
	test(`what was told of while files were only seen to be written to still is read before ${queued} that is queued behind that`, async () => {
		const writing = async (path: string): Promise<Outgoing> => (path === 'Work/log.csv' && agent.fs.text(path) !== 'first\n' ? 'wait' : 'send');
		const { ada, agent, log } = await place(1, 'csv', { outgoing: (path) => writing(path) });
		agent.fs.put('Work/log.csv', 'first\n');
		expect(await agent.engine.flush()).toMatchObject({ done: true });
		agent.fs.put('Work/log.csv', 'second\n');
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path: 'Work/log.csv' }] });

		const engine = inside(agent);
		const order: string[] = [];
		// (It stands unread as they are looked at, and the read of it is queued behind the rest.)
		engine.enqueue(async () => {
			engine.pullWanted = true;
			log.during = () => void order.push('a read');
			engine.enqueue(async () => {
				order.push('first');
				if (queued.endsWith('fails')) throw new Error('The disk is full.');
			});
			engine.enqueue(async () => void order.push('second'));
			engine.enqueue(async () => engine.pull());
		});
		engine.enqueue(() => engine.lookAtHeld());
		await until(() => order.includes('second'), 10_000);
		expect(order.slice(0, 3)).toEqual(['a read', 'first', 'second']);
		log.during = null;
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path: 'Work/log.csv' }] });
		await ada.engine.syncNow();
		expect(ada.fs.text('Work/log.csv')).toBe('first\n');
	}, 30_000);

for (const ext of ['csv', 'md'])
	test(`a file (${ext}) that was written to until a moment ago isn’t looked at before what is new is read`, async () => {
		const path = `Work/log.${ext}`;
		let asked = -1;
		const { ada, agent, log } = await place(1, 'csv', { outgoing: async (of) => (of === path && asked >= 0 && !asked++ ? 'wait' : 'send') });
		agent.fs.put(path, 'first\n');
		expect(await agent.engine.flush()).toMatchObject({ done: true });
		asked = 0;
		agent.fs.put(path, 'second\n');
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path }] });

		// (It waits when it is asked about as it is its turn, and no more right after.)
		asked = 0;
		const engine = inside(agent);
		const unread = lookedUnread(agent);
		engine.enqueue(async () => void (engine.pullWanted = true));
		engine.enqueue(() => engine.lookAtHeld());
		await engine.queue;
		expect(unread.get(path)).toBeUndefined();
		const reads = log.begun;
		expect(await agent.engine.flush()).toMatchObject({ done: true, waiting: [] });
		expect(log.begun).toBeGreaterThan(reads);
		expect(unread.get(path)).toBe(false);
		await ada.engine.syncNow();
		expect(ada.fs.text(path)).toBe('second\n');
	}, 30_000);

test('new files that go up together have no read after each of them, but one before they are there for others', async () => {
	const { ada, agent, log } = await place(1);
	alwaysNews(agent, log);
	const engine = inside(agent);
	const sendNewFiles = engine.sendNewFiles.bind(engine);
	const reads: number[] = [];
	engine.sendNewFiles = async (...args) => {
		const before = log.begun;
		const sent = await sendNewFiles(...args);
		reads.push(log.begun - before);
		return sent;
	};
	const files = Array.from({ length: 40 }, (_, i) => `Work/new ${i}.csv`);
	for (const path of files) agent.fs.put(path, `${path}\n`);
	expect(await agent.engine.flush()).toMatchObject({ done: true });
	expect(Math.max(...reads)).toBeGreaterThan(1);
	expect(Math.max(...reads)).toBeLessThan(6);
	await ada.engine.syncNow();
	expect(files.map((path) => ada.fs.text(path))).toEqual(files.map((path) => `${path}\n`));
}, 30_000);

test('what is new is read before new files are there for others, and each of them is asked about after that', async () => {
	const { ada, agent, log } = await place(1);
	const engine = inside(agent);
	const upload = engine.ctx.transfers.upload.bind(engine.ctx.transfers);
	let theirs: Promise<void> | null = null;
	engine.ctx.transfers.upload = async (path, ...rest) => {
		await (theirs ??= (async () => {
			ada.fs.put('Work/new 1.csv', 'theirs\n');
			await ada.engine.syncNow();
			await until(() => engine.pullWanted, 5_000);
		})());
		return upload(path, ...rest);
	};
	let asked = new Set<string>();
	log.during = () => void (asked = new Set());
	const { leaving } = engine.ctx;
	const mayGo = leaving.mayGo.bind(leaving);
	leaving.mayGo = async (path, ...rest) => {
		asked.add(path);
		return mayGo(path, ...rest);
	};
	const { api } = agent.engine;
	const commit = api.commit.bind(api);
	const sent: { unread: boolean; files: string[]; asked: string[] }[] = [];
	api.commit = async (ops, ...rest) => {
		const files = ops.flatMap((op) => ('path' in op ? [op.path] : []));
		sent.push({ unread: engine.pullWanted, files, asked: files.filter((path) => asked.has(path)) });
		return commit(ops, ...rest);
	};
	for (let i = 0; i < 4; i++) agent.fs.put(`Work/new ${i}.csv`, `mine ${i}\n`);
	agent.fs.put('Work/new.md', 'mine\n');
	await agent.engine.flush();
	const files = ['Work/new 0.csv', 'Work/new 1.csv', 'Work/new 2.csv', 'Work/new 3.csv', 'Work/new.md'];
	expect({ ...sent[0]!, files: [...sent[0]!.files].sort(), asked: [...sent[0]!.asked].sort() }).toEqual({ unread: false, files, asked: files });
	log.during = null;
	for (const device of [ada, agent]) await device.engine.syncNow();
	// (The one at whose path somebody made another meanwhile is kept beside it.)
	expect(ada.fs.text('Work/new 1.csv')).toBe('theirs\n');
	const all = [...ada.fs.files.keys()].map((path) => ada.fs.text(path));
	for (let i = 0; i < 4; i++) expect(all).toContain(`mine ${i}\n`);
}, 30_000);

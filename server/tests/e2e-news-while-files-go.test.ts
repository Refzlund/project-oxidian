import { afterEach, expect, test } from 'bun:test';
import { SyncError } from '@oxidian/protocol';
import { realClock, type Clock, type Outgoing } from '@oxidian/sync-client';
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
	tree: { get(path: string): { fileId: string; mtime: number } | undefined };
	ctx: { transfers: { upload(path: string, ...rest: unknown[]): Promise<unknown> }; leaving: { mayGo(path: string, ...rest: unknown[]): Promise<boolean> } };
	pull(): void;
	queuePass(): void;
	sendsNothing(path: string, skipUnchanged: boolean): Promise<boolean>;
	wholePass(): Promise<void>;
	keepTold(): Promise<void>;
	lookAtHeld(): Promise<void>;
	enqueue(task: () => Promise<void>): void;
	syncPath(path: string, ...rest: unknown[]): Promise<void>;
	sendNewFiles(...args: unknown[]): Promise<unknown>;
}
const inside = (device: TestDevice): Inside => device.engine as unknown as Inside;

/** The reads of a device's log: `during` says what happens while one is under way, and whether the server then fails. */
class Log {
	during: (() => Promise<'fails' | 'is refused' | void> | 'fails' | 'is refused' | void) | null = null;
	begun = 0;

	readonly fetch = (async (url: string, init?: RequestInit) => {
		if (!/\/changes\?/.test(url)) return fetch(url, init);
		this.begun++;
		const how = await this.during?.();
		if (how === 'fails') return Response.json({ error: 'server-error' }, { status: 500 });
		if (how === 'is refused') return Response.json({ error: 'bad-request' }, { status: 400 });
		return fetch(url, init);
	}) as typeof fetch;
}

async function place(files: number, ext = 'csv', ports: { outgoing?(path: string): Promise<Outgoing> } = {}, clock: Clock = realClock): Promise<{ ada: TestDevice; agent: AgentDevice; names: string[]; log: Log }> {
	world = new World();
	const log = new Log();
	const ada = await world.setup('Ada');
	await online(ada);
	const names = Array.from({ length: files }, (_, i) => `Work/${String(i).padStart(2, '0')}.${ext}`);
	for (const path of [...names, 'Work/keep.csv']) ada.fs.put(path, 'first\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { fetch: log.fetch, clock, transfers: 1, agent: ports });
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
	// (Looked at now and then only: another read may have begun after it by then.)
	return order.slice(0, order.indexOf('what was queued') + 1);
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

test('and before what is queued after a second one that fails', async () => {
	const { agent, log } = await place(6);
	const engine = inside(agent);
	const order: string[] = [];
	// (The read of it is the first thing behind the pass.)
	onceListed(agent, () => {
		engine.enqueue(async () => void order.push('what was queued'));
		log.during = () => {
			const failed = order.length < 2;
			order.push(failed ? 'a read that fails' : 'a read');
			return failed ? 'fails' : undefined;
		};
	});
	engine.queuePass();
	await until(() => order.includes('what was queued'), 10_000);
	log.during = null;
	expect(order).toEqual(['a read that fails', 'a read that fails', 'a read', 'what was queued']);
}, 30_000);

test('and what was told of during its last look', async () => {
	const { agent, log } = await place(6);
	const engine = inside(agent);
	const order: string[] = [];
	const keepTold = engine.keepTold.bind(engine);
	engine.keepTold = async () => {
		engine.keepTold = keepTold;
		await keepTold();
		engine.pullWanted = true;
		log.during = () => {
			order.push(order.length ? 'a read' : 'a read that fails');
			return order.length > 1 ? undefined : 'fails';
		};
		engine.enqueue(async () => void order.push('what was queued'));
	};
	engine.queuePass();
	await until(() => order.includes('what was queued'), 10_000);
	log.during = null;
	expect(order).toEqual(['a read that fails', 'a read', 'what was queued']);
}, 30_000);

for (const [when, fails] of [['first', 'once'], ['last', 'once'], ['first', 'every time'], ['last', 'every time']] as const)
	test(`a flush is ${fails === 'once' ? '' : 'not '}done where something is told of during the ${when} look of its pass and the read of that fails ${fails}`, async () => {
		const { ada, agent, names, log } = await place(6);
		agent.fs.put(names[0]!, 'second\n');
		const engine = inside(agent);
		let failed = 0;
		const news = async (): Promise<void> => {
			log.during = () => (fails === 'every time' || !failed++ ? 'fails' : undefined);
			engine.pull();
		};
		// (The one that has to go up is looked at first, and the others are as last synced.)
		if (when === 'first') onceItLooks(agent, news);
		else {
			const keepTold = engine.keepTold.bind(engine);
			engine.keepTold = async () => {
				engine.keepTold = keepTold;
				await keepTold();
				await news();
			};
		}
		const { done, waiting, refused } = await agent.engine.flush({ waitMs: 0 });
		log.during = null;
		expect(failed > 0 || fails === 'every time').toBe(true);
		expect({ done, waiting, refused }).toEqual({ done: fails === 'once', waiting: [], refused: [] });
		await ada.engine.syncNow();
		expect(ada.fs.text(names[0]!)).toBe('second\n');
	}, 30_000);

for (const ext of ['csv', 'md'])
	test(`a file that was only touched isn’t asked about, with something told of and not read yet either (${ext})`, async () => {
		const asked: string[] = [];
		const { agent, names } = await place(6, ext, { outgoing: async (path) => (asked.push(path), 'wait') });
		const engine = inside(agent);
		await Bun.sleep(5);
		for (const path of names.slice(1)) agent.fs.put(path, 'first\n');
		agent.fs.put(names[0]!, 'something else\n');
		onceListed(agent);
		const unread: boolean[] = [];
		const { sendsNothing } = engine;
		engine.sendsNothing = function (...args) {
			unread.push(engine.pullWanted);
			return sendsNothing.apply(engine, args);
		};
		engine.queuePass();
		await engine.queue;
		expect(unread).toContain(true);
		expect(new Set(asked)).toEqual(new Set([names[0]!]));
	}, 30_000);

/** Every third one is changed: a pass that goes over the others puts off what it was told of. */
const everyThird = (names: readonly string[]) => names.filter((_, i) => i % 3 === 0);

/** Something is told of as the next pass looks at its first file, and the reads end so, one after the other. How many passes there were from then on. */
function readsEnd(device: TestDevice, log: Log, how: (read: number) => 'fails' | 'is refused' | void): () => number {
	const engine = inside(device);
	const wholePass = engine.wholePass.bind(engine);
	let [reads, passes] = [0, 0];
	engine.wholePass = () => {
		passes++;
		return wholePass();
	};
	onceItLooks(device, async () => {
		log.during = () => how(reads++);
		engine.pull();
	});
	return () => passes;
}

test('files that weren’t sent as one read failed go as soon as the next one works, and a flush waits for that', async () => {
	const { ada, agent, names, log } = await place(12);
	const mine = everyThird(names);
	for (const path of mine) agent.fs.put(path, 'second\n');
	const passes = readsEnd(agent, log, (read) => (read ? undefined : 'fails'));
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: true, waiting: [], refused: [] });
	log.during = null;
	expect(passes()).toBe(2);
	await ada.engine.syncNow();
	expect(mine.map((path) => ada.fs.text(path))).toEqual(mine.map(() => 'second\n'));
}, 30_000);

test('where reads fail and work in turns, that isn’t one pass after the other', async () => {
	let ahead = 0;
	const later = new Set<() => void>();
	const clock: Clock = {
		now: () => realClock.now() + ahead,
		after: (ms, fn) => {
			// (The time between two such passes: over when the test says so.)
			if (ms <= 5_100 || ms > 10_000) return realClock.after(ms, fn);
			later.add(fn);
			return () => void later.delete(fn);
		}
	};
	const { ada, agent, names, log } = await place(12, 'csv', {}, clock);
	const engine = inside(agent);
	const mine = everyThird(names);
	for (const path of mine) agent.fs.put(path, 'second\n');
	// (Something more is told of during each read.)
	const passes = readsEnd(agent, log, (read) => {
		setTimeout(() => engine.pull());
		return read % 2 ? undefined : 'fails';
	});
	engine.queuePass();
	await Bun.sleep(2_000);
	expect(passes()).toBe(2);
	log.during = null;
	ahead = 10_000;
	for (const fn of later) fn();
	await agent.engine.idle();
	expect(passes()).toBe(3);
	await ada.engine.syncNow();
	expect(mine.map((path) => ada.fs.text(path))).toEqual(mine.map(() => 'second\n'));
}, 30_000);

test('where the log can’t be read for a reason of its own, that is what a flush and the state say, not that the server is out of reach', async () => {
	const { agent, names, log } = await place(12);
	const mine = everyThird(names);
	for (const path of mine) agent.fs.put(path, 'second\n');
	readsEnd(agent, log, () => 'is refused');
	const report = await agent.engine.flush({ waitMs: 0 });
	const { message } = new SyncError('bad-request');
	const why = `What is new in the vault couldn't be read, so this waits. ${message}`;
	expect(report).toMatchObject({ done: false, stopped: 'local', error: { code: 'bad-request' } });
	expect(report.waiting.length).toBeGreaterThan(0);
	expect(report.waiting).toEqual(report.waiting.map(({ path }) => ({ path, why })));
	await until(() => agent.engine.progress.state !== 'syncing', 5_000);
	const { state, incomplete } = agent.engine.progress;
	expect({ state, pullFailed: incomplete.pullFailed, first: incomplete.sample[0] }).toEqual({ state: 'incomplete', pullFailed: message, first: { path: report.waiting[0]!.path, message: why } });
	log.during = null;
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: true, waiting: [] });
}, 30_000);

for (const [known, queued] of [[true, 'something'], [true, 'something that fails'], [false, 'something']] as const)
	test(`what was told of while ${known ? 'known' : 'new'} files were only seen to be written to still is read before ${queued} that is queued behind that`, async () => {
		const mine = ['Work/log 1.csv', 'Work/log 2.csv'];
		let writing = !known;
		const { ada, agent, log } = await place(1, 'csv', { outgoing: async (path) => (writing && mine.includes(path) ? 'wait' : 'send') });
		for (const path of mine) agent.fs.put(path, 'first\n');
		if (known) expect(await agent.engine.flush()).toMatchObject({ done: true });
		writing = true;
		for (const path of mine) agent.fs.put(path, 'second\n');
		const waiting = mine.map((path) => ({ path }));
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting });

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
		engine.enqueue(async () => {
			await engine.lookAtHeld();
			order.push('looked');
		});
		await until(() => order.includes('second'), 10_000);
		expect(order.slice(0, 4)).toEqual(['looked', 'a read', 'first', 'second']);
		log.during = null;
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting });
		await ada.engine.syncNow();
		expect(mine.map((path) => ada.fs.text(path))).toEqual(mine.map(() => (known ? 'first\n' : undefined)));
	}, 30_000);

for (const ext of ['csv', 'md'])
	test(`a file (${ext}) that was written to until a moment ago isn’t looked at before what is new is read`, async () => {
		const path = `Work/log.${ext}`;
		let writing: 'until it is asked about' | boolean = false;
		const outgoing = async (of: string): Promise<Outgoing> => {
			if (of !== path || !writing) return 'send';
			if (writing !== true) writing = false;
			return 'wait';
		};
		const { ada, agent, log } = await place(1, 'csv', { outgoing });
		agent.fs.put(path, 'first\n');
		expect(await agent.engine.flush()).toMatchObject({ done: true });
		writing = true;
		agent.fs.put(path, 'second\n');
		expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path }] });

		writing = 'until it is asked about';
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

for (const what of ['deleted', 'renamed', 'written into'] as const)
	test(`one new note that is ${what} while the others go up doesn’t have each of them go up on its own`, async () => {
		const { ada, agent } = await place(1);
		const { transfers } = inside(agent).ctx;
		const upload = transfers.upload.bind(transfers);
		let uploads = 0;
		transfers.upload = async (path, ...rest) => {
			if (++uploads === 5) {
				if (what === 'deleted') await agent.fs.remove('Work/new 3.md', false);
				if (what === 'renamed') await agent.fs.rename('Work/new 3.md', 'Work/other.md');
				if (what === 'written into') agent.fs.put('Work/new 3.md', 'written since, and longer\n');
			}
			return upload(path, ...rest);
		};
		const { api } = agent.engine;
		const commit = api.commit.bind(api);
		const commits: number[] = [];
		api.commit = async (ops, ...rest) => {
			commits.push(ops.length);
			return commit(ops, ...rest);
		};
		for (let i = 0; i < 10; i++) for (const ext of ['csv', 'md']) agent.fs.put(`Work/new ${i}.${ext}`, `${ext} ${i}\n`);
		await agent.engine.flush({ waitMs: 0 });
		expect(commits[0]).toBe(19);
		expect(uploads).toBe(10);
		expect(await agent.engine.flush()).toMatchObject({ done: true, waiting: [] });
		await ada.engine.syncNow();
		expect(ada.fs.text('Work/new 3.md')).toBe(what === 'written into' ? 'written since, and longer\n' : undefined);
		expect(ada.fs.text('Work/other.md')).toBe(what === 'renamed' ? 'md 3\n' : undefined);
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

/** A person's own device, which has the notes of Ada, and how many reads of its log are to fail from now on. */
async function another(): Promise<{ ada: TestDevice; bo: TestDevice; names: string[]; log: Log }> {
	const { ada, names } = await place(8, 'md');
	const log = new Log();
	const bo = await world.join(await ada.engine.api.invite('person'), 'Bo', 'bo', 'Bo', { fetch: log.fetch, transfers: 1 });
	await online(bo);
	await ada.engine.syncNow();
	await world.settle(2);
	await bo.engine.syncNow();
	return { ada, bo, names, log };
}

for (const what of ['written into elsewhere', 'as it was'] as const)
	for (const how of ['Obsidian is closed', 'Obsidian is closed during the read', 'the reads fail for a while'] as const)
		test(`a note that is ${what} and deleted here while a pass goes on: its delete waits where ${how} before that is known, and isn’t forgotten`, async () => {
			const { ada, bo, names, log } = await another();
			const gone = names[6]!;
			let left = 0;
			let stopped: Promise<void> | null = null;
			let told = false;
			log.during = async () => {
				if (told && how.endsWith('read')) stopped ??= bo.engine.stop();
				await Bun.sleep(60);
				return left-- > 0 ? 'fails' : undefined;
			};
			const stat = bo.fs.stat.bind(bo.fs);
			bo.fs.stat = async (path) => {
				if (told && how === 'Obsidian is closed' && path === names[4]) stopped ??= bo.engine.stop();
				return stat(path);
			};
			onceItLooks(bo, async () => {
				ada.fs.put(what === 'as it was' ? 'Work/keep.csv' : gone, 'first\n\nJust written.\n');
				await ada.engine.syncNow();
				await until(() => inside(bo).pullWanted, 5_000);
				await bo.fs.remove(gone, false);
				bo.engine.fileDeleted(gone);
				left = how === 'the reads fail for a while' ? 3 : 0;
				told = true;
			});
			inside(bo).queuePass();
			await until(() => told && (how === 'the reads fail for a while' || !!stopped), 10_000);
			await stopped;
			if (stopped) {
				await ada.engine.syncNow();
				expect(ada.fs.text(gone)).toBe(what === 'as it was' ? 'first\n' : 'first\n\nJust written.\n');
				await bo.engine.start();
			}
			// (Deletes wait a moment, to be counted together.)
			const text = what === 'as it was' ? undefined : 'first\n\nJust written.\n';
			for (let i = 0; i < 40; i++) {
				for (const device of [bo, ada]) await device.engine.syncNow();
				if (ada.fs.text(gone) === text && bo.fs.text(gone) === text) break;
				await Bun.sleep(200);
			}
			log.during = null;
			expect([ada.fs.text(gone), bo.fs.text(gone)]).toEqual([text, text]);
		}, 60_000);

test('a note whose last look failed is looked at again, though it’s as last synced by now', async () => {
	const { agent, names, log } = await place(6, 'md');
	const [path] = names as [string];
	const { fs } = agent;
	const readText = fs.readText.bind(fs);
	fs.readText = async (of) => {
		if (of === path) throw new Error('Another program holds it.');
		return readText(of);
	};
	fs.put(path, 'second\n');
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, waiting: [{ path }] });
	fs.readText = readText;
	fs.put(path, 'first\n');
	fs.files.get(path)!.mtime = inside(agent).tree.get(path)!.mtime;
	alwaysNews(agent, log);
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: true, waiting: [] });
	log.during = null;
}, 30_000);

test('files whose delete was held back are deleted no more once they’re here again, as they were', async () => {
	const { ada, agent, names, log } = await place(40);
	const { fs } = agent;
	const files = names.map((path) => [path, fs.files.get(path)!] as const);
	for (const path of names) await fs.remove(path, false);
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: false, stopped: 'delete-brake' });
	for (const [path, file] of files) fs.files.set(path, file);
	alwaysNews(agent, log);
	expect(await agent.engine.flush({ waitMs: 0 })).toMatchObject({ done: true, stopped: null });
	log.during = null;
	// (Gone once more, they're counted anew.)
	await fs.remove(names[0]!, false);
	expect(await agent.engine.flush()).toMatchObject({ done: true });
	await ada.engine.syncNow();
	expect(names.filter((path) => ada.fs.text(path) === undefined)).toEqual([names[0]!]);
}, 30_000);

test('what is new is read before new files go up at all, and a pass counts every file that it went over', async () => {
	const { agent, names, log } = await place(6);
	const engine = inside(agent);
	const { transfers } = engine.ctx;
	const upload = transfers.upload.bind(transfers);
	const unread: boolean[] = [];
	transfers.upload = async (path, ...rest) => {
		unread.push(engine.pullWanted);
		return upload(path, ...rest);
	};
	const counted: number[] = [];
	agent.engine.on('status', () => void counted.push(agent.engine.progress.incomplete.notTried));
	for (const path of ['Work/new 1.csv', 'Work/new 2.csv']) agent.fs.put(path, 'new\n');
	onceListed(agent);
	engine.queuePass();
	await agent.engine.idle();
	expect(unread).toEqual([false, false]);
	alwaysNews(agent, log);
	engine.queuePass();
	await engine.queue;
	log.during = null;
	expect(names).toHaveLength(6);
	expect(agent.engine.progress.incomplete.notTried).toBe(0);
	expect(Math.max(0, ...counted)).toBe(0);
}, 30_000);

for (const stops of [false, true])
	test(`a folder that was renamed here goes to the vault, which its files’ news waits for, once ${stops ? 'Obsidian is open again' : 'the server answers again'}`, async () => {
		const { ada, bo, names, log } = await another();
		const engine = inside(bo);
		let left = 0;
		let told = false;
		log.during = async () => {
			if (left-- <= 0) return;
			// (It's known by then that there is something that couldn't be read.)
			if (left === 1) {
				for (const path of [...bo.fs.files.keys()]) if (path.startsWith('Work/')) await bo.fs.rename(path, path.replace('Work', 'Other'));
				bo.engine.folderRenamed('Work', 'Other');
				told = true;
			}
			return 'fails';
		};
		onceItLooks(bo, async () => {
			ada.fs.put(names[6]!, 'first\n\nJust written.\n');
			await ada.engine.syncNow();
			await until(() => engine.pullWanted, 5_000);
			left = 3;
		});
		engine.queuePass();
		await until(() => told, 10_000);
		if (stops) {
			await bo.engine.stop();
			left = 0;
			await bo.engine.start();
		}
		const moved = names.map((path) => path.replace('Work', 'Other'));
		for (let i = 0; i < 30 && !moved.every((path) => ada.fs.text(path)); i++) {
			for (const device of [bo, ada]) await device.engine.syncNow();
			await Bun.sleep(100);
		}
		log.during = null;
		for (const device of [bo, ada]) expect([...moved, ...names].map((path) => device.fs.text(path))).toEqual([...moved.map((_, i) => (i === 6 ? 'first\n\nJust written.\n' : 'first\n')), ...names.map(() => undefined)]);
	}, 60_000);

import { afterEach, describe, expect, test } from 'bun:test';
import { MOBILE_DATA_DEFAULTS, type MobileDataLimits } from '@oxidian/protocol';
import { SyncEngine, within, type Ports, type SyncProgress } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What a device keeps again and the server fails over: nothing says that all is in sync until it's here, and what can't
 * come is waited for by nobody.
 */
let world: World;
afterEach(() => world.stop());

const FILES = { 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.txt': 'c', 'Work/In/d.txt': 'd', 'Else/e.md': 'e\n' };
/** The list of the server's files, and what is in them. */
const LIST = /\/snapshot$/;
const CONTENTS = /\/chunks\/|\/notes\//;

/** A network that answers some requests with the server's own failure, or not at all. */
class Net {
	fails: ((url: string) => boolean) | null = null;
	drops = false;
	/** Runs before a request goes out, once. */
	before: { url: RegExp; run: () => Promise<unknown> } | null = null;

	readonly fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const { before } = this;
		if (before?.url.test(url)) {
			this.before = null;
			await before.run();
		}
		if (this.fails?.(url)) {
			if (this.drops) throw new TypeError('fetch failed');
			return Response.json({ error: 'server-error', message: 'The server had a problem.' }, { status: 500 });
		}
		return fetch(input, init);
	}) as typeof fetch;
}

interface Kept {
	ada: TestDevice;
	/** Whose device or program keeps `Work` again. */
	here: TestDevice;
	net: Net;
	/** Every state it has told since it was last asked. */
	states: SyncProgress['state'][];
}

/** A person's phone, or the machine of an AI access, that has everything of `Else` and nothing of `Work`. */
async function deviceWithout(who: 'person' | 'agent', options: JoinOptions = {}): Promise<Kept> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const [path, text] of Object.entries(FILES)) ada.fs.put(path, text);
	await world.settle(2);
	const net = new Net();
	const more = { ...options, fetch: net.fetch };
	let here: TestDevice;
	if (who === 'agent') {
		const made = await makeAgent(ada, 'Claude', [
			{ path: 'Work', level: 'edit' },
			{ path: 'Else', level: 'edit' }
		]);
		here = await joinAgent(world, made, ['Else'], more);
	} else {
		here = await world.join(await ada.engine.api.invite('device'), 'Ada', "Ada's phone", undefined, { ...more, joinChoices: { folders: [{ path: 'Work', mode: 'skip' }] } });
		await online(here);
	}
	await here.engine.syncNow();
	expect([paths(here), await said(here)]).toEqual([['Else/e.md'], IN_SYNC]);
	const states: Kept['states'] = [];
	here.engine.on('status', ({ state }) => states.push(state));
	return { ada, here, net, states };
}

const paths = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => !/^\.o(xi|bsi)dian\//.test(path) && !path.includes('/.git/')).sort();
const ALL = Object.keys(FILES).sort();
/** What a device says of being in sync, once it's connected, and done with what it was at. */
const said = async (d: TestDevice): Promise<object> => {
	await until(() => !['syncing', 'offline'].includes(d.engine.progress.state));
	const { state, incomplete, lastSynced } = d.engine.progress;
	return { state, toCome: incomplete.toCome, failed: incomplete.failed, since: lastSynced };
};
/** The program ends, and is started again: a new engine, over the same store and disk. Returns every state it tells from then on. */
async function restart(d: TestDevice, meanwhile = () => {}): Promise<SyncProgress['state'][]> {
	await offline(d);
	meanwhile();
	d.engine = new SyncEngine((d.engine as unknown as { ports: Ports }).ports);
	const states: SyncProgress['state'][] = [];
	d.engine.on('status', ({ state }) => states.push(state));
	await online(d);
	return states;
}
const IN_SYNC = { state: 'idle', toCome: undefined, failed: 0, since: expect.any(Number) };

describe.each(['person', 'agent'] as const)('a folder is kept again on the device of: %s', (who) => {
	const keep = (here: TestDevice) => here.engine.setDeviceMode('Work', who === 'agent' ? 'keep' : null);

	test.each([
		['a file fails', (url: string) => url.includes('/chunks/'), 2],
		['all of them fail', (url: string) => CONTENTS.test(url), 4],
		["the server's list fails", (url: string) => LIST.test(url), null]
	] as const)('%s: that is said, and it ends in sync by itself', async (_, fails, toCome) => {
		const { here, net, states } = await deviceWithout(who);
		const since = here.engine.progress.lastSynced;
		net.fails = fails;
		await keep(here);
		expect(await said(here)).toEqual({ state: 'incomplete', toCome, failed: 0, since });
		await here.engine.syncNow();
		expect(await said(here)).toEqual({ state: 'incomplete', toCome, failed: 0, since });
		expect(states).not.toContain('idle');

		net.fails = null;
		await here.engine.syncNow();
		expect(await said(here)).toEqual(IN_SYNC);
		expect(states.at(-1)).toBe('idle');
		expect(paths(here)).toEqual(ALL);
	});

	test('the connection drops, and the program ends before it is back', async () => {
		const { here, net } = await deviceWithout(who);
		Object.assign(net, { fails: (url: string) => CONTENTS.test(url), drops: true });
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 4 });
		await offline(here);
		// (Nobody has asked the server yet which are still missing.)
		net.fails = (url) => CONTENTS.test(url) || LIST.test(url);
		await online(here);
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
		net.fails = (url) => url.includes('/chunks/');
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2 });
		net.fails = null;
		await here.engine.syncNow();
		expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
	});

	test('where nothing fails, it is at work and then in sync', async () => {
		const { here, states } = await deviceWithout(who);
		await keep(here);
		await here.engine.syncNow();
		expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
		expect(states).not.toContain('incomplete');
	});

	test('what was deleted, or closed to it, before it came is waited for no more', async () => {
		const { ada, here, net } = await deviceWithout(who);
		net.fails = (url) => url.includes('/chunks/');
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2 });
		// (Between the server's list and the request for what is in it.)
		const gone = (await ada.engine.api.snapshot()).files.find((file) => file.path === 'Work/c.txt')!;
		net.before = { url: /\/chunks\//, run: () => ada.engine.api.commit([{ op: 'delete', fileId: gone.fileId, base: gone.version }]) };
		await here.engine.syncNow();
		if (who === 'agent') await ada.engine.api.setPathSetting('folder', 'Work/In', 'hidden');
		else {
			ada.fs.files.delete('Work/In/d.txt');
			ada.engine.fileDeleted('Work/In/d.txt');
		}
		await ada.engine.syncNow();
		await here.engine.syncNow();
		await here.engine.syncNow();
		expect(await said(here)).toEqual(IN_SYNC);
		expect(paths(here)).toEqual(['Else/e.md', 'Work/a.md', 'Work/b.md']);
	});

	test('a folder taken off this device again before it came is waited for no more', async () => {
		const { here, net } = await deviceWithout(who);
		net.fails = (url) => url.includes('/chunks/');
		await keep(here);
		expect(await said(here)).toMatchObject({ toCome: 2 });
		await here.engine.setDeviceMode('Work/In', 'skip');
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1 });
		await here.engine.setDeviceMode('Work', 'skip');
		expect(await said(here)).toEqual(IN_SYNC);
		// Nor where nobody knows what there is in it.
		net.fails = (url) => LIST.test(url);
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
		await here.engine.setDeviceMode('Work', 'skip');
		expect(await said(here)).toEqual(IN_SYNC);
	});

	test("files in a Git repository here never come, and aren't waited for", async () => {
		const { here, net } = await deviceWithout(who);
		net.fails = (url) => url.includes('/chunks/');
		await keep(here);
		here.fs.put('Work/In/.git/HEAD', 'ref: refs/heads/main\n');
		here.fs.put('Work/In/own.txt', 'theirs\n');
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1 });
		net.fails = null;
		await here.engine.syncNow();
		expect(await said(here)).toEqual(IN_SYNC);
		expect(here.fs.files.has('Work/In/d.txt')).toBe(false);
		// After a restart as well, when the list is asked for anew.
		await offline(here);
		await online(here);
		await here.engine.syncNow();
		expect(await said(here)).toEqual(IN_SYNC);
	});

	test('what this disk refuses is told of as failed, and not twice', async () => {
		const { here } = await deviceWithout(who);
		const write = here.fs.write.bind(here.fs);
		here.fs.write = async (path, ...rest) => {
			if (path.startsWith('Work/In/')) throw new Error('EACCES: permission denied');
			return write(path, ...rest);
		};
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: undefined, failed: 1 });
		here.fs.write = write;
		await here.engine.syncNow();
		expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
	});

	test('one that this disk refused and that the server fails over since is told of as failed alone', async () => {
		const { here, net } = await deviceWithout(who);
		const write = here.fs.write.bind(here.fs);
		here.fs.write = async (path, ...rest) => {
			if (path === 'Work/c.txt') throw new Error('EACCES: permission denied');
			return write(path, ...rest);
		};
		net.fails = (url) => url.includes('/chunks/') && here.engine.progress.incomplete.failed > 0;
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1, failed: 1 });
		here.fs.write = write;
		net.fails = (url) => url.includes('/chunks/');
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1, failed: 1 });
		net.fails = null;
		await here.engine.syncNow();
		expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
	});

	test('a file that went from here is asked for again, and the server gives no list: that is said, also after a restart', async () => {
		const { here, net, states } = await deviceWithout(who);
		net.fails = (url) => LIST.test(url);
		here.fs.files.delete('Else/e.md');
		if (who === 'agent') await here.engine.setDeviceMode('Else', 'keep');
		else await here.engine.bringBack();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null, failed: 0 });
		expect([...states, ...(await restart(here))]).not.toContain('idle');
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null, failed: 0 });
		net.fails = null;
		await here.engine.syncNow();
		expect([await said(here), paths(here)]).toEqual([IN_SYNC, ['Else/e.md']]);
	});
});

test('what comes some other way first is waited for no more', async () => {
	const { ada, here, net } = await deviceWithout('person');
	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', null);
	expect(await said(here)).toMatchObject({ toCome: 2 });
	net.fails = null;
	// (Heard of over the socket at once, with no pass.)
	ada.fs.put('Work/c.txt', 'changed');
	ada.engine.fileChanged('Work/c.txt');
	await until(() => here.fs.files.has('Work/c.txt') && here.engine.progress.state === 'incomplete');
	expect(await said(here)).toMatchObject({ toCome: 1 });
});

test('a file that is listed and comes at once is told of by nobody', async () => {
	const { here, states } = await deviceWithout('person');
	const engine = here.engine as unknown as { tree: { get(path: string): object }; comesAgainHere(rec: object): Promise<void>; enqueue(run: () => Promise<void>): void };
	engine.enqueue(() => engine.comesAgainHere(engine.tree.get('Else/e.md')));
	await here.engine.idle();
	expect([await said(here), paths(here)]).toEqual([IN_SYNC, ['Else/e.md']]);
	expect(states).not.toContain('incomplete');
});

test("a file that is listed isn't taken to be here for another one that has its name", async () => {
	const { ada, here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', null);
	expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
	// (This device's read of the log fails: to it, the one that moved away is still there.)
	net.fails = (url) => /\/changes/.test(url) || LIST.test(url);
	const at = 'Work/In/d.txt';
	for (const [from, to] of [[at, 'Work/In/f.txt'], ['Work/c.txt', at]]) {
		await ada.fs.rename(from, to);
		ada.engine.fileRenamed(from, to);
	}
	await ada.engine.syncNow();
	interface Inside {
		tree: { get(path: string): { fileId: string } | undefined; leave(rec: object, was: object): void };
		listToComeAgain(fileIds: string[]): Promise<void>;
		enqueue(run: () => Promise<void>): void;
	}
	const engine = here.engine as unknown as Inside;
	engine.enqueue(async () => {
		const rec = engine.tree.get('Work/c.txt')!;
		here.fs.files.delete('Work/c.txt');
		engine.tree.leave({ ...rec, path: at }, { place: at, names: [at] });
		await engine.listToComeAgain([rec.fileId]);
	});
	await here.engine.idle();
	expect(engine.tree.get(at)).toBeDefined();
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), here.fs.text(at), here.fs.text('Work/In/f.txt'), here.fs.files.has('Work/c.txt')]).toEqual([IN_SYNC, 'c', 'd', false]);
});

test('a part taken off this device again, but for a folder in it, is waited for as long as nobody knows what is in that', async () => {
	const { here, net } = await deviceWithout('person');
	net.fails = (url) => LIST.test(url);
	await here.engine.setDeviceMode('Work', null);
	await here.engine.setDeviceMode('Work/In', 'demand');
	await here.engine.setDeviceMode('Work', 'skip');
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), paths(here)]).toEqual([IN_SYNC, ['Else/e.md', 'Work/In/d.txt']]);
});

test('an ignored file is not waited for', async () => {
	let ignoring = false;
	const { here, net } = await deviceWithout('agent', { agent: { ignored: (path) => ignoring && path.startsWith('Work/In/') } });
	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', 'keep');
	expect(await said(here)).toMatchObject({ toCome: 2 });
	ignoring = true;
	expect(await said(here)).toMatchObject({ toCome: 1 });
	net.fails = null;
	await here.engine.syncNow();
	expect(await said(here)).toEqual(IN_SYNC);
	expect(here.fs.files.has('Work/In/d.txt')).toBe(false);
});

test('an ignored folder of which nobody knows what is in it is not waited for', async () => {
	let ignoring = false;
	const { here, net } = await deviceWithout('agent', { agent: { ignored: (path) => ignoring && within(path, 'Work/In') } });
	net.fails = (url) => LIST.test(url);
	await here.engine.setDeviceMode('Work/In', 'keep');
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
	ignoring = true;
	expect(await said(here)).toEqual(IN_SYNC);
});

test("a file on demand that is Git's by now is not waited for", async () => {
	const { here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', 'demand');
	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', 'keep');
	expect(await said(here)).toMatchObject({ toCome: 2 });
	here.fs.put('Work/In/.git/HEAD', 'ref: refs/heads/main\n');
	here.fs.put('Work/In/d.txt', "Git's own");
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), here.fs.text('Work/In/d.txt')]).toEqual([IN_SYNC, "Git's own"]);
});

test('a file on demand that is wanted whole is waited for too, until it is only wanted on demand again', async () => {
	const { here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', 'demand');
	await here.engine.syncNow();
	expect(here.engine.placeholderOf('Work/c.txt')).toEqual({ size: 1 });
	expect(await said(here)).toEqual(IN_SYNC);

	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', 'keep');
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2 });
	// Opened, one comes at once.
	net.fails = null;
	expect(await here.engine.downloadNow('Work/In/d.txt')).toBe(true);
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1 });
	await here.engine.setDeviceMode('Work', 'demand');
	expect(await said(here)).toEqual(IN_SYNC);

	// This disk refuses it: nothing else tells of that.
	const write = here.fs.write.bind(here.fs);
	here.fs.write = async () => {
		throw new Error('EACCES: permission denied');
	};
	await here.engine.setDeviceMode('Work', 'keep');
	await here.engine.syncNow();
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1, failed: 0 });
	here.fs.write = write;
	await here.engine.setDeviceMode('Work', 'keep');
	expect([await said(here), here.fs.text('Work/c.txt')]).toEqual([IN_SYNC, 'c']);
});

test('what waits for Wi-Fi is told of by that alone', async () => {
	const none: MobileDataLimits = { maxFileBytes: 0, bytesPerHour: 'unlimited', waitAboveFiles: 'never' };
	const net = { mobile: false, roaming: false };
	const { here } = await deviceWithout('person', { network: () => ({ ...net }), mobileData: async () => ({ ...MOBILE_DATA_DEFAULTS, changedAt: 1, home: none, roaming: none }) });
	net.mobile = true;
	await here.engine.setDeviceMode('Work', null);
	await here.engine.syncNow();
	expect([...here.engine.waitingForWifi().keys()].sort()).toEqual(['Work/In/d.txt', 'Work/c.txt']);
	expect(await said(here)).toEqual(IN_SYNC);
});

test('a file on demand that failed another way is told of as failed alone', async () => {
	const { ada, here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', 'demand');
	const move = here.fs.rename.bind(here.fs);
	here.fs.rename = async () => {
		throw new Error('EACCES: permission denied');
	};
	await ada.fs.rename('Work/c.txt', 'Work/f.txt');
	ada.engine.fileRenamed('Work/c.txt', 'Work/f.txt');
	await ada.engine.syncNow();
	await here.engine.syncNow();
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: undefined, failed: 1 });
	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', 'keep');
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1, failed: 1 });
	here.fs.rename = move;
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), here.fs.text('Work/f.txt'), here.fs.text('Work/In/d.txt')]).toEqual([IN_SYNC, 'c', 'd']);
});

test('files on demand that are wanted whole are waited for after a restart too', async () => {
	const { here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', 'demand');
	net.fails = (url) => url.includes('/chunks/');
	await here.engine.setDeviceMode('Work', 'keep');
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2 });
	const states = await restart(here);
	await here.engine.syncNow();
	expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2 });
	expect(states).not.toContain('idle');
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), here.fs.text('Work/c.txt'), here.fs.text('Work/In/d.txt')]).toEqual([IN_SYNC, 'c', 'd']);
});

test('the vault was emptied, and something else was at the place of a file for a moment: that file is waited for', async () => {
	const { here, net } = await deviceWithout('person');
	await here.engine.setDeviceMode('Work', null);
	expect([await said(here), paths(here)]).toEqual([IN_SYNC, ALL]);
	net.fails = (url) => LIST.test(url);
	// (Its place is taken as Obsidian opens, and empty again before anything was sent.)
	net.before = { url: /\/changes/, run: async () => here.fs.files.delete('Else/e.md') };
	const states = await restart(here, () => {
		for (const path of ALL) here.fs.files.delete(path);
		here.fs.put('Else/e.md', 'made anew\n');
	});
	await here.engine.syncNow();
	// Of the others nothing is to come any more: it's about that one.
	await here.engine.setDeviceMode('Work', 'skip');
	expect([await said(here), paths(here)]).toEqual([{ ...IN_SYNC, state: 'incomplete', toCome: null, since: null }, []]);
	expect(states).not.toContain('idle');
	net.fails = null;
	await here.engine.syncNow();
	expect([await said(here), here.fs.text('Else/e.md')]).toEqual([IN_SYNC, 'e\n']);
});

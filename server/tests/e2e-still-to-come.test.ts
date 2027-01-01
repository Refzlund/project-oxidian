import { afterEach, describe, expect, test } from 'bun:test';
import { MOBILE_DATA_DEFAULTS, OXIDIAN_PLUGIN_ID, PROTOCOL_VERSION, SyncError, type MobileDataLimits } from '@oxidian/protocol';
import { SyncEngine, within, type Ports, type SyncProgress } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { checkPlugin } from '../../plugin/src/features/updates/updater';
import { offline, online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What a device keeps again and the server fails over: nothing says that all is in sync until it's here, and what can't
 * come is waited for by nobody.
 */
let world: World;
afterEach(() => world.stop());

const FILES = { 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.txt': 'c', 'Work/In/d.txt': 'd', 'Else/e.md': 'e\n' };
/** The list of the server's files, and what is in them. */
const LIST = /\/snapshot\b/;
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

	test('the server can’t be reached any more: those it wasn’t even asked for are still to come too, but for what never comes', async () => {
		const { ada, here, net } = await deviceWithout(who, { agent: { exclusions: ['Work/Shut'] } } as JoinOptions);
		for (let i = 0; i < 30; i++) ada.fs.put(`Work/Many/${i}.txt`, `${i}\n`);
		for (let i = 0; i < 5; i++) ada.fs.put(`Work/Shut/${i}.txt`, `not here ${i}\n`);
		await world.settle(2);
		await here.engine.syncNow();
		let asked = 0;
		Object.assign(net, { fails: (url: string) => !LIST.test(url) && (!CONTENTS.test(url) || ++asked > 0), drops: true });
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 34 });
		expect(asked).toBeLessThan(34);
		net.fails = null;
		await here.engine.syncNow();
		expect([await said(here), paths(here).length]).toEqual([IN_SYNC, ALL.length + 30]);
	});

	test('a file waits as the log has yet to tell where the one at its place went: it is still to come', async () => {
		const { ada, here } = await deviceWithout(who);
		const moves = async (from: string, to: string) => {
			await ada.fs.rename(from, to);
			ada.engine.fileRenamed(from, to);
			await ada.engine.syncNow();
		};
		await moves('Else/e.md', 'Work/e.md');
		await world.settle(2);
		expect(paths(here)).toEqual(['Work/e.md']);
		const { api } = here.engine;
		const { changes } = api;
		api.changes = () => Promise.reject(new SyncError('network'));
		await moves('Work/e.md', 'Work/Out.md');
		ada.fs.put('Work/e.md', 'another\n');
		ada.engine.fileChanged('Work/e.md');
		// (An access gets a new note once the server has looked into it.)
		await world.settle(2);
		await keep(here);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 1 });
		expect(here.fs.text('Work/e.md')).toBe('e\n');

		api.changes = changes;
		await here.engine.syncNow();
		await world.settle(2);
		expect([await said(here), here.fs.text('Work/Out.md'), here.fs.text('Work/e.md')]).toEqual([IN_SYNC, 'e\n', 'another\n']);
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
		// (Both are on their way at once: it's the other one that the server fails over.)
		const refused = (await here.engine.api.snapshot()).files.find((file) => file.path === 'Work/c.txt')!.chunks![0].hash;
		net.fails = (url) => url.includes('/chunks/') && !url.endsWith(refused);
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

describe('code of plugins that comes down anew goes in with all that it needs to start, or not at all', () => {
	const PLUGINS = '.obsidian/plugins';
	const OWN = `${PLUGINS}/${OXIDIAN_PLUGIN_ID}`;
	const OTHER = `${PLUGINS}/another`;
	const build = (version: string) => ({
		'manifest.json': JSON.stringify({ id: OXIDIAN_PLUGIN_ID, version, oxidianProtocol: PROTOCOL_VERSION }),
		'main.js': `main ${version}`,
		'styles.css': `.v${version}{}`
	});
	const putBuild = (d: TestDevice, version: string, dirs = [OWN, OTHER]) => {
		for (const dir of dirs) for (const [file, text] of Object.entries(build(version))) d.fs.put(`${dir}/${file}`, text);
	};

	/**
	 * Two computers of one person with the same two plugins, one of them Oxidian. `net.over`: the server fails over every file with this in it, and over
	 * an answer with many files if one of them has. `net.isCodeLast`: its list has plugins' code behind all else, then what is in "Later", and each main.js
	 * last. `net.isBusy`: it gives one file with each request, and none of "Later": there it has the device wait. `net.asked`: the files that were
	 * asked for, by their hash.
	 */
	async function withPlugins() {
		world = new World();
		const ada = await world.setup('Ada');
		await online(ada);
		putBuild(ada, '0.1.0');
		ada.fs.put('a.md', 'a\n');
		await world.settle(2);
		const net = { over: null as string | null, noList: false, isBusy: false, isCodeLast: false, later: [] as string[], asked: [] as string[] };
		const failed = () => Response.json({ error: 'server-error', message: 'The server had a problem.' }, { status: 500 });
		const answers = (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (net.noList && LIST.test(String(input))) return failed();
			const isGiven = /\/chunks\/(bundle$|\w+$)/.test(String(input)) && ((init?.method ?? 'GET') === 'GET' || String(input).endsWith('/bundle'));
			if (net.isBusy && String(input).endsWith('/bundle')) return Response.json({ error: 'not-found' }, { status: 404 });
			if (isGiven) net.asked.push(...(init?.body ? (JSON.parse(init.body as string) as { hashes: string[] }).hashes : [String(input).split('/').at(-1)!]));
			if (net.isBusy && net.later.includes(String(input).split('/').at(-1)!)) return Response.json({ error: 'rate-limited' }, { status: 429 });
			const res = await fetch(input, init);
			if (net.isCodeLast && LIST.test(String(input))) {
				const list = (await res.json()) as { files: { path: string; chunks?: { hash: string }[] }[] };
				net.later = list.files.filter(({ path }) => path.startsWith('Later/')).flatMap(({ chunks = [] }) => chunks.map(({ hash }) => hash));
				const place = ({ path }: { path: string }) => (path.endsWith('/main.js') ? 3 : path.startsWith('Later/') ? 2 : path.startsWith(PLUGINS) ? 1 : 0);
				return Response.json({ ...list, files: [...list.files].sort((a, b) => place(a) - place(b)) });
			}
			if (net.over === null || !isGiven) return res;
			const bytes = await res.arrayBuffer();
			return new TextDecoder().decode(bytes).includes(net.over) ? failed() : new Response(bytes, { status: res.status, headers: res.headers });
		}) as typeof fetch;
		const here = await world.join(await ada.engine.api.invite('device'), 'Ada', 'Computer', undefined, { fetch: answers });
		await online(here);
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER)]).toEqual([build('0.1.0'), build('0.1.0')]);
		return { ada, here, net, told: tells(here) };
	}
	/** The files of a plugin that are in place. */
	const at = (d: TestDevice, dir: string) => Object.fromEntries([...d.fs.files.keys()].filter((path) => path.startsWith(`${dir}/`)).map((path) => [path.slice(dir.length + 1), d.fs.text(path)]));
	/** What the device says from now on of a new Oxidian in place. */
	const tells = (d: TestDevice) => {
		const told: unknown[] = [];
		d.engine.on('self-updated', ({ version }) => told.push(version));
		return told;
	};
	/** Another program takes the vault's files away, and the person has them brought back. */
	const emptiedAndBack = async (d: TestDevice) => {
		for (const path of [...d.fs.files.keys()]) if (!path.startsWith('.oxidian/')) d.fs.files.delete(path);
		await d.engine.syncNow();
		await d.engine.bringBack();
		await d.engine.syncNow();
	};

	test("Oxidian's own main.js is the one that the server fails over, and another plugin's: nothing of either is put in place or told of until it's here", async () => {
		const { here, net, told } = await withPlugins();
		net.over = 'main 0.1.0';
		await emptiedAndBack(here);
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2, failed: 0 });
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([{}, {}, []]);
		expect([OWN, OTHER].map((dir) => here.engine.waitingUnder(dir))).toEqual([true, true]);
		expect(here.fs.text('a.md')).toBe('a\n');

		net.over = null;
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([build('0.1.0'), build('0.1.0'), ['0.1.0']]);
		// (By now, not only once the server has been asked again.)
		expect([OWN, OTHER].map((dir) => here.engine.waitingUnder(dir))).toEqual([false, false]);
		await here.engine.syncNow();
		expect([await said(here), told]).toEqual([IN_SYNC, ['0.1.0']]);
	}, 30_000);

	test('nor where the server gives no more files before their main.js are even asked for', async () => {
		const { ada, here, net, told } = await withPlugins();
		// (More of those it doesn't give than are asked for at once.)
		for (let i = 0; i < 30; i++) ada.fs.put(`${i < 20 ? 'Many' : 'Later'}/${i}.txt`, `${i}\n`);
		await world.settle(2);
		const code = (await here.engine.api.snapshot()).files.filter(({ path }) => path.endsWith('/main.js')).flatMap(({ chunks = [] }) => chunks.map(({ hash }) => hash));
		net.isCodeLast = net.isBusy = true;
		net.asked = [];
		await emptiedAndBack(here);
		expect(paths(here)).toHaveLength(21);
		expect([code.length > 0, net.asked.filter((hash) => code.includes(hash))]).toEqual([true, []]);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 12, failed: 0 });
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([{}, {}, []]);
		expect([OWN, OTHER].map((dir) => here.engine.waitingUnder(dir))).toEqual([true, true]);
		net.isBusy = false;
		await here.engine.syncNow();
		expect([await said(here), at(here, OWN), at(here, OTHER), told]).toEqual([IN_SYNC, build('0.1.0'), build('0.1.0'), ['0.1.0']]);
	}, 30_000);

	test('what waits here for its main.js is asked for no second time as other files come', async () => {
		const { ada, here, net } = await withPlugins();
		for (let i = 0; i < 10; i++) ada.fs.put(`Many/${i}.txt`, `${i}\n`);
		await world.settle(2);
		net.isCodeLast = true;
		net.over = 'main 0.1.0';
		await emptiedAndBack(here);
		await here.engine.setDeviceMode('Many', 'skip');
		net.asked = [];
		await here.engine.setDeviceMode('Many', null);
		expect(paths(here)).toHaveLength(11);
		const { files } = await ada.engine.api.snapshot();
		const asked = files.filter(({ chunks }) => chunks?.some(({ hash }) => net.asked.includes(hash))).map(({ path }) => path);
		expect(asked.filter((path) => !path.startsWith('Many/')).sort()).toEqual([OTHER, OWN].map((dir) => `${dir}/main.js`));
	}, 30_000);

	test('nor over a restart, before the server has been asked again which files it has there', async () => {
		const { here, net } = await withPlugins();
		net.over = 'main 0.1.0';
		await emptiedAndBack(here);
		await offline(here);
		here.engine = new SyncEngine((here.engine as unknown as { ports: Ports }).ports);
		const told = tells(here);
		net.noList = true;
		await online(here);
		await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null });
		expect([at(here, OWN), at(here, OTHER), told, here.engine.waitingUnder(OWN)]).toEqual([{}, {}, [], true]);
		net.noList = false;
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([{}, {}, []]);
		net.over = null;
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([build('0.1.0'), build('0.1.0'), ['0.1.0']]);
	}, 30_000);

	test("a folder with plugins in it is kept again, and the server doesn't say what is in it: what comes of them another way waits, and that is told", async () => {
		const { ada, here, net, told } = await withPlugins();
		const waits: unknown[] = [];
		here.engine.on('plugin-waiting', (e) => waits.push(e));
		await here.engine.setDeviceMode(PLUGINS, 'skip');
		await here.engine.syncNow();
		expect(at(here, OTHER)).toEqual({});
		net.noList = true;
		await here.engine.setDeviceMode(PLUGINS, null);
		// Its main.js stays as it was: the log, which this device goes on reading, doesn't name it.
		for (const file of ['manifest.json', 'styles.css'] as const) ada.fs.put(`${OTHER}/${file}`, build('0.2.0')[file]);
		await ada.engine.syncNow();
		for (let i = 0; i < 6; i++) await here.engine.syncNow();
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: null, failed: 0 });
		expect([at(here, OTHER), here.engine.waitingUnder(OTHER)]).toEqual([{}, true]);
		expect(waits).toEqual([{ plugin: 'another', files: ['main.js'], reason: 'fetch' }]);
		net.noList = false;
		await here.engine.syncNow();
		expect(at(here, OTHER)).toEqual({ ...build('0.2.0'), 'main.js': 'main 0.1.0' });
		expect([at(here, OWN), told, here.engine.waitingUnder(OTHER)]).toEqual([build('0.1.0'), ['0.1.0'], false]);
		expect(await said(here)).toEqual(IN_SYNC);
	}, 30_000);

	test('the server never says which files it has there: a new version of a plugin that the log brings whole goes in, and so does one that changes only some of it', async () => {
		const { ada, here, net, told } = await withPlugins();
		net.noList = true;
		await emptiedAndBack(here);
		expect([await said(here), at(here, OWN), told]).toMatchObject([{ state: 'incomplete', toCome: null }, {}, []]);
		putBuild(ada, '0.2.0');
		await ada.engine.syncNow();
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([build('0.2.0'), build('0.2.0'), ['0.2.0']]);
		const next = { ...build('0.3.0'), 'styles.css': build('0.2.0')['styles.css'] };
		for (const [file, text] of Object.entries(next)) ada.fs.put(`${OWN}/${file}`, text);
		await ada.engine.syncNow();
		await here.engine.syncNow();
		expect([at(here, OWN), told, here.engine.waitingUnder(OWN)]).toEqual([next, ['0.2.0', '0.3.0'], false]);
	}, 30_000);

	test('one file never comes: what is in place of other plugins goes on being updated, and the next version of that plugin goes in without the old file', async () => {
		const { ada, here, net, told } = await withPlugins();
		for (const file of Object.keys(build('0.1.0'))) here.fs.files.delete(`${OWN}/${file}`);
		net.over = 'main 0.1.0';
		await here.engine.syncNow();
		await here.engine.bringBack();
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER)]).toEqual([{}, build('0.1.0')]);
		putBuild(ada, '0.2.0', [OTHER]);
		await ada.engine.syncNow();
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([{}, build('0.2.0'), []]);
		putBuild(ada, '0.3.0', [OWN]);
		await ada.engine.syncNow();
		await here.engine.syncNow();
		expect([at(here, OWN), told]).toEqual([build('0.3.0'), ['0.3.0']]);
		await here.engine.syncNow();
		expect(await said(here)).toEqual(IN_SYNC);
	}, 30_000);

	/** What the server fails over, for each file of a build. */
	const only = { 'main.js': 'main 0.1.0', 'manifest.json': '"version":"0.1.0"', 'styles.css': '.v0.1.0{}' };
	/** (A main.js under 100 characters is no release to the updater.) */
	const release = { ...build('0.2.0'), 'main.js': 'main 0.2.0'.padEnd(120) };
	const UNINSTALLED = { kind: 'failed' as const, message: 'Oxidian was uninstalled before its update could go in.', version: '0.2.0' };
	/** Oxidian's updater on that device looks for a new release, and finds 0.2.0. `atTurn`: what happens as it has its turn. */
	const check = (d: TestDevice, asked: boolean, atTurn = () => {}) =>
		checkPlugin(
			{
				getJson: async () => ({ tag_name: '0.2.0', assets: Object.keys(release).map((name) => ({ name, browser_download_url: name })) }),
				getText: async (name) => release[name as keyof typeof release],
				id: OXIDIAN_PLUGIN_ID,
				version: '0.1.0',
				appVersion: '1.15.1',
				installsByItself: async () => true,
				serverProtocol: async () => PROTOCOL_VERSION,
				alone: (run, by) => d.engine.changeOwnCode((coming, isExpected) => (atTurn(), run(coming, isExpected)), by),
				waits: () => {},
				read: async (file) => (d.fs.files.has(`${OWN}/${file}`) ? d.fs.text(`${OWN}/${file}`)! : null),
				write: async (file, text) => void d.fs.put(`${OWN}/${file}`, text),
				reload: () => {},
				progress: () => {}
			},
			() => asked
		);

	test('only its styles.css never comes: the rest goes in, also of its next version, and is there after a restart; the styles follow once they come', async () => {
		const { ada, here, net, told } = await withPlugins();
		const { 'styles.css': styles, ...rest } = build('0.1.0');
		net.over = only['styles.css'];
		await emptiedAndBack(here);
		expect([at(here, OWN), at(here, OTHER), told]).toEqual([rest, rest, ['0.1.0']]);
		expect([OWN, OTHER].map((dir) => here.engine.waitingUnder(dir))).toEqual([false, false]);
		expect(await said(here)).toMatchObject({ state: 'incomplete', toCome: 2, failed: 0 });

		const { 'styles.css': _, ...next } = build('0.3.0');
		for (const [file, text] of Object.entries(next)) ada.fs.put(`${OWN}/${file}`, text);
		await ada.engine.syncNow();
		await here.engine.syncNow();
		expect([at(here, OWN), told]).toEqual([next, ['0.1.0', '0.3.0']]);

		await offline(here);
		here.engine = new SyncEngine((here.engine as unknown as { ports: Ports }).ports);
		await online(here);
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER)]).toEqual([next, rest]);
		net.over = null;
		await here.engine.syncNow();
		expect([at(here, OWN), at(here, OTHER), await said(here)]).toEqual([{ ...next, 'styles.css': styles }, build('0.1.0'), IN_SYNC]);
		await ada.engine.syncNow();
		expect(at(ada, OWN)).toEqual(at(here, OWN));
	}, 30_000);

	for (const file of ['styles.css', 'main.js', 'manifest.json'] as const) for (const asked of [true, false]) {
		test(`${file} of Oxidian's never comes, and there is a new release: it goes in ${asked ? 'as the person asks for it' : 'by itself'}, and to the vault`, async () => {
			const { ada, here, net } = await withPlugins();
			net.over = only[file];
			await emptiedAndBack(here);
			expect(Object.keys(at(here, OWN)).sort()).toEqual(file === 'styles.css' ? ['main.js', 'manifest.json'] : []);
			// Also after a restart, before the server has said which files it has there.
			if (file === 'main.js') {
				await offline(here);
				here.engine = new SyncEngine((here.engine as unknown as { ports: Ports }).ports);
				net.noList = true;
				await online(here);
				await here.engine.syncNow();
			}
			expect(await check(here, asked)).toEqual({ kind: 'installed', from: '0.1.0', to: '0.2.0' });
			expect(at(here, OWN)).toEqual(release);
			net.noList = false;
			for (let i = 0; i < 2; i++) await here.engine.syncNow();
			expect(at(here, OWN)).toEqual(release);
			net.over = null;
			await world.settle(2);
			expect([at(here, OWN), at(ada, OWN), at(here, OTHER), await said(here)]).toEqual([release, release, build('0.1.0'), IN_SYNC]);
			expect([...here.events, ...ada.events].filter((e) => e.type === 'conflict')).toEqual([]);
		}, 30_000);
	}

	test("uninstalled for real, nothing is written back: sync isn't to bring anything there, or it stops, with a file still to come too", async () => {
		const { here, net } = await withPlugins();
		for (const asked of [true, false]) {
			// (Its folder goes in the very turn. Before sync looks again, it knows of nothing that is to come.)
			expect(await check(here, asked, () => Object.keys(release).forEach((file) => here.fs.files.delete(`${OWN}/${file}`)))).toEqual(UNINSTALLED);
			expect(at(here, OWN)).toEqual({});
			await here.engine.syncNow();
			expect(at(here, OWN)).toEqual(build('0.1.0'));
		}
		net.over = only['main.js'];
		await emptiedAndBack(here);
		let stopped: Promise<unknown> = Promise.resolve();
		for (const asked of [true, false]) {
			expect(await check(here, asked, () => void (stopped = offline(here)))).toEqual(UNINSTALLED);
			await stopped;
			expect(at(here, OWN)).toEqual({});
			expect((await check(here, asked)).kind).toBe('failed');
			expect(at(here, OWN)).toEqual({});
			here.engine = new SyncEngine((here.engine as unknown as { ports: Ports }).ports);
			await online(here);
			await here.engine.syncNow();
		}
	}, 30_000);

	test('Obsidian is closed as a plugin is put where none was, and its styles.css is lost from what waits: the rest goes in at the next start, without the network', async () => {
		const { ada, here } = await withPlugins();
		await offline(here);
		const { store } = (here.engine as unknown as { ports: Ports }).ports;
		const { files } = await ada.engine.api.snapshot();
		const { 'styles.css': _, ...rest } = build('0.1.0');
		for (const file of Object.keys(only)) here.fs.files.delete(`${OWN}/${file}`);
		for (const [file, text] of Object.entries(rest)) here.fs.put(`.oxidian/staging/${OWN}/${file}`, text);
		await store.set('staged-plugins', Object.keys(only).map((file) => `${OWN}/${file}`));
		await store.set('staged-plugin-files', Object.fromEntries(files.filter(({ path }) => path.startsWith(OWN)).map((remote) => [remote.path, { remote, seen: { exists: false } }])));
		await store.set('placing-plugins', [OWN]);
		here.engine = new SyncEngine((here.engine as unknown as { ports: Ports }).ports);
		here.online = false;
		await here.engine.start();
		expect(at(here, OWN)).toEqual(rest);
		await online(here);
		await here.engine.syncNow();
		expect([at(here, OWN), await said(here)]).toEqual([build('0.1.0'), IN_SYNC]);
	}, 30_000);
});

test('sync that is stopped while files come down leaves their list to the one that is started next', async () => {
	const { here, net } = await deviceWithout('person');
	const { store } = (here.engine as unknown as { ports: Ports }).ports;
	let goOn = () => {};
	const held = new Promise<void>((resolve) => (goOn = resolve));
	let isAsked = false;
	net.before = { url: /\/chunks\//, run: () => ((isAsked = true), held) };
	const kept = here.engine.setDeviceMode('Work', null);
	await until(() => isAsked);
	const stopped = here.engine.stop();
	here.online = false;
	// (Listed by the next one meanwhile: a reload doesn't wait for this one for ever.)
	await store.set('device-to-fetch', ['Work', 'Else/e.md']);
	goOn();
	await Promise.all([kept.catch(() => null), stopped]);
	expect(await store.get<string[]>('device-to-fetch')).toEqual(['Work', 'Else/e.md']);
});

import { afterEach, expect, test } from 'bun:test';
import { LIMITS, SyncError, type FoldersState } from '@oxidian/protocol';
import { AgentApi, MemoryFs, MemoryStore, type EngineEvents, type Outgoing, type Ports, type SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What two reviews of the agents' engine found: ways it lost someone's text, deleted what nobody meant to delete, or said
 * "done" when it wasn't. Each test failed before its fix.
 */
let world: World;
afterEach(() => world.stop());

const WORK = [
	{ path: 'Read', level: 'read' as const },
	{ path: 'Work', level: 'edit' as const }
];
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };

/** A person's laptop with files an agent may read or edit. */
async function laptopWith(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	return laptop;
}

interface More {
	made?: MadeAgent;
	keep?: string[];
	options?: JoinOptions;
}

/** A machine of a new workspace, in step with the vault. */
async function agentOf(laptop: TestDevice, agent: JoinOptions['agent'] = {}, more: More = {}): Promise<AgentDevice> {
	const made = more.made ?? (await makeAgent(laptop, 'Claude', WORK));
	const joined = await joinAgent(world, made, more.keep ?? ['Work'], { ...more.options, agent: { deleteBrake: BRAKE, ...agent } });
	await joined.engine.syncNow();
	return joined;
}

/** The same machine in a new process: a new engine over the folder and store the last one left. */
async function processOf(made: MadeAgent, was: AgentDevice, agent: JoinOptions['agent'] = {}, options: JoinOptions = {}): Promise<AgentDevice> {
	if (was.online) await offline(was);
	return joinAgent(world, made, ['Work'], { ...options, fs: was.fs, store: was.store, agent: { deleteBrake: BRAKE, formerDevice: was.info.deviceId, ...agent } as JoinOptions['agent'] });
}

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const all: EngineEvents[K][] = [];
	d.engine.on(event, (value) => all.push(value));
	return all;
}

const filesOn = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => path !== '.oxidian/folder-id'));
const onServer = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();

/**
 * Waits until the server shares a person's new file with the agent. It's kept from others until word of the person's last edits
 * comes (their device's next mark, sent on its own after the upload) and a moment more: moving the clock once, right after the
 * upload, may come before that word, and the moment then only begins.
 */
async function shared(agent: TestDevice, path: string): Promise<void> {
	await until(async () => {
		world.server.advance(LIMITS.newFileHoldMs);
		return (await onServer(agent)).includes(path);
	});
}
/** What is kept in \`.oxidian/unsaved/\`, name and text. */
const unsaved = (d: TestDevice) => Object.fromEntries(Object.entries(filesOn(d)).filter(([path]) => path.startsWith('.oxidian/unsaved/')).map(([path, text]) => [path.slice('.oxidian/unsaved/'.length), text]));

/** Sockets that never open, as behind a proxy that lets HTTP through alone. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};

/** A network that can be cut, for one kind of request (a pattern of `METHOD url`) or all. */
function network() {
	const state = {
		cut: null as RegExp | null,
		seen: [] as string[],
		fetch: (async (url: string, init?: RequestInit) => {
			const request = `${init?.method ?? 'GET'} ${url}`;
			state.seen.push(request);
			if (state.cut?.test(request)) throw new TypeError('no network');
			return fetch(url, init);
		}) as typeof fetch
	};
	return state;
}

// ── Left alone: never deleted ──

test('an ignored file removed here is never deleted in the vault once it isn’t ignored: it comes down again', async () => {
	const laptop = await laptopWith({ 'Work/data/a.md': 'a\n', 'Work/data/b.txt': 'b', 'Work/keep.md': 'keep\n' });
	let ignoring = false;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/') });
	ignoring = true;
	await agent.engine.syncNow();
	for (const path of ['Work/data/a.md', 'Work/data/b.txt']) {
		agent.fs.files.delete(path);
		agent.engine.fileDeleted(path);
	}
	expect(await agent.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	expect(await agent.engine.unsent()).toEqual({ waiting: [], refused: [], moves: [], missing: [] });
	expect(Object.keys(filesOn(agent))).toEqual(['Work/keep.md']);

	ignoring = false;
	expect(await agent.engine.unsent()).toMatchObject({ missing: [] });
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/data/a.md', 'Work/data/b.txt', 'Work/keep.md']);
	expect(filesOn(agent)).toEqual({ 'Work/data/a.md': 'a\n', 'Work/data/b.txt': 'b', 'Work/keep.md': 'keep\n' });
	// Known again as any other file is: removed now, it's a delete.
	agent.fs.files.delete('Work/data/a.md');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/data/b.txt', 'Work/keep.md']);
});

test('build output removed between two processes, the second not knowing it was ignored, stays in the vault', async () => {
	const laptop = await laptopWith({ 'Work/dist/a.js': 'a', 'Work/dist/b.js': 'b', 'Work/package.json': '{}', 'Work/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	// As a program that knows build output only by the folder it found in its last look at the disk.
	const fs = new MemoryFs();
	let found = false;
	const list = fs.list.bind(fs);
	fs.list = async () => {
		const all = await list();
		found = all.some((e) => e.path.startsWith('Work/dist/'));
		return all;
	};
	const dist = { ignored: (path: string) => found && path.startsWith('Work/dist/') };
	const first = await agentOf(laptop, dist, { made, options: { fs } });
	expect(Object.keys(filesOn(first))).toContain('Work/dist/a.js');
	await first.engine.syncNow();
	for (const path of ['Work/dist/a.js', 'Work/dist/b.js']) fs.files.delete(path);

	const second = await processOf(made, first, dist);
	const report = await second.engine.flush();
	expect([report.done, report.stopped]).toEqual([true, null]);
	expect(await onServer(laptop)).toEqual(['Work/c.md', 'Work/dist/a.js', 'Work/dist/b.js', 'Work/package.json']);
});

test('a note changed in the vault while it was ignored and removed here comes down as it is there', async () => {
	const laptop = await laptopWith({ 'Work/data/a.md': 'one\n', 'Work/keep.md': 'keep\n' });
	let ignoring = false;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/') });
	ignoring = true;
	await agent.engine.syncNow();
	agent.fs.files.delete('Work/data/a.md');
	laptop.fs.put('Work/data/a.md', 'two\n');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	ignoring = false;
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/data/a.md', 'Work/keep.md']);
	expect(agent.fs.text('Work/data/a.md')).toBe('two\n');
});

test('a note changed in the vault and removed here before any scan saw it ignored stays there too', async () => {
	const laptop = await laptopWith({ 'Work/data/a.md': 'one\n', 'Work/keep.md': 'keep\n' });
	let ignoring = false;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/') });
	await until(() => agent.engine.connected);
	await agent.engine.idle();
	ignoring = true;
	// Heard of over the socket, by a read of the log alone.
	laptop.fs.put('Work/data/a.md', 'two\n');
	await laptop.engine.syncNow();
	await until(async () => ((await agent.store.get<unknown[]>('ignored-changes')) ?? []).length > 0);
	agent.fs.files.delete('Work/data/a.md');
	ignoring = false;
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/data/a.md', 'Work/keep.md']);
	expect(agent.fs.text('Work/data/a.md')).toBe('two\n');
});

test('a note removed here while it was ignored still sends the edit of it that hasn’t gone up', async () => {
	const laptop = await laptopWith({ 'Work/data/a.md': 'one\n', 'Work/keep.md': 'keep\n' });
	let ignoring = false;
	const net = network();
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/') }, { options: { fetch: net.fetch, socket: noSocket } });
	net.cut = /POST .*\/notes\//;
	agent.fs.put('Work/data/a.md', 'one\ntwo\n');
	await agent.engine.syncNow();
	ignoring = true;
	await agent.engine.syncNow();
	agent.fs.files.delete('Work/data/a.md');
	ignoring = false;
	await agent.engine.syncNow();
	net.cut = null;
	expect((await agent.engine.flush()).done).toBe(true);
	await agent.engine.syncNow();
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/data/a.md')).toBe('one\ntwo\n');
	expect(agent.fs.text('Work/data/a.md')).toBe('one\ntwo\n');
});

test('an event telling that a file left alone is gone deletes nothing, with no brake on deletes either', async () => {
	const laptop = await laptopWith({ 'Work/data/a.txt': 'one', 'Work/keep.md': 'keep\n' });
	let ignoring = false;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/'), deleteBrake: undefined });
	ignoring = true;
	await agent.engine.syncNow();
	agent.fs.files.delete('Work/data/a.txt');
	ignoring = false;
	agent.engine.fileDeleted('Work/data/a.txt');
	await agent.engine.idle();
	expect(await onServer(laptop)).toEqual(['Work/data/a.txt', 'Work/keep.md']);
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/data/a.txt')).toBe('one');
});

test('git init in a synced folder deletes nothing, holds nothing up, and nothing in it counts as gone', async () => {
	const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Work/app/${i}.txt`, String(i)]));
	const laptop = await laptopWith({ ...files, 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop, { ignored: () => false });
	const paused = heard(agent, 'paused');
	agent.fs.put('Work/app/.git/HEAD', 'ref: refs/heads/main\n');
	expect(await agent.engine.unsent()).toEqual({ waiting: [], refused: [], moves: [], missing: [] });
	expect(await agent.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	expect(paused).toEqual([]);
	// Changed in the vault meanwhile, and one removed here: the repository is left as it is.
	laptop.fs.put('Work/app/1.txt', 'one, changed');
	await laptop.engine.syncNow();
	agent.fs.files.delete('Work/app/2.txt');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(agent.fs.text('Work/app/1.txt')).toBe('1');

	// Its own files no repository any more: in step again, nothing deleted.
	agent.fs.files.delete('Work/app/.git/HEAD');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toHaveLength(13);
	expect([agent.fs.text('Work/app/1.txt'), agent.fs.text('Work/app/2.txt')]).toEqual(['one, changed', '2']);
});

test('git init in a folder of a person’s vault deletes nothing, and a vault kept in Git itself syncs as any other', async () => {
	const laptop = await laptopWith({ 'Notes/a.md': 'a\n', 'Notes/c.md': 'c\n', ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Code/app/${i}.txt`, String(i)])) });
	laptop.fs.put('Code/app/.git/HEAD', 'ref: refs/heads/main\n');
	await laptop.engine.syncNow();
	expect(await onServer(laptop)).toHaveLength(10);
	laptop.fs.put('.git/HEAD', 'ref: refs/heads/main\n');
	laptop.fs.put('Notes/b.md', 'b\n');
	laptop.fs.files.delete('Notes/a.md');
	await laptop.engine.syncNow();
	expect((await onServer(laptop)).filter((p) => p.startsWith('Notes/'))).toEqual(['Notes/b.md', 'Notes/c.md']);
});

test('what a look at the disk says to leave alone is known before the server’s changes are read', async () => {
	const laptop = await laptopWith({ 'Work/app/x.txt': 'one', 'Work/data/y.txt': 'one', 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const first = await agentOf(laptop, { ignored: () => false }, { made });
	first.fs.put('Work/app/.git/HEAD', 'ref: refs/heads/main\n');
	await first.engine.syncNow();
	await offline(first);
	laptop.fs.put('Work/app/x.txt', 'two');
	laptop.fs.put('Work/data/y.txt', 'two');
	await laptop.engine.syncNow();

	// Its ignore file is read by the look, as the program's own disk does.
	let looked = false;
	const list = first.fs.list.bind(first.fs);
	first.fs.list = () => ((looked = true), list());
	const second = await processOf(made, first, { ignored: (path) => looked && path.startsWith('Work/data/') });
	await second.engine.syncNow();
	expect([second.fs.text('Work/app/x.txt'), second.fs.text('Work/data/y.txt')]).toEqual(['one', 'one']);
});

test('a file that stops being ignored while the network is cut still comes once it’s back', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	let ignoring = true;
	const net = network();
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/data/') }, { options: { fetch: net.fetch } });
	laptop.fs.put('Work/data/b.txt', 'b');
	laptop.fs.put('Work/data/c.txt', 'c');
	await laptop.engine.syncNow();
	for (const path of ['Work/data/b.txt', 'Work/data/c.txt']) await shared(agent, path);
	await agent.engine.syncNow();
	expect(Object.keys(filesOn(agent))).toEqual(['Work/a.md']);

	ignoring = false;
	net.cut = /GET .*\/chunks\//;
	const before = net.seen.length;
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'offline' });
	// Not every one of them tried against a network that is gone.
	expect(net.seen.slice(before).filter((r) => /\/chunks\//.test(r)).length).toBeLessThanOrEqual(1);
	net.cut = null;
	expect((await agent.engine.flush()).done).toBe(true);
	expect(filesOn(agent)).toEqual({ 'Work/a.md': 'a\n', 'Work/data/b.txt': 'b', 'Work/data/c.txt': 'c' });
});

test('ignored files of a folder the workspace is newly given come once they aren’t ignored', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Later/data/b.txt': 'b', 'Later/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	let ignoring = true;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Later/data/') }, { made, keep: ['Work', 'Later'] });
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [...WORK, { path: 'Later', level: 'read' }] });
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual({ 'Later/c.md': 'c\n', 'Work/a.md': 'a\n' });
	ignoring = false;
	await agent.engine.syncNow();
	expect(agent.fs.text('Later/data/b.txt')).toBe('b');
});

// ── Deletes are counted ──

test('files this machine made, sent, and then lost all at once are asked about too, though the log still tells of them', async () => {
	const laptop = await laptopWith({ 'Work/keep.md': 'keep\n' });
	const agent = await agentOf(laptop, {}, { options: { socket: noSocket } });
	const paths = Array.from({ length: 12 }, (_, i) => `Work/out/${i}.${i % 2 ? 'md' : 'txt'}`);
	// A few deleted in earnest before, and made again: that they were counted once says nothing of the next time.
	for (const path of paths.slice(0, 4)) agent.fs.put(path, 'before');
	expect((await agent.engine.flush()).done).toBe(true);
	for (const path of paths.slice(0, 4)) agent.fs.files.delete(path);
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/keep.md']);

	// Sent as they're made, with no pass over everything in between.
	for (const path of paths) {
		agent.fs.put(path, `${path}\n`);
		agent.engine.fileChanged(path);
	}
	await agent.engine.idle();
	expect(await onServer(laptop)).toHaveLength(13);
	// Its own uploads are in the server's log still to be read.
	for (const path of paths) agent.fs.files.delete(path);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toHaveLength(13);
	expect(Object.keys(filesOn(agent))).toEqual(['Work/keep.md']);
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: true, stopped: null });
	expect(await onServer(laptop)).toEqual(['Work/keep.md']);
});

test('a file or note removed here is deleted though its own upload is still in the log, and comes back when someone changed it', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
	const agent = await agentOf(laptop, {}, { options: { socket: noSocket } });
	agent.fs.put('Work/new.md', 'new\n');
	agent.fs.put('Work/new.txt', 'new');
	agent.fs.put('Work/c.md', 'c, edited\n');
	expect((await agent.engine.flush()).done).toBe(true);
	for (const path of ['Work/new.md', 'Work/new.txt', 'Work/c.md']) agent.fs.files.delete(path);
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.txt', 'Work/d.md']);

	await laptop.engine.syncNow();
	laptop.fs.put('Work/a.md', 'a, the person’s\n');
	laptop.fs.put('Work/b.txt', 'b, the person’s');
	await laptop.fs.rename('Work/d.md', 'Work/e.md');
	laptop.engine.fileRenamed('Work/d.md', 'Work/e.md');
	await laptop.engine.syncNow();
	for (const path of ['Work/a.md', 'Work/b.txt', 'Work/d.md']) agent.fs.files.delete(path);
	expect((await agent.engine.flush()).refused.map((f) => f.path).sort()).toEqual(['Work/a.md', 'Work/b.txt', 'Work/d.md']);
	expect((await agent.engine.flush()).done).toBe(true);
	expect([agent.fs.text('Work/a.md'), agent.fs.text('Work/b.txt')]).toEqual(['a, the person’s\n', 'b, the person’s']);
	// Deleted where it no longer was: it's back under its new name.
	expect(agent.fs.text('Work/e.md')).toBe('d\n');
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.txt', 'Work/e.md']);
});

// ── Deletes the server refuses ──

/** Has the server refuse deletes, and counts how often it was asked. */
function refusingDeletes(code: 'delete-brake' | 'forbidden') {
	const state = { asked: 0, held: true };
	Object.assign(world.server.core(world.vault).folderState, {
		beforeWrite(reader: { agent?: unknown }, _device: unknown, _path: string, kind: string) {
			if (kind !== 'delete' || !reader.agent) return;
			state.asked++;
			if (state.held) throw new SyncError(code);
		}
	});
	return state;
}

test('the server’s own brake on deletes is not the one of this machine: flush says which', async () => {
	const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`Work/${i}.txt`, String(i)]));
	const laptop = await laptopWith(files);
	const agent = await agentOf(laptop, {}, { options: { transfers: 1 } });
	const server = refusingDeletes('delete-brake');
	agent.fs.files.delete('Work/0.txt');
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'deletes-refused' });
	// Allowing them here changes nothing there.
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: false, stopped: 'deletes-refused' });
	// Both hold: this machine's comes first, as nothing was even asked of the server.
	for (const path of Object.keys(files)) agent.fs.files.delete(path);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	server.held = false;
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: true, stopped: null });
});

test('a delete the workspace may not make is said by flush, and asked of the server once', async () => {
	const laptop = await laptopWith({ 'Read/a.txt': 'a', 'Read/b.md': 'b\n', 'Read/c.md': 'c\n' });
	const net = network();
	const agent = await agentOf(laptop, {}, { keep: ['Work', 'Read'], options: { fetch: net.fetch } });
	const refused = heard(agent, 'refused');
	const commits = () => net.seen.filter((r) => /^POST .*\/commit$/.test(r)).length;
	const before = commits();
	agent.fs.files.delete('Read/a.txt');
	agent.fs.files.delete('Read/b.md');
	for (let i = 0; i < 3; i++) {
		const report = await agent.engine.flush();
		expect([report.done, report.stopped, report.refused.map((f) => f.path)]).toEqual([false, null, ['Read/a.txt', 'Read/b.md']]);
		expect(report.refused[0].why).toContain('wasn’t deleted');
	}
	expect(commits() - before).toBe(2);
	expect(refused.map((r) => [r.path, r.code]).sort()).toEqual([['Read/a.txt', 'forbidden'], ['Read/b.md', 'forbidden']]);
	expect(await onServer(laptop)).toEqual(['Read/a.txt', 'Read/b.md', 'Read/c.md']);
	// Put back, there is nothing more to say.
	agent.fs.put('Read/a.txt', 'a');
	agent.fs.put('Read/b.md', 'b\n');
	expect((await agent.engine.flush()).done).toBe(true);
});

test('a delete refused as read-only goes once the workspace may edit there', async () => {
	const laptop = await laptopWith({ 'Read/a.txt': 'a', 'Read/b.md': 'b\n', 'Read/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const agent = await agentOf(laptop, {}, { made, keep: ['Work', 'Read'] });
	agent.fs.files.delete('Read/a.txt');
	agent.fs.files.delete('Read/b.md');
	expect((await agent.engine.flush()).done).toBe(false);
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'edit' }, { path: 'Work', level: 'edit' }] });
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Read/c.md']);
});

// ── Whole vault ──

test('a person’s device can’t be emptied by choosing for the whole vault', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n', 'Notes/b.md': 'b\n' });
	for (const root of ['/', '', '//']) for (const mode of ['skip', 'demand', null] as const) {
		const said = await laptop.engine.setDeviceMode(root, mode).then(
			() => 'done',
			(e: Error) => e.message
		);
		expect(said).toContain('not the whole vault');
	}
	expect(filesOn(laptop)).toEqual({ 'a.md': 'a\n', 'Notes/b.md': 'b\n' });
	expect(laptop.engine.deviceModes()).toEqual([]);
});

// ── A note's edit that never went ──

test('an edit of a note not sent before a restart isn’t called done, nor dropped with the folder, without a socket', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const net = network();
	const first = await agentOf(laptop, {}, { made, options: { fetch: net.fetch, socket: noSocket } });
	// The server never gets the note's update, though everything else of the pass goes through.
	net.cut = /POST .*\/notes\//;
	first.fs.put('Work/a.md', 'a, and the agent’s\n');
	expect((await first.engine.flush()).done).toBe(false);

	const second = await processOf(made, first, {}, { fetch: net.fetch, socket: noSocket });
	expect((await second.engine.flush()).done).toBe(false);
	expect((await second.engine.setDeviceMode('Work', 'skip')).kept).toEqual([{ path: 'Work/a.md', reason: 'unsent' }]);
	expect(second.fs.text('Work/a.md')).toBe('a, and the agent’s\n');
	net.cut = null;
	expect((await second.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/a.md')).toBe('a, and the agent’s\n');
});

test('an edit sent before a restart costs nothing more after it', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n' });
	await until(() => laptop.engine.connected);
	laptop.fs.put('a.md', 'a, edited\n');
	await laptop.engine.syncNow();
	const id = laptop.engine.fileIdOf('a.md')!;
	const net = network();
	await offline(laptop);
	// Closed before it heard that the server has it.
	await laptop.store.set('edited-notes', [[id, 1]]);
	const again = await world.joined('Ada', laptop.info, (laptop.engine as unknown as { ports: Ports }).ports.keys, { fs: laptop.fs, store: laptop.store, fetch: net.fetch });
	// The pass at the start waits until the welcome has said what the server has.
	const list = laptop.fs.list.bind(laptop.fs);
	laptop.fs.list = async () => (await until(() => again.engine.connected), list());
	await online(again);
	await again.engine.idle();
	expect(net.seen.filter((r) => /\/notes\//.test(r))).toEqual([]);
});

test('an edit the server refuses before it says the folder was taken away is kept aside, not lost', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Read/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const net = network();
	const agent = await agentOf(laptop, {}, { made, keep: ['Work', 'Read'], options: { fetch: net.fetch, socket: noSocket } });
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'read' }] });
	// The edit goes up before the log is read, as an event's does.
	agent.fs.put('Work/a.md', 'a, and the agent’s\n');
	const told = heard(agent, 'unsaved');
	agent.engine.fileChanged('Work/a.md');
	await agent.engine.idle();
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/a.md')).toBeUndefined();
	expect(unsaved(agent)).toEqual({ 'Work/a.md': 'a, and the agent’s\n' });
	expect(told).toEqual([{ path: 'Work/a.md', copy: '.oxidian/unsaved/Work/a.md' }]);
	expect(laptop.fs.text('Work/a.md')).toBe('a\n');
});

test('a refused edit is kept though the network goes at that very moment, and the file goes back to the vault’s text after', async () => {
	const laptop = await laptopWith({ 'Read/a.md': 'theirs\n' });
	let refused = false;
	let back = false;
	// The server says no, and nothing about notes gets through after that until the network is back.
	const net = (async (url: string, init?: RequestInit) => {
		const note = /\/notes\//.test(url);
		if (note && refused && !back) throw new TypeError('no network');
		const res = await fetch(url, init);
		if (note && res.status === 403) refused = true;
		return res;
	}) as typeof fetch;
	const agent = await agentOf(laptop, {}, { keep: ['Work', 'Read'], options: { fetch: net, socket: noSocket } });
	agent.fs.put('Read/a.md', 'theirs, and mine\n');
	expect((await agent.engine.flush()).done).toBe(false);
	expect(refused).toBe(true);
	expect(unsaved(agent)).toEqual({ 'Read/a.md': 'theirs, and mine\n' });
	back = true;
	await agent.engine.syncNow();
	expect(agent.fs.text('Read/a.md')).toBe('theirs\n');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(laptop.fs.text('Read/a.md')).toBe('theirs\n');
});

test('words typed last, not in the file yet, are kept too when the server refuses a note', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const agent = await agentOf(laptop, {}, { made });
	const live = (await agent.engine.openNote('Work/a.md'))!;
	await until(() => live.level === 'edit');
	// Saved a moment ago; what was typed after is in the note alone.
	agent.fs.put('Work/a.md', 'a\nsaved\n');
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Work', level: 'read' }] });
	const engine = agent.engine as unknown as { ctx: { held: Set<string> }; refusedNote(id: string): Promise<void>; enqueue(task: () => Promise<void>): void };
	live.text.insert(2, 'saved\nand typed last\n');
	engine.ctx.held.delete(live.fileId);
	engine.enqueue(() => engine.refusedNote(live.fileId));
	await agent.engine.idle();
	expect(Object.values(unsaved(agent))).toEqual(expect.arrayContaining([expect.stringContaining('and typed last')]));
	expect(Object.values(unsaved(agent))).toEqual(expect.arrayContaining(['a\nsaved\n']));
	live.release();
	await agent.engine.idle();
});

test('an edit held here and then taken back shows the vault’s newer text', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'one\n' });
	let answer: Outgoing = 'send';
	const agent = await agentOf(laptop, { outgoing: async () => answer });
	answer = { refuse: 'no' };
	agent.fs.put('Work/a.md', 'one of the agent\n');
	await agent.engine.syncNow();
	laptop.fs.put('Work/a.md', 'one\ntwo\n');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/a.md')).toBe('one of the agent\n');
	agent.fs.put('Work/a.md', 'one\n');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(agent.fs.text('Work/a.md')).toBe('one\ntwo\n');
	expect(laptop.fs.text('Work/a.md')).toBe('one\ntwo\n');
});

test('an edit that clashed with a note’s new segments goes up as its copy without waiting for the next pass', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop);
	const { notes } = agent.engine as unknown as { notes: { layoutConflict(fileId: string, text: string): void } };
	notes.layoutConflict(agent.engine.fileIdOf('Work/a.md')!, 'mine\n');
	await agent.engine.idle();
	const copies = (await onServer(laptop)).filter((p) => p !== 'Work/a.md');
	expect(copies).toHaveLength(1);
	expect(copies[0]).toContain('(conflict ');
});

// ── What the server never took ──

test('what the server never took is never written over by a later one: note or file, kept once if it’s the same', async () => {
	const laptop = await laptopWith({ 'Read/n.md': 'theirs\n', 'Read/f.txt': 'theirs' });
	const agent = await agentOf(laptop, {}, { keep: ['Work', 'Read'] });
	const told = heard(agent, 'unsaved');
	for (const text of ['first', 'second', 'first', 'third', 'second']) {
		agent.fs.put('Read/n.md', `${text}\n`);
		agent.fs.put('Read/f.txt', text);
		const report = await agent.engine.flush();
		expect([report.done, report.refused.map((f) => f.path)]).toEqual([false, ['Read/f.txt', 'Read/n.md']]);
		expect([agent.fs.text('Read/n.md'), agent.fs.text('Read/f.txt')]).toEqual(['theirs\n', 'theirs']);
	}
	expect(unsaved(agent)).toEqual({ 'Read/n.md': 'first\n', 'Read/n 2.md': 'second\n', 'Read/n 3.md': 'third\n', 'Read/f.txt': 'first', 'Read/f 2.txt': 'second', 'Read/f 3.txt': 'third' });
	expect(new Set(told.map((t) => t.copy))).toEqual(new Set(Object.keys(unsaved(agent)).map((p) => `.oxidian/unsaved/${p}`)));
});

test('what a lost folder leaves aside is never written over by what a later one leaves there', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Read/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const calls = new AgentApi(laptop.engine.api);
	const agent = await agentOf(laptop, { outgoing: async () => 'wait' }, { made, keep: ['Work', 'Read'] });
	for (const text of ['first', 'second']) {
		agent.fs.put('Work/a.md', `${text}\n`);
		agent.fs.put('Work/b.txt', text);
		await agent.engine.syncNow();
		await calls.edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'read' }] });
		await agent.engine.syncNow();
		expect(Object.keys(filesOn(agent)).filter((p) => p.startsWith('Work/'))).toEqual([]);
		await calls.edit(made.agent.agentId, { folders: WORK });
		await agent.engine.syncNow();
		expect(agent.fs.text('Work/b.txt')).toBe('b');
	}
	expect(unsaved(agent)).toEqual({ 'Work/a.md': 'first\n', 'Work/a 2.md': 'second\n', 'Work/b.txt': 'first', 'Work/b 2.txt': 'second' });
});

// ── Exact folders and lost sockets ──

/** The server's exact folders as the test says. */
function exact(folders: string[]): void {
	const core = world.server.core(world.vault);
	const state: FoldersState = { exact: folders, claims: [] };
	Object.assign(core.folderState, { state: () => state, isExact: (path: string) => folders.some((f) => path.toLowerCase().startsWith(`${f.toLowerCase()}/`)) });
}

test('a folder made exact while a device was off isn’t merged by its first pass', async () => {
	const laptop = await laptopWith({ 'Logs/s.txt': 'top\n\nmiddle\n\nend\n' });
	const other = await world.join(await laptop.engine.api.invite('device'), 'Ada 2', 'other');
	await online(other);
	await world.settle(2);
	await offline(other);
	exact(['Logs']);
	laptop.fs.put('Logs/s.txt', 'top here\n\nmiddle\n\nend\n');
	await laptop.engine.syncNow();
	other.fs.put('Logs/s.txt', 'top\n\nmiddle\n\nend there\n');
	await online(other);
	await other.engine.syncNow();
	await world.settle(2);
	const texts = [...other.fs.files.keys()].filter((p) => p.startsWith('Logs/')).map((p) => other.fs.text(p)!).sort();
	expect(texts).toEqual(['top\n\nmiddle\n\nend there\n', 'top here\n\nmiddle\n\nend\n']);
});

test('a machine whose socket the server keeps closing for good asks less and less often', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const start = Date.now();
	const speed = 600;
	const clock = {
		now: () => start + (Date.now() - start) * speed,
		after(ms: number, fn: () => void) {
			const t = setTimeout(fn, ms / speed);
			return () => clearTimeout(t);
		}
	};
	let sockets = 0;
	const closing = (_url: string): SocketLike => {
		sockets++;
		const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
		setTimeout(() => s.onclose?.({ code: 4001, reason: '' }), 0);
		return s;
	};
	const agent = await agentOf(laptop, { poll: { activeMs: 15_000, idleMs: 60_000 } }, { options: { clock, socket: closing } });
	await Bun.sleep(3_600_000 / speed);
	expect(sockets).toBeGreaterThan(2);
	expect(sockets).toBeLessThan(15);
	// It still works meanwhile.
	agent.fs.put('Work/b.md', 'b\n');
	expect((await agent.engine.flush()).done).toBe(true);
}, 30_000);

import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi, MemoryFs, MemoryStore, StoreOfAnotherDevice, type EngineEvents, type Outgoing, type Ports, type SocketLike, type Stat } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What the engine does on an agent's machine that no person's device asks of it: files it leaves alone, content that
 * waits or never goes, telling for certain that everything is on the server, and never deleting by accident.
 */
let world: World;
afterEach(() => world.stop());

const WORK = [
	{ path: 'Read', level: 'read' as const },
	{ path: 'Work', level: 'edit' as const }
];
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };

/** A person's laptop with a folder an agent may read and one it may edit. */
async function laptopWith(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	return laptop;
}

/** A machine of a new workspace, keeping \`Work\`, with what an agent's program gives the engine. */
async function agentOf(laptop: TestDevice, agent: JoinOptions['agent'] = {}, more: { made?: MadeAgent; keep?: string[]; options?: JoinOptions } = {}): Promise<AgentDevice> {
	const made = more.made ?? (await makeAgent(laptop, 'Claude', WORK));
	const joined = await joinAgent(world, made, more.keep ?? ['Work'], { ...more.options, agent });
	await joined.engine.syncNow();
	return joined;
}

/** What `Ports.outgoing` was asked, and answers as the test says. */
function gate(answer: (path: string, stat: Stat) => Outgoing = () => 'send') {
	const asked: string[] = [];
	const state = { answer, asked, outgoing: async (path: string, stat: Stat) => (asked.push(path), state.answer(path, stat)) };
	return state;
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

// ── Files it leaves alone ──

test('an ignored file is neither sent, fetched nor deleted, and catches up once it isn’t ignored', async () => {
	const laptop = await laptopWith({ 'Work/dist/old.js': 'one', 'Work/a.md': 'a\n' });
	let ignoring = false;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/dist'), deleteBrake: BRAKE });
	expect(agent.fs.text('Work/dist/old.js')).toBe('one');

	ignoring = true;
	agent.fs.put('Work/dist/new.js', 'built');
	agent.fs.files.delete('Work/dist/old.js');
	laptop.fs.put('Work/dist/theirs.js', 'theirs');
	laptop.fs.put('Work/dist/old.js', 'two');
	await laptop.engine.syncNow();
	await shared(agent, 'Work/dist/theirs.js');
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	expect(await agent.engine.unsent()).toEqual({ waiting: [], refused: [], moves: [], missing: [] });
	expect(Object.keys(filesOn(agent)).sort()).toEqual(['Work/a.md', 'Work/dist/new.js']);
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/dist/old.js', 'Work/dist/theirs.js']);

	// A restart meanwhile forgets nothing of what it left alone.
	await offline(agent);
	ignoring = false;
	await online(agent);
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/dist/theirs.js')).toBe('theirs');
	expect(agent.fs.text('Work/dist/old.js')).toBe('two');
	expect(await onServer(laptop)).toContain('Work/dist/new.js');
});

test('a person’s new file the server still keeps back comes by itself once shared, ignored until then or not, here or away', async () => {
	// Word of the person's last edits, which a new file waits for, is held back until the test lets it go.
	const held: (() => void)[] = [];
	const socket = (url: string) => {
		const ws = new WebSocket(url);
		const send = ws.send.bind(ws);
		ws.send = (data) => void (typeof data === 'string' && data.includes('"t":"mark"') ? held.push(() => send(data)) : send(data as string));
		return ws as unknown as SocketLike;
	};
	world = new World();
	const laptop = await world.setup('Ada', { socket });
	await online(laptop);
	await until(() => laptop.engine.connected);
	laptop.fs.put('Work/a.md', 'a\n');
	await world.settle(2);
	let ignoring = true;
	const agent = await agentOf(laptop, { ignored: (path) => ignoring && path.startsWith('Work/dist'), deleteBrake: BRAKE });
	await until(() => agent.engine.connected);

	for (const [name, away] of [['one.js', false], ['two.js', true]] as const) {
		const path = `Work/dist/${name}`;
		ignoring = true;
		laptop.fs.put(path, name);
		await laptop.engine.syncNow();
		await until(() => held.length > 0);
		world.server.advance(31_000);
		// The machine reads past the upload without being told of it: there is nothing to remember.
		expect((await agent.engine.flush()).done).toBe(true);
		await offline(agent);
		ignoring = false;
		if (!away) {
			await online(agent);
			await agent.engine.syncNow();
			await until(() => agent.engine.connected);
		}
		expect(await onServer(laptop)).toContain(path);
		expect(await onServer(agent)).not.toContain(path);
		expect(agent.fs.text(path)).toBeUndefined();

		for (const go of held.splice(0)) go();
		await shared(agent, path);
		// Nobody asks for a pass: the server's log tells the machine of it now.
		if (away) await online(agent);
		await until(() => agent.fs.text(path) === name);
	}
});

// ── What may go up ──

test('a file told to wait stays here untold as a failure, whichever way it would go, and goes once it may', async () => {
	const laptop = await laptopWith({ 'Work/note.md': 'one\n', 'Work/data.txt': 'one\n', 'Work/quiet.md': 'quiet\n' });
	const g = gate();
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	expect(g.asked).toEqual([]);

	g.answer = () => 'wait';
	const paths = ['Work/note.md', 'Work/data.txt', 'Work/new.md', 'Work/new.txt', 'Work/more.csv'];
	for (const path of paths) agent.fs.put(path, `${path} edited\n`);
	// By a pass (new files in a batch), then by vault events, one and a burst.
	await agent.engine.syncNow();
	for (const path of paths) agent.engine.fileChanged(path);
	await agent.engine.idle();
	expect(await onServer(laptop)).toEqual(['Work/data.txt', 'Work/note.md', 'Work/quiet.md']);
	expect(agent.engine.progress.incomplete.failed).toBe(0);
	expect(agent.engine.heldHere().map((h) => [h.path, h.kind])).toEqual([...paths].sort().map((p) => [p, 'wait']));
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/note.md')).toBe('one\n');

	g.answer = () => 'send';
	expect(await agent.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	await laptop.engine.syncNow();
	for (const path of paths) expect(laptop.fs.text(path)).toBe(`${path} edited\n`);
	// Never about a file that is as last synced.
	expect(g.asked).not.toContain('Work/quiet.md');
});

test('it is asked about content alone: not for a delete, a move, or a file touched without a change', async () => {
	const laptop = await laptopWith({ 'Work/a.txt': 'a', 'Work/b.txt': 'b', 'Work/c.md': 'c\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	await Bun.sleep(5);
	agent.fs.put('Work/a.txt', 'a');
	agent.fs.files.delete('Work/b.txt');
	await agent.fs.rename('Work/c.md', 'Work/moved.md');
	agent.engine.fileRenamed('Work/c.md', 'Work/moved.md');
	await agent.engine.syncNow();
	expect(g.asked).toEqual([]);
	expect(await onServer(laptop)).toEqual(['Work/a.txt', 'Work/moved.md']);
});

test('a move nobody saw, made while it was off or out of reach, is a move: the same file, and not counted as deleted', async () => {
	const files = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Work/in/${i}.md`, `note ${i}\n`]));
	const laptop = await laptopWith({ ...files, 'Work/data.txt': 'data' });
	let reachable = true;
	const flaky = ((url: string, init?: RequestInit) => (reachable ? fetch(url, init) : Promise.reject(new TypeError('out of reach')))) as typeof fetch;
	const agent = await agentOf(laptop, { deleteBrake: BRAKE }, { options: { fetch: flaky } });
	const ids = async () => Object.fromEntries((await laptop.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]));
	const before = await ids();
	const paused = heard(agent, 'paused');

	await offline(agent);
	for (const path of Object.keys(files)) await agent.fs.rename(path, path.replace('/in/', '/out/'));
	await online(agent);
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	const after = await ids();
	for (const path of Object.keys(files)) expect([path, after[path.replace('/in/', '/out/')], path in after]).toEqual([path, before[path], false]);

	// Told of it by its own vault, but with no way to say so then.
	reachable = false;
	await agent.fs.rename('Work/data.txt', 'Work/moved.txt');
	agent.engine.fileRenamed('Work/data.txt', 'Work/moved.txt');
	await agent.engine.idle();
	await agent.engine.syncNow();
	reachable = true;
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	expect((await ids())['Work/moved.txt']).toBe(before['Work/data.txt']);
	expect(paused).toEqual([]);
	expect((await laptop.engine.api.deletedFiles()).map((f) => f.path)).toEqual([]);
});

test('a note edited here while told to wait, and elsewhere meanwhile, loses neither side and sends nothing early', async () => {
	const laptop = await laptopWith({ 'Work/note.md': 'first\n\nmiddle\n\nlast\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	agent.fs.put('Work/note.md', 'first of the agent\n\nmiddle\n\nlast\n');
	await agent.engine.syncNow();
	laptop.fs.put('Work/note.md', 'first\n\nmiddle\n\nlast of the person\n');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/note.md')).toBe('first of the agent\n\nmiddle\n\nlast\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/note.md')).toBe('first\n\nmiddle\n\nlast of the person\n');

	g.answer = () => 'send';
	expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	const both = 'first of the agent\n\nmiddle\n\nlast of the person\n';
	expect([agent.fs.text('Work/note.md'), laptop.fs.text('Work/note.md')]).toEqual([both, both]);
	expect(agent.events.filter((e) => e.type === 'conflict')).toEqual([]);
});

test('a note renamed elsewhere while its edit waits here can still be deleted here', async () => {
	const laptop = await laptopWith({ 'Work/n.md': 'n\n', 'Work/other.md': 'other\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	agent.fs.put('Work/n.md', 'n, edited\n');
	await laptop.fs.rename('Work/n.md', 'Work/m.md');
	laptop.engine.fileRenamed('Work/n.md', 'Work/m.md');
	await laptop.engine.idle();
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual({ 'Work/m.md': 'n, edited\n', 'Work/other.md': 'other\n' });
	agent.fs.files.delete('Work/m.md');
	await agent.engine.syncNow();
	expect(await onServer(laptop)).toEqual(['Work/other.md']);
	expect(filesOn(agent)).toEqual({ 'Work/other.md': 'other\n' });
});

test('a text file merged with someone’s change while it waits is merged here alone until it may go', async () => {
	const laptop = await laptopWith({ 'Work/data.txt': 'first\n\nmiddle\n\nlast\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	agent.fs.put('Work/data.txt', 'first of the agent\n\nmiddle\n\nlast\n');
	laptop.fs.put('Work/data.txt', 'first\n\nmiddle\n\nlast of the person\n');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	const both = 'first of the agent\n\nmiddle\n\nlast of the person\n';
	expect(agent.fs.text('Work/data.txt')).toBe(both);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/data.txt')).toBe('first\n\nmiddle\n\nlast of the person\n');
	g.answer = () => 'send';
	expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/data.txt')).toBe(both);
});

test('a property written into a placeholder that must wait goes later, its note’s body there once', async () => {
	const laptop = await laptopWith({ 'Work/a.md': '---\nstatus: open\n---\nbody\n', 'Work/b.md': '---\nstatus: open\n---\nbody\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing }, { keep: [] });
	await until(() => agent.engine.connected);
	await agent.engine.setDeviceMode('Work', 'demand');
	for (const path of ['Work/a.md', 'Work/b.md']) agent.fs.put(path, '---\nstatus: done\n---\n');
	await agent.engine.syncNow();
	// One left a placeholder, the other asked for meanwhile.
	expect(agent.fs.text('Work/a.md')).toBe('---\nstatus: done\n---\n');
	await agent.engine.downloadNow('Work/b.md');
	await agent.engine.syncNow();
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Work/a.md'), laptop.fs.text('Work/b.md')]).toEqual(Array(2).fill('---\nstatus: open\n---\nbody\n'));
	g.answer = () => 'send';
	expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	const done = '---\nstatus: done\n---\nbody\n';
	expect([agent.fs.text('Work/a.md'), agent.fs.text('Work/b.md')]).toEqual([done, done]);
	expect([laptop.fs.text('Work/a.md'), laptop.fs.text('Work/b.md')]).toEqual([done, done]);
});

test('content that may never go is told once per content, listed by flush, and goes when it changes', async () => {
	const laptop = await laptopWith({ 'Work/note.md': 'fine\n' });
	const secret = async (path: string) => (await agent.fs.readText(path)).includes('SECRET');
	const outgoing = async (path: string): Promise<Outgoing> => ((await secret(path)) ? { refuse: 'It holds a login.' } : 'send');
	const agent: AgentDevice = await agentOf(laptop, { outgoing });
	const told = heard(agent, 'held-back');
	agent.fs.put('Work/key.txt', 'SECRET 1');
	agent.fs.put('Work/note.md', 'fine\nSECRET\n');
	const report = await agent.engine.flush();
	expect(report).toEqual({
		done: false,
		waiting: [],
		refused: [
			{ path: 'Work/key.txt', why: 'It holds a login.' },
			{ path: 'Work/note.md', why: 'It holds a login.' }
		],
		moves: [],
		stopped: null
	});
	await agent.engine.syncNow();
	agent.fs.put('Work/key.txt', 'SECRET 1');
	await agent.engine.syncNow();
	expect(told.map((t) => t.path).sort()).toEqual(['Work/key.txt', 'Work/note.md']);
	// (Of another length: saved again within the same millisecond, a file as long as before looks untouched.)
	agent.fs.put('Work/key.txt', 'SECRET two');
	await agent.engine.syncNow();
	expect(told).toHaveLength(3);
	const heardThere = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(laptop.info.deviceId)));
	expect(heardThere).not.toContain('SECRET');

	agent.fs.put('Work/key.txt', 'nothing in it');
	agent.fs.put('Work/note.md', 'fine\nand more\n');
	expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/key.txt')).toBe('nothing in it');
	expect(laptop.fs.text('Work/note.md')).toBe('fine\nand more\n');
});

// ── flush ──

test('flush waits for a file to be quiet, and says so when its time is up first', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	agent.fs.put('Work/log.txt', 'line 1');
	const early = await agent.engine.flush({ waitMs: 0 });
	expect(early).toEqual({ done: false, waiting: [{ path: 'Work/log.txt', why: 'Something is still writing to it.' }], refused: [], moves: [], stopped: null });

	setTimeout(() => (g.answer = () => 'send'), 700);
	expect((await agent.engine.flush({ waitMs: 20_000 })).done).toBe(true);
	expect(await onServer(laptop)).toContain('Work/log.txt');
}, 30_000);

test('flush is never done for a file the workspace may not write, or a note put back to the server’s text', async () => {
	const laptop = await laptopWith({ 'Read/theirs.md': 'theirs\n', 'Read/data.txt': 'theirs' });
	const agent = await agentOf(laptop, {}, { keep: ['Work', 'Read'] });
	agent.fs.put('Read/mine.md', 'mine\n');
	agent.fs.put('Read/mine.txt', 'mine');
	const first = await agent.engine.flush();
	expect([first.done, first.stopped, first.refused.map((f) => f.path)]).toEqual([false, null, ['Read/mine.md', 'Read/mine.txt']]);
	// Known to be refused by now, and still said.
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/mine.md', 'Read/mine.txt']);

	agent.fs.files.delete('Read/mine.md');
	agent.fs.files.delete('Read/mine.txt');
	agent.fs.put('Read/theirs.md', 'changed here\n');
	const second = await agent.engine.flush();
	expect([second.done, second.refused.map((f) => f.path)]).toEqual([false, ['Read/theirs.md']]);
	expect(agent.fs.text('Read/theirs.md')).toBe('theirs\n');
	expect(agent.fs.text('.oxidian/unsaved/Read/theirs.md')).toBe('changed here\n');
	expect((await agent.engine.flush()).done).toBe(true);
});

test('flush offline, at the server’s limits, and cut short says which, and is not done', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	let answer: 'ok' | 'down' | 'limited' = 'ok';
	const net = (async (url: string, init?: RequestInit) => {
		if (answer === 'down') throw new TypeError('no network');
		if (answer === 'limited') return new Response('{"error":"rate-limited"}', { status: 429, headers: { 'content-type': 'application/json' } });
		return fetch(url, init);
	}) as typeof fetch;
	const agent = await agentOf(laptop, {}, { options: { fetch: net } });
	agent.fs.put('Work/b.md', 'b\n');
	answer = 'down';
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'offline' });
	answer = 'limited';
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'limited' });
	answer = 'ok';
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	await offline(agent);
	expect((await agent.engine.flush()).done).toBe(false);
});

test('flush has the server answer for an open note’s edits, whatever became of them on the socket', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	let dropping = false;
	// A socket that swallows the edits it's given, as one that died a moment ago does.
	const socket = (url: string) => {
		const ws = new WebSocket(url);
		const send = ws.send.bind(ws);
		ws.send = (data) => void (dropping && typeof data !== 'string' ? 0 : send(data as string));
		return ws as unknown as SocketLike;
	};
	const agent = await agentOf(laptop, {}, { options: { socket } });
	await until(() => agent.engine.connected);
	const live = (await agent.engine.openNote('Work/a.md'))!;
	dropping = true;
	live.text.insert(0, 'typed: ');
	expect(await agent.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/a.md')).toBe('typed: a\n');
	live.close();
	await agent.engine.idle();
});

test('a note’s edit the server’s limit stopped is said, and isn’t tried over and over', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	let limited = 0;
	const net = (async (url: string, init?: RequestInit) => {
		if (init?.method !== 'POST' || !/\/notes\/[^/]+$/.test(url)) return fetch(url, init);
		limited++;
		return new Response('{"error":"rate-limited"}', { status: 429, headers: { 'content-type': 'application/json' } });
	}) as typeof fetch;
	const agent = await agentOf(laptop, {}, { options: { fetch: net } });
	agent.fs.put('Work/a.md', 'a, changed\n');
	const report = await agent.engine.flush();
	expect([report.done, report.stopped, report.waiting.map((f) => f.path)]).toEqual([false, 'limited', ['Work/a.md']]);
	expect(limited).toBeLessThan(10);
	expect(laptop.fs.text('Work/a.md')).toBe('a\n');
});

test('unsent lists what a pass would send and delete, and asks the server nothing', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/c.md': 'c\n' });
	let requests = 0;
	const counted = ((url: string, init?: RequestInit) => (requests++, fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { deleteBrake: BRAKE }, { options: { fetch: counted } });
	await until(() => agent.engine.connected);
	await agent.engine.syncNow();
	expect(await agent.engine.unsent()).toEqual({ waiting: [], refused: [], moves: [], missing: [] });
	const before = requests;
	agent.fs.put('Work/a.md', 'changed\n');
	agent.fs.put('Work/new.txt', 'new');
	agent.fs.files.delete('Work/b.txt');
	const unsent = await agent.engine.unsent();
	expect([unsent.waiting.map((f) => f.path), unsent.refused, unsent.missing]).toEqual([['Work/a.md', 'Work/new.txt'], [], ['Work/b.txt']]);
	expect(requests).toBe(before);
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.txt', 'Work/c.md']);
});

// ── Deletes ──

test('deleting a kept folder whole is asked about, and one file of it isn’t', async () => {
	const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Work/${i}.txt`, `${i}`]));
	const laptop = await laptopWith(files);
	const agent = await agentOf(laptop, { deleteBrake: BRAKE });
	const paused = heard(agent, 'paused');
	agent.fs.files.delete('Work/0.txt');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toHaveLength(11);

	for (const path of Object.keys(files)) agent.fs.files.delete(path);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(paused).toEqual([{ reason: 'delete-brake', deletes: 11 }]);
	expect(await onServer(laptop)).toHaveLength(11);
	// Not fetched again either: the agent said nothing yet.
	expect(Object.keys(filesOn(agent))).toEqual([]);
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: true, stopped: null });
	expect(await onServer(laptop)).toEqual([]);
});

test('deletes are allowed for that pass alone, also when it never got to them', async () => {
	const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Work/${i}.txt`, `${i}`]));
	const laptop = await laptopWith(files);
	let down = false;
	const net = ((url: string, init?: RequestInit) => (down ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { deleteBrake: BRAKE }, { options: { fetch: net } });
	for (const path of Object.keys(files)) agent.fs.files.delete(path);
	down = true;
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: false, stopped: 'offline' });
	down = false;
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toHaveLength(12);
});

test('files reported deleted one by one are counted together', async () => {
	const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Work/${i}.txt`, `${i}`]));
	const laptop = await laptopWith(files);
	const agent = await agentOf(laptop, { deleteBrake: BRAKE });
	const paused = heard(agent, 'paused');
	for (const path of Object.keys(files)) {
		agent.fs.files.delete(path);
		agent.engine.fileDeleted(path);
		await Bun.sleep(2);
	}
	await until(() => paused.length > 0, 15_000);
	expect(await onServer(laptop)).toHaveLength(12);
}, 30_000);

test('the only file of a machine deleted here is deleted; a folder taken away with its mark is asked about', async () => {
	const laptop = await laptopWith({ 'Work/only.md': 'only\n', 'Work/other/a.md': 'a\n' });
	const agent = await agentOf(laptop, { deleteBrake: BRAKE }, { keep: ['Work/only.md'] });
	agent.fs.files.delete('Work/only.md');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Work/other/a.md']);

	await agent.engine.setDeviceMode('Work/other', 'keep');
	expect(Object.keys(filesOn(agent))).toEqual(['Work/other/a.md']);
	await agent.engine.idle();
	agent.fs.files.clear();
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toEqual(['Work/other/a.md']);
});

test('choosing to keep nothing of a folder that was deleted here forgets it, and never deletes it in the vault', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b' });
	const agent = await agentOf(laptop, { deleteBrake: BRAKE });
	agent.fs.files.delete('Work/a.md');
	agent.fs.files.delete('Work/b.txt');
	expect((await agent.engine.setDeviceMode('Work', 'skip')).kept).toEqual([]);
	await agent.engine.syncNow();
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.txt']);
	await agent.engine.setDeviceMode('Work', 'keep');
	expect(agent.fs.text('Work/a.md')).toBe('a\n');
	expect(agent.fs.text('Work/b.txt')).toBe('b');
});

// ── What it may see changes ──

test('a workspace given fewer folders loses their files here, its unsent edits kept aside; given more, they come', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Read/c.md': 'c\n', 'Later/d.md': 'd\n', 'Later/e.txt': 'e' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const g = gate();
	const agent = await agentOf(laptop, { outgoing: g.outgoing }, { made, keep: ['Work', 'Read', 'Later'] });
	expect(Object.keys(filesOn(agent)).sort()).toEqual(['Read/c.md', 'Work/a.md', 'Work/b.txt']);
	g.answer = () => 'wait';
	agent.fs.put('Work/a.md', 'a, and more\n');
	agent.fs.put('Work/b.txt', 'b, and more');
	await agent.engine.syncNow();

	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'read' }, { path: 'Later', level: 'read' }] });
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual({
		'.oxidian/unsaved/Work/a.md': 'a, and more\n',
		'.oxidian/unsaved/Work/b.txt': 'b, and more',
		'Later/d.md': 'd\n',
		'Later/e.txt': 'e',
		'Read/c.md': 'c\n'
	});
	// And nothing of it was deleted for its person.
	expect(await onServer(laptop)).toEqual(['Later/d.md', 'Later/e.txt', 'Read/c.md', 'Work/a.md', 'Work/b.txt']);
});

test('what it owes after its folders changed is done after a crash in the middle', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Read/c.md': 'c\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	let failing = false;
	const net = ((url: string, init?: RequestInit) => (failing && url.endsWith('/snapshot') ? Promise.reject(new TypeError('cut off')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, {}, { made, keep: ['Work', 'Read'], options: { fetch: net } });
	failing = true;
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'read' }] });
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/a.md')).toBe('a\n');
	expect((await agent.engine.flush()).done).toBe(false);
	await offline(agent);
	failing = false;
	await online(agent);
	await agent.engine.syncNow();
	expect(Object.keys(filesOn(agent))).toEqual(['Read/c.md']);
});

// ── Signed out, and the same machine under a new id ──

test('a workspace that ends stops the engine: one event, no more requests, its files left alone', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	let requests = 0;
	const counted = ((url: string, init?: RequestInit) => (requests++, fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { poll: { activeMs: 20, idleMs: 20 } }, { made, options: { fetch: counted } });
	const ended = heard(agent, 'signed-out');
	await new AgentApi(laptop.engine.api).end(made.agent.agentId);
	agent.fs.put('Work/new.md', 'new\n');
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'signed-out' });
	await until(() => ended.length > 0);
	const after = requests;
	agent.engine.fileChanged('Work/new.md');
	agent.engine.nudge();
	await agent.engine.syncNow();
	await Bun.sleep(150);
	expect(requests).toBe(after);
	expect(ended).toEqual([{ code: 'agent-ended' }]);
	expect(filesOn(agent)).toEqual({ 'Work/a.md': 'a\n', 'Work/new.md': 'new\n' });
	expect(await onServer(laptop)).toEqual(['Work/a.md']);
});

test('a workspace that ends while nothing happens is noticed all the same', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const agent = await agentOf(laptop, { poll: { activeMs: 50, idleMs: 50 } }, { made });
	const ended = heard(agent, 'signed-out');
	await until(() => agent.engine.connected);
	await new AgentApi(laptop.engine.api).newKey(made.agent.agentId);
	await until(() => ended.length > 0);
	expect(ended).toEqual([{ code: 'unauthorized' }]);
	expect(filesOn(agent)).toEqual({ 'Work/a.md': 'a\n' });
});

test('a machine the server gave a new id carries on in its folder and store; any other device’s store is refused', async () => {
	const laptop = await laptopWith({ 'Work/note.md': 'one\n\ntwo\n', 'Read/c.md': 'c\n', 'Read/d.txt': 'd' });
	const made = await makeAgent(laptop, 'Claude', WORK);
	const [fs, store] = [new MemoryFs(), new MemoryStore()];
	const first = await agentOf(laptop, {}, { made, options: { fs, store } });
	await first.engine.setDeviceMode('Read/c.md', 'keep');
	await first.engine.setDeviceMode('Work', 'skip');
	await first.engine.setDeviceMode('Work', 'keep');
	await offline(first);
	fs.put('Work/note.md', 'one\n\ntwo, changed while away\n');
	laptop.fs.put('Work/note.md', 'one, by the person\n\ntwo\n');
	await laptop.engine.syncNow();

	const again = (more: Partial<Ports>) => joinAgent(world, made, ['Work', 'Read'], { fs, store, agent: more as JoinOptions['agent'] });
	expect(await again({}).catch((e: unknown) => e)).toBeInstanceOf(StoreOfAnotherDevice);
	const second = await again({ formerDevice: first.info.deviceId });
	expect(second.info.deviceId).not.toBe(first.info.deviceId);
	expect((await second.engine.flush()).done).toBe(true);
	// Its own choices stand (the join's would bring the rest of `Read`), and both edits are in the note.
	expect(filesOn(second)).toEqual({ 'Read/c.md': 'c\n', 'Work/note.md': 'one, by the person\n\ntwo, changed while away\n' });
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/note.md')).toBe('one, by the person\n\ntwo, changed while away\n');
});

// ── What it keeps ──

test('started again, it keeps what was chosen since it joined, and choices aren’t applied twice', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/deep/b.md': 'b\n', 'Read/c.md': 'c\n', 'Read/d.txt': 'd' });
	const agent = await agentOf(laptop);
	await agent.engine.setDeviceMode('Work/deep', 'skip');
	await agent.engine.setDeviceMode('Read/c.md', 'keep');
	const kept = agent.engine.deviceModes();
	await offline(agent);
	await online(agent);
	await agent.engine.syncNow();
	expect(agent.engine.deviceModes()).toEqual(kept);
	expect(Object.keys(filesOn(agent)).sort()).toEqual(['Read/c.md', 'Work/a.md']);

	await agent.engine.setDeviceMode('', 'keep');
	// `Work/deep` has a choice of its own, which stays nearer than the whole vault's.
	expect(Object.keys(filesOn(agent)).sort()).toEqual(['Read/c.md', 'Read/d.txt', 'Work/a.md']);
	await agent.engine.setDeviceMode('', 'skip');
	// Again as after joining, "nothing" with its exceptions.
	expect(Object.keys(filesOn(agent)).sort()).toEqual(['Read/c.md', 'Work/a.md']);
	expect(await onServer(laptop)).toHaveLength(4);
});

test('keeping nothing of the vault goes with placeholders for a folder, which come down when asked', async () => {
	const laptop = await laptopWith({ 'Work/a.md': '---\nstatus: open\n---\nbody\n', 'Work/b.txt': 'b', 'Read/c.md': 'c\n' });
	const agent = await agentOf(laptop, {}, { keep: [] });
	await until(() => agent.engine.connected);
	await agent.engine.setDeviceMode('Work', 'demand');
	expect(filesOn(agent)).toEqual({ 'Work/a.md': '---\nstatus: open\n---\n', 'Work/b.txt': '' });
	laptop.fs.put('Work/later.txt', 'later');
	laptop.fs.put('Read/later.txt', 'later');
	await laptop.engine.syncNow();
	for (const path of ['Work/later.txt', 'Read/later.txt']) await shared(agent, path);
	await agent.engine.syncNow();
	expect(filesOn(agent)['Work/later.txt']).toBe('');
	expect(Object.keys(filesOn(agent))).not.toContain('Read/later.txt');
	expect(await agent.engine.downloadNow('Work/a.md')).toBe(true);
	expect(agent.fs.text('Work/a.md')).toContain('body');
	expect(await agent.engine.flush()).toMatchObject({ done: true });

	// The whole vault on demand: the rest arrives as placeholders too, and nothing of it reads as an edit or a delete.
	await agent.engine.setDeviceMode('', 'demand');
	expect([filesOn(agent)['Read/later.txt'], filesOn(agent)['Read/c.md']]).toEqual(['', '']);
	expect(await agent.engine.flush()).toMatchObject({ done: true });
	expect(await agent.engine.unsent()).toEqual({ waiting: [], refused: [], moves: [], missing: [] });
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Read/c.md'), laptop.fs.text('Read/later.txt')]).toEqual(['c\n', 'later']);
	expect(await onServer(laptop)).toHaveLength(5);
});

test('a file with something unsent stays when its folder is dropped, says so, and goes once it’s sent', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/c.txt': 'c' });
	const g = gate(() => 'wait');
	const agent = await agentOf(laptop, { outgoing: g.outgoing });
	agent.fs.put('Work/a.md', 'a, edited\n');
	agent.fs.put('Work/b.txt', 'b, edited');
	const result = await agent.engine.setDeviceMode('Work', 'skip');
	expect(result.removed).toEqual(['Work/c.txt']);
	expect(result.kept.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
		{ path: 'Work/a.md', reason: 'unsent' },
		{ path: 'Work/b.txt', reason: 'unsent' }
	]);
	expect(filesOn(agent)).toEqual({ 'Work/a.md': 'a, edited\n', 'Work/b.txt': 'b, edited' });
	g.answer = () => 'send';
	expect((await agent.engine.flush()).done).toBe(true);
	await agent.engine.syncNow();
	expect(filesOn(agent)).toEqual({});
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Work/a.md'), laptop.fs.text('Work/b.txt')]).toEqual(['a, edited\n', 'b, edited']);
});

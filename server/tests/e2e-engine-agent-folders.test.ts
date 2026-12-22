import { afterEach, expect, test } from 'bun:test';
import { SyncError, type Claim, type FoldersState } from '@oxidian/protocol';
import type { EngineEvents, SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * Exact folders, claims, and a machine without a socket, as the engine meets them. The server's own answers for folders
 * are set by hand here (`folders`), so this grades the engine alone; how the server decides them is its own suites'.
 */
let world: World;
afterEach(() => world.stop());

/** The server's folder state as the test says: what `GET folders` answers, and what a write is refused for. */
function folders(state: Partial<FoldersState>): void {
	const core = world.server.core(world.vault);
	const all: FoldersState = { exact: [], claims: [], ...state };
	const inside = (path: string, folder: string) => path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
	Object.assign(core.folderState, {
		state: () => all,
		isExact: (path: string) => all.exact.some((f) => inside(path, f)),
		beforeWrite(reader: { agent?: unknown }, _device: string | null, path: string, kind: string) {
			if (kind === 'note' && all.exact.some((f) => inside(path, f))) throw new SyncError('bad-request');
			const claim = reader.agent && all.claims.find((c) => inside(path, c.folder));
			if (claim) throw new SyncError('claimed', undefined, claim);
		}
	});
}

/** Tells every device the folders changed, as the server does after a change. */
function nudge(what: 'agents' | 'folders'): void {
	const core = world.server.core(world.vault) as unknown as { nudged: Map<string, number>; nudge(what: string, person?: string): void };
	core.nudged.clear();
	core.nudge(what);
}

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const all: EngineEvents[K][] = [];
	d.engine.on(event, (value) => all.push(value));
	return all;
}

async function twoDevices(): Promise<[TestDevice, TestDevice]> {
	world = new World();
	const a = await world.setup('Ada');
	await online(a);
	const b = await world.join(await a.engine.api.invite('device'), 'Ada 2', 'other');
	await online(b);
	await until(() => a.engine.connected && b.engine.connected);
	return [a, b];
}

const kinds = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.kind]));
const texts = (d: TestDevice, folder: string) => [...d.fs.files.keys()].filter((p) => p.startsWith(`${folder}/`)).map((p) => d.fs.text(p)!).sort();

// ── Exact folders ──

test('a .md made in an exact folder is a whole file on every device, and one from before stays a live note', async () => {
	const [a, b] = await twoDevices();
	a.fs.put('Logs/before.md', 'live\n');
	await world.settle(2);
	const changed = heard(a, 'folders-changed');
	folders({ exact: ['Logs'] });
	nudge('folders');
	await until(() => changed.length > 0);
	expect(changed[0].exact).toEqual(['Logs']);
	a.fs.put('Logs/one.md', 'made by a pass\n');
	a.fs.put('Logs/two.md', 'and in a batch\n');
	a.fs.put('Else/three.md', 'live\n');
	await a.engine.syncNow();
	a.fs.put('logs/four.md', 'by its event\n');
	a.engine.fileCreated('logs/four.md', 13);
	await a.engine.idle();
	expect(await kinds(a)).toEqual({ 'Logs/before.md': 'note', 'Logs/one.md': 'blob', 'Logs/two.md': 'blob', 'Else/three.md': 'note', 'logs/four.md': 'blob' });
	await world.settle(2);
	expect(b.fs.text('Logs/one.md')).toBe('made by a pass\n');
	expect(b.fs.text('logs/four.md')).toBe('by its event\n');
	expect(b.events).toEqual([]);
});

test('a device that hasn’t heard a folder is exact learns it from the refusal, and the note goes up whole', async () => {
	const [a, b] = await twoDevices();
	folders({ exact: ['Logs'] });
	a.fs.put('Logs/one.md', 'one\n');
	await a.engine.syncNow();
	b.fs.put('Logs/two.md', 'two\n');
	b.fs.put('Logs/three.md', 'three\n');
	await b.engine.syncNow();
	expect(await kinds(a)).toEqual({ 'Logs/one.md': 'blob', 'Logs/two.md': 'blob', 'Logs/three.md': 'blob' });
	expect([a.engine.progress.incomplete.failed, b.engine.progress.incomplete.failed]).toEqual([0, 0]);
	expect([...a.events, ...b.events].filter((e) => e.type === 'refused')).toEqual([]);
	// Known from its own store after a restart, before the server is asked.
	await offline(a);
	expect(await a.store.get<string[]>('exact-folders')).toEqual(['Logs']);
});

test('nothing in an exact folder is merged: both changed means both are kept, byte for byte', async () => {
	const [a, b] = await twoDevices();
	// From before the folder was exact, when a text to merge against was kept.
	a.fs.put('Logs/before.txt', 'top\n\nmiddle\n\nend\n');
	await world.settle(2);
	folders({ exact: ['Logs'] });
	nudge('folders');
	await until(() => a.engine.folderState().exact.length > 0 && b.engine.folderState().exact.length > 0);
	a.fs.put('Logs/s.txt', 'top\n\nmiddle\n\nend\n');
	a.fs.put('Logs/s.md', 'top\n\nmiddle\n\nend\n');
	await world.settle(2);
	await offline(b);
	for (const name of ['s.txt', 's.md', 'before.txt']) {
		a.fs.put(`Logs/${name}`, 'top by a\n\nmiddle\n\nend\n');
		b.fs.put(`Logs/${name}`, 'top\n\nmiddle\n\nend by b\n');
	}
	await a.engine.syncNow();
	await online(b);
	await world.settle(4);
	const both = [...Array(3).fill('top\n\nmiddle\n\nend by b\n'), ...Array(3).fill('top by a\n\nmiddle\n\nend\n')];
	expect(texts(a, 'Logs')).toEqual(both);
	expect(texts(b, 'Logs')).toEqual(both);
});

test('a folder that stops being exact merges against what was last agreed, not against a text from before it was exact', async () => {
	const [a, b] = await twoDevices();
	for (const name of ['1.txt', '2.txt']) a.fs.put(`Logs/${name}`, 'back again\n\none\n\ntwo\n');
	await world.settle(2);
	folders({ exact: ['Logs'] });
	nudge('folders');
	await until(() => a.engine.folderState().exact.length > 0 && b.engine.folderState().exact.length > 0);
	// Taken out while the folder is exact: against the text from before, putting it back would read as no change at all.
	for (const name of ['1.txt', '2.txt']) a.fs.put(`Logs/${name}`, 'one\n\ntwo\n');
	await world.settle(2);
	folders({ exact: [] });
	nudge('folders');
	await until(() => a.engine.folderState().exact.length === 0 && b.engine.folderState().exact.length === 0);
	// On the device that got the exact version, then on the one that sent it.
	for (const [name, late, first] of [
		['1.txt', b, a],
		['2.txt', a, b]
	] as const) {
		await offline(late);
		late.fs.put(`Logs/${name}`, 'one\n\ntwo, changed\n');
		first.fs.put(`Logs/${name}`, 'back again\n\none\n\ntwo\n');
		await first.engine.syncNow();
		await online(late);
		await world.settle(4);
		const all = [...a.fs.files.keys()].filter((p) => p.startsWith(`Logs/${name[0]}`)).map((p) => a.fs.text(p)).join('\n');
		for (const line of ['back again', 'two, changed']) expect([name, all.includes(line)]).toEqual([name, true]);
	}
});

test('a whole .md renamed in an exact folder, or with it, stays the same file', async () => {
	const [a, b] = await twoDevices();
	folders({ exact: ['Logs'] });
	a.fs.put('Logs/one.md', 'one\n');
	await a.engine.syncNow();
	const id = a.engine.fileIdOf('Logs/one.md');
	await a.fs.rename('Logs/one.md', 'Logs/day.md');
	a.engine.fileRenamed('Logs/one.md', 'Logs/day.md');
	await a.engine.idle();
	expect(a.engine.fileIdOf('Logs/day.md')).toBe(id);
	folders({ exact: ['Old logs'] });
	await a.fs.rename('Logs/day.md', 'Old logs/day.md');
	a.engine.folderRenamed('Logs', 'Old logs');
	await a.engine.idle();
	expect(a.engine.fileIdOf('Old logs/day.md')).toBe(id);
	expect(a.engine.folderState().exact).toEqual(['Old logs']);
	await world.settle(2);
	expect(b.fs.text('Old logs/day.md')).toBe('one\n');
});

test('a server from before folders were known answers as if none were exact', async () => {
	world = new World();
	const older = ((url: string, init?: RequestInit) => (url.endsWith('/folders') ? Promise.resolve(new Response('not found', { status: 404 })) : fetch(url, init))) as typeof fetch;
	const a = await world.setup('Ada', { fetch: older });
	await online(a);
	await until(() => a.engine.connected);
	a.fs.put('Logs/one.md', 'one\n');
	await a.engine.syncNow();
	expect(await kinds(a)).toEqual({ 'Logs/one.md': 'note' });
	expect(a.events).toEqual([]);
});

test('its person’s devices hear when an agent did something', async () => {
	const [a] = await twoDevices();
	const changed = heard(a, 'agents-changed');
	nudge('agents');
	await until(() => changed.length > 0);
	expect(changed).toEqual([{}]);
});

// ── Claims ──

const claim = (folder: string): Claim => ({ folder, agentId: 'other-agent', name: 'Codex', color: '#112233', machine: 'cloud-9', mine: false, since: 1, until: Date.now() + 300_000 });

test('files in a folder another machine holds wait, told once, and go when it’s free; its person is never held back', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put('Work/Log/old.txt', 'old');
	laptop.fs.put('Work/Log/old.md', 'old\n');
	laptop.fs.put('Work/Log/gone.txt', 'gone');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work']);
	await agent.engine.syncNow();
	await until(() => agent.engine.connected);
	folders({ claims: [claim('Work/Log')] });

	const refused = heard(agent, 'refused');
	agent.fs.put('Work/Log/old.txt', 'old, edited');
	agent.fs.put('Work/Log/old.md', 'old, edited\n');
	agent.fs.put('Work/Log/new.txt', 'new');
	agent.fs.put('Work/Log/new.md', 'new\n');
	agent.fs.put('Work/free.md', 'free\n');
	agent.fs.files.delete('Work/Log/gone.txt');
	const report = await agent.engine.flush();
	expect([report.done, report.stopped, report.refused]).toEqual([false, null, []]);
	expect(report.waiting.map((f) => f.path)).toEqual(['Work/Log/gone.txt', 'Work/Log/new.md', 'Work/Log/new.txt', 'Work/Log/old.md', 'Work/Log/old.txt']);
	expect(report.waiting[0].why).toContain('Codex');
	expect(agent.engine.progress.incomplete.failed).toBe(0);
	await agent.engine.flush();
	expect(refused.map((r) => [r.path, r.code, r.claim?.name]).sort()).toEqual(report.waiting.map((f) => [f.path, 'claimed', 'Codex']));

	laptop.fs.put('Work/Log/old.txt', 'the person’s');
	await laptop.engine.syncNow();
	expect(laptop.events).toEqual([]);

	folders({});
	nudge('folders');
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle(3);
	expect(laptop.fs.text('Work/Log/new.md')).toBe('new\n');
	expect(laptop.fs.text('Work/Log/old.md')).toBe('old, edited\n');
	expect(texts(laptop, 'Work/Log')).toEqual(expect.arrayContaining(['the person’s', 'old, edited', 'new']));
	expect(laptop.fs.text('Work/Log/gone.txt')).toBeUndefined();
});

test('a note’s edit refused for a claim waits in its document, without asking over and over, and goes later', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put('Work/Log/a.md', 'one\n\ntwo\n');
	await world.settle(2);
	let edits = 0;
	const counted = ((url: string, init?: RequestInit) => {
		if (init?.method === 'POST' && /\/notes\/[^/]+$/.test(url)) edits++;
		return fetch(url, init);
	}) as typeof fetch;
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { fetch: counted });
	await agent.engine.syncNow();
	folders({ claims: [claim('Work/Log')] });
	agent.fs.put('Work/Log/a.md', 'one\n\ntwo of the agent\n');
	const report = await agent.engine.flush();
	expect([report.done, report.waiting.map((f) => f.path)]).toEqual([false, ['Work/Log/a.md']]);
	expect(report.waiting[0].why).toContain('Codex');
	expect(edits).toBeLessThan(4);
	laptop.fs.put('Work/Log/a.md', 'one of the person\n\ntwo\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/Log/a.md')).toBe('one of the person\n\ntwo\n');
	folders({});
	expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/Log/a.md')).toBe('one of the person\n\ntwo of the agent\n');
	expect(agent.fs.text('Work/Log/a.md')).toBe('one of the person\n\ntwo of the agent\n');
});

test('deletes the server holds back stop the rest of the pass, and flush says so', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (let i = 0; i < 6; i++) laptop.fs.put(`Work/${i}.txt`, String(i));
	laptop.fs.put('Work/n.md', 'n\n');
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { transfers: 1, agent: { deleteBrake: { share: 1, min: 100 } } });
	await agent.engine.syncNow();
	let asked = 0;
	let held = true;
	Object.assign(world.server.core(world.vault).folderState, {
		beforeWrite(_reader: unknown, _device: unknown, _path: string, kind: string) {
			if (kind !== 'delete' || !held) return;
			asked++;
			throw new SyncError('delete-brake');
		}
	});
	for (const path of [...agent.fs.files.keys()].filter((p) => p.startsWith('Work/'))) agent.fs.files.delete(path);
	agent.fs.put('Work/new.txt', 'new');
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'deletes-refused' });
	expect(asked).toBe(1);
	const there = (await laptop.engine.api.snapshot()).files.map((f) => f.path);
	expect(there).toHaveLength(8);
	held = false;
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	expect((await laptop.engine.api.snapshot()).files.map((f) => f.path)).toEqual(['Work/new.txt']);
});

// ── Without a socket ──

/** Sockets a proxy refuses: each closes at once. */
function refusedSockets() {
	const state = { made: 0, open: (_url: string): SocketLike => {
		state.made++;
		const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
		setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
		return s;
	} };
	return state;
}

/** Real timers, run `speed` times faster, so a quiet hour takes a moment. */
function fast(speed: number) {
	const start = Date.now();
	return {
		now: () => start + (Date.now() - start) * speed,
		after(ms: number, fn: () => void) {
			const t = setTimeout(fn, ms / speed);
			return () => clearTimeout(t);
		}
	};
}

test('without a socket it asks now and then, less often while nothing happens, and still gets everything', async () => {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	laptop.fs.put('Work/a.md', 'a\n');
	await world.settle(2);
	const sockets = refusedSockets();
	const asked: string[] = [];
	const counted = ((url: string, init?: RequestInit) => (asked.push(url.split('?')[0].split('/').pop()!), fetch(url, init))) as typeof fetch;
	const clock = fast(600);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], {
		clock,
		socket: sockets.open,
		fetch: counted,
		agent: { poll: { activeMs: 10_000, idleMs: 60_000 } }
	});
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/a.md')).toBe('a\n');

	const from = clock.now();
	const [before, socketsBefore] = [asked.length, sockets.made];
	await Bun.sleep(3_600_000 / 600);
	const hours = (clock.now() - from) / 3_600_000;
	const reads = asked.slice(before).filter((r) => r === 'changes').length;
	// Once a minute once it's quiet, and the socket hardly ever; an hour of it stays under a hundred requests.
	expect(reads).toBeGreaterThan(40 * hours * 0.5);
	// (Sign-ins aside: this clock runs away from the server's, which says how long a session lasts. Really six an hour.)
	expect(asked.slice(before).filter((r) => r !== 'session').length / hours + 6).toBeLessThan(100);
	expect(sockets.made - socketsBefore).toBeLessThanOrEqual(6);

	laptop.fs.put('Work/b.md', 'b\n');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	await until(() => agent.fs.text('Work/b.md') === 'b\n', 5_000);
	agent.fs.put('Work/c.md', 'c\n');
	expect((await agent.engine.flush()).done).toBe(true);
}, 60_000);

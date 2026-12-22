import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { EngineEvents, SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * One file that can't be read, moved or looked at on an agent's machine fails alone: the rest syncs both ways, `flush` names it, and
 * nothing that was deleted comes back for it.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS = [
	{ path: 'Read', level: 'read' as const },
	{ path: 'Work', level: 'edit' as const }
];
const BRAKE = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };

async function laptopWith(files: Record<string, string>): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Ada');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle(2);
	return laptop;
}

async function agentOf(made: MadeAgent, options: JoinOptions = {}): Promise<AgentDevice> {
	const joined = await joinAgent(world, made, ['Work', 'Read'], { ...options, agent: { deleteBrake: BRAKE, ...options.agent } });
	await joined.engine.syncNow();
	return joined;
}

/** The same machine in a new process: what was on its disk and in its store. */
async function restarted(d: AgentDevice, made: MadeAgent): Promise<AgentDevice> {
	await offline(d);
	return joinAgent(world, made, ['Work', 'Read'], { fs: d.fs, store: d.store, agent: { deleteBrake: BRAKE, formerDevice: d.info.deviceId } as JoinOptions['agent'] });
}

type Failing = 'read' | 'move' | 'look';
/** From now on some files can't be read, or moved and removed, or not even looked at. @returns ends it */
function breaks(d: TestDevice, how: Failing, broken: (path: string) => boolean): () => void {
	const methods = { read: ['readText', 'read'], move: ['rename', 'remove', 'replaceText'], look: ['stat', 'readText', 'read', 'rename', 'remove'] }[how];
	const fs = d.fs as unknown as Record<string, unknown>;
	for (const name of methods) {
		const real = (fs[name] as (...args: unknown[]) => unknown).bind(d.fs);
		const fail = (path: string) => new Error(`${how === 'move' ? 'EBUSY: resource busy or locked' : 'EACCES: permission denied'}, ${name} '${path}'`);
		fs[name] = (path: string, ...rest: unknown[]) => {
			if (!broken(path)) return real(path, ...rest);
			if (name !== 'read') return Promise.reject(fail(path));
			// biome-ignore lint/correctness/useYield: it fails before its first piece
			return (async function* () {
				throw fail(path);
			})();
		};
	}
	return () => {
		for (const name of methods) delete fs[name];
	};
}

const ids = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]).sort());
const onServer = async (d: TestDevice) => Object.keys(await ids(d));
const all = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => path !== '.oxidian/folder-id'));
const visible = (d: TestDevice) => Object.keys(all(d)).filter((path) => !path.startsWith('.oxidian/'));
const aside = (d: TestDevice) => Object.fromEntries(Object.entries(all(d)).flatMap(([path, text]) => (path.startsWith('.oxidian/unsaved/') ? [[path.slice('.oxidian/unsaved/'.length), text]] : [])));
const waiting = async (d: AgentDevice) => {
	const report = await d.engine.flush();
	return { stopped: report.stopped, waiting: report.waiting.map((f) => f.path).sort() };
};
const DONE = { done: true, waiting: [], refused: [], moves: [], stopped: null };

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const list: EngineEvents[K][] = [];
	d.engine.on(event, (value) => list.push(value));
	return list;
}

/** Sockets that never open, as behind a proxy that lets HTTP through alone. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};

test('a new file that can’t be read, of the name of one deleted here, holds up nothing else', async () => {
	const laptop = await laptopWith({ 'Work/x/n.md': 'the text of n\n', 'Work/keep.md': 'keep\n', 'Work/more.md': 'more\n' });
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS));
	const before = await ids(laptop);
	const mend = breaks(agent, 'read', (path) => path === 'Work/1/n.md');
	agent.fs.files.delete('Work/x/n.md');
	agent.fs.put('Work/1/n.md', 'the text of n, longer\n');
	agent.fs.put('Work/up.md', 'up\n');
	laptop.fs.put('Work/down.md', 'down\n');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	for (let i = 0; i < 2; i++) expect(await waiting(agent)).toEqual({ stopped: null, waiting: ['Work/1/n.md'] });
	expect(await onServer(laptop)).toEqual(expect.arrayContaining(['Work/up.md', 'Work/keep.md']));
	expect(agent.fs.text('Work/down.md')).toBe('down\n');
	// It may be that one, so it's taken for it: nothing is deleted.
	expect(Object.values(await ids(laptop))).toContain(before['Work/x/n.md']);
	mend();
	expect(await agent.engine.flush()).toEqual(DONE);
	expect((await ids(laptop))['Work/1/n.md']).toBe(before['Work/x/n.md']);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/1/n.md')).toBe('the text of n, longer\n');
});

test('a copy of a file deleted elsewhere that can’t be read or moved holds up nothing else, and never goes up as a new one', async () => {
	for (const how of ['read', 'move'] as const)
		for (const then of ['goes on', 'starts again'] as const) {
			const label = `${how}, ${then}`;
			const laptop = await laptopWith({
				'Work/a.md': '---\nPrivate: true\n---\nthe zebra plan\n',
				'Work/b.md': '---\nPrivate: true\n---\nthe zebra list\n',
				'Work/c.md': '---\nPrivate: true\n---\nthe zebra notes\n',
				'Work/e.md': '---\nPrivate: true\n---\nthe zebra end\n',
				'Work/f.txt': 'the f',
				'Work/keep.md': 'keep\n',
				'Work/more.md': 'more\n'
			});
			const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
			await online(basia);
			const made = await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true });
			let agent = await agentOf(made);
			const text = (name: string) => laptop.fs.text(`Work/${name}.md`)!;
			const [a, b, c, e] = ['a', 'b', 'c', 'e'].map(text);
			await offline(agent);
			// One moved and written to, one of another kind now, one of two, and two copied before they were removed.
			agent.fs.files.delete('Work/a.md');
			agent.fs.put('Work/New/a.md', `${a}and more\n`);
			await agent.fs.rename('Work/b.md', 'Work/b.txt');
			agent.fs.files.delete('Work/c.md');
			agent.fs.put('Work/1/c.md', `${c}and more\n`);
			agent.fs.put('Work/2/c.md', `${c}and still more\n`);
			agent.fs.files.delete('Work/e.md');
			agent.fs.put('Work/end.md', e);
			agent.fs.files.delete('Work/f.txt');
			agent.fs.put('Work/f2.txt', 'the f');
			agent.fs.put('Work/up.md', 'up\n');
			const copies = ['Work/New/a.md', 'Work/b.txt', 'Work/1/c.md', 'Work/2/c.md', 'Work/end.md', 'Work/f2.txt'];
			for (const name of ['a.md', 'b.md', 'c.md', 'e.md', 'f.txt']) laptop.fs.files.delete(`Work/${name}`);
			await laptop.engine.syncNow();
			laptop.fs.put('Work/down.md', 'down\n');
			await laptop.engine.syncNow();
			world.server.advance(31_000);

			const mend = breaks(agent, how, (path) => copies.includes(path));
			agent = await restarted(agent, made);
			for (let i = 0; i < 2; i++) {
				const report = await waiting(agent);
				expect([label, report.stopped]).toEqual([label, null]);
				expect(report.waiting).toEqual(expect.arrayContaining(copies));
				expect([label, await onServer(laptop)]).toEqual([label, ['Work/down.md', 'Work/keep.md', 'Work/more.md', 'Work/up.md']]);
			}
			expect(agent.fs.text('Work/down.md')).toBe('down\n');
			// Told of one of them, and it can be read or moved again: not before a pass has kept it aside.
			if (then === 'starts again') agent = await restarted(agent, made);
			else for (const path of copies) agent.engine.fileChanged(path);
			await agent.engine.idle();
			mend();
			for (const path of copies) agent.engine.fileChanged(path);
			for (let i = 0; i < 2; i++) await agent.engine.flush();
			expect([label, await agent.engine.flush()]).toEqual([label, DONE]);
			expect([label, aside(agent)]).toEqual([label, { 'Work/1/c.md': `${c}and more\n`, 'Work/2/c.md': `${c}and still more\n`, 'Work/New/a.md': `${a}and more\n`, 'Work/b.txt': b, 'Work/end.md': e, 'Work/f2.txt': 'the f' }]);
			await world.settle(4);
			expect([label, await onServer(laptop)]).toEqual([label, ['Work/down.md', 'Work/keep.md', 'Work/more.md', 'Work/up.md']]);
			expect([label, sentTo(world, basia).includes('zebra')]).toEqual([label, false]);
			if (label !== 'move, starts again') await world.stop();
		}
}, 60_000);

test('a place that can’t be looked at any more, a folder that became a link say, holds up nothing else', async () => {
	const laptop = await laptopWith({ 'Work/x/n.md': 'n\n', 'Work/x/m.md': 'the m\n', 'Work/x/o.txt': 'o', 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS));
	const inside = (path: string) => path.startsWith('Work/x/');
	// One of them moved where it may not be before that, which is still owed.
	await agent.fs.rename('Work/x/m.md', 'Read/m.md');
	agent.engine.fileRenamed('Work/x/m.md', 'Read/m.md');
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/m.md']);
	breaks(agent, 'look', (path) => inside(path) || path === 'Read/m.md');
	const list = agent.fs.list.bind(agent.fs);
	agent.fs.list = async () => (await list()).filter((e) => !inside(e.path) && e.path !== 'Read/m.md');
	laptop.fs.put('Work/x/n.md', 'n of the person\n');
	laptop.fs.files.delete('Work/x/o.txt');
	await laptop.engine.syncNow();
	laptop.fs.put('Work/down.md', 'down\n');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	// Told of in one burst, among others; and one new of the same name.
	agent.fs.put('Work/up.md', 'up\n');
	agent.fs.put('Work/a.md', 'a, edited\n');
	agent.fs.put('Work/New/n.md', 'something else\n');
	for (const path of ['Work/b.md', 'Work/x/n.md', 'Work/up.md', 'Work/a.md', 'Work/New/n.md']) agent.engine.fileChanged(path);
	await agent.engine.idle();
	expect(await onServer(laptop)).toEqual(expect.arrayContaining(['Work/up.md', 'Work/New/n.md']));
	expect(await waiting(agent)).toMatchObject({ stopped: null });
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Work/a.md'), agent.fs.text('Work/down.md')]).toEqual(['a, edited\n', 'down\n']);
	expect(await onServer(laptop)).toEqual(expect.arrayContaining(['Work/x/m.md', 'Work/x/n.md']));
	expect((await agent.engine.unsent()).waiting.map((f) => f.path)).not.toContain('Work/up.md');
});

test('a note asked for again that can’t be written yet is no delete, holds up nothing else, and comes back with its edit', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
	let cut = false;
	const net = ((url: string, init?: RequestInit) => (cut && init?.method === 'POST' && /\/notes\//.test(url) ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS), { fetch: net, socket: noSocket });
	cut = true;
	agent.fs.put('Work/a.md', 'a, and more\n');
	await agent.engine.syncNow();
	for (const path of ['Work/a.md', 'Work/b.txt']) agent.fs.files.delete(path);
	const write = agent.fs.writeText.bind(agent.fs);
	agent.fs.writeText = (path, text) => (path === 'Work/a.md' ? Promise.reject(new Error("EACCES: permission denied, open 'Work/a.md'")) : write(path, text));
	const end = agent.engine.wantBack(['Work']);
	expect((await agent.engine.setDeviceMode('Work', 'keep')).downloaded).toEqual(['Work/b.txt']);
	end();
	agent.fs.put('Work/up.txt', 'up');
	for (let i = 0; i < 2; i++) expect((await waiting(agent)).waiting).toContain('Work/a.md');
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.txt', 'Work/c.md', 'Work/d.md', 'Work/up.txt']);
	agent.fs.writeText = write;
	cut = false;
	await agent.engine.flush();
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(agent.fs.text('Work/a.md')).toBe('a, and more\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/a.md')).toBe('a, and more\n');
});

test('an edit in a removed copy that can’t be kept aside yet stays where it is, and holds up nothing else', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'the b\n', 'Work/c.md': 'c\n' });
	let cut = false;
	const net = ((url: string, init?: RequestInit) => (cut && init?.method === 'POST' && /\/notes\//.test(url) ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS), { fetch: net, socket: noSocket });
	const before = await ids(laptop);
	cut = true;
	agent.fs.put('Work/a.md', 'a, and more\n');
	agent.engine.fileChanged('Work/a.md');
	await agent.engine.idle();
	for (const name of ['a', 'b']) {
		await agent.fs.rename(`Work/${name}.md`, `Read/${name}.md`);
		agent.engine.fileRenamed(`Work/${name}.md`, `Read/${name}.md`);
	}
	await agent.engine.idle();
	for (const name of ['a', 'b']) agent.fs.files.delete(`Read/${name}.md`);
	const write = agent.fs.writeText.bind(agent.fs);
	agent.fs.writeText = (path, text) => (path.startsWith('.oxidian/unsaved/') ? Promise.reject(new Error('ENAMETOOLONG: name too long')) : write(path, text));
	const errors = heard(agent, 'error');
	agent.fs.put('Work/up.txt', 'up');
	for (let i = 0; i < 2; i++) await agent.engine.syncNow();
	expect(errors.filter((e) => e.path === 'Read/a.md').length).toBeGreaterThan(0);
	const now = await ids(laptop);
	expect([now['Work/a.md'], now['Work/b.md'], 'Work/up.txt' in now]).toEqual([before['Work/a.md'], before['Work/b.md'], true]);
	expect(agent.fs.text('Work/b.md')).toBe('the b\n');

	agent.fs.writeText = write;
	await agent.engine.syncNow();
	cut = false;
	await agent.engine.flush();
	expect(aside(agent)).toEqual({ 'Read/a.md': 'a, and more\n' });
	expect(visible(agent)).toEqual(['Work/a.md', 'Work/b.md', 'Work/c.md', 'Work/up.txt']);
	expect(await agent.engine.flush()).toEqual(DONE);
});

test('what isn’t on the server is told of though one file can’t be read, that one included', async () => {
	const laptop = await laptopWith({ 'Work/a.txt': 'a', 'Work/b.txt': 'b', 'Work/app/c.txt': 'c', 'Work/app/d.txt': 'd' });
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS), { agent: { ignored: () => false } });
	for (const path of ['Work/a.txt', 'Work/b.txt', 'Work/app/c.txt', 'Work/app/d.txt']) agent.fs.put(path, `${agent.fs.text(path)}, edited`);
	agent.fs.put('Work/app/.git/HEAD', 'ref: refs/heads/main\n');
	breaks(agent, 'read', (path) => path === 'Work/a.txt' || path === 'Work/app/c.txt');
	expect((await agent.engine.unsent()).waiting.map((f) => f.path)).toEqual(['Work/a.txt', 'Work/b.txt']);
	expect(await agent.engine.changedLeftAlone()).toEqual(['Work/app/c.txt', 'Work/app/d.txt']);
});

test('many files missing here and deleted elsewhere, beside many new ones, are each looked at a few times, not once per pair', async () => {
	const many = 60;
	const laptop = await laptopWith({ ...Object.fromEntries(Array.from({ length: many }, (_, i) => [`Work/P/${i}.md`, `page ${i} of the book\n`])), 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const first = await agentOf(made);
	await offline(first);
	for (let i = 0; i < many; i++) {
		first.fs.files.delete(`Work/P/${i}.md`);
		first.fs.put(`Work/Q/new ${i}.md`, `${i}: words of my own, and enough of them to be longer than any page\n`);
		laptop.fs.files.delete(`Work/P/${i}.md`);
	}
	await laptop.engine.syncNow();
	laptop.engine.confirmDeletes();
	await laptop.engine.syncNow();
	expect(await onServer(laptop)).toEqual(['Work/a.md']);
	let looks = 0;
	const stat = first.fs.stat.bind(first.fs);
	first.fs.stat = (path) => (looks++, stat(path));
	const agent = await restarted(first, made);
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await onServer(laptop)).toHaveLength(many + 1);
	expect(looks).toBeLessThan(many * 30);
});

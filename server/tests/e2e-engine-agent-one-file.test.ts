import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi, type EngineEvents, type SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, olderServer, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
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
async function restarted(d: AgentDevice, made: MadeAgent, options: JoinOptions = {}): Promise<AgentDevice> {
	await offline(d);
	return joinAgent(world, made, ['Work', 'Read'], { ...options, fs: d.fs, store: d.store, agent: { deleteBrake: BRAKE, formerDevice: d.info.deviceId } as JoinOptions['agent'] });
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

for (const [what, again] of [['deleted', false], ['closed to the workspace', false], ['made read-only for it', false], ['deleted', true], ['closed to the workspace', true]] as const)
	test(`a note asked for again that can’t be written yet, and is then ${what}${again ? ' while the program isn’t running' : ''}, doesn’t take the edit in it along: it’s kept aside, and flush says so`, async () => {
		const laptop = await laptopWith({ 'Work/In/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
		let cut = false;
		const net = ((url: string, init?: RequestInit) => (cut && init?.method === 'POST' && /\/notes\//.test(url) ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
		const made = await makeAgent(laptop, 'Claude', FOLDERS);
		let agent = await agentOf(made, { fetch: net, socket: noSocket });
		cut = true;
		agent.fs.put('Work/In/a.md', 'a, and more\n');
		await agent.engine.syncNow();
		agent.fs.files.delete('Work/In/a.md');
		const write = agent.fs.writeText.bind(agent.fs);
		agent.fs.writeText = (path, text) => (path === 'Work/In/a.md' ? Promise.reject(new Error("EACCES: permission denied, open 'Work/In/a.md'")) : write(path, text));
		const end = agent.engine.wantBack(['Work/In/a.md']);
		expect((await agent.engine.setDeviceMode('Work/In/a.md', 'keep')).downloaded).toEqual([]);
		end();
		expect(aside(agent)).toEqual({});

		if (again) await offline(agent);
		if (what === 'deleted') {
			laptop.fs.files.delete('Work/In/a.md');
			await laptop.engine.syncNow();
		} else await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [...FOLDERS, { path: 'Work/In', level: what === 'made read-only for it' ? 'read' : 'hidden' }] });
		cut = false;
		// (The new program knows from its list, before it reads what happened meanwhile, that the note was asked for.)
		if (again) agent = await joinAgent(world, made, ['Work', 'Read'], { fs: agent.fs, store: agent.store, fetch: net, agent: { deleteBrake: BRAKE, formerDevice: agent.info.deviceId } as JoinOptions['agent'] });
		const told = heard(agent, 'unsaved');
		const says = [];
		for (let i = 0; i < 3; i++) says.push(await agent.engine.flush());
		expect(says.flatMap((s) => s.refused)).toEqual([{ path: 'Work/In/a.md', why: expect.stringContaining('.oxidian/unsaved/Work/In/a.md') }]);
		if (!again) expect(told.map((t) => t.path)).toEqual(['Work/In/a.md']);
		expect(aside(agent)).toEqual({ 'Work/In/a.md': 'a, and more\n' });
		// Nothing of it went where it no longer belongs.
		expect((await onServer(laptop)).includes('Work/In/a.md')).toBe(what !== 'deleted');
		if (what !== 'deleted') expect(laptop.fs.text('Work/In/a.md')).toBe('a\n');
	}, 30_000);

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
	// It waits for the next pass, and asks for none itself: there would be no end to them.
	const lists = agent.fs.list.bind(agent.fs);
	let listed = 0;
	agent.fs.list = () => (listed++, lists());
	await Bun.sleep(500);
	expect(listed).toBeLessThan(3);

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

/** A copy of a note that is gone from the vault, which an agent's machine can't keep aside, with what tells who got its text. */
interface Stuck {
	laptop: TestDevice;
	agent: AgentDevice;
	/** Starts the program again; its requests about that note go through `net` (null: as ever). */
	restart(net?: Net): Promise<AgentDevice>;
	/** From now on they do. */
	through(net?: Net): void;
	/** From now on it can be kept aside. */
	mend(): void;
	/** Whether someone it was closed to has its text. */
	leaked(): Promise<boolean>;
}
type Net = (url: string) => Response | null;
/** Where the copy is at first. */
const AT = 'Work/In/b.txt';

/** @param closed - Private from the start, and deleted by its owner; else open, and then closed to the workspace */
async function stuckCopy(closed = true): Promise<Stuck> {
	const laptop = await laptopWith({ 'Work/b.md': closed ? '---\nPrivate: true\n---\nthe zebra list\n' : 'the zebra list\n', 'Work/keep.md': 'keep\n', 'Work/more.md': 'more\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: closed });
	const first = await agentOf(made);
	const { 'Work/b.md': fileId } = await ids(laptop);
	await offline(first);
	await first.fs.rename('Work/b.md', AT);
	if (closed) laptop.fs.files.delete('Work/b.md');
	else laptop.fs.put('Work/b.md', '---\nPrivate: true\n---\nthe zebra list\n');
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	// `.oxidian/unsaved` can't be written, made by root once: whoever works here may still save and move the file.
	const rename = first.fs.rename.bind(first.fs);
	first.fs.rename = (from, to) => (to.startsWith('.oxidian/unsaved/') ? Promise.reject(new Error(`EACCES: permission denied, rename '${from}'`)) : rename(from, to));
	let now: Net | undefined;
	// (And a server that leaves it to the machine what may go up as a new file.)
	const asked = olderServer(((url: string, init?: RequestInit) => (now && url.includes(fileId) ? Promise.resolve().then(() => now?.(url) ?? fetch(url, init)) : fetch(url, init))) as typeof fetch);
	const stuck: Stuck = {
		laptop,
		agent: await restarted(first, made, { fetch: asked }),
		async restart(net) {
			now = net;
			return (stuck.agent = await restarted(stuck.agent, made, { fetch: asked }));
		},
		through: (net) => void (now = net),
		mend: () => void (first.fs.rename = rename),
		async leaked() {
			world.server.advance(31_000);
			await world.settle(2);
			return sentTo(world, basia).includes('zebra');
		}
	};
	expect(await waiting(stuck.agent)).toEqual({ stopped: null, waiting: [AT, 'Work/b.md'] });
	expect((await stuck.agent.engine.unsent()).missing).toEqual([]);
	return stuck;
}

const failing = (answer: () => Response) => (url: string) => (url.includes('/files/') ? answer() : null);
const refusal = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });
async function saves({ agent }: Stuck, at = AT): Promise<void> {
	agent.fs.put(at, `${agent.fs.text(at)}one more line\n`);
	agent.engine.fileChanged(at);
	await agent.engine.idle();
}
async function moves({ agent }: Stuck, from: string, to: string): Promise<void> {
	await agent.fs.rename(from, to);
	agent.engine.fileRenamed(from, to);
	await agent.engine.idle();
}
/** What may happen to it before it can be kept aside. Each says where it is then (nothing: where it was). */
const MEANWHILE: Record<string, (s: Stuck) => Promise<string | void>> = {
	'saved again': (s) => saves(s),
	renamed: async (s) => {
		await moves(s, AT, 'Work/plan.txt');
		return 'Work/plan.txt';
	},
	'saved and renamed at once': async (s) => {
		s.agent.fs.put(AT, `${s.agent.fs.text(AT)}one more line\n`);
		s.agent.engine.fileChanged(AT);
		await moves(s, AT, 'Work/plan.txt');
		return 'Work/plan.txt';
	},
	'its folder renamed': async (s) => {
		s.agent.fs.put(AT, `${s.agent.fs.text(AT)}one more line\n`);
		await s.agent.fs.rename(AT, 'Work/Out/b.txt');
		s.agent.engine.folderRenamed('Work/In', 'Work/Out');
		s.agent.engine.fileChanged('Work/Out/b.txt');
		await s.agent.engine.idle();
		return 'Work/Out/b.txt';
	},
	'saved, and renamed while the program is off': async (s) => {
		await saves(s);
		await offline(s.agent);
		await s.agent.fs.rename(AT, 'Work/plan.txt');
		await s.restart();
		return 'Work/plan.txt';
	},
	'moved with nothing told, and a new file at once': async (s) => {
		await saves(s);
		await s.agent.fs.rename(AT, 'Work/plan.txt');
		s.agent.engine.fileChanged('Work/plan.txt');
		await s.agent.engine.idle();
		return 'Work/plan.txt';
	},
	'started again, the server busy': async (s) => void (await s.restart(failing(() => refusal(503, 'server-error')))),
	'started again, one request without an answer': async (s) =>
		void (await s.restart(
			failing(() => {
				throw new TypeError('fetch failed');
			})
		)),
	'started again, and the server has the file no more': async (s) => void (await s.restart(failing(() => refusal(404, 'not-found')))),
	'another file at the path of the deleted one': async (s) => {
		s.laptop.fs.put('Work/b.md', 'nothing of the kind\n');
		await s.laptop.engine.syncNow();
		await until(() => s.agent.fs.text('Work/b.md') === 'nothing of the kind\n', 10_000);
	},
	'a file of the vault at its own path': async (s) => {
		s.laptop.fs.put(AT, 'theirs');
		await s.laptop.engine.syncNow();
		await until(() => s.agent.fs.text(AT) === 'theirs', 10_000);
		// That one is no copy: what is changed in it goes up at once.
		await s.agent.engine.idle();
		s.agent.fs.put(AT, 'theirs, and ours');
		s.agent.engine.fileChanged(AT);
		await s.agent.engine.idle();
		await s.laptop.engine.syncNow();
		expect(s.laptop.fs.text(AT)).toBe('theirs, and ours');
		return visible(s.agent).find((path) => path.startsWith('Work/In/b (') && path.endsWith('.txt'))!;
	},
	'its folder a link for a while': async (s) => {
		const { fs } = s.agent;
		const [stat, list] = [fs.stat.bind(fs), fs.list.bind(fs)];
		fs.stat = (path) => (path === AT ? Promise.reject(new Error(`"${path}" is behind a link`)) : stat(path));
		fs.list = async () => (await list()).filter((e) => e.path !== AT);
		await s.agent.engine.syncNow();
		Object.assign(fs, { stat, list });
	}
};
for (const [label, meanwhile] of Object.entries(MEANWHILE))
	test(`a copy of a deleted Private note that can’t be kept aside never goes up: ${label}`, async () => {
		const stuck = await stuckCopy();
		const at = (await meanwhile(stuck)) ?? AT;
		for (let i = 0; i < 2; i++) {
			const report = await waiting(stuck.agent);
			expect([await stuck.leaked(), report.stopped]).toEqual([false, null]);
			expect(report.waiting).toContain(at);
		}
		expect(await onServer(stuck.laptop)).not.toContain(at);
		const text = stuck.agent.fs.text(at)!;
		expect(text).toContain('zebra');

		// Once it can be kept aside it is, and nothing is held for it any more: not what is made at any of its paths later.
		stuck.mend();
		if (label.startsWith('started again')) await stuck.restart();
		await stuck.agent.engine.flush();
		expect(await stuck.agent.engine.flush()).toEqual(DONE);
		expect(Object.values(aside(stuck.agent))).toEqual([text]);
		const later = [...new Set([AT, at, 'Work/plan.txt'])].filter((path) => stuck.agent.fs.text(path) === undefined);
		for (const path of later) stuck.agent.fs.put(path, `new at ${path}`);
		expect(await stuck.agent.engine.flush()).toEqual(DONE);
		expect(await onServer(stuck.laptop)).toEqual(expect.arrayContaining(later));
		expect(await stuck.leaked()).toBe(false);
	}, 60_000);

/** Fails the next `times` requests: the server is busy. */
const busy = (times = 1): Net => {
	let left = times;
	return () => (left-- > 0 ? refusal(503, 'server-error') : null);
};
const quiet: Net = () => {
	throw new TypeError('fetch failed');
};
for (const to of ['Work/In/b.old.txt', 'Work/In/plan.txt'])
	for (const how of ['running', 'running, one 503', 'running, no answer', 'off, one 503'] as const)
		test(`a held copy moved away, and a new file where it was, are told apart by what they hold: ${to}, ${how}`, async () => {
			for (const saved of [false, true]) {
				const stuck = await stuckCopy();
				if (saved) await saves(stuck);
				// Between two looks of the program: both are changed files to it, none is moved.
				await stuck.agent.fs.rename(AT, to);
				stuck.agent.fs.put(AT, 'a new and shorter one');
				if (how === 'off, one 503') await stuck.restart(busy());
				else {
					if (how !== 'running') stuck.through(how === 'running, one 503' ? busy() : quiet);
					for (const path of [to, AT]) stuck.agent.engine.fileChanged(path);
					await stuck.agent.engine.idle();
					await stuck.agent.engine.syncNow();
					stuck.through();
				}
				expect([await stuck.leaked(), (await waiting(stuck.agent)).waiting]).toEqual([false, [to, 'Work/b.md'].sort()]);
				expect(await onServer(stuck.laptop)).toContain(AT);
				if (!saved) await world.stop();
			}
		}, 60_000);

/** One stuck copy goes through random steps beside other work. @returns what went wrong, or null */
async function randomly(seed: number): Promise<string | null> {
	let state = seed;
	const random = (n: number) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) >>> 8) % n;
	const stuck = await stuckCopy();
	const { fs } = stuck.agent;
	const steps: string[] = [];
	const mine = new Set<string>();
	let at = AT;
	let n = 0;
	const kinds: Record<string, () => Promise<unknown> | void> = {
		save: async () => {
			fs.put(at, `${fs.text(at)}line ${n++}\n`);
			if (random(3)) await does(() => stuck.agent.engine.fileChanged(at));
		},
		'move told': () => moved(true),
		'move untold': () => moved(false),
		folder: async () => {
			const from = at.slice(0, at.lastIndexOf('/'));
			const to = `Work/f${n++}`;
			for (const path of [...fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) {
				await fs.rename(path, to + path.slice(from.length));
				if (mine.delete(path)) mine.add(to + path.slice(from.length));
			}
			at = to + at.slice(from.length);
			await does(() => stuck.agent.engine.folderRenamed(from, to));
		},
		restart: () => stuck.restart(),
		'restart, busy': () => stuck.restart(busy(1 + random(2))),
		pass: () => stuck.agent.engine.syncNow(),
		'own file': async () => {
			const path = `Work/${['In', 'Out', 'mine'][random(3)]}/${['b.md', 'b.txt', `new ${n}.txt`][random(3)]}`;
			if (fs.files.has(path)) return;
			fs.put(path, `${'quite another matter '.repeat(1 + random(3))}${n++}`);
			mine.add(path);
			await does(() => random(2) && stuck.agent.engine.fileChanged(path));
		},
		elsewhere: () => {
			stuck.laptop.fs.put('Work/more.md', `more ${n++}\n`);
			return stuck.laptop.engine.syncNow();
		}
	};
	async function does(tell: () => unknown): Promise<void> {
		tell();
		await stuck.agent.engine.idle();
	}
	async function moved(told: boolean): Promise<void> {
		const from = at;
		at = `Work/${['In', 'Out', 'Deep/er'][random(3)]}/plan ${n++}.txt`;
		await fs.rename(from, at);
		await does(() => (told ? stuck.agent.engine.fileRenamed(from, at) : random(2) && stuck.agent.engine.fileChanged(at)));
	}
	for (let i = 0; i < 9; i++) {
		const name = Object.keys(kinds)[random(9)];
		steps.push(name);
		await kinds[name]();
	}
	const wrong = (what: string) => `seed ${seed}: ${what}; the copy is at ${at}; ${steps.join(', ')}`;
	const held = await waiting(stuck.agent);
	if (await stuck.leaked()) return wrong('it got out');
	if (held.stopped !== null || !held.waiting.includes(at)) return wrong(`not said to wait: ${JSON.stringify(held)}`);
	const text = fs.text(at)!;
	stuck.mend();
	stuck.through();
	for (let i = 0; i < 2; i++) await stuck.agent.engine.flush();
	const end = (await waiting(stuck.agent)).waiting;
	// Kept aside, or, with more in it by now than it ever had, still there and named.
	if (!(Object.values(aside(stuck.agent)).includes(text) ? !end.length : end.join() === at)) return wrong(`neither aside nor held: ${JSON.stringify([end, aside(stuck.agent)])}`);
	if (await stuck.leaked()) return wrong('it got out at the end');
	const there = await onServer(stuck.laptop);
	const lost = [...mine].filter((path) => !there.includes(path));
	return lost.length ? wrong(`own files not sent: ${lost}`) : null;
}
test('a held copy never gets out, and nothing else stays behind, whatever happens to it', async () => {
	// (`SEEDS=1-400` looks further.)
	const [from, to] = (process.env.SEEDS ?? '1-12').split('-').map(Number);
	const wrong: string[] = [];
	for (let seed = from; seed <= to && wrong.length < 6; seed++) {
		const what = await randomly(seed);
		if (what) wrong.push(what);
		if (seed < to) await world.stop();
	}
	expect(wrong).toEqual([]);
}, 600_000);

test('a held copy moved to where nothing syncs is waited for no more', async () => {
	const { agent, laptop } = await stuckCopy();
	await agent.fs.rename(AT, '.oxidian/old/b.txt');
	agent.engine.fileRenamed(AT, '.oxidian/old/b.txt');
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(agent.fs.text('.oxidian/old/b.txt')).toContain('zebra');
	agent.fs.put(AT, 'a new one');
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await onServer(laptop)).toEqual([AT, 'Work/keep.md', 'Work/more.md']);
});

test('nothing is held for a deleted note whose copy is aside, though the note itself can’t be removed yet', async () => {
	const stuck = await stuckCopy();
	const { agent, laptop } = stuck;
	// Copied back by the agent, and then open in another program.
	agent.fs.put('Work/b.md', agent.fs.text(AT)!);
	const free = breaks(agent, 'move', (path) => path === 'Work/b.md');
	stuck.mend();
	expect((await waiting(agent)).waiting).toEqual(['Work/b.md']);
	expect(aside(agent)[AT]).toContain('zebra');
	agent.fs.put(AT, 'a new one');
	expect((await waiting(agent)).waiting).toEqual(['Work/b.md']);
	expect(await onServer(laptop)).toEqual([AT, 'Work/keep.md', 'Work/more.md']);
	free();
	await agent.engine.flush();
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await onServer(laptop)).toEqual([AT, 'Work/keep.md', 'Work/more.md']);
	expect(await stuck.leaked()).toBe(false);
});

test('nothing is held for a note that is open to the workspace again', async () => {
	const { agent, laptop } = await stuckCopy(false);
	laptop.fs.put('Work/b.md', 'the zebra list\n');
	await laptop.engine.syncNow();
	// (The server waits a moment before it opens what was closed.)
	world.server.advance(31_000);
	await laptop.engine.syncNow();
	await agent.engine.flush();
	laptop.fs.put('Work/b.md', 'the zebra list, and more\n');
	await laptop.engine.syncNow();
	await agent.engine.flush();
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await onServer(laptop)).toEqual([AT, 'Work/b.md', 'Work/keep.md', 'Work/more.md']);
	expect(agent.fs.text('Work/b.md')).toBe('the zebra list, and more\n');
});

test('files asked for again while their folder is a link are said to wait, and come back once it’s gone: they’re never deleted in the vault', async () => {
	for (const then of ['the link goes', 'starts again, and the link goes', 'the folder is put back'] as const) {
		const laptop = await laptopWith({ 'Work/x/n.md': 'the n\n', 'Work/x/o.txt': 'the o', 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
		const made = await makeAgent(laptop, 'Claude', FOLDERS);
		let agent = await agentOf(made);
		const before = await ids(laptop);
		// `mv Work/x elsewhere && ln -s elsewhere Work/x`: the list leaves a link out, and a look through it is refused.
		const inside = ['Work/x/n.md', 'Work/x/o.txt'];
		const mend = breaks(agent, 'look', (path) => inside.includes(path));
		const list = agent.fs.list.bind(agent.fs);
		agent.fs.list = async () => (await list()).filter((e) => !inside.includes(e.path));
		const errors = heard(agent, 'error');
		const end = agent.engine.wantBack(['Work/x']);
		expect((await agent.engine.setDeviceMode('Work/x', 'keep')).downloaded).toEqual([]);
		end();
		expect(errors.map((e) => e.path)).toEqual(expect.arrayContaining(inside));
		if (then.startsWith('starts again')) agent = await restarted(agent, made);
		for (let i = 0; i < 2; i++) expect([then, await waiting(agent)]).toEqual([then, { stopped: null, waiting: inside }]);
		expect((await agent.engine.unsent()).missing).toEqual([]);
		expect(await ids(laptop)).toEqual(before);

		if (then !== 'the folder is put back') for (const path of inside) agent.fs.files.delete(path);
		mend();
		agent.fs.list = list;
		await agent.engine.flush();
		expect([then, await agent.engine.flush()]).toEqual([then, DONE]);
		expect(await ids(laptop)).toEqual(before);
		expect(inside.map((path) => agent.fs.text(path))).toEqual(['the n\n', 'the o']);
		if (then !== 'the folder is put back') await world.stop();
	}
}, 60_000);

test('a refused move into a folder that became a link is given up, and taking the link away deletes nothing in the vault', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'the b\n', 'Work/c.md': 'c\n' });
	const codex = await joinAgent(world, await makeAgent(laptop, 'Codex', FOLDERS), ['Work']);
	await codex.calls.claim('Work/Held');
	const agent = await agentOf(await makeAgent(laptop, 'Claude', FOLDERS), { socket: noSocket });
	const before = await ids(laptop);
	await agent.fs.rename('Work/b.md', 'Work/Held/b.md');
	agent.engine.fileRenamed('Work/b.md', 'Work/Held/b.md');
	expect((await waiting(agent)).waiting).toEqual(['Work/Held/b.md']);

	const inside = (path: string) => path === 'Work/Held/b.md';
	const mend = breaks(agent, 'look', inside);
	const list = agent.fs.list.bind(agent.fs);
	agent.fs.list = async () => (await list()).filter((e) => !inside(e.path));
	await codex.calls.releaseClaim('Work/Held');
	await agent.engine.flush();
	expect(await ids(laptop)).toEqual(before);

	agent.fs.files.delete('Work/Held/b.md');
	mend();
	agent.fs.list = list;
	await agent.engine.flush();
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await ids(laptop)).toEqual(before);
	expect(agent.fs.text('Work/b.md')).toBe('the b\n');
});

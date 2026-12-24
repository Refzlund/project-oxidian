import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi, MemoryStore, type EngineEvents, type SocketLike } from '@oxidian/sync-client';
import { joinAgent, makeAgent, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What is missing here is no delete until it's sure: the brake that remembers, a file asked for again, an edit that hasn't gone
 * up, or is of a file that's deleted elsewhere. And what `flush` says when it's this machine's own disk that fails.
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

interface More {
	made?: MadeAgent;
	keep?: string[];
	options?: JoinOptions;
}

async function agentOf(laptop: TestDevice, more: More = {}): Promise<AgentDevice> {
	const made = more.made ?? (await makeAgent(laptop, 'Claude', FOLDERS));
	const joined = await joinAgent(world, made, more.keep ?? ['Work', 'Read'], { ...more.options, agent: { deleteBrake: BRAKE, ...more.options?.agent } });
	await joined.engine.syncNow();
	return joined;
}

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const all: EngineEvents[K][] = [];
	d.engine.on(event, (value) => all.push(value));
	return all;
}

const onServer = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const filesOn = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => !path.startsWith('.oxidian/')));
const notesIn = (folder: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${String(i).padStart(2, '0')}.md`, `${i}\n`]));

/** Sockets that never open, as behind a proxy that lets HTTP through alone. */
const noSocket = (_url: string): SocketLike => {
	const s: SocketLike = { binaryType: '', readyState: 0, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
	setTimeout(() => s.onclose?.({ code: 1006, reason: '' }), 0);
	return s;
};

// ── The brake remembers ──

test('deletes the brake holds stay held however many files are made or fetched since, after a restart too, until allowed', async () => {
	const laptop = await laptopWith({ ...notesIn('Work/n', 12), ...notesIn('Read/r', 30) });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const first = await agentOf(laptop, { made, keep: ['Work'] });
	const gone = Object.keys(notesIn('Work/n', 5));
	for (const path of gone) first.fs.files.delete(path);
	expect(await first.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });

	for (let i = 0; i < 14; i++) first.fs.put(`Work/out/${i}.txt`, `${i}`);
	await first.engine.setDeviceMode('Read', 'keep');
	for (let i = 0; i < 2; i++) expect(await first.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect((await first.engine.unsent()).missing).toEqual(gone);
	await offline(first);

	const second = await joinAgent(world, made, ['Work'], { fs: first.fs, store: first.store, agent: { deleteBrake: BRAKE, formerDevice: first.info.deviceId } as JoinOptions['agent'] });
	expect(await second.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toEqual(expect.arrayContaining(gone));
	// Asked for again, and then not fetched after all: still held.
	const end = second.engine.wantBack(['Work/n']);
	await second.engine.syncNow();
	end();
	expect(await second.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	// Some put back, the rest is still what was held.
	for (const path of gone.slice(0, 3)) second.fs.put(path, laptop.fs.text(path)!);
	expect(await second.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await second.engine.flush({ allowDeletes: true })).toMatchObject({ done: true, stopped: null });
	expect((await onServer(laptop)).filter((p) => gone.includes(p))).toEqual(gone.slice(0, 3));
	// Nothing is held any more: a file deleted now goes as ever.
	second.fs.files.delete('Work/n/11.md');
	expect((await second.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).not.toContain('Work/n/11.md');
});

test('deletes allowed by name go, and nothing else: not what went missing since, nor what a folder’s name or one that is here would cover', async () => {
	const laptop = await laptopWith(notesIn('Work/n', 20));
	const agent = await agentOf(laptop);
	const paused = heard(agent, 'paused');
	const [all, gone] = [20, 8].map((n) => Object.keys(notesIn('Work/n', n)));
	for (const path of gone) agent.fs.files.delete(path);
	expect(await agent.engine.flush({ allowDelete: ['Work', 'Work/n', 'Work/n/19.md', 'Work/N/00.md'] })).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect((await agent.engine.unsent()).missing).toEqual(gone);
	expect([await onServer(laptop), agent.fs.text('Work/n/19.md')]).toEqual([all, '19\n']);

	// A yes for eight files, and a ninth is gone by then.
	agent.fs.files.delete('Work/n/08.md');
	expect(await agent.engine.flush({ allowDelete: gone })).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toEqual(all.slice(8));
	expect((await agent.engine.unsent()).missing).toEqual(['Work/n/08.md']);
	expect(paused.map((p) => p.deletes)).toEqual([8, 1]);
	// It is held as before, though one alone would go.
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toEqual(all.slice(8));

	expect(await agent.engine.flush({ allowDelete: ['Work/n/08.md'] })).toMatchObject({ done: true, stopped: null });
	agent.fs.files.delete('Work/n/09.md');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(all.slice(10));
});

test('of two files missing, far too few for the brake, one that is named goes and the other is held, until it is named too or back', async () => {
	const laptop = await laptopWith(notesIn('Work/n', 20));
	const agent = await agentOf(laptop);
	const [all] = [Object.keys(notesIn('Work/n', 20))];
	for (const path of all.slice(0, 2)) agent.fs.files.delete(path);
	expect(await agent.engine.flush({ allowDelete: [all[0]] })).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect([await onServer(laptop), (await agent.engine.unsent()).missing]).toEqual([all.slice(1), [all[1]]]);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	// A name that is no missing file's is no yes for those that are.
	expect(await agent.engine.flush({ allowDelete: ['Work/n/none.md'] })).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toEqual(all.slice(1));
	expect(await agent.engine.flush({ allowDelete: [all[1]] })).toMatchObject({ done: true, stopped: null });
	expect(await onServer(laptop)).toEqual(all.slice(2));
	// Without a name given, few deletes go as ever.
	agent.fs.files.delete(all[2]);
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(all.slice(3));
});

test('a name that can be read as two files is the first that is missing, and stays that one', async () => {
	const twice = (folder: string) => Object.fromEntries(['a', 'b'].map((name) => [`${folder}/${name}.md`, `${folder} ${name}\n`]));
	const laptop = await laptopWith({ ...twice('Work'), ...twice('Work/Work'), ...notesIn('Work/n', 12) });
	const agent = await agentOf(laptop);
	for (const path of ['Work/Work/a.md', 'Work/a.md', 'Work/b.md']) agent.fs.files.delete(path);
	const allowDelete = [['Work/Work/a.md', 'Work/a.md'], ['Work/Work/b.md', 'Work/b.md'], ['Work/Work/c.md', 'Work/c.md']];
	// Said before a pass of its own, as the program does before its first one.
	const over = agent.engine.deleteOnly(allowDelete);
	await agent.engine.syncNow();
	expect(await agent.engine.flush({ allowDelete })).toMatchObject({ stopped: 'delete-brake', notMissing: ['Work/Work/c.md'] });
	over();
	expect((await onServer(laptop)).filter((path) => !path.startsWith('Work/n/'))).toEqual(['Work/Work/b.md', 'Work/a.md']);
	expect((await agent.engine.unsent()).missing).toEqual(['Work/a.md']);
});

test('names are for that pass alone, also when it never got to them', async () => {
	const laptop = await laptopWith(notesIn('Work/n', 20));
	let down = false;
	const net = ((url: string, init?: RequestInit) => (down ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net } });
	const gone = Object.keys(notesIn('Work/n', 6));
	for (const path of gone) agent.fs.files.delete(path);
	down = true;
	expect(await agent.engine.flush({ allowDelete: gone })).toMatchObject({ done: false, stopped: 'offline' });
	down = false;
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toHaveLength(20);
});

test('allowed deletes cut short are asked about again', async () => {
	const laptop = await laptopWith(notesIn('Work/n', 20));
	let left = Infinity;
	const net = ((url: string, init?: RequestInit) => (init?.method === 'POST' && String(init.body).includes('"op":"delete"') && left-- <= 0 ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net, transfers: 1 } });
	const gone = Object.keys(notesIn('Work/n', 6));
	for (const path of gone) agent.fs.files.delete(path);
	left = 4;
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: false, stopped: 'offline' });
	left = Infinity;
	expect(await onServer(laptop)).toHaveLength(16);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect(await onServer(laptop)).toHaveLength(16);
	expect((await agent.engine.flush({ allowDeletes: true })).done).toBe(true);
	expect(await onServer(laptop)).toHaveLength(14);
});

test('held deletes are over once every file is back, or no longer kept', async () => {
	const laptop = await laptopWith(notesIn('Work/n', 12));
	const agent = await agentOf(laptop);
	const gone = Object.keys(notesIn('Work/n', 6));
	for (const path of gone) agent.fs.files.delete(path);
	expect((await agent.engine.flush()).stopped).toBe('delete-brake');
	for (const path of gone.slice(0, 3)) agent.fs.put(path, laptop.fs.text(path)!);
	for (const path of gone.slice(3)) await agent.engine.setDeviceMode(path, 'skip');
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	expect(await onServer(laptop)).toHaveLength(12);
});

// ── Asked for again ──

test('a file deleted here and asked for again comes back, and is never deleted in the vault', async () => {
	const laptop = await laptopWith({ 'Work/lost.md': 'lost\n', 'Work/lost.txt': 'lost', 'Work/In/a.md': 'a\n', 'Work/keep.md': 'keep\n', 'Read/c.md': 'c\n', 'Read/d.md': 'd\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const first = await agentOf(laptop, { made });
	const paths = ['Work/lost.md', 'Work/lost.txt', 'Work/In/a.md', 'Read/c.md'];
	for (const path of paths) first.fs.files.delete(path);
	await offline(first);

	// A command that works alone: the engine starts for it, and its first pass runs before the choice does.
	const second = await world.joined('Claude', first.info, (first.engine as unknown as { ports: { keys: never } }).ports.keys, { fs: first.fs, store: first.store, agent: { deleteBrake: BRAKE } });
	const end = second.engine.wantBack(['Work/lost.md', 'Work/lost.txt', 'Work/In/', 'Read']);
	await online(second);
	await second.engine.syncNow();
	expect(await onServer(laptop)).toHaveLength(6);
	const downloaded: string[] = [];
	for (const path of ['Work/lost.md', 'Work/lost.txt', 'Work/In', 'Read']) downloaded.push(...(await second.engine.setDeviceMode(path, 'keep')).downloaded);
	end();
	expect(downloaded.sort()).toEqual([...paths].sort());
	expect(await second.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	expect(filesOn(second)).toEqual(filesOn(laptop));
	expect(await onServer(laptop)).toHaveLength(6);

	// Not asked for: a delete as any other. Asked for and then not fetched after all: a delete again.
	second.fs.files.delete('Work/lost.md');
	second.engine.wantBack(['Work'])();
	expect((await second.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).not.toContain('Work/lost.md');
});

test('of two folders asked for again at once, a file missing in the first is no delete though the second fails', async () => {
	const laptop = await laptopWith({ 'Work/A/lost.txt': 'lost', 'Work/B/old.txt': 'moved here', 'Work/keep.md': 'keep\n' });
	let failing = false;
	const net = ((url: string, init?: RequestInit) => (failing && url.endsWith('/commit') ? Promise.resolve(Response.json({ error: 'server-error' }, { status: 503 })) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net } });
	agent.fs.files.delete('Work/A/lost.txt');
	await agent.fs.rename('Work/B/old.txt', 'Work/B/new.txt');
	const end = agent.engine.wantBack(['Work/A', 'Work/B']);
	failing = true;
	expect(await agent.engine.keepTogether(['Work/A', 'Work/B'], async () => () => []).then(() => 'kept', (e: { code: string }) => e.code)).toBe('server-error');
	failing = false;
	end();
	// It stays asked for, and so isn't told as missing either, which would ask whether to delete it.
	expect((await agent.engine.unsent()).missing).toEqual([]);
	// Only now is the machine told what went.
	agent.engine.fileDeleted('Work/A/lost.txt');
	await agent.engine.idle();
	expect(await onServer(laptop)).toContain('Work/A/lost.txt');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(agent.fs.text('Work/A/lost.txt')).toBe('lost');
	expect(await onServer(laptop)).toEqual(['Work/A/lost.txt', 'Work/B/new.txt', 'Work/keep.md']);
});

test('files deleted or renamed in the vault while the answer that lists them as before is on its way are here as they are there', async () => {
	// (What the deleted one holds can still be had: another has the same.)
	const laptop = await laptopWith({ 'Work/gone.txt': 'same', 'Work/stays.txt': 'same', 'Work/old.txt': 'renamed', 'Work/old.md': 'a note\n' });
	let hold: Promise<void> | null = null;
	let listed = () => {};
	const net = (async (url: string, init?: RequestInit) => {
		const answer = await fetch(url, init);
		if (hold && url.includes('/snapshot')) {
			listed();
			await hold;
		}
		return answer;
	}) as typeof fetch;
	const agent = await agentOf(laptop, { keep: [], options: { fetch: net } });
	let release = () => {};
	hold = new Promise((resolve) => (release = resolve));
	const answered = new Promise<void>((resolve) => (listed = resolve));
	const kept = agent.engine.keepTogether(['Work'], async () => () => []);
	await answered;
	laptop.fs.files.delete('Work/gone.txt');
	for (const kind of ['txt', 'md']) {
		await laptop.fs.rename(`Work/old.${kind}`, `Work/new.${kind}`);
		laptop.engine.fileRenamed(`Work/old.${kind}`, `Work/new.${kind}`);
	}
	await laptop.engine.syncNow();
	const now = ['Work/new.md', 'Work/new.txt', 'Work/stays.txt'];
	expect(await onServer(laptop)).toEqual(now);
	// The machine would read of that now, if nothing kept it from it.
	const read = agent.engine.syncNow();
	await Promise.race([read, Bun.sleep(1_000)]);
	hold = null;
	release();
	await Promise.all([kept, read]);
	expect((await agent.engine.flush()).done).toBe(true);
	expect(filesOn(agent)).toEqual({ 'Work/new.md': 'a note\n', 'Work/new.txt': 'renamed', 'Work/stays.txt': 'same' });
	expect(await onServer(laptop)).toEqual(now);
});

test('only what was missing when it was asked for comes back: a file deleted since, in a folder still coming down, is deleted', async () => {
	const laptop = await laptopWith({ 'Work/In/a.md': 'a\n', 'Work/In/b.md': 'b\n', 'Work/In/x.txt': 'x', 'Work/keep.md': 'keep\n', 'Work/keep2.md': 'keep\n' });
	let cut = false;
	const net = ((url: string, init?: RequestInit) => (cut && /\/chunks\//.test(url) ? Promise.resolve(new Response('{"error":"bad-request"}', { status: 400 })) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { keep: ['Work/keep.md', 'Work/keep2.md'], options: { fetch: net } });
	cut = true;
	await agent.engine.setDeviceMode('Work/In', 'keep');
	await agent.engine.idle();
	expect([agent.fs.text('Work/In/a.md'), agent.fs.text('Work/In/x.txt')]).toEqual(['a\n', undefined]);
	agent.fs.files.delete('Work/In/a.md');
	await agent.engine.flush();
	expect(agent.fs.text('Work/In/a.md')).toBeUndefined();
	expect(await onServer(laptop)).not.toContain('Work/In/a.md');
	cut = false;
	expect((await agent.engine.flush()).done).toBe(true);
	expect(agent.fs.text('Work/In/x.txt')).toBe('x');
});

test('a note deleted here as soon as a person’s new name for it is on this machine stays deleted, for everyone', async () => {
	const laptop = await laptopWith({ 'Work/Old.md': 'one\n', ...notesIn('Work', 12) });
	const agent = await agentOf(laptop);
	const { rename } = agent.fs;
	let gone = false;
	agent.fs.rename = async (from, to) => {
		await rename.call(agent.fs, from, to);
		if (to !== 'Work/New.md') return;
		// (Before sync does anything more: an agent's program is told of every change on the disk.)
		setTimeout(() => {
			agent.fs.files.delete(to);
			agent.engine.fileDeleted(to);
			gone = true;
		}, 0);
	};
	await laptop.fs.rename('Work/Old.md', 'Work/New.md');
	laptop.engine.fileRenamed('Work/Old.md', 'Work/New.md');
	await laptop.engine.idle();
	await until(() => gone);
	for (let i = 0; i < 3; i++) {
		await agent.engine.syncNow();
		await world.settle(2);
	}
	for (const d of [laptop, agent]) expect(Object.keys(filesOn(d))).not.toContain('Work/New.md');
	expect(await onServer(laptop)).toEqual(Object.keys(notesIn('Work', 12)));
});

test('a note deleted here with an edit that hasn’t gone up comes back with that edit', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	let cut = false;
	const net = (async (url: string, init?: RequestInit) => {
		if (cut && init?.method === 'POST' && /\/notes\//.test(url)) throw new TypeError('no network');
		return fetch(url, init);
	}) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net, socket: noSocket } });
	cut = true;
	agent.fs.put('Work/a.md', 'a, and more\n');
	await agent.engine.syncNow();
	agent.fs.files.delete('Work/a.md');
	const end = agent.engine.wantBack(['Work/a.md']);
	expect((await agent.engine.setDeviceMode('Work/a.md', 'keep')).downloaded).toEqual(['Work/a.md']);
	end();
	expect(agent.fs.text('Work/a.md')).toBe('a, and more\n');
	cut = false;
	for (let i = 0; i < 2; i++) expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect([await onServer(laptop), laptop.fs.text('Work/a.md')]).toEqual([['Work/a.md', 'Work/b.md'], 'a, and more\n']);
});

/** Whether the server was told that a note has no more edits here: until then one that was sent counts as not sent (`LiveNotes.unsent`). */
const counted = (agent: AgentDevice, fileId: string) => !(agent.engine as unknown as { notes: { unsent(fileId: string): boolean } }).notes.unsent(fileId);

test('so does one whose edit is at the server, but isn’t counted there yet, and flush deletes nothing', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	const agent = await agentOf(laptop);
	await until(() => agent.engine.connected);
	const fileId = agent.engine.fileIdOf('Work/a.md')!;
	agent.fs.put('Work/a.md', 'a, and more\n');
	agent.engine.fileChanged('Work/a.md');
	await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Work/a.md') === 'a, and more\n'));
	expect(counted(agent, fileId)).toBe(false);
	agent.fs.files.delete('Work/a.md');
	const end = agent.engine.wantBack(['Work/a.md']);
	expect((await agent.engine.setDeviceMode('Work/a.md', 'keep')).downloaded).toEqual(['Work/a.md']);
	end();
	expect(agent.fs.text('Work/a.md')).toBe('a, and more\n');
	for (let i = 0; i < 2; i++) expect((await agent.engine.flush()).done).toBe(true);
	await laptop.engine.syncNow();
	expect([await onServer(laptop), laptop.fs.text('Work/a.md'), laptop.engine.fileIdOf('Work/a.md')]).toEqual([['Work/a.md', 'Work/b.md'], 'a, and more\n', fileId]);
}, 30_000);

test('one that isn’t written, though nothing failed, isn’t said to be back, and is no delete', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	let cut = false;
	const net = (async (url: string, init?: RequestInit) => {
		if (cut && init?.method === 'POST' && /\/notes\//.test(url)) throw new TypeError('no network');
		return fetch(url, init);
	}) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net, socket: noSocket } });
	cut = true;
	agent.fs.put('Work/a.md', 'a, and more\n');
	await agent.engine.syncNow();
	agent.fs.files.delete('Work/a.md');
	const { replaceText } = agent.fs;
	agent.fs.replaceText = async (path, was, text) => path !== 'Work/a.md' && replaceText.call(agent.fs, path, was, text);
	const end = agent.engine.wantBack(['Work/a.md']);
	expect((await agent.engine.setDeviceMode('Work/a.md', 'keep')).downloaded).toEqual([]);
	end();
	cut = false;
	await agent.engine.flush();
	expect(await onServer(laptop)).toEqual(['Work/a.md', 'Work/b.md']);
	agent.fs.replaceText = replaceText;
	for (let i = 0; i < 2; i++) await agent.engine.flush();
	expect(agent.fs.text('Work/a.md')).toBe('a, and more\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/a.md')).toBe('a, and more\n');
}, 30_000);

test('a read-only file deleted here is had again by asking for it, and flush is content', async () => {
	const laptop = await laptopWith({ 'Read/a.txt': 'a', 'Read/b.md': 'b\n', 'Read/c.md': 'c\n' });
	const agent = await agentOf(laptop);
	agent.fs.files.delete('Read/a.txt');
	agent.fs.files.delete('Read/b.md');
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/a.txt', 'Read/b.md']);
	await agent.engine.setDeviceMode('Read/a.txt', 'keep');
	await agent.engine.setDeviceMode('Read/b.md', 'skip');
	expect(await agent.engine.unsent()).toMatchObject({ refused: [], missing: [] });
	expect((await agent.engine.flush()).done).toBe(true);
	expect(Object.keys(filesOn(agent))).toEqual(['Read/a.txt', 'Read/c.md']);
});

test('on a person’s device choosing to keep what is kept already brings nothing back: what was deleted is deleted', async () => {
	const laptop = await laptopWith({ 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n' });
	laptop.fs.files.delete('a.md');
	expect((await laptop.engine.setDeviceMode('a.md', 'keep')).downloaded).toEqual([]);
	await laptop.engine.syncNow();
	expect(await onServer(laptop)).toEqual(['b.md', 'c.md']);
});

// ── An edit of what is deleted elsewhere ──

/** What is kept in `.oxidian/unsaved/`, by path there. */
const aside = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).flatMap(([path, text]) => (path.startsWith('.oxidian/unsaved/') ? [[path.slice('.oxidian/unsaved/'.length), text]] : [])));

test('an agent’s edit of what is deleted elsewhere is kept aside and said, never made anew, and a Private note opens to nobody', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'one\n', 'Work/b.md': 'b\n', 'Work/c.txt': 'c', 'Work/d.txt': 'd', 'Work/p.md': '---\nPrivate: true\n---\nthe zebra plan\n', 'Work/keep.md': 'keep\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	let cut = false;
	const net = ((url: string, init?: RequestInit) => (cut ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { made: await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true }), options: { fetch: net, socket: noSocket } });
	await world.settle(2);
	const told = heard(agent, 'unsaved');
	const zebra = agent.fs.text('Work/p.md')!;
	expect(zebra).toContain('zebra');
	agent.fs.put('.oxidian/unsaved/Work/a.md', 'from another time\n');

	// Read in while the network is gone: in the record already, as unchanged as a file can look.
	cut = true;
	agent.fs.put('Work/a.md', 'one\nand the edit\n');
	agent.fs.put('Work/p.md', `${zebra}and the zebra edit\n`);
	for (const path of ['Work/a.md', 'Work/p.md']) agent.engine.fileChanged(path);
	await agent.engine.idle();
	// On the disk alone.
	agent.fs.put('Work/b.md', 'b, edited\n');
	agent.fs.put('Work/c.txt', 'c, edited');
	for (const path of ['Work/a.md', 'Work/b.md', 'Work/c.txt', 'Work/d.txt', 'Work/p.md']) laptop.fs.files.delete(path);
	await laptop.engine.syncNow();
	expect(await onServer(laptop)).toEqual(['Work/keep.md']);

	cut = false;
	const report = await agent.engine.flush();
	expect([report.done, report.stopped, report.refused.map((f) => f.path).sort()]).toEqual([false, null, ['Work/a.md', 'Work/b.md', 'Work/c.txt', 'Work/p.md']]);
	expect(report.refused.find((f) => f.path === 'Work/a.md')!.why).toContain('.oxidian/unsaved/Work/a 2.md');
	expect(told.map((t) => t.path).sort()).toEqual(['Work/a.md', 'Work/b.md', 'Work/c.txt', 'Work/p.md']);
	expect(aside(agent)).toEqual({ 'Work/a.md': 'from another time\n', 'Work/a 2.md': 'one\nand the edit\n', 'Work/b.md': 'b, edited\n', 'Work/c.txt': 'c, edited', 'Work/p.md': `${zebra}and the zebra edit\n` });
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle(4);
	expect(await onServer(laptop)).toEqual(['Work/keep.md']);
	expect(Object.keys(filesOn(agent))).toEqual(['Work/keep.md']);
	expect(sentTo(world, basia)).not.toContain('zebra');
});

test('an agent’s edit the server refuses because the note was deleted a moment ago is kept, though the log says so first', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'one\n', 'Work/b.md': 'b\n' });
	let refused = false;
	let marked = false;
	let logFirst: (() => void) | null = null;
	const net = (async (url: string, init?: RequestInit) => {
		// The log is read only once the server heard that nothing is left to send: the refused edit isn't.
		if (refused && !marked && /\/changes/.test(url)) await until(() => marked);
		const res = await fetch(url, init);
		if (/\/mark/.test(url)) marked = true;
		if (/\/notes\//.test(url) && res.status === 404 && !refused) {
			refused = true;
			marked = false;
			logFirst?.();
		}
		return res;
	}) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net, socket: noSocket } });
	logFirst = () => void agent.engine.syncNow();
	laptop.fs.files.delete('Work/a.md');
	await laptop.engine.syncNow();
	agent.fs.put('Work/a.md', 'one\nand the edit\n');
	agent.engine.fileChanged('Work/a.md');
	await agent.engine.idle();
	await agent.engine.syncNow();
	expect([refused, marked]).toEqual([true, true]);
	expect(agent.fs.text('Work/a.md')).toBeUndefined();
	expect(aside(agent)).toEqual({ 'Work/a.md': 'one\nand the edit\n' });
	expect(await onServer(laptop)).toEqual(['Work/b.md']);
});

// ── What flush says of this machine's own troubles ──

test('a store that can’t be written isn’t the network: flush says what it was, and works again once it can', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	class FullStore extends MemoryStore {
		full: 'position' | null = null;
		override async set(key: string, value: unknown): Promise<void> {
			if (this.full && key === this.full) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
			return super.set(key, value);
		}
	}
	const store = new FullStore();
	const agent = await agentOf(laptop, { options: { store } });
	store.full = 'position';
	agent.fs.put('Work/b.md', 'b\n');
	laptop.fs.put('Work/c.md', 'c\n');
	await laptop.engine.syncNow();
	const report = await agent.engine.flush();
	expect([report.done, report.stopped, (report.error as { code?: string }).code]).toEqual([false, 'local', 'ENOSPC']);
	store.full = null;
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });

	// A folder that can't be read, and an engine that was stopped, aren't either.
	const list = agent.fs.list.bind(agent.fs);
	agent.fs.list = () => Promise.reject(new Error('EACCES: permission denied, scandir'));
	const denied = await agent.engine.flush();
	expect([denied.stopped, String(denied.error)]).toEqual(['local', 'Error: EACCES: permission denied, scandir']);
	agent.fs.list = list;
	await offline(agent);
	const stopped = await agent.engine.flush();
	expect([stopped.done, stopped.stopped]).toEqual([false, 'local']);
	expect(String(stopped.error)).toContain('stopped');
});

test('a write of a note that failed outside the pass is said by flush too, which doesn’t throw', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop);
	// What waiting for the notes' own writes ends in, from then on, once one of them failed.
	const { notes } = agent.engine as unknown as { notes: { idle(): Promise<void> } };
	notes.idle = () => Promise.reject(new Error('ENOSPC: no space left on device, write'));
	const report = await agent.engine.flush();
	expect([report.done, report.stopped, String(report.error)]).toEqual([false, 'local', 'Error: ENOSPC: no space left on device, write']);
	Reflect.deleteProperty(notes, 'idle');
	expect((await agent.engine.flush()).done).toBe(true);
});

// ── Smaller ones ──

test('a new file refused where it could only be read goes up once the workspace may write there', async () => {
	const laptop = await laptopWith({ 'Read/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await agentOf(laptop, { made });
	agent.fs.put('Read/new.txt', 'new');
	agent.fs.put('Read/new.csv', '1,2');
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/new.csv', 'Read/new.txt']);
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'edit' }, { path: 'Work', level: 'edit' }] });
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await onServer(laptop)).toEqual(['Read/a.md', 'Read/new.csv', 'Read/new.txt']);
});

test('a synced file changed in what became a repository is told of, though it stays here', async () => {
	const laptop = await laptopWith({ 'Work/app/a.md': 'a\n', 'Work/app/b.txt': 'b', 'Work/app/c.txt': 'c', 'Work/d.md': 'd\n' });
	const agent = await agentOf(laptop, { options: { agent: { ignored: () => false } } });
	expect(await agent.engine.changedLeftAlone()).toEqual([]);
	agent.fs.put('Work/app/.git/HEAD', 'ref: refs/heads/main\n');
	agent.fs.put('Work/app/a.md', 'a, edited\n');
	agent.fs.put('Work/app/b.txt', 'b, edited');
	// The same text saved again is no change, and one deleted is a repository's to do.
	agent.fs.put('Work/app/c.txt', 'c');
	agent.fs.put('Work/d.md', 'd, edited\n');
	expect(await agent.engine.changedLeftAlone()).toEqual(['Work/app/a.md', 'Work/app/b.txt']);
	agent.fs.files.delete('Work/app/b.txt');
	expect(await agent.engine.changedLeftAlone()).toEqual(['Work/app/a.md']);
});

test('a person deleting an attachment they may only read is told nothing, as ever', async () => {
	const laptop = await laptopWith({ 'Work/a.txt': 'a', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	await laptop.engine.api.setRules([{ id: 'ro', filter: 'file.inFolder("Work")', who: 'everyone', level: 'read' }]);
	await world.settle(3);
	const refused = heard(basia, 'refused');
	basia.fs.files.delete('Work/a.txt');
	basia.engine.fileDeleted('Work/a.txt');
	await basia.engine.idle();
	await basia.engine.syncNow();
	expect(refused).toEqual([]);
	expect(await onServer(laptop)).toHaveLength(3);
});

// (After a second look, others' change has been written: what is removed then had it.)
for (const [looks, how, news] of [[1, 'nothing new in it stays removed', false], [2, 'nothing new in it stays removed', false], [0, 'others’ change in it comes back', true], [1, 'others’ change in it comes back', true]] as const)
	test(`a note that is removed as its turn comes to be written, ${looks ? `just after look ${looks} at it` : 'before any look at it'}, with ${how}`, async () => {
		const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
		const agent = await agentOf(laptop, { options: { socket: noSocket } });
		const { engine, fs } = agent;
		const id = engine.fileIdOf('Work/a.md')!;
		if (news) {
			await laptop.engine.syncNow();
			laptop.fs.put('Work/a.md', 'a, the person’s\n');
			await laptop.engine.syncNow();
		}
		const inside = engine as unknown as { notes: { sync(id: string): Promise<unknown> }; writeArrived(id: string): Promise<void>; enqueue(task: () => Promise<void>): void };
		const stat = fs.stat.bind(fs);
		let left: number = looks;
		const goes = () => {
			fs.files.delete('Work/a.md');
			engine.fileDeleted('Work/a.md');
		};
		fs.stat = async (path) => {
			const seen = await stat(path);
			if (path === 'Work/a.md' && !--left) goes();
			return seen;
		};
		if (!looks) goes();
		// (Its turn comes late: what was downloaded before it is written first.)
		await inside.notes.sync(id);
		if (!news) inside.enqueue(() => inside.writeArrived(id));
		await engine.idle();
		expect(left).toBeLessThanOrEqual(0);
		// (Gone in the middle of a look, others' change comes back with the next read of the log. Else its own turn writes it, before that.)
		if (!looks || !news) expect(fs.text('Work/a.md')).toBe(news ? 'a, the person’s\n' : undefined);
		await engine.flush();
		expect(fs.text('Work/a.md')).toBe(news ? 'a, the person’s\n' : undefined);
		expect(await onServer(laptop)).toEqual([...(news ? ['Work/a.md'] : []), 'Work/b.md', 'Work/c.md', 'Work/d.md']);
	}, 20_000);

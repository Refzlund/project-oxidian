import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi, type EngineEvents } from '@oxidian/sync-client';
import { joinAgent, makeAgent, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, snapshot, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * Moves an agent makes that the vault doesn't take, or not yet (owed-moves.ts): the file is never deleted there for it, nor
 * made anew where it went, and once nothing is in the way it moves, the same file as before.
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

/** A file moved in the agent's folder, and its program having seen it. */
async function move(d: TestDevice, from: string, to: string): Promise<void> {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
}

/** A folder moved, and its program having seen it. */
async function moveFolder(d: TestDevice, from: string, to: string): Promise<void> {
	for (const path of [...d.fs.files.keys()]) if (path.startsWith(`${from}/`)) await d.fs.rename(path, to + path.slice(from.length));
	d.engine.folderRenamed(from, to);
}

function heard<K extends keyof EngineEvents>(d: TestDevice, event: K): EngineEvents[K][] {
	const all: EngineEvents[K][] = [];
	d.engine.on(event, (value) => all.push(value));
	return all;
}

/** The files the server has, each with its id. */
const ids = async (d: TestDevice) => Object.fromEntries((await d.engine.api.snapshot()).files.map((f) => [f.path, f.fileId]).sort());
const filesOn = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => path !== '.oxidian/folder-id'));
const deleted = async (d: TestDevice) => (await d.engine.api.deletedFiles()).map((f) => f.path);

test('a refused move deletes nothing: into a folder it may only read, out of one, under a name no vault takes, or over a file it hasn’t got', async () => {
	const laptop = await laptopWith({ 'Work/idea.md': 'idea\n', 'Work/data.txt': 'data', 'Work/0.md': 'zero\n', 'Work/mine.md': 'mine\n', 'Read/theirs.md': 'theirs\n', 'Work/Other/there.md': 'there\n' });
	const agent = await agentOf(laptop, { keep: ['Work', 'Read'] });
	await agent.engine.setDeviceMode('Work/Other', 'skip');
	const before = await ids(laptop);
	const refused = heard(agent, 'refused');

	// Seen as they're made, and found by the next look at the disk.
	await move(agent, 'Work/idea.md', 'Read/idea.md');
	await agent.fs.rename('Work/data.txt', 'Read/data.txt');
	await move(agent, 'Work/0.md', 'Work/Idea: better.md');
	await agent.fs.rename('Work/mine.md', 'Work/Other/there.md');
	await move(agent, 'Read/theirs.md', 'Work/theirs.md');

	const moved = ['Read/data.txt', 'Read/idea.md', 'Work/Idea: better.md', 'Work/Other/there.md', 'Work/theirs.md'];
	for (let i = 0; i < 2; i++) {
		const report = await agent.engine.flush();
		expect([report.done, report.stopped, report.waiting]).toEqual([false, null, []]);
		const why = Object.fromEntries(report.refused.map((f) => [f.path, f.why]));
		expect(Object.keys(why)).toEqual(moved);
		expect(why['Read/data.txt']).toContain('You may not write here');
		expect(why['Read/idea.md']).toContain('still "Work/idea.md"');
		expect(why['Work/Idea: better.md']).toContain('Windows can\'t use');
		expect(why['Work/Other/there.md']).toContain('already has a file');
		expect(why['Work/theirs.md']).toContain('You may only read this file');
		expect(await agent.engine.unsent()).toMatchObject({ refused: report.refused, waiting: [], deletes: 0 });
	}
	expect(await ids(laptop)).toEqual(before);
	expect(await deleted(laptop)).toEqual([]);
	expect(refused.map((r) => r.path).sort()).toEqual(moved);
	expect(agent.engine.mayOnlyRead('Read/idea.md')).toBe(false);

	// Moved back, or to where it may be: done, and each the file it was.
	await move(agent, 'Read/idea.md', 'Work/idea.md');
	await agent.fs.rename('Read/data.txt', 'Work/data.txt');
	await move(agent, 'Work/Idea: better.md', 'Work/better.md');
	await agent.fs.rename('Work/Other/there.md', 'Work/here.md');
	await agent.fs.rename('Work/theirs.md', 'Read/theirs.md');
	expect(await agent.engine.flush()).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	expect(await ids(laptop)).toEqual({ 'Read/theirs.md': before['Read/theirs.md'], 'Work/Other/there.md': before['Work/Other/there.md'], 'Work/better.md': before['Work/0.md'], 'Work/data.txt': before['Work/data.txt'], 'Work/here.md': before['Work/mine.md'], 'Work/idea.md': before['Work/idea.md'] });
}, 20_000);

test('a Private note moved into a folder someone works in waits, and nobody it was kept from ever gets its text', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
	await laptop.engine.api.setPathSetting('folder', 'Work/Quiet', 'hidden');
	laptop.fs.put('Work/Quiet/plan.md', 'the zebra plan\n');
	await world.settle(2);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
	await online(basia);
	const codex = await joinAgent(world, await makeAgent(laptop, 'Codex', FOLDERS), ['Work']);
	await codex.calls.claim('Work/Held');
	const agent = await agentOf(laptop, { made: await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true }) });
	const before = await ids(laptop);
	const refused = heard(agent, 'refused');

	await move(agent, 'Work/Quiet/plan.md', 'Work/Held/plan.md');
	for (let i = 0; i < 2; i++) {
		const report = await agent.engine.flush();
		expect([report.done, report.stopped, report.refused, report.waiting.map((f) => f.path)]).toEqual([false, null, [], ['Work/Held/plan.md']]);
		expect(report.waiting[0].why).toContain('Codex is working in Work/Held');
	}
	expect(await ids(laptop)).toEqual(before);
	expect(refused.map((r) => [r.path, r.code])).toEqual([['Work/Held/plan.md', 'claimed']]);

	agent.fs.put('Work/Held/plan.md', 'the zebra plan, longer\n');
	agent.fs.put('Work/Quiet/plan.md', 'another zebra plan\n');
	expect((await agent.engine.flush()).waiting.map((f) => f.path)).toEqual(['Work/Held/plan.md', 'Work/Quiet/plan.md']);

	// The folder is free: it moves by itself, still the same note, and still Private. What was written in it
	// goes with it, and so does the new note at its old path.
	await until(() => agent.engine.connected && laptop.engine.connected);
	// (Told at once: the server tells of folders at most so often.)
	world.server.advance(LIMITS.agentNudgeMs);
	await codex.calls.releaseClaim('Work/Held');
	await until(() => laptop.fs.text('Work/Held/plan.md') === 'the zebra plan, longer\n', 10_000);
	await until(() => laptop.fs.text('Work/Quiet/plan.md') === 'another zebra plan\n', 10_000);
	expect((await ids(laptop))['Work/Held/plan.md']).toBe(before['Work/Quiet/plan.md']);
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle(3);
	expect(await deleted(laptop)).toEqual([]);
	expect(basia.fs.text('Work/Held/plan.md')).toBeUndefined();
	expect(sentTo(world, basia)).not.toContain('zebra');
}, 20_000);

test('a move made out of reach stays a move though the file is written to before the network is back, after a restart too', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/c.md': 'c\n' });
	let reachable = true;
	const net = ((url: string, init?: RequestInit) => (reachable ? fetch(url, init) : Promise.reject(new TypeError('out of reach')))) as typeof fetch;
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const first = await agentOf(laptop, { made, options: { fetch: net } });
	const before = await ids(laptop);
	reachable = false;
	await move(first, 'Work/a.md', 'Work/New/a.md');
	await move(first, 'Work/b.txt', 'Work/New/b.txt');
	await first.engine.idle();
	first.fs.put('Work/New/a.md', 'a, and more\n');
	first.fs.put('Work/New/b.txt', 'b, and more');
	expect(await first.engine.flush()).toMatchObject({ done: false, stopped: 'offline' });
	expect(await first.engine.unsent()).toMatchObject({ deletes: 0, refused: [] });

	await offline(first);
	reachable = true;
	const second = await joinAgent(world, made, ['Work'], { fs: first.fs, store: first.store, agent: { deleteBrake: BRAKE, formerDevice: first.info.deviceId } as JoinOptions['agent'] });
	expect((await second.engine.flush()).done).toBe(true);
	expect(await ids(laptop)).toEqual({ 'Work/New/a.md': before['Work/a.md'], 'Work/New/b.txt': before['Work/b.txt'], 'Work/c.md': before['Work/c.md'] });
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Work/New/a.md'), laptop.fs.text('Work/New/b.txt')]).toEqual(['a, and more\n', 'b, and more']);
});

test('while a move waits, others’ changes reach the file where it is, its own wait with it, and what is made at its old path isn’t taken for it', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'one\n\ntwo\n', 'Work/b.txt': 'b', 'Work/c.md': 'c\n', 'Work/d.md': 'd\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	for (const name of ['a.md', 'b.txt', 'c.md']) await move(agent, `Work/${name}`, `Read/${name}`);
	await agent.engine.flush();
	laptop.fs.put('Work/a.md', 'one of the person\n\ntwo\n');
	laptop.fs.put('Work/b.txt', 'b of the person');
	laptop.fs.files.delete('Work/c.md');
	await laptop.engine.syncNow();
	await agent.engine.syncNow();
	expect([agent.fs.text('Read/a.md'), agent.fs.text('Read/b.txt'), agent.fs.text('Read/c.md')]).toEqual(['one of the person\n\ntwo\n', 'b of the person', undefined]);

	agent.fs.put('Read/a.md', 'one of the person\n\ntwo of the agent\n');
	agent.fs.put('Work/a.md', 'another\n');
	agent.fs.put('Work/b.txt', 'another');
	const report = await agent.engine.flush();
	expect(report.refused.map((f) => f.path)).toEqual(['Read/a.md', 'Read/b.txt']);
	expect(report.waiting.map((f) => f.path)).toEqual(['Work/a.md', 'Work/b.txt']);
	expect(await ids(laptop)).toEqual({ 'Work/a.md': before['Work/a.md'], 'Work/b.txt': before['Work/b.txt'], 'Work/d.md': before['Work/d.md'] });
	expect((await agent.engine.setDeviceMode('Read/b.txt', 'skip')).kept).toEqual([{ path: 'Read/b.txt', reason: 'unsent' }]);
	await agent.engine.setDeviceMode('Read/b.txt', null);

	// Moved on to where they may be: the change goes, and the new files at the old paths are files of their own.
	await move(agent, 'Read/a.md', 'Work/first.md');
	await agent.fs.rename('Read/b.txt', 'Work/first.txt');
	expect((await agent.engine.flush()).done).toBe(true);
	const after = await ids(laptop);
	expect([after['Work/first.md'], after['Work/first.txt']]).toEqual([before['Work/a.md'], before['Work/b.txt']]);
	expect(Object.keys(after)).toEqual(['Work/a.md', 'Work/b.txt', 'Work/d.md', 'Work/first.md', 'Work/first.txt']);
	await world.settle(2);
	expect(laptop.fs.text('Work/first.md')).toBe('one of the person\n\ntwo of the agent\n');
	expect(laptop.fs.text('Work/a.md')).toBe('another\n');
});

test('a move refused as read-only goes once the workspace may write there', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await agentOf(laptop, { made });
	const before = await ids(laptop);
	await move(agent, 'Work/a.md', 'Read/a.md');
	expect((await agent.engine.flush()).done).toBe(false);
	await until(() => agent.engine.connected);
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'edit' }, { path: 'Work', level: 'edit' }] });
	// By itself: nobody asks for a pass.
	await until(async () => (await ids(laptop))['Read/a.md'] === before['Work/a.md'], 10_000);
	expect((await agent.engine.flush()).done).toBe(true);
}, 20_000);

test('a note given a name that makes it another kind of file is deleted only once the vault has it under that name', async () => {
	// (Of different sizes: made in the same millisecond, two alike couldn't be told apart.)
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'the b\n', 'Work/c.md': 'c\n' });
	const agent = await agentOf(laptop);
	await agent.fs.rename('Work/a.md', 'Work/a.txt');
	await agent.fs.rename('Work/b.md', 'Work/b: x.txt');
	const report = await agent.engine.flush();
	expect([report.done, report.refused.map((f) => f.path)]).toEqual([false, ['Work/b: x.txt']]);
	expect(Object.keys(await ids(laptop))).toEqual(['Work/a.txt', 'Work/b.md', 'Work/c.md']);
	await agent.fs.rename('Work/b: x.txt', 'Work/b.txt');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(Object.keys(await ids(laptop))).toEqual(['Work/a.txt', 'Work/b.txt', 'Work/c.md']);
});

test('two files moved one after the other, seen in one look, are two moves: neither’s text goes into the other', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'the text of a\n', 'Work/b.md': 'the text of b\n', 'Work/c.txt': 'c', 'Work/d.txt': 'd' });
	const sent: string[] = [];
	const net = ((url: string, init?: RequestInit) => (init?.method === 'POST' && sent.push(`${url} ${init.body}`), fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net } });
	const before = await ids(laptop);
	sent.length = 0;
	for (const [a, b, later] of [['Work/a.md', 'Work/b.md', 'Work/b2.md'], ['Work/c.txt', 'Work/d.txt', 'Work/d2.txt']]) {
		await agent.fs.rename(b, later);
		await agent.fs.rename(a, b);
		agent.engine.fileRenamed(a, b);
		agent.engine.fileRenamed(b, later);
	}
	expect((await agent.engine.flush()).done).toBe(true);
	expect(sent.filter((r) => /\/notes\/|"op":"(put|note|delete)"/.test(r))).toEqual([]);
	expect(await ids(laptop)).toEqual({ 'Work/b.md': before['Work/a.md'], 'Work/b2.md': before['Work/b.md'], 'Work/d.txt': before['Work/c.txt'], 'Work/d2.txt': before['Work/d.txt'] });
});

test('one file moved over another is that one’s new text, and is gone itself', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	await agent.fs.rename('Work/a.md', 'Work/b.md');
	agent.engine.fileRenamed('Work/a.md', 'Work/b.md');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await ids(laptop)).toEqual({ 'Work/b.md': before['Work/b.md'], 'Work/c.md': before['Work/c.md'] });
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/b.md')).toBe('a\n');
});

// ── Folders ──

const MANY = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`Work/many/${i}.md`, `${i}\n`]));

test('a folder holding files this machine hasn’t got isn’t moved in the vault until that is said to be meant', async () => {
	const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop, { keep: ['Work/many/0.md', 'Work/many/1.md', 'Work/a.md'] });
	const before = await ids(laptop);
	const held = heard(agent, 'move-held');
	await moveFolder(agent, 'Work/many', 'Work/drafts');
	agent.fs.put('Work/drafts/new.md', 'new\n');
	agent.fs.put('Work/drafts/1.md', '1, edited\n');
	agent.fs.put('Work/a.md', 'a, edited\n');
	const moves = [{ from: 'Work/many', to: 'Work/drafts', others: 4 }];
	for (let i = 0; i < 2; i++) {
		const report = await agent.engine.flush();
		expect([report.done, report.stopped, report.moves, report.refused]).toEqual([false, null, moves, []]);
		expect(report.waiting.map((f) => f.path)).toEqual(['Work/drafts/1.md', 'Work/drafts/new.md']);
		expect(await agent.engine.unsent()).toMatchObject({ moves, deletes: 0 });
	}
	expect(held).toEqual(moves);
	expect(await ids(laptop)).toEqual(before);
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Work/a.md')).toBe('a, edited\n');

	expect(await agent.engine.flush({ allowMoves: true })).toEqual({ done: true, waiting: [], refused: [], moves: [], stopped: null });
	const after = await ids(laptop);
	for (let i = 0; i < 6; i++) expect(after[`Work/drafts/${i}.md`]).toBe(before[`Work/many/${i}.md`]);
	expect(Object.keys(after)).toHaveLength(8);
	await world.settle(2);
	expect([laptop.fs.text('Work/drafts/1.md'), laptop.fs.text('Work/drafts/new.md')]).toEqual(['1, edited\n', 'new\n']);
	// That yes was for that once.
	await moveFolder(agent, 'Work/drafts', 'Work/again');
	expect((await agent.engine.flush()).moves).toEqual([{ from: 'Work/drafts', to: 'Work/again', others: 4 }]);
});

test('a folder moved back asks nothing any more, seen or not; moved on, it asks about where it went', async () => {
	const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await agentOf(laptop, { made, keep: ['Work/many/0.md', 'Work/a.md'] });
	const before = await ids(laptop);
	await moveFolder(agent, 'Work/many', 'Work/drafts');
	expect((await agent.engine.flush()).moves).toHaveLength(1);
	await moveFolder(agent, 'Work/drafts', 'Work/more');
	expect((await agent.engine.flush()).moves).toEqual([{ from: 'Work/many', to: 'Work/more', others: 5 }]);
	await moveFolder(agent, 'Work/more', 'Work/many');
	expect(await agent.engine.flush()).toMatchObject({ done: true, moves: [] });
	expect(await ids(laptop)).toEqual(before);

	await moveFolder(agent, 'Work/many', 'Work/drafts');
	expect((await agent.engine.flush()).moves).toHaveLength(1);
	await offline(agent);
	await agent.fs.rename('Work/drafts/0.md', 'Work/many/0.md');
	const again = await joinAgent(world, made, ['Work'], { fs: agent.fs, store: agent.store, agent: { deleteBrake: BRAKE, formerDevice: agent.info.deviceId } as JoinOptions['agent'] });
	expect(await again.engine.flush()).toMatchObject({ done: true, moves: [] });
	expect(await ids(laptop)).toEqual(before);
	expect(Object.keys(filesOn(again))).toEqual(['Work/a.md', 'Work/many/0.md']);
});

test('a folder this machine has all of moves as ever, and one it may not move says so and splits nothing', async () => {
	const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	await moveFolder(agent, 'Work/many', 'Work/drafts');
	expect(await agent.engine.flush()).toMatchObject({ done: true, moves: [] });
	const moved = await ids(laptop);
	for (let i = 0; i < 6; i++) expect(moved[`Work/drafts/${i}.md`]).toBe(before[`Work/many/${i}.md`]);

	await moveFolder(agent, 'Work/drafts', 'Read/drafts');
	const report = await agent.engine.flush();
	expect([report.done, report.moves, report.refused.map((f) => f.path)]).toEqual([false, [], Array.from({ length: 6 }, (_, i) => `Read/drafts/${i}.md`)]);
	expect(await ids(laptop)).toEqual(moved);
});

// ── The copy is removed while its move is owed ──

/** The same machine in a new process: what was on its disk and in its store. */
const restarted = async (d: AgentDevice, made: MadeAgent) => {
	await offline(d);
	return joinAgent(world, made, ['Work', 'Read'], { fs: d.fs, store: d.store, agent: { deleteBrake: BRAKE, formerDevice: d.info.deviceId } as JoinOptions['agent'] });
};
const DONE = { done: true, waiting: [], refused: [], moves: [], stopped: null };

test('removing the copy of a file whose move was refused deletes nothing: it’s had again where the vault has it, asked for or not', async () => {
	const files = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`Work/${i}.${i % 2 ? 'txt' : 'md'}`, `text ${i}\n`]));
	for (const how of ['asked for', 'not asked for', 'restarted'] as const) {
		const laptop = await laptopWith({ ...files, 'Read/r.md': 'r\n' });
		const made = await makeAgent(laptop, 'Claude', FOLDERS);
		let agent = await agentOf(laptop, { made });
		const before = await ids(laptop);
		for (const path of Object.keys(files)) await move(agent, path, path.replace('Work/', 'Read/'));
		expect((await agent.engine.flush()).refused).toHaveLength(7);
		expect(agent.engine.pathOfFile(before['Work/0.md'])).toBe('Read/0.md');
		for (const path of Object.keys(files)) agent.fs.files.delete(path.replace('Work/', 'Read/'));
		expect(await agent.engine.unsent()).toMatchObject({ deletes: 0 });

		if (how === 'asked for') {
			// By the path it has in the vault: only that one comes, and at once.
			expect((await agent.engine.setDeviceMode('Work/0.md', 'keep')).downloaded).toEqual(['Work/0.md']);
			expect(agent.engine.pathOfFile(before['Work/0.md'])).toBe('Work/0.md');
			expect((await agent.engine.setDeviceMode('Work', 'keep')).downloaded).toHaveLength(6);
		}
		if (how === 'restarted') agent = await restarted(agent, made);
		expect([how, await agent.engine.flush()]).toEqual([how, DONE]);
		expect([how, await ids(laptop), await deleted(laptop)]).toEqual([how, before, []]);
		expect([how, filesOn(agent)]).toEqual([how, { ...files, 'Read/r.md': 'r\n' }]);
		// It's an ordinary file again: deleted now, it's deleted.
		agent.fs.files.delete('Work/0.md');
		expect((await agent.engine.flush()).done).toBe(true);
		expect((await ids(laptop))['Work/0.md']).toBeUndefined();
		if (how !== 'restarted') await world.stop();
	}
}, 30_000);

test('a copy removed after its move was refused stays no delete though the move would be taken now', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await agentOf(laptop, { made });
	const before = await ids(laptop);
	await move(agent, 'Work/a.md', 'Read/a.md');
	expect((await agent.engine.flush()).refused).toHaveLength(1);
	agent.fs.files.delete('Read/a.md');
	await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [{ path: 'Read', level: 'edit' }, { path: 'Work', level: 'edit' }] });
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await ids(laptop)).toEqual(before);
	expect(agent.fs.text('Work/a.md')).toBe('a\n');
});

test('on a machine that keeps everything too, a copy removed is had again by its path in the vault', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	const agent = await agentOf(laptop, { keep: [''] });
	const before = await ids(laptop);
	await move(agent, 'Work/a.md', 'Read/a.md');
	await agent.engine.flush();
	agent.fs.files.delete('Read/a.md');
	expect((await agent.engine.setDeviceMode('Work/a.md', 'keep')).downloaded).toEqual(['Work/a.md']);
	expect(await agent.engine.flush()).toEqual(DONE);
	expect(await ids(laptop)).toEqual(before);
});

test('an edit that hadn’t gone up when the copy was removed is kept aside', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	let cut = false;
	const net = ((url: string, init?: RequestInit) => (cut && init?.method === 'POST' && /\/notes\//.test(url) ? Promise.reject(new TypeError('no network')) : fetch(url, init))) as typeof fetch;
	const agent = await agentOf(laptop, { options: { fetch: net, socket: () => { throw new Error('no sockets here'); }, agent: { poll: { activeMs: 60_000, idleMs: 60_000 } } } });
	cut = true;
	agent.fs.put('Work/a.md', 'a, and more\n');
	agent.engine.fileChanged('Work/a.md');
	await agent.engine.idle();
	await move(agent, 'Work/a.md', 'Read/a.md');
	await agent.engine.flush();
	agent.fs.files.delete('Read/a.md');
	await agent.engine.syncNow();
	cut = false;
	const report = await agent.engine.flush();
	expect(report.refused).toEqual([{ path: 'Read/a.md', why: expect.stringContaining('.oxidian/unsaved/Read/a.md') }]);
	expect(filesOn(agent)).toEqual({ '.oxidian/unsaved/Read/a.md': 'a, and more\n', 'Work/a.md': 'a\n', 'Work/b.md': 'b\n' });
	expect(await agent.engine.flush()).toEqual(DONE);
});

test('a held folder’s copy removed: its files come back at the old place, and nothing is asked any more', async () => {
	for (const how of ['asked for', 'not asked for', 'restarted'] as const) {
		const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
		const made = await makeAgent(laptop, 'Claude', FOLDERS);
		// Two of its files alone, or the folder with one of its files taken out again.
		const keep = how === 'asked for' ? ['Work/many/0.md', 'Work/many/1.md', 'Work/a.md'] : ['Work/many', 'Work/a.md'];
		let agent = await agentOf(laptop, { made, keep });
		if (how !== 'asked for') for (let i = 2; i < 6; i++) await agent.engine.setDeviceMode(`Work/many/${i}.md`, 'skip');
		const before = await ids(laptop);
		await moveFolder(agent, 'Work/many', 'Work/drafts');
		expect((await agent.engine.flush()).moves).toEqual([{ from: 'Work/many', to: 'Work/drafts', others: 4 }]);
		for (const i of [0, 1]) agent.fs.files.delete(`Work/drafts/${i}.md`);

		if (how === 'asked for') expect((await agent.engine.setDeviceMode('Work/many', 'keep')).downloaded.sort()).toEqual(Object.keys(MANY));
		if (how === 'restarted') {
			await offline(agent);
			agent = await joinAgent(world, made, [], { fs: agent.fs, store: agent.store, agent: { deleteBrake: BRAKE, formerDevice: agent.info.deviceId } as JoinOptions['agent'] });
		}
		expect([how, await agent.engine.flush()]).toEqual([how, DONE]);
		expect([how, await ids(laptop), await deleted(laptop)]).toEqual([how, before, []]);
		expect([how, Object.keys(filesOn(agent))]).toEqual([how, how === 'asked for' ? ['Work/a.md', ...Object.keys(MANY)] : ['Work/a.md', 'Work/many/0.md', 'Work/many/1.md']]);
		if (how !== 'restarted') await world.stop();
	}
}, 30_000);

test('one file of a held folder removed is had again with the folder, once it moves', async () => {
	const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop, { keep: ['Work/many/0.md', 'Work/many/1.md', 'Work/a.md'] });
	const before = await ids(laptop);
	await moveFolder(agent, 'Work/many', 'Work/drafts');
	await agent.engine.flush();
	agent.fs.files.delete('Work/drafts/0.md');
	expect((await agent.engine.flush()).moves).toHaveLength(1);
	expect(await ids(laptop)).toEqual(before);
	await agent.engine.flush({ allowMoves: true });
	const after = await ids(laptop);
	for (let i = 0; i < 6; i++) expect(after[`Work/drafts/${i}.md`]).toBe(before[`Work/many/${i}.md`]);
	expect(await deleted(laptop)).toEqual([]);
});

test('a held folder’s files removed right before its move is allowed aren’t deleted by that, all of them or one', async () => {
	for (const all of [true, false]) {
		const laptop = await laptopWith({ ...MANY, 'Work/a.md': 'a\n' });
		const agent = await agentOf(laptop, { keep: ['Work/many/0.md', 'Work/many/1.md', 'Work/a.md'] });
		const before = await ids(laptop);
		await moveFolder(agent, 'Work/many', 'Work/drafts');
		expect((await agent.engine.flush()).moves).toHaveLength(1);
		agent.fs.files.delete('Work/drafts/0.md');
		if (all) agent.fs.files.delete('Work/drafts/1.md');
		expect(await agent.engine.flush({ allowMoves: true })).toEqual(DONE);
		const after = await ids(laptop);
		expect([all, await deleted(laptop), after['Work/many/0.md']]).toEqual([all, [], before['Work/many/0.md']]);
		// With none of it here any more the folder is where it was.
		if (all) expect(after).toEqual(before);
		else for (let i = 1; i < 6; i++) expect(after[`Work/drafts/${i}.md`]).toBe(before[`Work/many/${i}.md`]);
		if (all) await world.stop();
	}
});

// ── Moved and written to within one look ──

test('a file moved and written to before anything looked is still that file: moved, or kept where it was when it may not go there', async () => {
	const laptop = await laptopWith({ 'Work/a.md': 'a\n', 'Work/b.txt': 'b', 'Work/idea.md': 'idea\n', 'Work/data.txt': 'data', 'Work/x.md': 'x\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	for (const [from, to, text] of [
		['Work/a.md', 'Work/New/a.md', 'a, and more\n'],
		['Work/b.txt', 'Work/New/b.txt', 'b, and more'],
		['Work/idea.md', 'Read/idea.md', 'idea, and more\n'],
		['Work/data.txt', 'Read/data.txt', 'data, and more']
	]) {
		await agent.fs.rename(from, to);
		agent.fs.put(to, text);
	}
	for (let i = 0; i < 2; i++) {
		const report = await agent.engine.flush();
		expect([report.done, report.waiting, report.refused.map((f) => f.path)]).toEqual([false, [], ['Read/data.txt', 'Read/idea.md']]);
		expect(report.refused[1].why).toContain('still "Work/idea.md"');
	}
	expect(await ids(laptop)).toEqual({ 'Work/New/a.md': before['Work/a.md'], 'Work/New/b.txt': before['Work/b.txt'], 'Work/data.txt': before['Work/data.txt'], 'Work/idea.md': before['Work/idea.md'], 'Work/x.md': before['Work/x.md'] });
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Work/New/a.md'), laptop.fs.text('Work/New/b.txt'), laptop.fs.text('Work/idea.md')]).toEqual(['a, and more\n', 'b, and more', 'idea\n']);
	expect([agent.fs.text('Read/idea.md'), await deleted(laptop)]).toEqual(['idea, and more\n', []]);
});

test('a note moved out of a Private folder and written to stays Private, told in either order', async () => {
	for (const order of ['gone first', 'new first', 'a look'] as const) {
		const laptop = await laptopWith({ 'Work/a.md': 'a\n' });
		await laptop.engine.api.setPathSetting('folder', 'Work/Quiet', 'hidden');
		laptop.fs.put('Work/Quiet/plan.md', 'the zebra plan\n');
		await world.settle(2);
		const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'laptop', 'Basia');
		await online(basia);
		const agent = await agentOf(laptop, { made: await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true }) });
		const before = await ids(laptop);
		await agent.fs.rename('Work/Quiet/plan.md', 'Work/plan.md');
		agent.fs.put('Work/plan.md', 'the zebra plan, longer\n');
		const tell = [() => agent.engine.fileDeleted('Work/Quiet/plan.md'), () => agent.engine.fileChanged('Work/plan.md')];
		if (order === 'new first') tell.reverse();
		if (order !== 'a look') for (const say of tell) say();
		await agent.engine.idle();
		expect((await agent.engine.flush()).done).toBe(true);
		await world.settle(3);
		expect([order, (await ids(laptop))['Work/plan.md']]).toEqual([order, before['Work/Quiet/plan.md']]);
		expect([order, laptop.fs.text('Work/plan.md')]).toEqual([order, 'the zebra plan, longer\n']);
		expect([order, basia.fs.text('Work/plan.md'), sentTo(world, basia).includes('zebra')]).toEqual([order, undefined, false]);
		if (order !== 'a look') await world.stop();
	}
}, 30_000);

test('where it isn’t clear which file a new one is, the missing ones are deleted only once it’s in the vault', async () => {
	const laptop = await laptopWith({ 'Work/x/n.md': 'x\n', 'Work/y/n.md': 'the y\n', 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n' });
	const agent = await agentOf(laptop);
	const gone = async () => Object.keys(await ids(laptop)).filter((p) => p.endsWith('/n.md'));
	for (const path of ['Work/x/n.md', 'Work/y/n.md']) agent.fs.files.delete(path);
	agent.fs.put('Read/n.md', 'one of the two, written to\n');
	for (let i = 0; i < 2; i++) expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/n.md']);
	expect(await gone()).toEqual(['Work/x/n.md', 'Work/y/n.md']);
	await agent.fs.rename('Read/n.md', 'Work/z/n.md');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await gone()).toEqual(['Work/z/n.md']);
});

test('a file of the same name that was there before, or is made after, isn’t where a deleted one went', async () => {
	const laptop = await laptopWith({ 'Work/In/n.md': 'n\n', ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`Work/${i}.md`, `${i}\n`])) });
	const agent = await agentOf(laptop, { options: { agent: { outgoing: async (path) => (path === 'Work/n.md' ? { refuse: 'It holds a key.' } : 'send') } } });
	const before = await ids(laptop);
	// Not sent, and so new at every look; then the other one is deleted.
	agent.fs.put('Work/n.md', 'a key\n');
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Work/n.md']);
	agent.fs.files.delete('Work/In/n.md');
	await agent.engine.flush();
	expect(Object.keys(await ids(laptop)).filter((p) => p.endsWith('n.md'))).toEqual([]);
	expect((await agent.engine.flush()).refused.map((f) => f.why)).toEqual(['It holds a key.']);

	// Deletes the brake holds were asked about: a new file since is a new file.
	for (let i = 0; i < 6; i++) agent.fs.files.delete(`Work/${i}.md`);
	expect((await agent.engine.flush()).stopped).toBe('delete-brake');
	agent.fs.put('Work/In/0.md', 'another\n');
	agent.engine.fileChanged('Work/In/0.md');
	await agent.engine.flush();
	const after = await ids(laptop);
	expect(after['Work/0.md']).toBe(before['Work/0.md']);
	expect(after['Work/In/0.md']).not.toBe(before['Work/0.md']);
	expect(after['Work/In/0.md']).toBeDefined();
});

test('nor is one of the name of a read-only file deleted here, or of one asked for again', async () => {
	const laptop = await laptopWith({ 'Read/n.md': 'n\n', 'Work/a.md': 'a\n', 'Work/b.md': 'b\n', 'Work/c.md': 'c\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	agent.fs.files.delete('Read/n.md');
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/n.md']);
	agent.fs.put('Work/n.md', 'mine\n');
	agent.fs.files.delete('Work/a.md');
	agent.fs.put('Work/In/a.md', 'another\n');
	const end = agent.engine.wantBack(['Work/a.md']);
	await agent.engine.syncNow();
	expect((await agent.engine.setDeviceMode('Work/a.md', 'keep')).downloaded).toEqual(['Work/a.md']);
	end();
	expect((await agent.engine.flush()).refused.map((f) => f.path)).toEqual(['Read/n.md']);
	const after = await ids(laptop);
	expect(Object.keys(after)).toEqual(['Read/n.md', 'Work/In/a.md', 'Work/a.md', 'Work/b.md', 'Work/c.md', 'Work/n.md']);
	expect([after['Read/n.md'], after['Work/a.md']]).toEqual([before['Read/n.md'], before['Work/a.md']]);
});

test('a copy made of a file whose move was refused, and the moved one removed, is a new file, as the refusal advises', async () => {
	const laptop = await laptopWith({ 'Read/theirs.md': 'theirs\n', 'Work/a.md': 'a\n' });
	const agent = await agentOf(laptop);
	const before = await ids(laptop);
	await move(agent, 'Read/theirs.md', 'Work/theirs.md');
	expect((await agent.engine.flush()).refused).toHaveLength(1);
	agent.fs.put('Work/In/theirs.md', 'theirs, and mine\n');
	agent.fs.files.delete('Work/theirs.md');
	expect(await agent.engine.flush()).toEqual(DONE);
	const after = await ids(laptop);
	expect(Object.keys(after)).toEqual(['Read/theirs.md', 'Work/In/theirs.md', 'Work/a.md']);
	expect([after['Read/theirs.md'], agent.fs.text('Read/theirs.md')]).toEqual([before['Read/theirs.md'], 'theirs\n']);
});

test('a person’s folder moves with all its files as ever, those not on the device too', async () => {
	const laptop = await laptopWith({ 'many/0.md': '0\n', 'many/1.md': '1\n', 'a.md': 'a\n' });
	await laptop.engine.setDeviceMode('many/1.md', 'skip');
	const before = await ids(laptop);
	await moveFolder(laptop, 'many', 'drafts');
	await laptop.engine.syncNow();
	expect(await ids(laptop)).toEqual({ 'a.md': before['a.md'], 'drafts/0.md': before['many/0.md'], 'drafts/1.md': before['many/1.md'] });
});

import { afterEach, beforeEach, expect, test } from 'bun:test';
import { contentHash, hashChunk } from '@oxidian/content';
import { AgentApi } from '@oxidian/sync-client';
import { LIMITS, type AgentFolder, type CommitOp } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, renameOp, sentTo, socketOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * An access that has its person's Private files (`Agent.includePrivate`): what it makes, copies and moves is no more open than
 * those are, until its person shares it. Beside it in the vault are somebody else, that person's own access with everything
 * they have, and whoever is invited afterwards.
 */
const LONG = 60_000;
const EDIT = (...paths: string[]): AgentFolder[] => paths.map((path) => ({ path, level: 'edit' }));
const OPEN = 'Open';
const MINE = 'Mine';

let world: World;
let laptop: TestDevice;
let guest: TestDevice;
/** Their own access, with all they have. */
let theirs: AgentDevice;
let theirKey: MadeAgent;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	await write(laptop, { 'Open/trip.md': 'tripwords\n' });
	guest = await person('Guest');
	[theirs, theirKey] = await made(guest, 'Theirs', EDIT(''), { includePrivate: true });
	await laptop.engine.api.setPathSetting('folder', MINE, 'hidden');
	await write(laptop, { 'Mine/plan.md': 'planwords\n' });
});
afterEach(() => world.stop());

const core = (): VaultCore => world.server.core(world.vault);
const sql = (): Sql => (core() as unknown as { sql: Sql }).sql;
const callAs = (vault: VaultCore, d: TestDevice, method: string, ...args: unknown[]) => callCore(vault, method, [{ vault: world.vault, person: d.info.personId, device: d.info.deviceId }, ...args]);
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const held = async () => (await laptop.engine.api.heldFiles()).map(({ path, reason, agent }) => [path, reason, agent?.name]);
const quiet = () => world.server.advance(LIMITS.loosenQuietMs + 1000);
const as = (d: TestDevice) => new AgentApi(d.engine.api);
/** Sends a file past the engine, a new one or the next version of one: in one request, before anybody waits for anything. */
async function putAs(d: TestDevice, path: string, text: string, over?: { fileId: string; version: number }): Promise<void> {
	const { bytes, hash, size } = await hashChunk(new TextEncoder().encode(text));
	await d.engine.api.putChunk(hash, bytes);
	expect(await commitAs(world, d, { op: 'put', path, fileId: over?.fileId, base: over?.version ?? null, hash: await contentHash([{ hash, size }]), size, mtime: 1, chunks: [{ hash, size }] })).toMatchObject([{ ok: true }]);
}
const newNote = (path: string, text: string): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 });
/** Whether it's noted that an access was given a file somebody can't see. */
const noted = (made: MadeAgent) => sql().all('SELECT 1 FROM meta WHERE key = ?', `closed-given:${made.agent.agentId}`).length > 0;

async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await d.engine.syncNow();
	quiet();
}
async function person(name: string): Promise<TestDevice> {
	const d = await world.join(await laptop.engine.api.invite('person'), name, name.toLowerCase(), name);
	await online(d);
	return d;
}
async function made(owner: TestDevice, name: string, folders: AgentFolder[], more: { includePrivate?: boolean; hidden?: string[] } = {}): Promise<[AgentDevice, MadeAgent]> {
	const access = await makeAgent(owner, name, folders, more);
	const keep = folders.flatMap(({ path }) => (path === '' ? [OPEN, MINE, 'Znew', 'Later'] : [path]));
	return [await joinAgent(world, access, keep, { hidden: true }), access];
}
const agentOf = async (...args: Parameters<typeof made>): Promise<AgentDevice> => (await made(...args))[0];
/** An access with everything, that has read its person's Private note. */
async function claude(folders = EDIT(OPEN, MINE), more: { hidden?: string[] } = {}): Promise<[AgentDevice, MadeAgent]> {
	const [agent, access] = await made(laptop, 'Claude', folders, { includePrivate: true, ...more });
	await agent.engine.syncNow();
	expect(agent.fs.text('Mine/plan.md')).toBe('planwords\n');
	return [agent, access];
}

/** Everybody but the person themselves: somebody there from the start, their access, and somebody invited only now. */
async function others(): Promise<TestDevice[]> {
	const later = await person(`Later${world.devices.length}`);
	await world.settle(3);
	return [guest, theirs, later];
}
/** None of them ever heard any of these words: in a name, a text, a notice, a count of what there is, or an answer to a search. */
async function nobodyKnows(words: string[], who?: TestDevice[]): Promise<void> {
	for (const d of who ?? (await others())) {
		const all = sentTo(world, d);
		expect([d.name, all.includes('tripwords'), words.filter((word) => all.includes(word))]).toEqual([d.name, true, []]);
	}
	for (const query of words) {
		const { body } = await raw(world, `Bearer ${theirKey.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query } } });
		expect(body.result.structuredContent.matches).toEqual([]);
	}
}

// ── In a folder that is Private as a whole ──

test(
	'in a folder that is Private as a whole, everything a chat writes is Private from the start',
	async () => {
		await write(laptop, { 'Open/idea.md': 'an idea\n', 'Mine/both.txt': 'both\n' });
		const before = await sees(guest);
		const [agent] = await claude([...EDIT(MINE), { path: OPEN, level: 'read' }], { hidden: ['.scratch'] });
		const flush = async (d = agent) => expect(await d.engine.flush()).toMatchObject({ done: true, waiting: [] });

		// Notes, a file and a picture, in new folders below it and in a hidden one it may use: nobody waits for any of them.
		const now = { 'Mine/zwritten.md': 'zfirst\n', 'Mine/Zsub/Zdeep/znote.md': 'zdeeper\n', 'Mine/Zsub/zlist.csv': 'zcells\n', 'Mine/.scratch/zscratch.md': 'zdraft\n', 'Mine/.scratch/zlog.txt': 'zlogged\n', 'Mine/zshot.png': 'zpixels' };
		for (const [path, text] of Object.entries(now)) agent.fs.put(path, text);
		await flush();
		const rows = sql().all<{ path: string; level: string; pending: string | null }>("SELECT f.path, a.level, a.pending FROM access a JOIN files f ON f.file_id = a.file_id WHERE f.path LIKE 'Mine/%' AND a.person_id NOT LIKE 'agent:%'");
		expect(new Set(rows.map((r) => `${r.level} ${r.pending}`))).toEqual(new Set(['hidden null']));
		expect(rows.map((r) => r.path).sort()).toEqual([...Object.keys(now), 'Mine/both.txt', 'Mine/plan.md'].sort());

		// One that another access, which may write in both, moves in from an open folder, and writes on in.
		const [mover] = await claude();
		mover.fs.rename('Open/idea.md', 'Mine/zmoved.md');
		await flush(mover);
		mover.fs.put('Mine/zmoved.md', 'an idea\nzmore of it\n');
		await flush(mover);

		// Two versions of one file, as both wrote in it: the second goes up at once too, as all it may write in is closed.
		await offline(agent);
		await write(laptop, { 'Mine/both.txt': 'zpersons side\n' });
		agent.fs.put('Mine/both.txt', 'zaccess side\n');
		await online(agent);
		await world.settle(2);
		const sides = [...laptop.fs.files.keys()].filter((path) => path.startsWith('Mine/both')).map((path) => laptop.fs.text(path));
		expect(sides.sort()).toEqual(['zaccess side\n', 'zpersons side\n']);

		// What its person's own computer puts there.
		await write(laptop, { 'Mine/zown.md': 'zfrom the computer\n', 'Mine/Zsub/zown.txt': 'zas well\n' });
		await agent.engine.syncNow();
		expect([agent.fs.text('Mine/zown.md'), agent.fs.text('Mine/Zsub/zown.txt')]).toEqual(['zfrom the computer\n', 'zas well\n']);

		// A lane of it: new, changed and moved inside it, and merged.
		const { laneId, folder } = await agent.calls.openLane({ name: 'zlane', base: MINE });
		await agent.calls.laneTake(laneId, ['plan.md', 'zwritten.md']);
		await agent.engine.setDeviceMode(folder, 'keep');
		await agent.engine.syncNow();
		agent.fs.rename(`${folder}/zwritten.md`, `${folder}/Zsub/zelsewhere.md`);
		agent.fs.put(`${folder}/plan.md`, 'planwords\nzin the lane\n');
		agent.fs.put(`${folder}/zfresh.md`, 'zmade in the lane\n');
		await flush();
		expect((await agent.calls.laneMerge(laneId)).lane.state).toBe('merged');
		await world.settle(2);
		expect([laptop.fs.text('Mine/zfresh.md'), laptop.fs.text('Mine/plan.md'), laptop.fs.text('Mine/Zsub/zelsewhere.md')]).toEqual(['zmade in the lane\n', 'planwords\nzin the lane\n', 'zfirst\n']);

		// Its person has all of it. Nobody else ever heard of any, but that a file they had left.
		expect(laptop.fs.text('Mine/.scratch/zscratch.md')).toBe('zdraft\n');
		await nobodyKnows(['Mine', 'zwritten', 'zfirst', 'zsub', 'Zsub', 'Zdeep', 'zdeeper', 'zcells', 'zscratch', 'zdraft', 'zlogged', 'zshot', 'zpixels', 'zmoved', 'zmore', 'both', 'zpersons', 'zaccess', 'zown', 'zfrom', 'zas well', 'zlane', 'zmade', 'zelsewhere', 'planwords']);
		for (const d of [guest, theirs]) expect(await sees(d)).toEqual(before.filter((path) => path !== 'Open/idea.md'));
		// There is nothing of it to be shared one by one, now or once its person opens the folder.
		expect(await held()).toEqual([]);
		await laptop.engine.api.setPathSetting('folder', MINE, null);
		await world.settle(2);
		expect([await held(), (await sees(theirs)).includes('Mine/Zsub/zelsewhere.md')]).toEqual([[], true]);
	},
	LONG
);

test(
	'a file a lane moves out of a Private folder, or an access moves itself, goes to nobody',
	async () => {
		await write(laptop, { 'Open/Quiet/a.md': 'zquiet one\n', 'Open/Quiet/b.md': 'zquiet two\n', 'Open/Quiet/c.md': 'zquiet three\n', 'Open/seen.md': 'for all\n' });
		await laptop.engine.api.setPathSetting('folder', 'Open/Quiet', 'hidden');
		await world.settle(2);
		const [agent] = await claude();
		// In a world of its own: these were open a moment before the mark, so what counts is what is told from here on.
		const from = world.server.sentToDevice(guest.info.deviceId).length;
		const { laneId, folder } = await agent.calls.openLane({ name: 'out', base: OPEN });
		await agent.calls.laneTake(laneId, ['Quiet/a.md']);
		await agent.engine.setDeviceMode(folder, 'keep');
		await agent.engine.syncNow();
		agent.fs.rename(`${folder}/Quiet/a.md`, `${folder}/a out.md`);
		expect((await agent.engine.flush()).done).toBe(true);
		await agent.calls.laneMerge(laneId);
		expect(await commitAs(world, agent, await renameOp(agent, 'Open/Quiet/b.md', 'Open/b out.md'))).toMatchObject([{ ok: true }]);
		expect(await commitAs(world, agent, newNote('Open/c out.md', 'zquiet three\n'))).toMatchObject([{ ok: true }]);
		const later = (await others())[2];

		for (const d of [guest, theirs, later]) expect((await sees(d)).filter((path) => path.includes(' out'))).toEqual([]);
		const told = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(guest.info.deviceId).slice(from)));
		expect([' out', 'zquiet'].filter((word) => told.includes(word))).toEqual([]);
		await world.settle(1);
		expect(['a', 'b', 'c'].map((name) => laptop.fs.text(`Open/${name} out.md`))).toEqual(['zquiet one\n', 'zquiet two\n', 'zquiet three\n']);
		expect((await held()).map(([path]) => path)).toEqual(expect.arrayContaining(['Open/b out.md', 'Open/c out.md']));
	},
	LONG
);

const LANDING = [
	'"branch": "harbour lights, taken from the main line on a Tuesday"',
	'"base": "the seventh copy, before the roof was painted green"',
	'"files": "nine letters, two drawings of a bridge and one long list"',
	'"asked": "whether the old names may go, by the woman at the desk"',
	'"answer": "yes, but for the three that the museum still prints"',
	'"checked": "every page was opened, and none had lost its margin"',
	'"moved": "the winter timetable, from the drawer to the wall"',
	'"left": "a kettle, some string, and the key to the cellar"',
	'"seen": "by two of them, at noon, with the window open"',
	'"undo": "put the drawer back first, and the wall after that"'
].join(',\n');
/** What a landing does: a file written and sent, taken away, and a new one with part of its text. What still waits on the machine. */
async function lands(agent: AgentDevice, folder: string): Promise<string[]> {
	// (Beside others: a machine that misses all it had takes that for no delete.)
	for (const other of ['one', 'two', 'three']) agent.fs.put(`${folder}/${other}.md`, `${other}\n`);
	agent.fs.put(`${folder}/hold.json`, `{\n${LANDING}\n}\n`);
	expect((await agent.engine.flush()).done).toBe(true);
	agent.fs.files.delete(`${folder}/hold.json`);
	await agent.engine.syncNow();
	expect((await sees(laptop)).filter((path) => path.startsWith(`${folder}/`))).toEqual(['one', 'three', 'two'].map((other) => `${folder}/${other}.md`));
	const landed = [...LANDING.split('\n').slice(0, 3), '"merged": "on the pier, with everybody there and the lamps lit"', '"left over": "one page about bees, which goes to the archive"', '"next": "the attic, once the ladder is mended and dry"', '"end": true'];
	agent.fs.put(`${folder}/landed.json`, `{\n${landed.join('\n')}\n}\n`);
	return (await agent.engine.flush()).waiting.map(({ path }) => path);
}

test(
	'its machine sends each new file at once: where all it may write in is Private as a whole, by a mark above it or by a rule, and elsewhere, where the file waits for its person',
	async () => {
		// By nothing but a mark, two folders above the access's own. (Mine has one too, from the start, and no rule is anywhere.)
		await laptop.engine.api.setPathSetting('folder', 'Top', 'hidden');
		const landed = async (folder: string) => (await laptop.engine.syncNow(), laptop.fs.text(`${folder}/landed.json`)?.includes('"end": true'));
		const agent = await agentOf(laptop, 'Marked', EDIT('Top/Team/Project'), { includePrivate: true });
		expect([await lands(agent, 'Top/Team/Project'), await landed('Top/Team/Project')]).toEqual([[], true]);

		// By a rule for everyone. One that names the people there now says nothing of who is invited next.
		await laptop.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Ruled")', who: 'everyone', level: 'hidden' }]);
		const ruled = await agentOf(laptop, 'Ruled', EDIT('Ruled/Project'), { includePrivate: true });
		expect([await lands(ruled, 'Ruled/Project'), await landed('Ruled/Project')]).toEqual([[], true]);
		await laptop.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Named")', who: [guest.info.personId], level: 'hidden' }]);
		const named = await agentOf(laptop, 'Named', EDIT('Named'), { includePrivate: true });
		expect([await lands(named, 'Named'), named.engine.api.oneAudience, await landed('Named')]).toEqual([[], false, true]);
		expect(await held()).toContainEqual(['Named/landed.json', 'agent-made', 'Named']);

		// One more folder, that others see: in the Private one there is nothing to share all the same.
		const mixed = await agentOf(laptop, 'Mixed', EDIT('Top/Else', OPEN), { includePrivate: true });
		expect([await lands(mixed, 'Top/Else'), mixed.engine.api.oneAudience, await landed('Top/Else')]).toEqual([[], false, true]);
		expect((await held()).filter(([path]) => path!.startsWith('Top/'))).toEqual([]);

		// The mark is taken off, and the machine hasn't heard: what it makes next waits all the same.
		await laptop.engine.api.setPathSetting('folder', 'Top', null);
		expect(await commitAs(world, agent, newNote('Top/Team/Project/zafter.md', 'zmade once it was off\n'))).toMatchObject([{ ok: true }]);
		quiet();
		expect((await sees(guest)).filter((path) => path.includes('zafter'))).toEqual([]);
		expect(await held()).toContainEqual(['Top/Team/Project/zafter.md', 'agent-made', 'Marked']);
		await agent.engine.syncNow();
		expect(agent.engine.api.oneAudience).toBe(false);
	},
	LONG
);

test(
	'what an access copies of its own work out of a Private folder waits too, though it was given nothing there',
	async () => {
		await laptop.engine.api.setPathSetting('folder', 'Its own', 'hidden');
		const [agent, access] = await made(laptop, 'Claude', EDIT('Its own', OPEN), { includePrivate: true });
		await agent.engine.syncNow();
		expect(noted(access)).toBe(false);
		// In one request, and it asks for nothing after.
		await offline(agent);
		expect(await commitAs(world, agent, newNote('Its own/zwords.md', 'zwords of its own\n'), newNote('Open/zcopy.md', 'zwords of its own\n'))).toMatchObject([{ ok: true }, { ok: true }]);
		expect(noted(access)).toBe(true);
		await nobodyKnows(['zwords', 'zcopy']);
		expect(await held()).toEqual([['Open/zcopy.md', 'agent-made', 'Claude']]);
	},
	LONG
);

// ── In a folder others see ──

test(
	'what an access makes of files others can’t see is kept from everybody until its person shares it',
	async () => {
		const [agent, access] = await claude();
		const plain = await agentOf(laptop, 'Plain', EDIT(OPEN));
		await write(agent, { 'Open/zsummary.md': 'zplan in short\n', 'Open/zcells.csv': 'z1,z2\n', 'Open/zshot.png': 'zpixels' });
		// Later writes, its own and its person's, and a note of theirs that shows something else: none of it opens them.
		await write(agent, { 'Open/zsummary.md': 'zplan in short\nzand more\n', 'Open/zcells.csv': 'z1,z2\nz3\n' });
		// (Theirs goes on from what it wrote last. Written before that came, it's a change of the text before, at the same place: a copy beside it.)
		await world.settle(2);
		expect(laptop.fs.text('Open/zsummary.md')).toBe('zplan in short\nzand more\n');
		await write(laptop, { 'Open/zsummary.md': 'zplan in short\nzand more\nzby hand\n', 'Open/other.png': 'x', 'Open/shows.md': '![[other.png]]\n' });
		await world.settle(2);
		const [, , later] = await others();
		await nobodyKnows(['zsummary', 'zplan', 'zand', 'zhand', 'zcells', 'z1,z2', 'zshot', 'zpixels'], [guest, theirs, later]);
		expect((await sees(plain)).filter((path) => path.includes('/z'))).toEqual([]);

		// Its person sees them, that they wait, and for whose sake: in the list, and where the vault's sharing is shown.
		expect(await held()).toEqual([
			['Open/zcells.csv', 'agent-made', 'Claude'],
			['Open/zshot.png', 'agent-made', 'Claude'],
			['Open/zsummary.md', 'agent-made', 'Claude']
		]);
		const waiting = async () => (await laptop.engine.api.sharingTree()).entries.filter((e) => e.mine?.agentMade).map((e) => e.path);
		expect(await waiting()).toEqual(['Open/zcells.csv', 'Open/zshot.png', 'Open/zsummary.md']);
		// While a mark covers them there is nothing to share. Taken off again, they wait as before.
		await laptop.engine.api.setPathSetting('folder', OPEN, 'hidden');
		expect([await held(), await waiting()]).toEqual([[], []]);
		await laptop.engine.api.setPathSetting('folder', OPEN, null);
		await world.settle(2);
		expect(await waiting()).toEqual(['Open/zcells.csv', 'Open/zshot.png', 'Open/zsummary.md']);
		await as(laptop).end(access.agent.agentId);
		expect((await held())[0]).toEqual(['Open/zcells.csv', 'agent-made', 'Claude']);

		// Shared, each is as any file: here for everybody, and with whatever is written in it next.
		for (const { fileId } of await laptop.engine.api.heldFiles()) await laptop.engine.api.release(fileId);
		await write(laptop, { 'Open/shows.md': '![[other.png]]\nmore\n' });
		await world.settle(3);
		expect([await held(), await waiting()]).toEqual([[], []]);
		for (const d of [guest, later]) expect([d.fs.text('Open/zsummary.md'), d.fs.text('Open/zcells.csv')]).toEqual(['zplan in short\nzand more\nzby hand\n', 'z1,z2\nz3\n']);
		expect((await sees(plain)).filter((path) => path.includes('/z'))).toEqual(['Open/zcells.csv', 'Open/zshot.png', 'Open/zsummary.md']);
	},
	LONG
);

test(
	'a file others have stays theirs through all an access writes in it; one made anew in its place waits, and its last version is kept',
	async () => {
		await write(laptop, { 'Open/list.csv': 'one\n' });
		const [agent] = await claude();
		await write(agent, { 'Open/trip.md': 'tripwords\nand a day more\n', 'Open/list.csv': 'one\ntwo\n' });
		// By way of a lane, too.
		const { laneId, folder } = await agent.calls.openLane({ name: 'days', base: OPEN });
		await agent.calls.laneTake(laneId, ['trip.md', 'list.csv']);
		await agent.engine.setDeviceMode(folder, 'keep');
		await agent.engine.syncNow();
		await write(agent, { [`${folder}/list.csv`]: 'one\ntwo\nthree\n', [`${folder}/new.md`]: 'znew in the lane\n' });
		await world.settle(2);
		// The lane's copies are as open as what they were taken from. What is new there waits.
		expect((await sees(guest)).filter((path) => path.startsWith(folder))).toEqual([`${folder}/list.csv`, `${folder}/trip.md`]);
		expect(await held()).toEqual([[`${folder}/new.md`, 'agent-made', 'Claude']]);
		expect(await agent.calls.laneMerge(laneId)).toMatchObject({ merged: ['list.csv', 'new.md'], lane: { state: 'merged' } });
		await world.settle(3);
		expect([guest.fs.text('Open/trip.md'), guest.fs.text('Open/list.csv'), guest.fs.text('Open/new.md')]).toEqual(['tripwords\nand a day more\n', 'one\ntwo\nthree\n', undefined]);
		expect([laptop.fs.text('Open/new.md'), await held()]).toEqual(['znew in the lane\n', [['Open/new.md', 'agent-made', 'Claude']]]);

		const { fileId, version } = await fileAt(agent, 'Open/list.csv');
		expect(await commitAs(world, agent, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
		await putAs(agent, 'Open/list.csv', 'zmade anew\n');
		await world.settle(3);
		expect([guest.fs.text('Open/list.csv'), laptop.fs.text('Open/list.csv')]).toEqual([undefined, 'zmade anew\n']);
		expect((await laptop.engine.api.deletedFiles()).map((f) => f.path)).toContain('Open/list.csv');
		await laptop.engine.api.release((await fileAt(laptop, 'Open/list.csv')).fileId);
		await world.settle(3);
		expect(guest.fs.text('Open/list.csv')).toBe('zmade anew\n');
	},
	LONG
);

test(
	'a new note that waits takes no picture from those who have it; shared, it shows them its access’s own ones and no other they lack',
	async () => {
		await write(laptop, { 'Open/known.png': 'known pixels' });
		await world.settle(2);
		expect(guest.fs.files.has('Open/known.png')).toBe(true);
		const plain = await agentOf(laptop, 'Plain', EDIT(OPEN));
		const [agent] = await claude();
		await write(agent, { 'Open/zabout.md': '![[known.png]]\n' });
		await world.settle(2);
		await write(laptop, { 'Open/zpasted.png': 'zpasted pixels', 'Open/zabout.md': '![[known.png]] ![[zpasted.png]]\n' });
		await world.settle(3);
		expect(guest.events.filter((e) => e.type === 'file-removed')).toEqual([]);
		for (const d of [guest, plain]) expect((await sees(d)).filter((path) => path !== 'Open/trip.md')).toEqual(['Open/known.png']);
		expect(sentTo(world, guest)).not.toContain('zpasted');

		// Pictures of its person's that come later: one in a Private folder, one that a Private note shows. The access puts both in a note.
		await write(agent, { 'Open/zdrawn.png': 'zdrawn pixels' });
		await write(agent, { 'Open/znext.md': '![[zdrawn.png]]\n' });
		await write(laptop, { 'Mine/zmine.png': 'zmine pixels', 'Open/zdiary.md': '---\nPrivate: true\n---\n![[zscan.png]]\n', 'Open/zscan.png': 'zscan pixels' });
		await agent.engine.syncNow();
		await write(agent, { 'Open/znext.md': '![[zdrawn.png]] ![[zmine.png]] ![[zscan.png]]\n' });
		await world.settle(2);
		for (const path of ['Open/zabout.md', 'Open/znext.md']) await laptop.engine.api.release((await fileAt(laptop, path)).fileId);
		await world.settle(4);
		const hasNow = async () => (await sees(guest)).filter((path) => path !== 'Open/trip.md');
		expect(await hasNow()).toEqual(['Open/known.png', 'Open/zabout.md', 'Open/zdrawn.png', 'Open/znext.md']);
		// Each of the others that somebody would have got by it is listed for its person, who may share it as well.
		expect(await held()).toEqual([['Open/zpasted.png', 'held', undefined], ['Open/zscan.png', 'held', undefined]]);
		await laptop.engine.api.release((await fileAt(laptop, 'Open/zpasted.png')).fileId);
		await world.settle(4);
		expect(await hasNow()).toEqual(['Open/known.png', 'Open/zabout.md', 'Open/zdrawn.png', 'Open/znext.md', 'Open/zpasted.png']);
		for (const word of ['zmine', 'zscan pixels']) expect(sentTo(world, guest)).not.toContain(word === 'zmine' ? 'zmine pixels' : word);
	},
	LONG
);

test(
	'nor from their access without Private files, when nobody else has it: a rule keeps its folder from them, or nobody else is there',
	async () => {
		const check = async (who: string): Promise<AgentDevice> => {
			const plain = await agentOf(laptop, 'Plain', EDIT('Site'));
			const agent = await agentOf(laptop, 'Claude', EDIT('Site', MINE), { includePrivate: true });
			await agent.engine.syncNow();
			await write(agent, { 'Site/zreadme.md': '![](logo.png) ![[drawn.png]]\n', 'Site/drawn.png': 'zdrawn pixels' });
			await world.settle(2);
			expect([who, await sees(plain)]).toEqual([who, ['Site/logo.png']]);
			expect([who, plain.fs.files.has('Site/logo.png'), plain.events.filter((e) => e.type === 'file-removed')]).toEqual([who, true, []]);
			expect([who, await held()]).toEqual([who, ['Site/drawn.png', 'Site/zreadme.md'].map((path) => [path, 'agent-made', 'Claude'])]);
			return plain;
		};
		const files = { 'Site/logo.png': 'logo pixels' };
		await laptop.engine.api.setRules([{ id: 'site', filter: 'file.inFolder("Site")', who: [guest.info.personId], level: 'hidden' }]);
		await write(laptop, files);
		await check('kept from the guest');

		world.stop();
		world = new World();
		laptop = await world.setup('Arthur');
		await online(laptop);
		await laptop.engine.api.setPathSetting('folder', MINE, 'hidden');
		await write(laptop, { ...files, 'Mine/plan.md': 'planwords\n' });
		const plain = await check('nobody else there');

		// Nor once the note is shared: the picture is only kept from whoever comes later, until its person shares it too.
		await laptop.engine.api.release((await fileAt(laptop, 'Site/zreadme.md')).fileId);
		await world.settle(3);
		expect([await sees(plain), plain.events.filter((e) => e.type === 'file-removed')]).toEqual([['Site/drawn.png', 'Site/logo.png', 'Site/zreadme.md'], []]);
		expect(await held()).toEqual([['Site/logo.png', 'held', undefined]]);
		const later = await person('Later');
		expect(await sees(later)).toEqual(['Site/drawn.png', 'Site/zreadme.md']);
		await laptop.engine.api.release((await fileAt(laptop, 'Site/logo.png')).fileId);
		await world.settle(3);
		expect(await sees(later)).toEqual(['Site/drawn.png', 'Site/logo.png', 'Site/zreadme.md']);
	},
	LONG
);

test(
	'a Private picture stays with its person whichever note shows it, also from their access without Private files',
	async () => {
		await laptop.engine.api.setPathSetting('folder', OPEN, 'hidden');
		await write(laptop, { 'Open/one.png': 'zone pixels', 'Open/two.png': 'ztwo pixels' });
		await write(laptop, { 'Open/diary.md': '---\nPrivate: true\n---\n![[one.png]]\n', 'Open/broken.md': '---\nPrivate: [true\n---\n![[two.png]]\n' });
		await laptop.engine.api.setPathSetting('folder', OPEN, null);
		await world.settle(3);
		const plain = await agentOf(laptop, 'Plain', EDIT(OPEN));
		const [agent] = await claude();
		expect(await sees(plain)).toEqual(['Open/trip.md']);

		// It makes the one note readable, and shows the other picture in a note of its own. Then the person's own note lets go of that.
		await write(agent, { 'Open/broken.md': '---\nPrivate: no\n---\n![[two.png]]\n', 'Open/shows.md': '![[one.png]]\n' });
		await world.settle(2);
		await write(laptop, { 'Open/diary.md': '---\nPrivate: true\n---\nnothing here now\n' });
		await world.settle(3);
		for (const d of [plain, guest, theirs]) expect([d.name, await sees(d)]).toEqual([d.name, ['Open/trip.md']]);
		await nobodyKnows(['zone', 'ztwo', 'one.png', 'two.png']);
	},
	LONG
);

test(
	'sharing a note shows no picture of the same name in another folder',
	async () => {
		const [agent] = await claude();
		// Each picture before its note; and one more that no note shows.
		for (const folder of ['Open/A', 'Open/B']) {
			await write(agent, { [`${folder}/zchart.png`]: `pixels of ${folder}` });
			await write(agent, { [`${folder}/zreport.md`]: '![[zchart.png]] and ![](zchart.png)\n' });
		}
		await write(agent, { 'Open/C/zchart.png': 'pixels of Open/C' });
		await write(agent, { 'Open/A/zreport.md': '![[Open/A/zchart.png]] ![[zchart.png]]\n' });
		await world.settle(2);
		await laptop.engine.api.release((await fileAt(laptop, 'Open/A/zreport.md')).fileId);
		await world.settle(4);
		expect((await sees(guest)).filter((path) => path !== 'Open/trip.md')).toEqual(['Open/A/zchart.png', 'Open/A/zreport.md']);
		expect(await held()).toEqual(['Open/B/zchart.png', 'Open/B/zreport.md', 'Open/C/zchart.png'].map((path) => [path, 'agent-made', 'Claude']));
		await laptop.engine.api.release((await fileAt(laptop, 'Open/B/zreport.md')).fileId);
		await world.settle(4);
		expect(guest.fs.files.has('Open/B/zchart.png')).toBe(true);
		expect(await held()).toEqual([['Open/C/zchart.png', 'agent-made', 'Claude']]);
	},
	LONG
);

test(
	'both sides wait when a file that waits is changed on its person’s computer and by its access at once',
	async () => {
		const [agent] = await claude();
		await write(agent, { 'Open/zfigures.xlsx': 'zfirst figures' });
		await laptop.engine.syncNow();
		await offline(laptop);
		await write(agent, { 'Open/zfigures.xlsx': 'zsecond figures' });
		laptop.fs.put('Open/zfigures.xlsx', 'zpersons figures');
		await online(laptop);
		await world.settle(3);
		const both = (await sees(laptop)).filter((path) => path.startsWith('Open/zfigures'));
		expect([both.length, both.map((path) => new TextDecoder().decode(laptop.fs.files.get(path)!.bytes)).sort()]).toEqual([2, ['zpersons figures', 'zsecond figures']]);
		await nobodyKnows(['zfigures', 'figures']);
		expect((await held()).map(([path]) => path)).toEqual(both);
	},
	LONG
);

test(
	'a conflict copy waits as long as the file it is of does, by its name alone, and also when that can’t be told',
	async () => {
		const [agent] = await claude();
		const copy = (path: string, end = ' (conflict Arthur 2026-12-24 0527).md') => `Open/${path}${end}`;
		await write(agent, { 'Open/zwaits.md': 'z\n', 'Open/zmoves.md': 'z\n', 'Open/zgoes.md': 'z\n' });
		await write(laptop, { 'Open/open.md': 'for all\n' });
		// One was moved, and another file has its name; one is gone.
		expect(await commitAs(world, agent, await renameOp(agent, 'Open/zmoves.md', 'Open/zmoved.md'))).toMatchObject([{ ok: true }]);
		await write(laptop, { 'Open/zmoves.md': 'another one\n' });
		const { fileId, version } = await fileAt(agent, 'Open/zgoes.md');
		expect(await commitAs(world, agent, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
		const waits = [
			copy('zwaits'),
			copy('zwaits', ' (conflict with Arthur 2 2026-12-24 0528).md'),
			copy('zwaits (conflict Arthur 2026-12-24 0527)', ' (conflict Arthur 2026-12-24 0530).md'),
			copy('zwaits', ' (conflict 2026-12-24 0527).md'),
			copy('zmoves'),
			copy('zgoes'),
			copy('znobody knows'),
			copy('zcut', ' (conflict Arth.md')
		];
		for (const path of [...waits, copy('open'), 'Open/plain.md']) expect([path, await commitAs(world, laptop, newNote(path, 'z\n'))]).toMatchObject([path, [{ ok: true }]]);
		quiet();
		core().tick();
		expect((await sees(guest)).filter((path) => path.includes('conflict'))).toEqual([copy('open')]);
		expect((await held()).flatMap(([path]) => (path!.includes('conflict') ? [path] : []))).toEqual([...waits].sort());

		// Sent late, when its file has been shared meanwhile, there is nothing left to wait for.
		await laptop.engine.api.release((await fileAt(laptop, 'Open/zwaits.md')).fileId);
		const late = ' (conflict Arthur 2026-12-25 1100).md';
		// (But for one of a copy that waits itself.)
		expect(await commitAs(world, laptop, newNote(copy('zwaits', late), 'z\n'), newNote(copy('zwaits (conflict Arthur 2026-12-24 0527)', late), 'z\n'))).toMatchObject([{ ok: true }, { ok: true }]);
		await world.settle(2);
		expect((await sees(guest)).filter((path) => path.includes('zwaits'))).toEqual([copy('zwaits', late), 'Open/zwaits.md']);
	},
	LONG
);

test(
	'a conflict copy waits as well when the file it is of is closed itself, to somebody who would get the copy',
	async () => {
		const copy = (path: string) => path.replace(/(\.[^.]+)$/, ' (conflict Arthur 2026-12-24 0527)$1');
		const text = (path: string) => (path.endsWith('.md') ? newNote(path, 'zfigures\n') : null);
		const make = async (path: string) => {
			const note = text(path);
			if (!note) return putAs(laptop, path, `zfigures ${path}`);
			expect(await commitAs(world, laptop, note)).toMatchObject([{ ok: true }]);
		};
		await write(laptop, { 'Open/zmarked.csv': 'z', 'Open/zmoved.csv': 'z', 'Open/zgone.csv': 'z', 'Open/ztaken.csv': 'z', 'Open/zruled.xlsx': 'z', 'Open/zmine.md': '---\nPrivate: true\n---\nz\n' });
		await write(laptop, { 'Open/zscan.png': 'z', 'Mine/zshows.md': '![[zscan.png]]\n', 'Open/open.csv': 'x', 'Open/shown.png': 'x', 'Open/shows.md': '![[shown.png]]\n' });
		for (const name of ['zmarked', 'zgone', 'ztaken']) await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, `Open/${name}.csv`)).fileId, 'hidden');
		await laptop.engine.api.setRules([
			{ id: 'name', filter: 'file.name == "zruled.xlsx"', who: [guest.info.personId], level: 'hidden' },
			{ id: 'folder', filter: 'file.inFolder("Named")', who: [guest.info.personId], level: 'hidden' }
		]);
		// Since then one was moved to a closed folder, one deleted, and one has another name, while another file has its old one.
		const { fileId, version } = await fileAt(laptop, 'Open/zgone.csv');
		expect(await commitAs(world, laptop, await renameOp(laptop, 'Open/zmoved.csv', 'Mine/zmoved.csv'), await renameOp(laptop, 'Open/ztaken.csv', 'Open/zother.csv'), { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
		await putAs(laptop, 'Open/ztaken.csv', 'another one');
		await putAs(laptop, 'Named/zours.csv', 'z');
		quiet();
		core().tick();
		expect(await held()).toEqual([]);

		const waits = ['Open/zmarked.csv', 'Open/zmoved.csv', 'Open/zgone.csv', 'Open/ztaken.csv', 'Open/zruled.xlsx', 'Open/zmine.md', 'Open/zscan.png'].map(copy);
		const cut = 'Open/zmarked (conflict Arth.csv';
		const opens = ['Open/open.csv', 'Open/shown.png', 'Named/zours.csv', 'Open/no such file.csv'].map(copy);
		for (const path of [...opens, ...waits, cut]) await make(path);
		quiet();
		core().tick();
		expect((await sees(guest)).filter((path) => path.includes('conflict'))).toEqual(['Open/no such file.csv', 'Open/open.csv', 'Open/shown.png'].map(copy));
		expect(await held()).toEqual([...waits, cut].sort().map((path) => [path, 'held', undefined]));
	},
	LONG
);

test(
	'a conflict copy of somebody else’s file goes by that file, when the one whose copy it is has it',
	async () => {
		const carl = await person('Carl');
		await laptop.engine.api.setRules([{ id: 'name', filter: 'file.name == "zpay.csv"', who: [carl.info.personId], level: 'hidden' }]);
		await write(laptop, { 'Open/zpay.csv': 'z', 'Open/open.csv': 'x', 'Open/unseen.csv': 'x' });
		await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, 'Open/unseen.csv')).fileId, 'hidden');
		await world.settle(2);
		expect((await sees(guest)).filter((path) => path.endsWith('.csv'))).toEqual(['Open/open.csv', 'Open/zpay.csv']);

		const copy = (name: string) => `Open/${name} (conflict Guest 2026-12-24 0927).csv`;
		const heldFrom = async () => (await guest.engine.api.heldFiles()).map(({ path, reason }) => [path, reason]);
		// (Of one they don't have, a wait would tell them something.)
		await putAs(guest, copy('unseen'), 'of their own');
		await putAs(guest, copy('zpay'), 'zfigures');
		await putAs(guest, copy('open'), 'for all');
		quiet();
		core().tick();
		for (const d of [carl, laptop]) expect([d.name, (await sees(d)).filter((path) => path.includes('conflict'))]).toEqual([d.name, [copy('open'), copy('unseen')]]);
		expect(await heldFrom()).toEqual([[copy('zpay'), 'held']]);
		await guest.engine.api.release((await fileAt(guest, copy('zpay'))).fileId);
		await world.settle(2);
		expect(await sees(carl)).toContain(copy('zpay'));
	},
	LONG
);

// ── From when on ──

test(
	'an access that was given nothing others can’t see makes files as open as ever; from the first such file on they wait, for good',
	async () => {
		const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN, 'Later'), { includePrivate: true });
		await write(laptop, { 'Later/note.md': 'open for now\n' });
		await agent.engine.syncNow();
		await write(agent, { 'Open/first.md': 'as open as any\n' });
		await world.settle(2);
		expect([noted(access), guest.fs.text('Open/first.md'), await held()]).toEqual([false, 'as open as any\n', []]);

		// A new note is decided on only once its owner has left it alone: until then the access doesn't have it either.
		expect(await commitAs(world, laptop, newNote('Later/zjust now.md', ''))).toMatchObject([{ ok: true }]);
		expect([(await sees(agent)).includes('Later/zjust now.md'), noted(access)]).toEqual([false, false]);
		quiet();
		await agent.engine.syncNow();
		expect([agent.fs.files.has('Later/zjust now.md'), noted(access)]).toEqual([true, false]);

		await write(laptop, { 'Later/note.md': '---\nPrivate: true\n---\nzclosed now\n' });
		await agent.engine.syncNow();
		expect([agent.fs.text('Later/note.md'), noted(access)]).toEqual(['---\nPrivate: true\n---\nzclosed now\n', true]);
		await write(agent, { 'Open/zsecond.md': 'zmade after\n' });
		// Written down, and not only known: the vault as it starts again has it too, and so it is once Private files are taken again.
		const woken = new VaultCore(sql(), { conns: () => [], now: core()['now'] });
		expect(await callAs(woken, agent, 'commit', [newNote('Open/zthird.md', 'zafter it slept\n')])).toMatchObject({ ok: true, value: [{ ok: true }] });
		await as(laptop).edit(access.agent.agentId, { includePrivate: false });
		await write(agent, { 'Open/zfourth.md': 'zmade of what it had\n' });
		await nobodyKnows(['zclosed', 'zsecond', 'zmade', 'zthird', 'zafter', 'zfourth']);
		expect((await held()).map(([path]) => path)).toEqual(['Open/zfourth.md', 'Open/zsecond.md', 'Open/zthird.md']);
	},
	LONG
);

const OWN = '---\nPrivate: true\n---\nwords of its own\n';
test(
	'a note an access writes itself and says is Private isn’t something it was given: what it makes next is as open as ever',
	async () => {
		const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN), { includePrivate: true });
		await write(agent, { 'Open/own.md': OWN, 'Open/later.md': 'open at first\n' });
		// Also one that it only makes Private afterwards, and writes on in; and each time its machine asks what there is.
		await write(agent, { 'Open/later.md': OWN, 'Open/own.md': `${OWN}and more\n` });
		for (let i = 0; i < 2; i++) await Promise.all([agent.engine.api.snapshot(), agent.engine.api.changes(0), agent.engine.syncNow()]);
		expect([noted(access), (await agent.engine.api.snapshot()).newWaits]).toEqual([false, undefined]);
		await write(agent, { 'Open/next.md': 'as open as any\n' });
		await world.settle(2);
		expect([guest.fs.text('Open/next.md'), await held()]).toEqual(['as open as any\n', []]);
		expect((await sees(guest)).filter((path) => /own|later/.test(path))).toEqual([]);
	},
	LONG
);

for (const [what, act] of Object.entries<(agent: AgentDevice) => Promise<unknown>>({
	'its person’s own, that it only makes Private': (agent) => write(agent, { 'Open/trip.md': `---\nPrivate: true\n---\n${agent.fs.text('Open/trip.md')}` }),
	'its own, in which its person wrote since': async (agent) => {
		await write(agent, { 'Open/own.md': OWN });
		await write(laptop, { 'Open/own.md': `${OWN}and words of theirs\n` });
		// It writes over that with nothing asked in between.
		await write(agent, { 'Open/own.md': OWN });
	},
	'its own, in a folder that is closed by its name': async (agent) => {
		await laptop.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Open/Quiet")', who: [guest.info.personId], level: 'hidden' }]);
		await write(agent, { 'Open/Quiet/own.md': OWN });
	},
	'another access’s': async (agent) => {
		const other = await agentOf(laptop, 'Other', EDIT(OPEN), { includePrivate: true });
		await write(other, { 'Open/own.md': OWN });
		await agent.engine.syncNow();
	}
}))
	test(
		`a Private note that isn’t its own work alone counts as given to it: ${what}`,
		async () => {
			const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN), { includePrivate: true });
			await agent.engine.syncNow();
			expect(noted(access)).toBe(false);
			await act(agent);
			expect(noted(access)).toBe(true);
			await write(agent, { 'Open/zafter.md': 'zmade after\n' });
			expect((await sees(guest)).filter((path) => path.includes('zafter'))).toEqual([]);
			expect(await held()).toContainEqual(['Open/zafter.md', 'agent-made', 'Claude']);
		},
		LONG
	);

test(
	'a file an access has already counts from the moment it’s closed, however that is, also while its machine is away',
	async () => {
		await write(laptop, { 'Later/a.md': 'a\n', 'Later/b.md': 'b\n', 'Later/Deep/c.md': 'c\n', 'Later/d.png': 'd', 'Else/notes.md': '![[d.png]]\n' });
		await world.settle(2);
		const id = async (path: string) => (await fileAt(laptop, path)).fileId;
		const ways: Record<string, () => Promise<unknown>> = {
			'a mark on the file': async () => laptop.engine.api.setPathSetting('file', await id('Later/a.md'), 'hidden'),
			'a mark on its folder': () => laptop.engine.api.setPathSetting('folder', 'Later/Deep', 'hidden'),
			'a rule': () => laptop.engine.api.setRules([{ id: 'r', filter: 'file.path == "Later/b.md"', who: [guest.info.personId], level: 'hidden' }]),
			'the note that shows it': () => write(laptop, { 'Else/notes.md': '---\nPrivate: true\n---\n![[d.png]]\n' })
		};
		for (const [way, close] of Object.entries(ways)) {
			// (Each in a folder of its own, and each file is open again before the next way.)
			const [agent, access] = await made(laptop, way, EDIT(`Open/${way}`, 'Later'), { includePrivate: true });
			await agent.engine.syncNow();
			expect([way, noted(access)]).toEqual([way, false]);
			await offline(agent);
			await close();
			expect([way, noted(access)]).toEqual([way, true]);
			await online(agent);
			await write(agent, { [`Open/${way}/z.md`]: 'zmade of what it had\n' });
			await as(laptop).end(access.agent.agentId);
			await laptop.engine.api.setPathSetting('file', await id('Later/a.md'), null);
			await laptop.engine.api.setPathSetting('folder', 'Later/Deep', null);
			await laptop.engine.api.setRules([]);
			await world.settle(2);
		}
		await nobodyKnows(['zmade', ...Object.keys(ways)]);
		expect((await held()).filter(([, reason]) => reason === 'agent-made')).toHaveLength(4);
	},
	LONG
);

test(
	'a note it made just before it was given its first closed file, and fills after, waits too',
	async () => {
		const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN, 'Later'), { includePrivate: true });
		await agent.engine.syncNow();
		expect(await commitAs(world, agent, newNote('Open/zearly.md', ''))).toMatchObject([{ ok: true }]);
		expect(noted(access)).toBe(false);
		laptop.fs.put('Later/closed.md', '---\nPrivate: true\n---\nzclosed words\n');
		await laptop.engine.syncNow();
		await agent.engine.syncNow();
		expect(noted(access)).toBe(true);
		await write(agent, { 'Open/zearly.md': 'zclosed words\n' });
		await nobodyKnows(['zearly', 'zclosed']);
		expect(await held()).toEqual([['Open/zearly.md', 'agent-made', 'Claude']]);
	},
	LONG
);

test(
	'a file that somebody only waits for counts as one they can’t see, as its owner may close it again until then',
	async () => {
		await laptop.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Later")', who: [guest.info.personId], level: 'hidden' }]);
		await write(laptop, { 'Later/note.md': 'zopened just now\n' });
		const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN), { includePrivate: true });
		await agent.engine.syncNow();
		await laptop.engine.api.setRules([]);
		await as(laptop).edit(access.agent.agentId, { folders: EDIT(OPEN, 'Later') });
		expect([noted(access), await sees(agent), noted(access)]).toEqual([false, ['Later/note.md', 'Open/trip.md'], true]);
	},
	LONG
);

test(
	'that it was given one is written down by whichever way it goes out',
	async () => {
		await write(laptop, { 'Mine/rows.csv': 'zrows\n' });
		const [agent, access] = await claude();
		const { fileId } = await fileAt(agent, 'Mine/plan.md');
		const rows = await fileAt(agent, 'Mine/rows.csv');
		const lane = await agent.calls.openLane({ name: 'copy', base: MINE });
		const tool = (name: string, args: object) => raw(world, `Bearer ${access.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
		const { api } = agent.engine;
		const ways: Record<string, () => Promise<unknown>> = {
			listing: () => api.snapshot(),
			log: () => api.changes(0),
			'a note’s text': () => api.noteTexts([fileId]),
			'its frontmatter': () => api.noteHeads([fileId]),
			'many notes at once': () => api.noteStates([fileId]),
			'a live note': () => api.noteState(fileId, 'AA=='),
			'the same on a socket': async () => {
				socket.send({ t: 'open', file: fileId, sv: 'AA==' });
				await until(() => noted(access));
			},
			'one file': () => api.file(rows.fileId),
			'its pieces': () => api.getChunk(piece),
			reading: () => tool('read', { path: 'Mine/rows.csv' }),
			searching: () => tool('search', { query: 'planwords' }),
			'the names': () => tool('list', { folder: MINE }),
			'a copy in a lane': () => agent.calls.laneTake(lane.laneId, ['plan.md'])
		};
		const [piece] = sql().all<{ hash: string }>('SELECT hash FROM file_chunks WHERE file_id = ?', rows.fileId).map((c) => c.hash);
		const socket = await socketOf(agent);
		await offline(agent);
		for (const [way, go] of Object.entries(ways)) {
			sql().run('DELETE FROM meta WHERE key = ?', `closed-given:${access.agent.agentId}`);
			core().sharing.agentMade.forget();
			expect([way, await go().then(() => 'answered', (e: { code: string }) => e.code), noted(access)]).toEqual([way, 'answered', true]);
		}
	},
	LONG
);

test(
	'an access from before, or made without a word about it, gets no Private file and makes files as it always did',
	async () => {
		const agent = await agentOf(laptop, 'Claude', EDIT(OPEN, MINE));
		const { privateToo, agents } = await as(laptop).listed();
		expect([privateToo, agents.find((a) => a.name === 'Claude')?.includePrivate]).toEqual([true, false]);
		await write(agent, { 'Open/report.md': 'for all\n' });
		await world.settle(2);
		expect([(await sees(agent)).filter((path) => path.startsWith(MINE)), guest.fs.text('Open/report.md'), await held()]).toEqual([[], 'for all\n', []]);
	},
	LONG
);

test(
	'a file closed after its folder got another name is noted too, though the access hasn’t asked since',
	async () => {
		const [agent, access] = await made(laptop, 'Claude', EDIT(OPEN, 'Later'), { includePrivate: true });
		await write(laptop, { 'Later/note.md': 'zclosed words\n' });
		await agent.engine.syncNow();
		await offline(agent);
		// (A note that is changed makes the server ask who is to be noted, with the folders as they are then.)
		await write(laptop, { 'Open/trip.md': 'tripwords #changed\n' });
		expect(await commitAs(world, laptop, { op: 'folder', from: 'Later', to: 'Work' }, await renameOp(laptop, 'Later/note.md', 'Work/note.md'))).toMatchObject([{ ok: true }, { ok: true }]);
		expect(noted(access)).toBe(false);
		await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, 'Work/note.md')).fileId, 'hidden');
		expect(noted(access)).toBe(true);
		expect(await commitAs(world, agent, newNote('Open/zsummary.md', 'zclosed words\n'))).toMatchObject([{ ok: true }]);
		quiet();
		expect(await held()).toEqual([['Open/zsummary.md', 'agent-made', 'Claude']]);
		expect((await sees(guest)).filter((path) => path.includes('z'))).toEqual([]);
	},
	LONG
);

test(
	'in a vault of one person, a picture that only a Private note shows from now on is noted, whatever made it so',
	async () => {
		world.stop();
		world = new World();
		laptop = await world.setup('Arthur');
		await online(laptop);
		await laptop.engine.api.setPathSetting('folder', MINE, 'hidden');
		const tagged = { id: 'tag', filter: 'file.hasTag("hush")', who: 'everyone' as const, level: 'hidden' as const };
		await laptop.engine.api.setRules([tagged]);
		const ways: Record<string, (folder: string) => Promise<unknown>> = {
			'taken out': (folder) => write(laptop, { [`${folder}/shows.md`]: 'nothing here now\n' }),
			'its note deleted': async (folder) => {
				const { fileId, version } = await fileAt(laptop, `${folder}/shows.md`);
				expect(await commitAs(world, laptop, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
			},
			'another of that name': (folder) => write(laptop, { [`Else/${folder}.png`]: 'another one' }),
			'a word in its note that a rule goes by': (folder) => write(laptop, { [`${folder}/shows.md`]: `![[${folder}.png]] #hush\n` }),
			'the folder its note is in by now made Private': async (folder) => {
				expect(await commitAs(world, laptop, await renameOp(laptop, `${folder}/shows.md`, 'Shows/shows.md'))).toMatchObject([{ ok: true }]);
				expect(sql().all("SELECT 1 FROM meta WHERE key LIKE 'closed-given:%'").length).toBe(Object.keys(ways).indexOf('the folder its note is in by now made Private'));
				await laptop.engine.api.setPathSetting('folder', 'Shows', 'hidden');
			},
			'its note closed by a rule': (folder) => laptop.engine.api.setRules([tagged, { id: 'r', filter: `file.path == "${folder}/shows.md"`, who: 'everyone', level: 'hidden' }]),
			'its note made Private': async (folder) => laptop.engine.api.setPathSetting('file', (await fileAt(laptop, `${folder}/shows.md`)).fileId, 'hidden')
		};
		for (const [at, [way, close]] of Object.entries(ways).entries()) {
			const folder = `Way${at}`;
			const [agent, access] = await made(laptop, `Claude ${at}`, EDIT(folder), { includePrivate: true });
			await write(laptop, { [`${folder}/${folder}.png`]: `pixels of ${folder}`, [`${folder}/shows.md`]: `![[${folder}.png]]\n`, [`Mine/${folder}.md`]: `![[${folder}/${folder}.png]]\n` });
			await agent.engine.syncNow();
			expect([way, await sees(agent), noted(access)]).toEqual([way, [`${folder}/${folder}.png`, `${folder}/shows.md`], false]);
			await offline(agent);
			await close(folder);
			expect([way, noted(access)]).toEqual([way, true]);
			expect(await commitAs(world, agent, newNote(`${folder}/zabout.md`, 'zwhat the picture shows\n'))).toMatchObject([{ ok: true }]);
			quiet();
		}
		const later = await person('Later');
		await world.settle(3);
		// (Which of the two a bare name means can't be told: whoever has the note has both, and an access goes by it as by a closed one.)
		expect((await sees(later)).filter((path) => path.startsWith('Way'))).toEqual(['Way0/shows.md', 'Way2/Way2.png', 'Way2/shows.md']);
		expect((await held()).map(([path]) => path)).toEqual(Object.keys(ways).map((_, i) => `Way${i}/zabout.md`));
	},
	LONG
);

// ── A folder that gets another name ──

test(
	'a Private folder an access renames is Private at its new name before its first file is there, in however many requests they come',
	async () => {
		await write(laptop, { 'Mine/Deep/more.md': 'zmore\n', 'Mine/rows.csv': 'zrows\n' });
		const [agent] = await made(laptop, 'Claude', EDIT(''), { includePrivate: true });
		const marks = async () => (await laptop.engine.api.sharingTree()).settings.map((s) => s.target).sort();
		const move = async (from: string, to: string) => expect(await commitAs(world, agent, await renameOp(agent, from, to))).toMatchObject([{ ok: true }]);

		await move('Mine/Deep/more.md', 'Znew/Deep/more.md');
		expect(await marks()).toEqual(['Mine', 'Znew']);
		// It stopped halfway. Its person goes on in the new one, and the old one is theirs as before.
		await write(laptop, { 'Znew/zby hand.md': 'ztyped\n', 'Mine/zstill.md': 'zthere\n' });
		await move('Mine/rows.csv', 'Znew/rows.csv');
		await move('Mine/plan.md', 'Znew/plan.md');
		expect(await marks()).toEqual(['Mine', 'Znew']);
		await nobodyKnows(['Znew', 'zmore', 'zrows', 'zby', 'ztyped', 'zstill', 'planwords']);
		expect((await held()).filter(([, reason]) => reason === 'agent-made')).toEqual([]);

		// One file taken elsewhere, to a folder that holds others already, or right in the vault, says nothing of a folder.
		await write(laptop, { 'Open/Sub/there.md': 'x\n' });
		await move('Znew/rows.csv', 'Open/Sub/zrows.csv');
		await move('Znew/plan.md', 'zplan.md');
		expect(await marks()).toEqual(['Mine', 'Znew']);
		await world.settle(2);
		expect((await sees(guest)).filter((path) => path.includes('z'))).toEqual([]);

		// The mark is its person's to take off, like any other.
		await laptop.engine.api.setPathSetting('folder', 'Znew', null);
		expect(await marks()).toEqual(['Mine']);
	},
	LONG
);

// ── What it costs, and what a person is told ──

test(
	'listing costs no more reads a file with Private files than without',
	async () => {
		const { agent: without } = await makeAgent(laptop, 'Without', EDIT(OPEN));
		const { agent: given } = await makeAgent(laptop, 'With', EDIT(OPEN), { includePrivate: true });
		const db = sql();
		const facts = JSON.stringify({ properties: {}, tags: [], links: [], embeds: [] });
		const N = 400;
		for (let i = 0; i < N; i++) {
			db.run("INSERT INTO files (file_id, path, scope, owner, kind, version, mtime, path_key, facts, created) VALUES (?, ?, 'vault', ?, 'note', 1, 1, ?, ?, 0)", `f${i}`, `Open/n${i}.md`, laptop.info.personId, `\u0000open/n${i}.md`, facts);
			db.run("INSERT INTO access (file_id, person_id, level, held) VALUES (?, ?, 'edit', 0)", `f${i}`, guest.info.personId);
		}
		const readsOf = (agentId: string) => {
			const reader = core().people.agents.notEnded().find(({ agent }) => agent.agentId === agentId)!;
			const all = db.all;
			let reads = 0;
			db.all = ((...args: Parameters<Sql['all']>) => (reads++, all.apply(db, args))) as Sql['all'];
			try {
				expect(core().files.snapshot(reader).files.length).toBeGreaterThanOrEqual(N);
			} finally {
				db.all = all;
			}
			return reads;
		};
		const [as_it_was, open] = [readsOf(without.agentId), readsOf(given.agentId)];
		// (What a list goes by is read for many files at once.)
		expect(as_it_was).toBeLessThan(N / 10);
		expect(open).toBeLessThanOrEqual(as_it_was);
		// From the first closed one on it's less: nothing is asked of a file any more.
		db.run("UPDATE access SET level = 'hidden' WHERE file_id = 'f0'");
		readsOf(given.agentId);
		expect(readsOf(given.agentId)).toBeLessThan(as_it_was);
	},
	LONG
);

test(
	'a person can ask whether an AI of theirs gets a file, and what keeps it back, and asking gives it nothing',
	async () => {
		await write(laptop, { 'Else/x.md': 'x\n', 'Mine/.env': 'x\n', 'Mine/.quiet/x.md': 'x\n', 'Open/list.csv': 'x\n' });
		const ask = async (d: TestDevice, files: string[], folders: string[] = []) => (await d.engine.api.othersSee(files, folders, { agents: true })).agents!;
		const { agent: first } = await makeAgent(laptop, 'First', EDIT(OPEN));
		const { agent: second } = await makeAgent(laptop, 'Second', EDIT(MINE));
		expect(await commitAs(world, laptop, newNote('Open/just now.md', ''))).toMatchObject([{ ok: true }]);
		const paths = ['Open/trip.md', 'Mine/plan.md', 'Else/x.md', 'Mine/.env', 'Mine/.quiet/x.md', 'Open/just now.md', 'Open/none.md'];
		expect(await ask(laptop, paths, [OPEN, MINE, 'Else', 'Mine/.quiet'])).toEqual({
			files: { 'Open/trip.md': true, 'Mine/plan.md': 'private', 'Else/x.md': 'no-folder', 'Mine/.env': 'hidden', 'Mine/.quiet/x.md': 'hidden', 'Open/just now.md': 'new', 'Open/none.md': 'not-there' },
			folders: { Open: true, Mine: 'private', Else: 'no-folder', 'Mine/.quiet': 'hidden' }
		});
		// It goes by the asker's own accesses, and by the one that comes nearest.
		await as(laptop).edit(second.agentId, { includePrivate: true });
		expect(await ask(laptop, ['Mine/plan.md'], [MINE])).toEqual({ files: { 'Mine/plan.md': true }, folders: { Mine: true } });
		expect(sql().all("SELECT 1 FROM meta WHERE key LIKE 'closed-given:%'")).toEqual([]);
		await as(laptop).end(second.agentId);
		expect((await ask(laptop, ['Mine/plan.md'])).files).toEqual({ 'Mine/plan.md': 'no-folder' });
		await as(laptop).end(first.agentId);
		expect((await ask(guest, ['Open/trip.md', 'Mine/plan.md'])).files).toEqual({ 'Open/trip.md': true, 'Mine/plan.md': 'not-there' });
		expect(await laptop.engine.agentsGet([{ path: 'Open/trip.md', folder: false }, { path: 'Open/', folder: true }])).toEqual(new Map([['Open/trip.md', 'no-folder'], ['Open/', 'no-folder']]));
		// Not asked for: not said.
		expect((await laptop.engine.api.othersSee(['Open/trip.md'], [])).agents).toBeUndefined();
	},
	LONG
);

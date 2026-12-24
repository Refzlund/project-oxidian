import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { ERROR_MESSAGES, LIMITS, type AgentFolder } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { joinAgent, makeAgent, rawAs, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/** What a lane must not give away or take away: to people, to other agents, and to someone invited later. */
let world: World;
afterEach(() => world.stop());

const READS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Agents/Claude', level: 'edit' }
];
const EDITS: AgentFolder[] = [
	{ path: 'Agents/Claude', level: 'edit' },
	{ path: 'Site', level: 'edit' }
];
/** Another agent of the same person, that may look at Claude's folder. */
const LOOKS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Agents', level: 'read' }
];

async function start(): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	await write(laptop, { 'Site/about.md': 'About\n', 'Site/other.md': 'Other\n' });
	return laptop;
}

const as = (d: TestDevice) => new AgentApi(d.engine.api);
const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const core = () => world.server.core(world.vault);
const sql = () => (core() as unknown as { sql: Sql }).sql;
const fileAt = async (d: TestDevice, path: string) => (await d.engine.api.snapshot()).files.find((f) => f.path === path);
const pathsUnder = async (d: TestDevice, folder: string) => (await d.engine.api.snapshot()).files.map((f) => f.path).filter((p) => p.startsWith(`${folder}/`)).map((p) => p.slice(folder.length + 1)).sort();
const seenOf = async (d: TestDevice, laneId: string) => Object.fromEntries((await as(d).laneDiff(laneId)).files.map((f) => [f.path, f.version]));
const heardBy = (d: TestDevice) => new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(d.info.deviceId)));

/** Writes files on a device and sends them; others may have them when this returns. */
async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await d.engine.syncNow();
	world.server.advance(31_000);
}

const claude = async (laptop: TestDevice, folders = READS, more: { includePrivate?: boolean } = {}): Promise<AgentDevice> => joinAgent(world, await makeAgent(laptop, 'Claude', folders, more), ['Agents/Claude']);
/** Opens a lane, and keeps it on that machine as the program does. */
const open = async (agent: AgentDevice, name = 'redesign') => {
	const lane = await agent.calls.openLane({ name, base: 'Site' });
	await agent.engine.setDeviceMode(lane.folder, 'keep');
	return lane;
};

test('a copy of a file kept from everyone by a rule is kept from someone invited later, and not from its agent', async () => {
	const laptop = await start();
	await write(laptop, { 'Site/quiet/rule.md': 'ruled words\n', 'Site/quiet/late.md': 'open words\n' });
	const agent = await claude(laptop);
	const { laneId, folder } = await open(agent);
	// One taken before there was a rule, and again once there is.
	await agent.calls.laneTake(laneId, ['quiet/late.md']);
	await laptop.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Site/quiet")', who: 'everyone', level: 'hidden' }]);
	await write(laptop, { 'Site/quiet/late.md': 'ruled words by now\n' });
	await agent.calls.laneTake(laneId, ['quiet/rule.md', 'quiet/late.md', 'about.md']);

	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(4);
	expect(await pathsUnder(basia, folder)).toEqual(['about.md']);
	expect(heardBy(basia)).not.toContain('ruled words');
	expect(await pathsUnder(agent, folder)).toEqual(['about.md', 'quiet/late.md', 'quiet/rule.md']);

	// Its person shares it as it is, knowingly.
	const copy = (await fileAt(laptop, `${folder}/quiet/rule.md`))!;
	expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toContain(copy.path);
	await laptop.engine.api.release(copy.fileId);
	await world.settle(4);
	expect(await pathsUnder(basia, folder)).toEqual(['about.md', 'quiet/rule.md']);
});

test('a file made Private after it was taken is copied again as Private', async () => {
	const laptop = await start();
	const trusted = await claude(laptop, READS, { includePrivate: true });
	const { laneId, folder } = await open(trusted);
	await trusted.calls.laneTake(laneId, ['about.md', 'other.md']);

	await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, 'Site/about.md'))!.fileId, 'hidden');
	await write(laptop, { 'Site/about.md': 'for him alone\n' });
	await trusted.calls.laneTake(laneId, ['about.md']);
	world.server.advance(31_000);
	expect(await pathsUnder(trusted, folder)).toEqual(['about.md', 'other.md']);
	expect(core().segments.text((await fileAt(trusted, `${folder}/about.md`))!.fileId)).toBe('for him alone\n');
	// Another of his agents, made only now, so nobody the copy was open to when it was taken again. The other copy was made just before
	// the first one was given a Private file, so it may be writing in it still: that one waits for him, who finds it in his list.
	const other = await joinAgent(world, await makeAgent(laptop, 'Other', LOOKS));
	expect(await pathsUnder(other, folder)).toEqual([]);
	world.server.advance(31_000);
	expect(await pathsUnder(other, folder)).toEqual([]);
	const held = await laptop.engine.api.heldFiles();
	expect(held.map(({ path, reason, agent }) => [path, reason, agent?.name])).toEqual(['about.md', 'other.md'].map((name) => [`${folder}/${name}`, 'agent-made', 'Claude']));
	await laptop.engine.api.release(held[1].fileId);
	expect(await pathsUnder(other, folder)).toEqual(['other.md']);
});

test('a lane’s files are kept from another agent that was never given their base, until their person shares one', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	// (One that may see Private files: what was held from it alone is then all there is to tell it of.)
	const without = await joinAgent(world, await makeAgent(laptop, 'Without', [{ path: 'Agents', level: 'read' }], { includePrivate: true }));
	const { laneId, folder } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md']);
	await write(agent, { [`${folder}/made.md`]: 'made here\n' });
	expect(await pathsUnder(without, folder)).toEqual([]);
	expect(await pathsUnder(agent, folder)).toEqual(['about.md', 'made.md']);

	const at = (await without.engine.api.changes(0)).next;
	await laptop.engine.api.release((await fileAt(laptop, `${folder}/about.md`))!.fileId);
	expect(await pathsUnder(without, folder)).toEqual(['about.md']);
	expect((await without.engine.api.changes(at)).rescope).toBe(true);
});

test('the text a note had when it was taken is told to the lane’s person and agent alone', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	const other = await joinAgent(world, await makeAgent(laptop, 'Other', LOOKS));
	const { laneId } = await open(agent);
	await write(laptop, { 'Site/about.md': 'words he took out\n', 'Site/other.md': 'words he took out\n' });
	await agent.calls.laneTake(laneId, ['about.md']);
	await agent.calls.laneTake(laneId, ['other.md'], true);
	await write(laptop, { 'Site/about.md': 'About\n' });

	expect(await other.calls.laneTexts(laneId, 'about.md')).toMatchObject({ taken: null, base: 'About\n' });
	for (const calls of [agent.calls, as(laptop)]) expect((await calls.laneTexts(laneId, 'about.md')).taken).toBe('words he took out\n');
	// A file the lane removes needs no text to be told apart later, so none is kept.
	expect((await as(laptop).laneTexts(laneId, 'other.md')).taken).toBeNull();
	expect(sql().all('SELECT DISTINCT path_key FROM lane_texts')).toEqual([{ path_key: 'about.md' }]);
	expect((await agent.calls.laneDiff(laneId)).files.find((f) => f.path === 'other.md')).toMatchObject({ change: 'deleted', state: 'ready' });
});

test('opening a lane says nothing of files hidden from the agent', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	await write(laptop, { 'Agents/Claude/Lanes/hidden/secret.md': '---\nPrivate: true\n---\n' });
	const folders = [(await open(agent, 'hidden')).folder, (await open(agent, 'free')).folder];
	expect(folders.map((f) => f.replace(/ [\w-]{4}$/, ' ????'))).toEqual(['Agents/Claude/Lanes/hidden ????', 'Agents/Claude/Lanes/free ????']);
});

test('nobody chooses a lane’s folder: one that is named is passed over, whatever is in it', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	for (const folder of ['Diary', 'Site/pages', 'Nothing here']) {
		for (const [d, lanes] of [[laptop, 'Site/Lanes'], [agent, 'Agents/Claude/Lanes']] as const) {
			const { status, body } = await rawAs(world, d, 'POST', 'lanes', { name: `in ${folder.replace('/', ' ')}`, base: 'Site', folder });
			expect([status, body.lane.folder.replace(/ [\w-]{4}$/, '')]).toEqual([200, `${lanes}/in ${folder.replace('/', ' ')}`]);
		}
	}
});

test('an agent gives up neither version unseen, and what someone else wrote last is kept in the history', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const { laneId, folder } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${folder}/about.md`]: 'lane\n' });
	// The first leaves a version in the history; the second comes too soon after it for another.
	await write(laptop, { 'Site/about.md': 'his first\n' });
	await laptop.engine.syncNow();
	laptop.fs.put('Site/about.md', 'his last\n');
	await laptop.engine.syncNow();

	for (const side of ['lane', 'base'] as const) expect(await codeOf(agent.calls.laneMerge(laneId, { keep: { 'about.md': side } }))).toBe('bad-request');
	const { fileId } = (await fileAt(laptop, 'Site/about.md'))!;
	expect(core().segments.text(fileId)).toBe('his last\n');
	expect((await agent.calls.laneMerge(laneId, { keep: { 'about.md': 'lane' }, seen: await seenOf(agent, laneId) })).merged).toEqual(['about.md']);
	expect(core().segments.text(fileId)).toBe('lane\n');
	const { history } = core();
	const [latest] = history.list(fileId);
	expect([history.text(fileId, latest.n), latest.by]).toEqual(['his last\n', `agent:${agent.session.agent.agentId}`]);
});

test('discarding is of what was looked at, and what a person wrote in the lane’s folder stays', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	const { laneId, folder } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md', 'other.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${folder}/about.md`]: 'lane\n', [`${folder}/made.md`]: 'made\n' });
	await write(laptop, { [`${folder}/his.md`]: 'his\n' });
	const person = as(laptop);
	expect(await codeOf(person.laneDiscard(laneId))).toBe('bad-request');

	const seen = await seenOf(laptop, laneId);
	await write(agent, { [`${folder}/made.md`]: 'made, unseen\n' });
	const refused = await person.laneDiscard(laneId, seen).catch((e: { code: string; detail: { path: string; version: string }[] }) => e);
	expect(refused).toMatchObject({ code: 'changed', detail: [{ path: 'made.md', version: (await seenOf(laptop, laneId))['made.md'] }] });
	expect(await pathsUnder(laptop, folder)).toEqual(['about.md', 'his.md', 'made.md', 'other.md']);

	expect(await codeOf(person.laneDiscard(laneId, await seenOf(laptop, laneId)))).toBe('ok');
	expect(await pathsUnder(laptop, folder)).toEqual(['his.md']);
	expect((await person.lanes())[0].state).toBe('discarded');
});

test('an agent discarding its lane leaves what a person wrote in it last', async () => {
	const laptop = await start();
	const agent = await claude(laptop);
	const { laneId, folder } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${folder}/made.md`]: 'made\n', [`${folder}/noted.md`]: 'made\n', [`${folder}/data.csv`]: 'made\n', [`${folder}/more.csv`]: 'made\n' });
	await laptop.engine.syncNow();
	await write(laptop, { [`${folder}/noted.md`]: 'made\nhis remark\n', [`${folder}/data.csv`]: 'his\n', [`${folder}/his.md`]: 'his\n' });
	await agent.calls.laneDiscard(laneId);
	expect(await pathsUnder(laptop, folder)).toEqual(['data.csv', 'his.md', 'noted.md']);
});

test('a workspace has only so many lanes open, and none once it ends; their files stay', async () => {
	const laptop = await start();
	const made = await makeAgent(laptop, 'Claude', READS);
	const agent = await joinAgent(world, made, ['Agents/Claude']);
	const { laneId, folder } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md']);
	for (let n = 1; n < LIMITS.lanesOpenMax; n++) await open(agent, `lane ${n}`);
	expect(await codeOf(open(agent, 'one more'))).toBe('too-many');
	// The one it has already is still answered, and another workspace has its own number.
	expect((await open(agent)).laneId).toBe(laneId);
	expect(await codeOf(as(laptop).openLane({ name: 'his', base: 'Site' }))).toBe('ok');

	await as(laptop).end(made.agent.agentId);
	const states = (await as(laptop).lanes()).map((l) => `${l.by} ${l.state}`);
	expect(new Set(states)).toEqual(new Set(['Arthur open', 'Claude discarded']));
	expect(await pathsUnder(laptop, folder)).toEqual(['about.md']);
	expect(sql().all('SELECT * FROM lane_files')).toEqual([]);
	expect(sql().all('SELECT * FROM lane_texts')).toEqual([]);
});

test('a live note doesn’t go into an exact folder, by a move or a merge, and it says why', async () => {
	const laptop = await start();
	await write(laptop, { 'Site/Logs/before.md': 'live from before\n' });
	await as(laptop).setExact('Site/Logs', true);
	const move = async (path: string, to: string) => {
		const f = (await fileAt(laptop, path))!;
		return (await rawAs(world, laptop, 'POST', 'commit', { ops: [{ op: 'rename', fileId: f.fileId, to, base: f.version }] })).body.results[0];
	};
	expect(await move('Site/about.md', 'Site/Logs/about.md')).toMatchObject({ ok: false, code: 'exact-folder' });
	expect(await move('Site/Logs/before.md', 'Site/Logs/deep/before.md')).toMatchObject({ ok: true });
	expect(ERROR_MESSAGES['exact-folder']).toContain('exact files');

	const agent = await claude(laptop, EDITS);
	const { laneId, folder } = await open(agent);
	await write(agent, { [`${folder}/Logs/new.md`]: 'live\n', [`${folder}/new.md`]: 'live\n' });
	expect((await agent.calls.laneDiff(laneId)).files).toMatchObject([
		{ path: 'Logs/new.md', change: 'new', state: 'conflict', blocked: 'exact-folder' },
		{ path: 'new.md', change: 'new', state: 'ready' }
	]);
	const result = await as(laptop).laneMerge(laneId, { keep: { 'Logs/new.md': 'lane' }, seen: await seenOf(laptop, laneId) });
	expect(result).toMatchObject({ merged: ['new.md'], refused: [], conflicts: [{ path: 'Logs/new.md', blocked: 'exact-folder' }], lane: { state: 'open' } });
	expect(await fileAt(laptop, 'Site/Logs/new.md')).toBeUndefined();
});

test('a merge follows the exact folder’s rule also where the lane lists nothing amiss', async () => {
	// `FolderState` refuses the move itself, so an outdated verdict changes nothing.
	const laptop = await start();
	await as(laptop).setExact('Site/Logs', true);
	const { folderState } = core();
	const about = (await fileAt(laptop, 'Site/about.md'))!;
	const reader = { person: laptop.info.personId, admin: true };
	expect(() => folderState.beforeWrite(reader, null, 'Site/Logs/a.md', 'move', about.fileId)).toThrow('exact files');
	expect(() => folderState.beforeWrite(reader, null, 'Site/a.md', 'move', about.fileId)).not.toThrow();
});

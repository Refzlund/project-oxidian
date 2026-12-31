import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { contentHash, hashChunk } from '@oxidian/content';
import { utf8, type AgentFolder, type Lane, type LaneDiff, type LaneMergeRequest } from '@oxidian/protocol';
import type { FileRow } from '../src/core/rows';
import type { Sql } from '../src/core/sql';
import { joinAgent, makeAgent, rawAs, type AgentDevice } from './agent-harness';
import { offline, online, World, type TestDevice } from './harness';

/** Lanes end to end: taking, comparing, merging and discarding, what each caller may do, and what nobody loses. */
let world: World;
afterEach(() => world.stop());

const HOME = 'One\nTwo\nThree\nFour\nFive\n';
const READS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Agents/Claude', level: 'edit' }
];
const EDITS: AgentFolder[] = [
	{ path: 'Agents/Claude', level: 'edit' },
	{ path: 'Site', level: 'edit' }
];
/** Where the test's lane has its files: `open` sets it, as the name ends in something random. */
let LANE = '';

/** A laptop with a small site: notes, a data file and a picture. */
async function start(): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Site/pages/home.md', HOME);
	laptop.fs.put('Site/pages/old.md', 'old\n');
	laptop.fs.put('Site/about.md', 'About\n');
	laptop.fs.put('Site/data.csv', 'a,b\n');
	laptop.fs.put('Site/logo.png', new Uint8Array([1, 2, 3]));
	laptop.fs.put('Diary/monday.md', 'diary\n');
	await laptop.engine.syncNow();
	world.server.advance(FIRST_WAIT);
	return laptop;
}

/** The agent's lane "redesign" on the site. */
async function open(agent: AgentDevice): Promise<Lane> {
	const lane = await agent.calls.openLane({ name: 'redesign', base: 'Site' });
	LANE = lane.folder;
	// As the program does: it lies beside the site when the agent may write there.
	await agent.engine.setDeviceMode(lane.folder, 'keep');
	return lane;
}

const as = (d: TestDevice) => new AgentApi(d.engine.api);
const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const states = (diff: LaneDiff) => diff.files.map((f) => `${f.path}: ${f.change} ${f.state}`);

/** Past the first wait of a file just made, in which only its owner's own devices have it. */
const FIRST_WAIT = 31_000;

/** Writes files on a device and sends them; others may have them when this returns. */
async function write(d: TestDevice, files: Record<string, string | Uint8Array | null>): Promise<void> {
	for (const [path, content] of Object.entries(files)) {
		if (content === null) d.fs.files.delete(path);
		else d.fs.put(path, content);
	}
	await d.engine.syncNow();
	await d.engine.syncNow();
	world.server.advance(FIRST_WAIT);
}

/** What a lane shows now, for a merge that says so. */
const seenBy = async (calls: AgentApi, laneId: string) => Object.fromEntries((await calls.laneDiff(laneId)).files.map((f) => [f.path, f.version]));

/** A person looks at a lane, and merges what they saw. */
async function accept(d: TestDevice, laneId: string, more: Pick<LaneMergeRequest, 'keep' | 'paths'> = {}) {
	return as(d).laneMerge(laneId, { ...more, seen: await seenBy(as(d), laneId) });
}

/** Everything the vault holds under a folder, less the lane in it: as it's stored, id, version, and a note's text or a file's hash. */
function stored(folder: string): Record<string, string> {
	const core = world.server.core(world.vault);
	const rows = (core as unknown as { sql: Sql }).sql.all<FileRow>('SELECT * FROM files WHERE deleted = 0 ORDER BY path').filter((f) => f.path.startsWith(`${folder}/`) && (folder === LANE || !f.path.startsWith(`${LANE}/`)));
	return Object.fromEntries(rows.map((f) => [f.path, `${f.file_id} v${f.version} ${f.kind === 'note' ? core.segments.text(f.file_id) : f.hash}`]));
}
/** The text or hash alone. */
const contents = (folder: string) => Object.fromEntries(Object.entries(stored(folder)).map(([path, s]) => [path, s.replace(/^\S+ v\d+ /, '')]));

async function claude(laptop: TestDevice, folders: AgentFolder[], more: { includePrivate?: boolean } = {}): Promise<AgentDevice> {
	return joinAgent(world, await makeAgent(laptop, 'Claude', folders, more), ['Agents/Claude']);
}

test('open, take, change, compare, merge: both sides’ lines are kept, and the lane empties', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const lane = await open(agent);
	expect(lane).toMatchObject({ name: 'redesign', base: 'Site', folder: expect.stringMatching(/^Site\/Lanes\/redesign [\w-]{4}$/), by: 'Claude', state: 'open', files: 0 });

	const took = await agent.calls.laneTake(lane.laneId, ['pages/home.md', 'data.csv', 'About.md']);
	expect(states(took)).toEqual(['about.md: changed same', 'data.csv: changed same', 'pages/home.md: changed same']);
	expect(states(await agent.calls.laneTake(lane.laneId, ['pages/old.md'], true))).toContain('pages/old.md: deleted ready');
	await agent.engine.syncNow();
	expect(agent.fs.text(`${LANE}/pages/home.md`)).toBe(HOME);
	expect(agent.fs.text(`${LANE}/data.csv`)).toBe('a,b\n');

	await write(agent, { [`${LANE}/pages/home.md`]: HOME.replace('Five', 'Five, by Claude'), [`${LANE}/data.csv`]: 'a,b\n1,2\n', [`${LANE}/pages/new.md`]: 'New\n' });
	await write(laptop, { 'Site/pages/home.md': HOME.replace('One', 'One, by Arthur') });
	expect(states(await agent.calls.laneDiff(lane.laneId))).toEqual([
		'about.md: changed same',
		'data.csv: changed ready',
		'pages/home.md: changed ready',
		'pages/new.md: new ready',
		'pages/old.md: deleted ready'
	]);
	expect(await agent.calls.laneTexts(lane.laneId, 'pages/home.md')).toEqual({
		taken: HOME,
		base: HOME.replace('One', 'One, by Arthur'),
		lane: HOME.replace('Five', 'Five, by Claude'),
		version: expect.any(String)
	});

	const result = await agent.calls.laneMerge(lane.laneId);
	expect(result).toMatchObject({ merged: ['data.csv', 'pages/home.md', 'pages/new.md', 'pages/old.md'], conflicts: [], refused: [], lane: { state: 'merged', files: 0 } });
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Site/pages/home.md')).toBe('One, by Arthur\nTwo\nThree\nFour\nFive, by Claude\n');
	expect(laptop.fs.text('Site/data.csv')).toBe('a,b\n1,2\n');
	expect(laptop.fs.text('Site/pages/new.md')).toBe('New\n');
	expect(laptop.fs.text('Site/pages/old.md')).toBeUndefined();
	expect(laptop.fs.text('Site/about.md')).toBe('About\n');
	expect(stored(LANE)).toEqual({});
	// Asked again (its answer was lost): nothing more happens.
	expect(await agent.calls.laneMerge(lane.laneId)).toMatchObject({ merged: [], conflicts: [], refused: [], lane: { state: 'merged' } });
});

test('an agent that may only read the base changes nothing in it, whatever it asks; its person merges the same lane', async () => {
	const laptop = await start();
	const agent = await claude(laptop, READS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'data.csv', 'about.md']);
	await agent.calls.laneTake(laneId, ['pages/old.md'], true);
	await agent.engine.syncNow();
	await write(agent, {
		[`${LANE}/pages/home.md`]: HOME.replace('Five', '5'),
		[`${LANE}/data.csv`]: 'changed\n',
		[`${LANE}/pages/new.md`]: 'New\n',
		[`${LANE}/new.csv`]: 'n\n',
		[`${LANE}/about.md`]: 'About Claude\n'
	});
	// One it can merge line by line, one that is a conflict, the others only the lane changed.
	await write(laptop, { 'Site/pages/home.md': HOME.replace('One', '1'), 'Site/about.md': 'About Arthur\n' });
	const base = stored('Site');
	const lane = contents(LANE);
	const all = ['about.md', 'data.csv', 'new.csv', 'pages/home.md', 'pages/new.md', 'pages/old.md'];

	const tried = await agent.calls.laneMerge(laneId);
	expect(tried).toMatchObject({ merged: [], refused: all.filter((p) => p !== 'about.md'), conflicts: [{ path: 'about.md', state: 'conflict' }], lane: { state: 'open' } });
	const forced = await agent.calls.laneMerge(laneId, { paths: all, keep: Object.fromEntries(all.map((p) => [p, 'lane' as const])), seen: await seenBy(agent.calls, laneId) });
	expect(forced).toMatchObject({ merged: [], refused: all, conflicts: [] });
	// Nor by moving its files there itself.
	const moved = (await agent.engine.api.snapshot()).files.find((f) => f.path === `${LANE}/pages/new.md`)!;
	expect((await rawAs(world, agent, 'POST', 'commit', { ops: [{ op: 'rename', fileId: moved.fileId, to: 'Site/pages/new.md', base: moved.version }] })).body.results[0]).toMatchObject({ code: 'forbidden' });
	expect(stored('Site')).toEqual(base);
	expect(contents(LANE)).toEqual(lane);

	const merged = await accept(laptop, laneId, { keep: { 'about.md': 'lane' } });
	expect(merged).toMatchObject({ merged: all, conflicts: [], refused: [], lane: { state: 'merged' } });
	expect(contents('Site')).toMatchObject({ 'Site/pages/home.md': '1\nTwo\nThree\nFour\n5\n', 'Site/pages/new.md': 'New\n', 'Site/about.md': 'About Claude\n' });
	expect(Object.keys(contents('Site'))).not.toContain('Site/pages/old.md');
	// What its person replaced by choice is in the note's history.
	const about = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/about.md')!.fileId;
	const kept = world.server.core(world.vault).history;
	expect(kept.list(about).map((v) => kept.text(about, v.n))).toContain('About Arthur\n');
});

test('a conflict leaves both sides as they are until someone chooses', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'pages/old.md', 'about.md', 'data.csv', 'logo.png']);
	await agent.calls.laneTake(laneId, ['logo.png'], true);
	await agent.engine.syncNow();
	await write(agent, {
		[`${LANE}/pages/home.md`]: HOME.replace('Five', 'lane'),
		[`${LANE}/pages/old.md`]: 'lane\n',
		[`${LANE}/about.md`]: 'lane\n',
		[`${LANE}/data.csv`]: 'lane\n',
		[`${LANE}/both.md`]: 'lane\n'
	});
	await write(laptop, {
		'Site/pages/home.md': HOME.replace('Five', 'base'),
		'Site/pages/old.md': null,
		'Site/data.csv': 'base\n',
		'Site/logo.png': new Uint8Array([4, 5, 6]),
		'Site/both.md': 'base\n'
	});
	const about = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/about.md')!;
	await laptop.engine.api.commit([{ op: 'rename', fileId: about.fileId, to: 'Diary/about.md', base: about.version }]);
	const conflicts = ['about.md: changed conflict', 'both.md: changed conflict', 'data.csv: changed conflict', 'logo.png: deleted conflict', 'pages/home.md: changed conflict', 'pages/old.md: changed conflict'];
	expect(states(await agent.calls.laneDiff(laneId))).toEqual(conflicts);
	const base = stored('Site');
	const lane = stored(LANE);
	const result = await agent.calls.laneMerge(laneId);
	expect([result.merged, result.refused, result.conflicts.map((f) => `${f.path}: ${f.change} ${f.state}`), result.lane.state]).toEqual([[], [], conflicts, 'open']);
	expect(stored('Site')).toEqual(base);
	expect(stored(LANE)).toEqual(lane);

	const chosen = await agent.calls.laneMerge(laneId, { keep: { 'about.md': 'lane', 'both.md': 'lane', 'Data.csv': 'base', 'logo.png': 'lane', 'pages/home.md': 'base', 'pages/old.md': 'lane' }, seen: await seenBy(agent.calls, laneId) });
	expect(chosen).toMatchObject({ conflicts: [], refused: [], lane: { state: 'merged' } });
	const now = contents('Site');
	expect(now).toMatchObject({ 'Site/about.md': 'lane\n', 'Site/both.md': 'lane\n', 'Site/pages/home.md': HOME.replace('Five', 'base'), 'Site/pages/old.md': 'lane\n' });
	expect(now['Site/data.csv']).toBe(base['Site/data.csv'].split(' ')[2]);
	expect(now['Site/logo.png']).toBeUndefined();
	expect(contents('Diary')['Diary/about.md']).toBe('About\n');
	expect(stored(LANE)).toEqual({});
});

test('the base’s file was renamed: the lane’s change goes to it there; another file in its old place is a conflict', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'about.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: HOME.replace('Five', '5'), [`${LANE}/about.md`]: 'About, more\n' });
	const files = (await laptop.engine.api.snapshot()).files;
	const rename = (path: string, to: string) => {
		const f = files.find((x) => x.path === path)!;
		return { op: 'rename' as const, fileId: f.fileId, to, base: f.version };
	};
	await laptop.engine.api.commit([rename('Site/pages/home.md', 'Site/index.md'), rename('Site/about.md', 'Site/us.md')]);
	await laptop.engine.syncNow();
	await write(laptop, { 'Site/about.md': 'About\n' });

	expect(states(await agent.calls.laneDiff(laneId))).toEqual(['about.md: changed conflict', 'pages/home.md: changed ready']);
	expect(await agent.calls.laneMerge(laneId)).toMatchObject({ merged: ['pages/home.md'], conflicts: [{ path: 'about.md' }] });
	expect(contents('Site')).toMatchObject({ 'Site/index.md': HOME.replace('Five', '5'), 'Site/about.md': 'About\n', 'Site/us.md': 'About\n' });
	expect(Object.keys(contents('Site'))).not.toContain('Site/pages/home.md');
});

test('taking never overwrites what the lane changed, and brings an unchanged copy up to date', async () => {
	const laptop = await start();
	const agent = await claude(laptop, READS);
	const { laneId } = await open(agent);
	// One path that isn't there, or not for it to see: nothing at all is taken, and both are answered alike.
	for (const path of ['nothing.md', '../Diary/monday.md']) expect(await codeOf(agent.calls.laneTake(laneId, ['about.md', path]))).toBe(path.startsWith('..') ? 'bad-request' : 'not-found');
	expect(stored(LANE)).toEqual({});

	await agent.calls.laneTake(laneId, ['about.md', 'data.csv', 'pages/home.md', 'pages/old.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/about.md`]: 'lane\n', [`${LANE}/logo.png`]: new Uint8Array([9]), [`${LANE}/pages/old.md`]: null });
	await write(laptop, { 'Site/about.md': 'base\n', 'Site/data.csv': 'base\n', 'Site/pages/home.md': HOME + 'base\n' });
	const changed = contents(LANE);
	const again = await agent.calls.laneTake(laneId, ['about.md', 'data.csv', 'pages/home.md', 'pages/old.md', 'logo.png', 'about.md']);
	expect(states(again)).toEqual(['about.md: changed conflict', 'data.csv: changed same', 'logo.png: changed conflict', 'pages/home.md: changed same', 'pages/old.md: changed same']);
	const site = contents('Site');
	expect(contents(LANE)).toEqual({
		...changed,
		[`${LANE}/data.csv`]: site['Site/data.csv'],
		[`${LANE}/pages/home.md`]: HOME + 'base\n',
		[`${LANE}/pages/old.md`]: 'old\n'
	});

	// Marked removed: an unchanged copy goes, one the lane changed stays.
	const removed = await agent.calls.laneTake(laneId, ['about.md', 'data.csv'], true);
	expect(states(removed).slice(0, 2)).toEqual(['about.md: changed conflict', 'data.csv: deleted ready']);
	expect(contents(LANE)[`${LANE}/about.md`]).toBe('lane\n');
	// Taken back after all.
	expect(states(await agent.calls.laneTake(laneId, ['data.csv']))[1]).toBe('data.csv: changed same');
	expect(contents('Site')).toEqual(site);
});

test('discarding a lane leaves the base byte for byte, and another person’s file alone', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	const agent = await claude(laptop, EDITS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'data.csv']);
	await agent.calls.laneTake(laneId, ['about.md'], true);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: 'all new\n', [`${LANE}/x.md`]: 'x\n' });
	await write(basia, { [`${LANE}/hers.md`]: 'hers\n' });
	// Past the first wait for others, so the agent sees her file and could delete it.
	await world.settle(2);
	expect(states(await agent.calls.laneDiff(laneId))).toContain('hers.md: new ready');
	const base = stored('Site');
	await agent.calls.laneDiscard(laneId);
	expect(stored('Site')).toEqual(base);
	expect(contents(LANE)).toEqual({ [`${LANE}/hers.md`]: 'hers\n' });
	expect((await agent.calls.lanes()).map((l) => [l.state, l.files])).toEqual([['discarded', 0]]);
	expect((await laptop.engine.api.deletedFiles()).map((f) => f.path)).toContain(`${LANE}/x.md`);
	expect(await codeOf(agent.calls.laneDiscard(laneId))).toBe('ok');
	expect(await codeOf(agent.calls.laneTake(laneId, ['about.md']))).toBe('not-found');

	// The name again: a new folder, as the old one still holds a file that isn't this lane's.
	const old = LANE;
	expect((await open(agent)).folder).not.toBe(old);
	world.server.advance(31 * 86_400_000);
	expect((await as(laptop).lanes()).map((l) => l.state)).toEqual(['open']);
});

test('a copy is never more open than what it was taken from', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await write(laptop, {
		'Site/plan.md': '---\nPrivate: true\n---\nmine\n',
		'Site/marked/deep.md': 'marked words\n',
		'Site/marked/pic.png': new Uint8Array([7, 7]),
		'Site/quiet/rule.md': 'ruled words\n'
	});
	await laptop.engine.api.setPathSetting('folder', 'Site/marked', 'hidden');
	await laptop.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Site/quiet")', who: 'everyone', level: 'hidden' }]);
	await world.settle();
	expect(Object.keys(contentsOn(basia)).filter((p) => /plan|marked|quiet/.test(p))).toEqual([]);

	const trusted = await claude(laptop, READS, { includePrivate: true });
	const { laneId } = await open(trusted);
	await trusted.calls.laneTake(laneId, ['plan.md', 'marked/deep.md', 'marked/pic.png', 'quiet/rule.md', 'about.md']);
	await world.settle(6);
	// The one who may see them does, and Basia gets the one file she could see already.
	expect(states(await trusted.calls.laneDiff(laneId))).toHaveLength(5);
	expect(Object.keys(contentsOn(basia)).filter((p) => p.startsWith('Agents/'))).toEqual([`${LANE}/about.md`]);

	// Another of his agents, that wasn't given his Private notes, sees none of their copies either, nor one that is narrower than its place.
	const other = await joinAgent(world, await makeAgent(laptop, 'Other', [{ path: 'Agents', level: 'read' }, { path: 'Site', level: 'read' }]));
	const seen = (await other.engine.api.snapshot()).files.map((f) => f.path).filter((p) => p.startsWith('Agents/'));
	expect(seen.sort()).toEqual([`${LANE}/about.md`]);
	expect(states(await other.calls.laneDiff(laneId)).map((s) => s.split(':')[0])).toEqual(['about.md']);
	expect(await codeOf(other.calls.laneTexts(laneId, 'plan.md'))).toBe('not-found');

	// Kept from her after it was taken: taking it again doesn't show her the new text.
	await laptop.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Site")', who: 'everyone', level: 'hidden' }]);
	await write(laptop, { 'Site/about.md': 'About, for him alone\n' });
	await trusted.calls.laneTake(laneId, ['about.md']);
	await world.settle(6);
	expect(contents(LANE)[`${LANE}/about.md`]).toBe('About, for him alone\n');
	const heard = new TextDecoder().decode(Buffer.concat(world.server.sentTo(basia.info.personId)));
	for (const words of ['for him alone', 'marked words', 'ruled words', 'plan.md']) expect([words, heard.includes(words)]).toEqual([words, false]);
	expect(contentsOn(basia)[`${LANE}/about.md`] ?? 'gone').not.toContain('for him alone');
});

test('a file hidden from the agent is as good as absent, in every answer about a lane', async () => {
	const laptop = await start();
	await write(laptop, { 'Site/secret.md': '---\nPrivate: true\n---\nhis words\n' });
	const agent = await claude(laptop, READS);
	const { laneId } = await open(agent);
	expect(await codeOf(agent.calls.laneTake(laneId, ['secret.md']))).toBe('not-found');
	await agent.calls.laneTake(laneId, ['about.md']);
	await agent.calls.laneTake(laneId, ['pages/old.md'], true);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/secret.md`]: 'guess\n', [`${LANE}/about.md`]: 'lane\n' });
	expect(states(await agent.calls.laneDiff(laneId))).toEqual(['about.md: changed ready', 'pages/old.md: deleted ready', 'secret.md: new ready']);

	// Made Private since: gone from the lane's answers as a deleted one would be.
	await write(laptop, { 'Site/about.md': '---\nPrivate: true\n---\nhis words\n', 'Site/pages/old.md': '---\nPrivate: true\n---\nhis words\n' });
	expect(states(await agent.calls.laneDiff(laneId))).toEqual(['about.md: changed conflict', 'secret.md: new ready']);
	expect(await agent.calls.laneTexts(laneId, 'about.md')).toEqual({ taken: null, base: null, lane: 'lane\n', version: expect.any(String) });
	expect(await agent.calls.laneTexts(laneId, 'secret.md')).toEqual({ taken: null, base: null, lane: 'guess\n', version: expect.any(String) });
	const heard = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(agent.info.deviceId)));
	expect(heard).not.toContain('his words');
	// Its person sees the file that's in the way.
	expect(states(await as(laptop).laneDiff(laneId))).toContain('secret.md: changed conflict');
});

test('who may see a lane, and who may change it', async () => {
	const laptop = await start();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const agent = await claude(laptop, READS);
	const lane = await open(agent);
	const blind = await joinAgent(world, await makeAgent(laptop, 'Blind', [{ path: 'Elsewhere', level: 'edit' }]));
	const peer = await joinAgent(world, await makeAgent(laptop, 'Peer', [{ path: 'Site', level: 'edit' }, { path: 'Agents', level: 'edit' }]));
	expect((await as(laptop).lanes()).map((l) => l.by)).toEqual(['Claude']);
	// Empty yet, so nobody else knows its folder.
	expect([await as(basia).lanes(), await peer.calls.lanes(), await blind.calls.lanes()]).toEqual([[], [], []]);
	await world.settle(2);
	await agent.calls.laneTake(lane.laneId, ['about.md']);
	await world.settle(2);
	expect([(await as(basia).lanes()).length, (await peer.calls.lanes()).length, (await blind.calls.lanes()).length]).toEqual([1, 1, 0]);

	for (const [d, code] of [[as(basia), 'forbidden'], [peer.calls, 'forbidden'], [blind.calls, 'not-found']] as const) {
		expect(await codeOf(d.laneMerge(lane.laneId))).toBe(code);
		expect(await codeOf(d.laneDiscard(lane.laneId))).toBe(code);
		expect(await codeOf(d.laneTake(lane.laneId, ['data.csv']))).toBe(code);
	}
	expect(await codeOf(blind.calls.laneDiff(lane.laneId))).toBe('not-found');
	expect(await codeOf(blind.calls.openLane({ name: 'x', base: 'Site' }))).toBe('not-found');

	// The same name on the same base: a new machine of the workspace carries on, another agent gets a lane of its own.
	expect((await agent.calls.openLane({ name: 'REDESIGN', base: 'site' })).laneId).toBe(lane.laneId);
	expect((await peer.calls.openLane({ name: 'redesign', base: 'Site' })).folder).toMatch(/^Site\/Lanes\/redesign /);
	// Its person's own lane isn't an agent's to change.
	const his = await as(laptop).openLane({ name: 'mine', base: 'Site' });
	await as(laptop).laneTake(his.laneId, ['about.md']);
	// Known to an agent once his copy's first hold is over.
	expect(await codeOf(peer.calls.laneMerge(his.laneId))).toBe('not-found');
	await world.settle(2);
	expect(await codeOf(peer.calls.laneMerge(his.laneId))).toBe('forbidden');
});

test('where a lane may not be', async () => {
	const laptop = await start();
	const calls = as(laptop);
	const tried = (base: string) => codeOf(calls.openLane({ name: 'a', base }));
	expect(await tried('Nothing here')).toBe('not-found');
	expect(await tried('.obsidian')).toBe('not-found');
	// In the base, and then no part of it.
	const lane = await calls.openLane({ name: 'a', base: 'Site' });
	const inside = lane.folder.replace('Site/', '');
	expect(inside).toMatch(/^Lanes\/a [\w-]{4}$/);
	await calls.laneTake(lane.laneId, ['about.md']);
	expect(await codeOf(calls.laneTake(lane.laneId, [`${inside}/about.md`]))).toBe('not-found');
	expect(await tried(lane.folder)).toBe('bad-request');
	await write(laptop, { [`${lane.folder}/${inside}/x.md`]: 'x\n' });
	expect(states(await calls.laneDiff(lane.laneId))).toContain(`${inside}/x.md: new conflict`);
	expect((await accept(laptop, lane.laneId, { keep: { [`${inside}/x.md`]: 'lane' } })).conflicts).toHaveLength(1);
});

test('a person’s last words in a lane’s note, and in a note of the base that the lane takes away, keep nothing of it from being merged', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: HOME.replace('Five', '5') });
	await laptop.engine.syncNow();
	await offline(agent);
	// (The agent's machine hasn't heard of either: what it merges is what is there as it does.)
	await write(laptop, { [`${LANE}/pages/home.md`]: HOME.replace('Five', '5').replace('One', '1'), 'Site/pages/old.md': 'older\n' });
	agent.online = true;
	expect(states(await agent.calls.laneTake(laneId, ['pages/old.md'], true))).toEqual(['pages/home.md: changed ready', 'pages/old.md: deleted ready']);
	expect(await agent.calls.laneMerge(laneId)).toMatchObject({ merged: ['pages/home.md', 'pages/old.md'], refused: [], lane: { state: 'merged', files: 0 } });
	expect(stored(LANE)).toEqual({});
	expect(contents('Site')['Site/pages/home.md']).toBe(HOME.replace('Five', '5').replace('One', '1'));
	expect(contents('Site')['Site/pages/old.md']).toBeUndefined();
});

test('what an agent’s machine wrote while its lane was being merged isn’t lost', async () => {
	const laptop = await start();
	const agent = await claude(laptop, READS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'data.csv']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: HOME.replace('Five', '5'), [`${LANE}/data.csv`]: '1\n' });
	await offline(agent);
	agent.fs.put(`${LANE}/pages/home.md`, HOME.replace('Five', '5').replace('Three', 'late words'));
	agent.fs.put(`${LANE}/data.csv`, 'late\n');
	expect((await accept(laptop, laneId)).lane.state).toBe('merged');
	await online(agent);
	const report = await agent.engine.flush();
	await world.settle(4);

	expect(contents('Site')['Site/pages/home.md']).toBe(HOME.replace('Five', '5'));
	// The merged lane's files are gone from the vault, and an edit on an agent's machine never makes one anew: it's kept beside, and said.
	expect(Object.keys(contents('Agents')).filter((path) => path.startsWith(LANE))).toEqual([]);
	expect(report.refused.map((f) => f.path).sort()).toEqual([`${LANE}/data.csv`, `${LANE}/pages/home.md`]);
	expect(agent.fs.text(`.oxidian/unsaved/${LANE}/pages/home.md`)).toContain('late words');
	expect(agent.fs.text(`.oxidian/unsaved/${LANE}/data.csv`)).toBe('late\n');
});

test('a .md kept whole in an exact folder is taken and merged byte for byte, never line by line', async () => {
	const laptop = await start();
	const text = '---\r\nkind: log\r\n---\r\none\r\nno end';
	const { bytes, hash, size } = await hashChunk(utf8.encode(text));
	await laptop.engine.api.putChunk(hash, bytes);
	await as(laptop).setExact('Site/Logs', true);
	const put = { op: 'put', path: 'Site/Logs/day.md', base: null, hash: await contentHash([{ hash, size }]), size, mtime: 1, chunks: [{ hash, size }] };
	expect((await rawAs(world, laptop, 'POST', 'commit', { ops: [put] })).body.results[0]).toMatchObject({ ok: true });
	world.server.advance(FIRST_WAIT);
	const agent = await claude(laptop, EDITS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['Logs/day.md']);
	await agent.engine.syncNow();
	expect(agent.fs.text(`${LANE}/Logs/day.md`)).toBe(text);
	await write(agent, { [`${LANE}/Logs/day.md`]: `${text}\r\nmore` });
	expect(await agent.calls.laneMerge(laneId)).toMatchObject({ merged: ['Logs/day.md'], lane: { state: 'merged' } });
	await laptop.engine.syncNow();
	expect(laptop.fs.text('Site/Logs/day.md')).toBe(`${text}\r\nmore`);
	expect((await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/Logs/day.md')!.kind).toBe('blob');
});

test('a merge is of what was looked at: a file changed since, on either side, stays put', async () => {
	const laptop = await start();
	const agent = await claude(laptop, READS);
	const person = as(laptop);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md', 'about.md', 'data.csv']);
	await agent.calls.laneTake(laneId, ['pages/old.md'], true);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: HOME.replace('Five', '5'), [`${LANE}/about.md`]: 'About, more\n', [`${LANE}/data.csv`]: '1\n', [`${LANE}/new.md`]: 'New\n' });
	// Without saying what they saw, a person merges nothing.
	const site = stored('Site');
	for (const req of [{}, { paths: ['new.md'] }, { keep: { 'about.md': 'base' as const } }]) expect(await codeOf(person.laneMerge(laneId, req))).toBe('bad-request');
	expect(stored('Site')).toEqual(site);

	const look = async () => Object.fromEntries((await person.laneDiff(laneId)).files.map((f) => [f.path, f.version]));
	const seen = await look();
	// Looking twice, or at one file's texts, says the same.
	expect(await look()).toEqual(seen);
	expect((await person.laneTexts(laneId, 'about.md')).version).toBe(seen['about.md']);
	expect(new Set(Object.values(seen)).size).toBe(5);

	// The lane: two files edited and one made; the base: a line of a note that still merges by itself.
	await write(agent, { [`${LANE}/about.md`]: 'About, unseen\n', [`${LANE}/data.csv`]: 'unseen\n', [`${LANE}/late.md`]: 'unseen\n' });
	await write(laptop, { 'Site/pages/home.md': HOME.replace('One', '1') });
	const lane = contents(LANE);
	const result = await person.laneMerge(laneId, { seen, keep: { 'data.csv': 'base' } });
	expect(result).toMatchObject({ merged: ['new.md', 'pages/old.md'], conflicts: [], refused: [], lane: { state: 'open' } });
	expect(result.changed.map((f) => `${f.path}: ${f.change} ${f.state}`)).toEqual(['about.md: changed ready', 'data.csv: changed ready', 'late.md: new ready', 'pages/home.md: changed ready']);
	const { [`${LANE}/new.md`]: _merged, ...left } = lane;
	expect(contents(LANE)).toEqual(left);
	expect(contents('Site')).toMatchObject({ 'Site/about.md': 'About\n', 'Site/pages/home.md': HOME.replace('One', '1'), 'Site/new.md': 'New\n' });
	expect(Object.keys(contents('Site'))).not.toContain('Site/late.md');

	// Looked at again, by the answer itself: now it merges. A path is found in any letter case.
	const again = Object.fromEntries(result.changed.map((f) => [f.path.toUpperCase(), f.version]));
	expect(await person.laneMerge(laneId, { seen: again })).toMatchObject({ merged: ['about.md', 'data.csv', 'late.md', 'pages/home.md'], changed: [], lane: { state: 'merged' } });
	expect(contents('Site')).toMatchObject({ 'Site/about.md': 'About, unseen\n', 'Site/pages/home.md': '1\nTwo\nThree\nFour\n5\n' });
});

test('the same two texts, but another outcome, is not what was looked at', async () => {
	const laptop = await start();
	const agent = await claude(laptop, READS);
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['pages/home.md']);
	await agent.engine.syncNow();
	const mine = HOME.replace('Five', '5');
	await write(agent, { [`${LANE}/pages/home.md`]: mine });
	await write(laptop, { 'Site/pages/home.md': HOME.replace('One', 'One, his') });
	const [shown] = (await as(laptop).laneDiff(laneId)).files;
	expect(shown.state).toBe('ready');

	// Put back, taken again with his line in it, and written as it was: merging would now take his line out.
	await write(agent, { [`${LANE}/pages/home.md`]: HOME });
	await agent.calls.laneTake(laneId, ['pages/home.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/pages/home.md`]: mine });
	expect((await as(laptop).laneDiff(laneId)).files[0].state).toBe('ready');
	const result = await as(laptop).laneMerge(laneId, { seen: { 'pages/home.md': shown.version } });
	expect([result.merged, result.changed.map((f) => f.path)]).toEqual([[], ['pages/home.md']]);
	expect(contents('Site')['Site/pages/home.md']).toContain('One, his');
});

test('a claimed base refuses another agent’s merge, and a person’s rename takes the lane along', async () => {
	const laptop = await start();
	const agent = await claude(laptop, EDITS);
	const other = await joinAgent(world, await makeAgent(laptop, 'Other', EDITS));
	const { laneId } = await open(agent);
	await agent.calls.laneTake(laneId, ['about.md', 'data.csv']);
	await agent.engine.syncNow();
	await write(agent, { [`${LANE}/about.md`]: 'lane\n', [`${LANE}/data.csv`]: 'lane\n', [`${LANE}/new.md`]: 'n\n' });
	await other.calls.claim('Site');
	expect(await agent.calls.laneMerge(laneId)).toMatchObject({ merged: [], refused: ['about.md', 'data.csv', 'new.md'] });
	await other.calls.releaseClaim('Site');

	const files = (await laptop.engine.api.snapshot()).files.filter((f) => f.path.startsWith('Site/'));
	await laptop.engine.api.commit(files.map((f) => ({ op: 'rename' as const, fileId: f.fileId, to: f.path.replace('Site/', 'Web/'), base: f.version })));
	const { folderState } = world.server.core(world.vault);
	folderState.folderMoved('Site', 'Web', 'someone-else');
	expect((await as(laptop).lanes())[0].base).toBe('Site');
	folderState.folderMoved('Site', 'Web', laptop.info.personId);
	expect((await as(laptop).lanes())[0].base).toBe('Web');
	expect(await accept(laptop, laneId)).toMatchObject({ merged: ['about.md', 'data.csv', 'new.md'], lane: { state: 'merged' } });
	expect(contents('Web')['Web/about.md']).toBe('lane\n');
});

/** A device's own files, path → text (or its length). */
function contentsOn(d: TestDevice): Record<string, string> {
	return Object.fromEntries([...d.fs.files].map(([path]) => [path, d.fs.text(path) ?? '']));
}

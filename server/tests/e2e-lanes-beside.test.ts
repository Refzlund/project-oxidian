import { afterEach, expect, test } from 'bun:test';
import { AgentApi, joinWorkspace } from '@oxidian/sync-client';
import { LIMITS, type AgentFolder, type Claim, type Lane } from '@oxidian/protocol';
import { joinAgent, makeAgent, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * Lanes beside what they change: an agent's lane lies in its base when it may write there, so that the lanes of every chat are
 * in one place. The base doesn't count them as its own, whoever sees the base learns no more by them, and each says which
 * chat opened it.
 */
let world: World;
let laptop: TestDevice;
afterEach(() => world.stop());

/** Reads the site, and proposes changes to it. */
const PROPOSES: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/Lanes', level: 'edit' }
];
const EDITS: AgentFolder[] = [{ path: 'Site', level: 'edit' }];
/** Past the first wait of a file just made, in which only its owner's own devices have it. */
const FIRST_WAIT = 31_000;

async function start(files: Record<string, string> = {}): Promise<void> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	await write(laptop, { 'Site/about.md': 'About\n', 'Site/data.csv': 'a,b\n', 'Site/pages/home.md': 'One\nTwo\nThree\n', ...files });
}

async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, content] of Object.entries(files)) d.fs.put(path, content);
	await d.engine.syncNow();
	await d.engine.syncNow();
	world.server.advance(FIRST_WAIT);
}

const as = (d: TestDevice) => new AgentApi(d.engine.api);
const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const claude = async (folders: AgentFolder[], name = 'Claude'): Promise<[AgentDevice, MadeAgent]> => {
	const made = await makeAgent(laptop, name, folders);
	return [await joinAgent(world, made), made];
};
/** Opens a lane, and keeps it on that machine as the program does. */
async function open(agent: AgentDevice, name: string, base = 'Site'): Promise<Lane> {
	const lane = await agent.calls.openLane({ name, base });
	await agent.engine.setDeviceMode(lane.folder, 'keep');
	return lane;
}
const seenBy = async (d: TestDevice, laneId: string) => Object.fromEntries((await as(d).laneDiff(laneId)).files.map((f) => [f.path, f.version]));
const visible = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const plain = (folder: string) => folder.replace(/ [\w-]{4}(?=\/|$)/, ' ????');
/**
 * Waits until an agent's machine has heard of a claim as it is now. The server tells the machines of changed folders once in
 * `agentNudgeMs`, so what changes soon after they hear that much later.
 */
async function hearsOf(agent: AgentDevice, isNow: (claim: Claim) => boolean): Promise<void> {
	world.server.advance(LIMITS.agentNudgeMs);
	await until(() => agent.engine.folderState().claims.some(isNow));
}
/** The chats a machine says are at work in its folder. */
const says = (agent: AgentDevice, made: MadeAgent, chats: { id: string; name?: string }[]) =>
	joinWorkspace(fetch, { server: world.server.url, vault: world.vault, key: made.key }, { name: 'cloud', machine: agent.info.deviceId, chats });

test('an agent’s lane goes beside what it changes when it may write there, and else where it did', async () => {
	await start({ 'Notes/n.md': 'n\n' });
	const [proposes] = await claude([...PROPOSES, { path: 'Notes', level: 'read' }]);
	const [edits] = await claude([{ path: 'Agents/Claude', level: 'edit' }, ...EDITS], 'Edits');
	const [whole] = await claude([{ path: '', level: 'edit' }], 'Whole');
	const [apart] = await claude([{ path: 'Site', level: 'read' }, { path: 'Agents/Claude', level: 'edit' }], 'Apart');
	const [reads] = await claude([{ path: 'Site', level: 'read' }], 'Reads');
	for (const agent of [proposes, edits, whole]) expect(plain((await open(agent, 'one')).folder)).toBe('Site/Lanes/one ????');
	expect(plain((await open(whole, 'deep', 'Site/pages')).folder)).toBe('Site/pages/Lanes/deep ????');
	expect(plain((await open(apart, 'one')).folder)).toBe('Agents/Claude/Lanes/one ????');
	// The only place it may write is another base's lanes: there, and not in a folder "Lanes" inside that.
	expect(plain((await open(proposes, 'notes', 'Notes')).folder)).toBe('Site/Lanes/notes ????');
	expect(await codeOf(reads.calls.openLane({ name: 'one', base: 'Site' }))).toBe('forbidden');
	expect(plain((await as(laptop).openLane({ name: 'his', base: 'Site' })).folder)).toBe('Site/Lanes/his ????');
});

test('the base doesn’t count a lane inside it as its own: two lanes side by side see only the base', async () => {
	await start();
	const [agent, made] = await claude(PROPOSES);
	const second = await joinAgent(world, made);
	const [one, two] = [await open(agent, 'one'), await open(second, 'two')];
	await agent.calls.laneTake(one.laneId, ['about.md']);
	await second.calls.laneTake(two.laneId, ['about.md', 'pages/home.md']);
	for (const d of [agent, second]) await d.engine.syncNow();
	await write(agent, { [`${one.folder}/about.md`]: 'About us\n', [`${one.folder}/new.md`]: 'new\n' });
	await write(second, { [`${two.folder}/pages/home.md`]: 'One\nTwo\nThree\nFour\n' });
	const inside = (lane: Lane) => lane.folder.replace('Site/', '');

	// Nothing of the other lane is in a lane, or can be taken into it.
	expect((await as(laptop).laneDiff(one.laneId)).files.map((f) => [f.path, f.change, f.state])).toEqual([['about.md', 'changed', 'ready'], ['new.md', 'new', 'ready']]);
	expect((await as(laptop).laneDiff(two.laneId)).files.map((f) => [f.path, f.state])).toEqual([['about.md', 'same'], ['pages/home.md', 'ready']]);
	expect(await codeOf(second.calls.laneTake(two.laneId, [`${inside(one)}/new.md`]))).toBe('not-found');
	expect(await codeOf(second.calls.openLane({ name: 'three', base: one.folder }))).toBe('bad-request');

	// Read only, its merge is its person's; one lane merged leaves the other as it is.
	expect(await agent.calls.laneMerge(one.laneId)).toMatchObject({ merged: [], refused: ['about.md', 'new.md'] });
	expect(await as(laptop).laneMerge(one.laneId, { seen: await seenBy(laptop, one.laneId) })).toMatchObject({ merged: ['about.md', 'new.md'], lane: { state: 'merged' } });
	expect(await visible(laptop)).toEqual(['Site/Lanes/two/about.md', 'Site/Lanes/two/pages/home.md', 'Site/about.md', 'Site/data.csv', 'Site/new.md', 'Site/pages/home.md'].map((p) => p.replace('Site/Lanes/two', two.folder)).sort());
	expect(await as(laptop).laneMerge(two.laneId, { seen: await seenBy(laptop, two.laneId) })).toMatchObject({ merged: ['pages/home.md'], lane: { state: 'merged' } });
	await laptop.engine.syncNow();
	expect([laptop.fs.text('Site/about.md'), laptop.fs.text('Site/pages/home.md')]).toEqual(['About us\n', 'One\nTwo\nThree\nFour\n']);
});

test('whoever sees the base learns nothing by a lane in it of what they can’t see: a person, another agent, someone invited later', async () => {
	await start({ 'Site/pay/salaries.md': 'salary words\n', 'Site/pay/table.csv': 'salary,table\n', 'Site/quiet/rule.md': 'ruled words\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle();
	// Basia sees the site less what a rule keeps from her; the other agent less a folder it wasn't given.
	await laptop.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Site/quiet")', who: [basia.info.personId], level: 'hidden' }]);
	await world.settle();
	const [agent] = await claude(EDITS);
	const [other] = await claude([{ path: 'Site', level: 'read' }, { path: 'Site/pay', level: 'hidden' }], 'Other');
	const lane = await open(agent, 'review');
	await agent.calls.laneTake(lane.laneId, ['about.md', 'pay/salaries.md', 'pay/table.csv', 'quiet/rule.md']);
	world.server.advance(FIRST_WAIT);
	await world.settle(4);
	const carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', 'c', 'Carl');
	await online(carl);
	await world.settle(4);

	const inLane = async (d: TestDevice) => (await visible(d)).filter((p) => p.startsWith(`${lane.folder}/`)).map((p) => p.slice(lane.folder.length + 1));
	// (Nor does the other agent get the copy kept from Basia: it's narrower than its place, though the original isn't.)
	expect(await inLane(other)).toEqual(['about.md']);
	expect(await inLane(basia)).toEqual(['about.md', 'pay/salaries.md', 'pay/table.csv']);
	expect((await as(other).laneDiff(lane.laneId)).files.map((f) => f.path)).toEqual(['about.md']);
	expect((await as(other).lanes())[0].files).toBe(1);
	const heard = (d: TestDevice) => new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(d.info.deviceId)));
	for (const words of ['salary words', 'salary,table', 'salaries.md', 'table.csv']) expect([words, heard(other).includes(words)]).toEqual([words, false]);
	expect(heard(basia)).not.toContain('Lanes/review/quiet');
	// What is kept from anyone is kept from whoever comes later too, though he may see the originals.
	expect(await inLane(carl)).toEqual(['about.md']);
});

test('a claim on the base keeps no lane in it from being worked in, only from being merged', async () => {
	await start();
	const [agent] = await claude(EDITS);
	const [other] = await claude(EDITS, 'Other');
	await other.calls.claim('Site');
	await hearsOf(agent, (claim) => claim.folder === 'Site');
	const lane = await open(agent, 'mine');
	expect((await agent.calls.folders()).claims).toMatchObject([{ folder: 'Site', mine: false, lanes: [lane.folder] }]);
	expect((await other.calls.folders()).claims[0].lanes).toBeUndefined();
	// Its machine knows the claim, and sends nothing of the lane until it hears that the claim doesn't hold there.
	await hearsOf(agent, (claim) => !!claim.lanes?.includes(lane.folder));
	await agent.calls.laneTake(lane.laneId, ['about.md']);
	await agent.engine.syncNow();
	await write(agent, { [`${lane.folder}/about.md`]: 'mine\n', [`${lane.folder}/extra.csv`]: 'x\n' });
	expect((await agent.calls.laneDiff(lane.laneId)).files.map((f) => f.path)).toEqual(['about.md', 'extra.csv']);
	expect(await agent.calls.laneMerge(lane.laneId)).toMatchObject({ merged: [], refused: ['about.md', 'extra.csv'] });
	await other.calls.releaseClaim('Site');
	// One on the lane itself holds, as on any folder.
	await other.calls.claim(lane.folder);
	expect(await codeOf(agent.calls.laneTake(lane.laneId, ['data.csv']))).toBe('claimed');
	await other.calls.releaseClaim(lane.folder);
	expect(await agent.calls.laneMerge(lane.laneId)).toMatchObject({ merged: ['about.md', 'extra.csv'], lane: { state: 'merged' } });
});

test('a lane in an exact folder takes its live notes and its files, and gives both back', async () => {
	await start({ 'Site/live.md': 'live from before\n' });
	await as(laptop).setExact('Site', true);
	const [agent] = await claude(EDITS);
	const lane = await open(agent, 'exact');
	await agent.calls.laneTake(lane.laneId, ['live.md', 'data.csv']);
	await agent.engine.syncNow();
	await write(agent, { [`${lane.folder}/live.md`]: 'live from the lane\n', [`${lane.folder}/data.csv`]: 'a,b,c\n', [`${lane.folder}/made.md`]: 'made whole\r\n' });
	expect((await agent.calls.laneDiff(lane.laneId)).files.map((f) => [f.path, f.change, f.state])).toEqual([['data.csv', 'changed', 'ready'], ['live.md', 'changed', 'ready'], ['made.md', 'new', 'ready']]);
	expect(await agent.calls.laneMerge(lane.laneId)).toMatchObject({ merged: ['data.csv', 'live.md', 'made.md'], lane: { state: 'merged' } });
	await laptop.engine.syncNow();
	expect(['live.md', 'data.csv', 'made.md'].map((p) => laptop.fs.text(`Site/${p}`))).toEqual(['live from the lane\n', 'a,b,c\n', 'made whole\r\n']);
	const kinds = Object.fromEntries((await laptop.engine.api.snapshot()).files.map((f) => [f.path, f.kind]));
	expect([kinds['Site/live.md'], kinds['Site/made.md']]).toEqual(['note', 'blob']);
	// Nobody else makes a live note there for that.
	expect(world.server.core(world.vault).commit({ vault: world.vault, person: laptop.info.personId, device: laptop.info.deviceId }, [{ op: 'note', path: 'Site/no.md', update: 'AAA=', mtime: 1 }])).toMatchObject([{ ok: false, code: 'bad-request' }]);
});

test('a lane says which chat opened it, to its person and its own workspace alone', async () => {
	await start();
	const [agent, made] = await claude(PROPOSES);
	const [other] = await claude([{ path: 'Site', level: 'read' }], 'Other');
	await says(agent, made, [{ id: 'chat-1', name: 'Rewrite the about page' }]);
	const lane = await open(agent, 'one');
	expect(lane.already).toBeUndefined();
	expect(lane.chats).toEqual([{ id: 'chat-1', kind: 'chat', name: 'Rewrite the about page', machine: 'cloud' }]);
	await agent.calls.laneTake(lane.laneId, ['about.md']);
	world.server.advance(FIRST_WAIT);
	await says(agent, made, [{ id: 'chat-1' }, { id: 'chat-2' }]);
	const second = await agent.calls.openLane({ name: 'two', base: 'Site' });
	expect(second.chats!.map((c) => c.id)).toEqual(['chat-1', 'chat-2']);
	// Another chat that goes on with a lane doesn't become its opener.
	await says(agent, made, [{ id: 'chat-2' }]);
	const same = await agent.calls.openLane({ name: 'One', base: 'Site' });
	expect([same.laneId, same.already, same.chats!.map((c) => c.id)]).toEqual([lane.laneId, true, ['chat-1']]);
	// Also when nobody said which chat it is: another machine is told that the lane was there, and whose.
	const quiet = await joinAgent(world, made);
	const theirs = await quiet.calls.openLane({ name: 'quiet', base: 'Site' });
	const third = await joinAgent(world, made);
	const found = await third.calls.openLane({ name: 'quiet', base: 'Site' });
	expect([found.laneId, found.already, found.chats]).toMatchObject([theirs.laneId, true, [{ id: quiet.info.deviceId, kind: 'unnamed' }]]);
	expect((await third.calls.lanes()).some((l) => l.already)).toBe(false);

	const his = await as(laptop).openLane({ name: 'his', base: 'Site' });
	const chatsOf = async (d: TestDevice) => Object.fromEntries((await as(d).lanes()).map((l) => [l.name, l.chats?.map((c) => c.id)]));
	expect(await chatsOf(laptop)).toEqual({ one: ['chat-1'], two: ['chat-1', 'chat-2'], quiet: [quiet.info.deviceId], his: undefined });
	expect(his.chats).toBeUndefined();
	expect(await chatsOf(other)).toEqual({ one: undefined });
	// Forgotten since: its id is still said.
	world.server.advance(91 * 86_400_000);
	expect((await as(laptop).lanes()).find((l) => l.name === 'one')!.chats).toEqual([{ id: 'chat-1' }]);
});

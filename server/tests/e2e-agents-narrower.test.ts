import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { contentHash } from '@oxidian/content';
import { LIMITS, type AgentFolder, type CommitOp, type RuleInput } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { VaultCore } from '../src/core/vault';
import type { Sql } from '../src/core/sql';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, rawAs, renameOp, sentTo, socketOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * A file kept from somebody who would see a new file beside it isn't given to an agent: a machine that takes it for a new
 * one would send it up open. A folder somebody can't see at all is given as it is. And whether that is all a workspace has
 * is said to its machines in one word (`oneAudience`).
 */
const EDIT = (...paths: string[]): AgentFolder[] => paths.map((path) => ({ path, level: 'edit' }));

let world: World;
let laptop: TestDevice;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
});
afterEach(() => world.stop());

const core = (): VaultCore => world.server.core(world.vault);
const sql = (): Sql => (core() as unknown as { sql: Sql }).sql;
const callAs = (d: TestDevice, method: string, ...args: unknown[]) => callCore(core(), method, [{ vault: world.vault, person: d.info.personId, device: d.info.deviceId }, ...args]);
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const quiet = () => world.server.advance(LIMITS.loosenQuietMs + 1000);
/** The word, which both answers must say alike. */
const word = async (d: TestDevice): Promise<boolean> => {
	const says = [(await d.engine.api.snapshot()).oneAudience, (await d.engine.api.changes(0)).oneAudience];
	expect(says[1]).toBe(says[0]);
	return says[0] === true;
};

async function write(files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
	await laptop.engine.syncNow();
	quiet();
}
async function person(name: string): Promise<TestDevice> {
	const d = await world.join(await laptop.engine.api.invite('person'), name, name.toLowerCase(), name);
	await online(d);
	return d;
}
/** Rules that hide what a filter matches: from everyone, or from these. */
const hide = (...rules: [filter: string, ...from: TestDevice[]][]) =>
	laptop.engine.api.setRules(rules.map(([filter, ...from], i): RuleInput => ({ id: `r${i}`, filter, who: from.length ? from.map((d) => d.info.personId) : 'everyone', level: 'hidden' })));
async function agentIn(folders: AgentFolder[], name = 'Claude', keep: string[] = []): Promise<[AgentDevice, MadeAgent]> {
	const made = await makeAgent(laptop, name, folders);
	return [await joinAgent(world, made, keep), made];
}
const newNote = (path: string, text: string): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 });
const newFile = async (path: string): Promise<CommitOp> => ({ op: 'put', path, base: null, hash: await contentHash([]), size: 0, mtime: 1, chunks: [] });

test('with a guest who has one folder, an agent works everywhere else as if they weren’t there', async () => {
	await write({ 'Shared/trip.md': 'trip\n', 'Work/plan.md': 'plan\n', 'Work/Deep/a.png': 'a', 'Work/secret.md': '---\nPrivate: true\n---\nmine\n' });
	const guest = await person('Guest');
	await hide(['!file.inFolder("Shared")', guest]);
	quiet();
	expect(await sees(guest)).toEqual(['Shared/trip.md']);

	const [agent, made] = await agentIn(EDIT('Work'), 'Claude', ['Work']);
	expect(await sees(agent)).toEqual(['Work/Deep/a.png', 'Work/plan.md']);
	expect(await word(agent)).toBe(true);
	await agent.engine.syncNow();
	expect(agent.fs.text('Work/plan.md')).toBe('plan\n');

	// What it writes there stays with it, and with nobody else but its person.
	agent.fs.put('Work/report.md', 'report\n');
	agent.fs.put('Work/plan.md', 'plan, done\n');
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle(3);
	expect([agent.fs.text('Work/report.md'), laptop.fs.text('Work/report.md'), laptop.fs.text('Work/plan.md')]).toEqual(['report\n', 'report\n', 'plan, done\n']);
	expect(await sees(guest)).toEqual(['Shared/trip.md']);
	expect((await new AgentApi(laptop.engine.api).changes(made.agent.agentId)).leftOut).toBeUndefined();

	// The folder the guest has is one audience by itself, and both together are two; without it, the whole vault is one.
	const [shared] = await agentIn(EDIT('Shared'), 'Shared');
	const [both] = await agentIn(EDIT('Shared', 'Work'), 'Both');
	const [rest] = await agentIn([...EDIT(''), { path: 'Shared', level: 'hidden' }], 'Rest');
	expect([await word(shared), await word(both), await word(rest)]).toEqual([true, false, true]);
	expect(await sees(both)).toEqual(['Shared/trip.md', 'Work/Deep/a.png', 'Work/plan.md', 'Work/report.md']);
	expect(await sees(rest)).toEqual(['Work/Deep/a.png', 'Work/plan.md', 'Work/report.md']);
});

test('a file kept from somebody in a folder they see stays out, and nothing tells an agent of it', async () => {
	const mine = '---\nPrivate: true\n---\nminewords\n';
	await write({ 'Site/open.md': 'open\n', 'Site/hushed.md': '#hush hushwords\n', 'Site/Pay/hushed.csv': 'paywords', 'Site/mine.md': mine, 'Own/mine.md': mine });
	const basia = await person('Basia');
	const carl = await person('Carl');
	// By its own word, and by its name: what a rule on names makes of the next file nobody can tell. That Carl doesn't see a
	// folder, or that she may only read it, says nothing of what she sees there.
	const rule = (id: string, filter: string, who: TestDevice, level: RuleInput['level'] = 'hidden'): RuleInput => ({ id, filter, who: [who.info.personId], level });
	const forHer = [rule('tag', 'file.hasTag("hush")', basia), rule('name', 'file.name == "hushed.csv"', basia), rule('read', 'file.inFolder("Site")', basia, 'read')];
	await laptop.engine.api.setRules([...forHer, rule('his', 'file.inFolder("Site/Pay")', carl)]);
	quiet();
	const [agent, made] = await agentIn(EDIT('Site'));
	expect(await sees(agent)).toEqual(['Site/open.md']);
	expect(await sees(laptop)).toHaveLength(5);

	// Over the tools and its own requests they aren't there: found by no search, and as anything that never was.
	const tool = async (name: string, args: object) => (await raw(world, `Bearer ${made.bearer}`, 'POST', `agent-tools/${name}`, args)).body;
	expect(JSON.stringify([await tool('list', { folder: 'Site', deep: true }), await tool('search', { query: 'words' })])).not.toMatch(/hush|pay|mine/i);
	const never = await tool('read', { path: 'Site/never.md' });
	for (const path of ['Site/hushed.md', 'Site/mine.md', 'Site/Pay/hushed.csv']) expect([path, JSON.stringify(await tool('read', { path })).replaceAll(path, '')]).toEqual([path, JSON.stringify(never).replaceAll('Site/never.md', '')]);
	const { fileId } = await fileAt(laptop, 'Site/hushed.md');
	for (const path of [`files/${fileId}`, `notes/${fileId}`]) {
		const [is, isnt] = [await rawAs(world, agent, 'GET', path), await rawAs(world, agent, 'GET', path.replace(fileId, 'AAAAAAAAAAAAAAAA'))];
		expect([path, is]).toEqual([path, isnt]);
	}
	const { laneId } = await agent.calls.openLane({ name: 'try', base: 'Site' });
	const lane = (path: string) => agent.calls.laneTake(laneId, [path]).then(() => 'taken', (e: { code: string }) => e.code);
	expect([await lane('hushed.md'), await lane('mine.md'), await lane('never.md')]).toEqual(['not-found', 'not-found', 'not-found']);

	// A name that is taken by one of them is free to it: both are there then, and its person sees whose is whose.
	expect(await commitAs(world, agent, newNote('Site/hushed.md', 'a new one\n'))).toMatchObject([{ ok: true }]);
	quiet();
	expect(await sees(agent)).toEqual(['Site/hushed.md', 'Site/open.md']);
	expect((await sees(laptop)).filter((p) => p.includes('hushed') && p.endsWith('.md'))).toEqual(['Site/hushed (Arthur).md', 'Site/hushed.md']);
	for (const words of ['hushwords', 'paywords', 'minewords', 'hushed.csv', 'mine.md']) expect([words, sentTo(world, agent).includes(words)]).toEqual([words, false]);
	expect(await word(agent)).toBe(false);

	// Its person hears that something stays out, when it's theirs to know.
	const { leftOut } = await new AgentApi(laptop.engine.api).changes(made.agent.agentId);
	expect(leftOut).toBe(true);
	const [, own] = await agentIn(EDIT('Own'), 'Own');
	expect((await new AgentApi(laptop.engine.api).changes(own.agent.agentId)).leftOut).toBeUndefined();
	const other = new AgentApi(basia.engine.api);
	const hers = await other.create({ name: 'Hers', folders: EDIT('Site') });
	expect((await other.changes(hers.agent.agentId)).leftOut).toBeUndefined();
});

test('a file that becomes Private or kept from somebody leaves the machine, also one that was away meanwhile', async () => {
	await write({ 'Site/open.md': 'open\n', 'Site/plan.md': 'plan\n', 'Site/pay.md': 'pay\n', 'Site/pic.png': 'a picture', 'Site/far.md': 'far\n' });
	const basia = await person('Basia');
	await hide(['file.hasTag("hush")', basia], ['file.inFolder("Elsewhere/Quiet")', basia]);
	quiet();
	const [agent] = await agentIn(EDIT('Site'), 'Claude', ['Site']);
	await agent.engine.syncNow();
	const local = () => [...agent.fs.files.keys()].filter((p) => p.startsWith('Site/')).sort();
	const ALL = ['Site/far.md', 'Site/open.md', 'Site/pay.md', 'Site/pic.png', 'Site/plan.md'];
	expect(local()).toEqual(ALL);

	// While it's connected.
	await write({ 'Site/pay.md': '#hush payday\n' });
	await agent.engine.syncNow();
	expect(local()).toEqual(ALL.filter((p) => p !== 'Site/pay.md'));

	// While it's away: moved out of its folders to where Basia sees nothing.
	const away = async (change: () => Promise<unknown>) => {
		await agent.engine.stop();
		await change();
		await agent.engine.start();
		await agent.engine.syncNow();
		await world.settle(2);
	};
	await away(async () => expect(await commitAs(world, laptop, await renameOp(laptop, 'Site/far.md', 'Elsewhere/Quiet/far.md'))).toMatchObject([{ ok: true }]));
	expect(local()).toEqual(['Site/open.md', 'Site/pic.png', 'Site/plan.md']);
	// Private, and a picture that only a Private note embeds.
	await away(() => write({ 'Site/plan.md': '---\nPrivate: true\n---\nplan for me alone ![[pic.png]]\n' }));
	expect(local()).toEqual(['Site/open.md']);
	expect((await sees(laptop)).filter((p) => p.startsWith('Site/'))).toEqual(['Site/open.md', 'Site/pay.md', 'Site/pic.png', 'Site/plan.md']);
	expect((await sees(basia)).filter((p) => p !== 'first.txt')).toEqual(['Site/open.md']);
	for (const words of ['payday', 'for me alone', 'Elsewhere']) expect([words, sentTo(world, agent).includes(words)]).toEqual([words, false]);

	// Open to all again, it comes back once people have it too.
	laptop.fs.put('Site/pay.md', 'pay\n');
	await laptop.engine.syncNow();
	quiet();
	core().tick();
	await agent.engine.syncNow();
	expect(local()).toEqual(['Site/open.md', 'Site/pay.md']);
});

test('a file made Private while a machine was away, which moved it meanwhile, doesn’t go up open', async () => {
	const words = 'a plan of some length, for all to read until its person thought better of it';
	await write({ 'Site/plan.md': `${words}\n`, 'Site/open.md': 'open\n' });
	const basia = await person('Basia');
	quiet();
	const [agent] = await agentIn(EDIT('Site'), 'Claude', ['Site']);
	await agent.engine.syncNow();
	await agent.engine.stop();
	await laptop.engine.api.setPathSetting('file', (await fileAt(laptop, 'Site/plan.md')).fileId, 'hidden');
	await agent.fs.rename('Site/plan.md', 'Site/moved.md');
	await agent.engine.start();
	await agent.engine.syncNow();
	await world.settle(3);
	expect(await sees(basia)).toEqual(['Site/open.md']);
	expect(await sees(laptop)).toEqual(['Site/open.md', 'Site/plan.md']);
});

test('that its person can’t see a file any more is told to an agent without saying which', async () => {
	await write({ 'Site/his.md': '#his\n', 'Site/open.md': 'open\n' });
	const [basia, carl] = [await person('Basia'), await person('Carl')];
	await hide(['file.hasTag("his")', carl]);
	quiet();
	const made = await makeAgent(basia, 'Hers', EDIT('Site'));
	const hers = await joinAgent(world, made);
	expect([await sees(basia), await sees(hers)]).toEqual([['Site/his.md', 'Site/open.md'], ['Site/open.md']]);
	const at = (await hers.engine.api.changes(0)).next;
	await hide(['file.hasTag("his")', carl, basia]);
	expect(await sees(basia)).toEqual(['Site/open.md']);
	expect(await hers.engine.api.changes(at)).toMatchObject({ entries: [], rescope: true });
});

test('who joins, who leaves and whose rules change decide on files nobody touched', async () => {
	await write({ 'Work/a.md': 'a\n', 'Work/hushed.md': '#hush b\n', 'Site/c.md': 'c\n' });
	await hide(['file.hasTag("hush")']);
	const [agent] = await agentIn(EDIT('Work', 'Site'));
	const ALL = ['Site/c.md', 'Work/a.md', 'Work/hushed.md'];
	let at = (await agent.engine.api.changes(0)).next;
	/** What the agent's machine is told since the last look: compare, or files by their paths. */
	const told = async () => {
		const page = await agent.engine.api.changes(at);
		at = page.next;
		return page.rescope ? 'compare' : page.entries.map((e) => (e.action === 'hidden' ? 'gone' : e.file.path));
	};
	// Alone in the vault, a rule keeps nothing from anybody.
	expect([await sees(agent), await word(agent)]).toEqual([ALL, true]);
	const basia = await person('Basia');
	expect([await told(), await sees(agent), await word(agent)]).toEqual(['compare', ALL.slice(0, 2), true]);

	// Her whole folder shut: what is in it is as open as the folder, the tagged one too.
	await hide(['file.hasTag("hush")', basia], ['file.inFolder("Work")', basia]);
	quiet();
	expect([await told(), await sees(agent), await word(agent)]).toEqual(['compare', ALL, false]);
	// Opened again: her wait goes on for half a minute, and what is only waiting doesn't come and go.
	await hide(['file.hasTag("hush")', basia]);
	expect(await sees(agent)).toEqual(ALL.slice(0, 2));
	quiet();
	core().tick();
	expect(await sees(agent)).toEqual(ALL.slice(0, 2));

	await told();
	await laptop.engine.api.removePerson(basia.info.personId);
	expect([await told(), await sees(agent), await word(agent)]).toEqual(['compare', ALL, true]);
});

test('an agent keeps its own unfinished work, and not what its person closed or wrote in', async () => {
	await write({ 'Site/open.md': 'open\n', 'Site/hidden.md': '---\nPrivate: true\n---\n![[drawn.png]]\n' });
	const basia = await person('Basia');
	await hide(['file.hasTag("hush")', basia]);
	const [agent] = await agentIn(EDIT('Site'));
	const mine = async () => (await sees(agent)).filter((p) => p !== 'Site/open.md');
	// A picture waiting for the note it is in, one embedded twice at once, and a note that can't be read until it's done.
	await commitAs(world, agent, await newFile('Site/chart.png'), await newFile('Site/late.png'), await newFile('Site/twice.png'));
	await commitAs(world, agent, newNote('Site/report.md', '![[chart.png]] ![[twice.png]]\n'), newNote('Site/broken.md', '---\ntitle: [half\n---\n![[late.png]]\n'));
	const edit = (path: string, find: string, replace: string) => expect(callAs(agent, 'agentTool', 'edit', { path, find, replace, all: false })).toMatchObject({ ok: true, value: { done: { replaced: 1 } } });
	const MADE = ['Site/broken.md', 'Site/chart.png', 'Site/late.png', 'Site/report.md', 'Site/twice.png'];
	expect(await mine()).toEqual(MADE);
	edit('Site/open.md', 'open', 'open ![[twice.png]]');
	edit('Site/broken.md', '[half', 'whole');
	expect(await mine()).toEqual(MADE);
	quiet();
	core().tick();
	quiet();
	core().tick();
	expect(await mine()).toEqual(MADE);
	expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toEqual(['Site/broken.md', 'Site/twice.png']);
	expect(sql().all("SELECT 1 FROM access a JOIN files f ON f.file_id = a.file_id WHERE f.path = 'Site/late.png' AND a.level = 'hidden'")).toHaveLength(1);

	// Its person writes in those that wait to be shared: not its own any more. Shared, they're everybody's.
	const twice = await fileAt(laptop, 'Site/twice.png');
	const [hash, bytes] = [await contentHash([]), { size: 0, mtime: 2, chunks: [] }];
	expect(await commitAs(world, laptop, { op: 'put', path: twice.path, fileId: twice.fileId, base: twice.version, hash, ...bytes })).toMatchObject([{ ok: true }]);
	expect(await mine()).not.toContain('Site/twice.png');
	await laptop.engine.api.release(twice.fileId);
	quiet();
	core().tick();
	let at = (await agent.engine.api.changes(0)).next;
	await laptop.engine.syncNow();
	laptop.fs.put('Site/broken.md', `${laptop.fs.text('Site/broken.md')}and mine\n`);
	await laptop.engine.syncNow();
	expect(await mine()).not.toContain('Site/broken.md');
	expect((await agent.engine.api.changes(at)).rescope).toBe(true);
	await laptop.engine.api.release((await fileAt(laptop, 'Site/broken.md')).fileId);
	quiet();
	core().tick();
	expect(await mine()).toEqual(MADE);

	// Closed by its person: by a rule, and by the Private note a picture of the agent's is put in.
	at = (await agent.engine.api.changes(0)).next;
	laptop.fs.put('Site/report.md', `#hush ${laptop.fs.text('Site/report.md')}`);
	await laptop.engine.syncNow();
	const LEFT = ['Site/broken.md', 'Site/late.png', 'Site/twice.png'];
	expect(await mine()).toEqual(LEFT);
	expect((await agent.engine.api.changes(at)).rescope).toBe(true);
	await commitAs(world, agent, await newFile('Site/drawn.png'));
	quiet();
	expect(await mine()).toEqual(LEFT);
});

test('a file moved by an agent to where more people see stays closed, and leaves it too', async () => {
	await write({ 'Work/plan.md': 'planwords of his\n', 'Shared/trip.md': 'trip\n' });
	const guest = await person('Guest');
	await hide(['!file.inFolder("Shared")', guest]);
	quiet();
	const [agent] = await agentIn(EDIT('Work', 'Shared'));
	// It wrote in it last, but it isn't its own.
	expect(callAs(agent, 'agentTool', 'edit', { path: 'Work/plan.md', find: 'planwords', replace: 'words', all: false })).toMatchObject({ ok: true });
	expect(await commitAs(world, agent, await renameOp(laptop, 'Work/plan.md', 'Shared/plan.md'), newNote('Work/own.md', 'own\n'))).toMatchObject([{ ok: true }, { ok: true }]);
	expect(await sees(agent)).toEqual(['Shared/trip.md', 'Work/own.md']);
	quiet();
	core().tick();
	expect(await sees(guest)).toEqual(['Shared/trip.md']);
	expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toEqual(['Shared/plan.md']);
	await laptop.engine.api.release((await fileAt(laptop, 'Shared/plan.md')).fileId);
	quiet();
	core().tick();
	expect([await sees(agent), await sees(guest)]).toEqual([['Shared/plan.md', 'Shared/trip.md', 'Work/own.md'], ['Shared/plan.md', 'Shared/trip.md']]);
});

test('files somebody left behind keep what they chose, which says nothing of new ones', async () => {
	const basia = await person('Basia');
	const carl = await person('Carl');
	await commitAs(world, basia, newNote('Site/hers.md', 'hers\n'));
	await basia.engine.api.setRules([{ id: 'hers', filter: 'file.inFolder("Site")', who: [carl.info.personId], level: 'hidden' }]);
	quiet();
	await laptop.engine.api.removePerson(basia.info.personId);
	const [agent] = await agentIn(EDIT('Site'));
	expect([await sees(laptop), await sees(carl), await sees(agent), await word(agent)]).toEqual([['Site/hers.md'], [], [], true]);
});

test('an agent hears of a file once: when people may have it too', async () => {
	await write({ 'Site/a.md': 'a\n', 'Site/one.md': '#hush\n' });
	const basia = await person('Basia');
	const carl = await person('Carl');
	await hide(['file.hasTag("hush")', basia]);
	// Hers, which she keeps from Carl alone.
	expect(await commitAs(world, basia, newNote('Site/single.md', '#single\n'), ...Array.from({ length: 25 }, (_, i) => newNote(`Site/Many/${i}.md`, '#ours\n')))).toHaveLength(26);
	const hers = (...tags: string[]) => basia.engine.api.setRules(tags.map((tag) => ({ id: tag, filter: `file.hasTag("${tag}")`, who: [carl.info.personId], level: 'hidden' })));
	await hers('ours', 'single');
	quiet();
	expect(await sees(laptop)).toHaveLength(28);
	const [agent] = await agentIn(EDIT('Site'));
	expect(await sees(agent)).toEqual(['Site/a.md']);
	const by = `agent:${agent.session.agent.agentId}`;
	const start = sql().all<{ n: number }>('SELECT MAX(seq) AS n FROM log')[0].n;
	/** What the log says to this agent alone since the start. */
	const told = () => sql().all<{ action: string; path: string }>('SELECT action, path FROM log WHERE seq > ? AND person = ?', start, by).map((r) => `${r.action} ${r.path}`);

	await commitAs(world, laptop, newNote('Site/new.md', 'new\n'), await newFile('Site/new.png'));
	core().tick();
	expect([await sees(agent), told()]).toEqual([['Site/a.md'], []]);
	quiet();
	core().tick();
	expect([await sees(agent), told().sort()]).toEqual([['Site/a.md', 'Site/new.md', 'Site/new.png'], ['note Site/new.md', 'put Site/new.png']]);

	await write({ 'Site/one.md': 'one\n' });
	core().tick();
	expect(told()).toHaveLength(3);
	expect(told()[2]).toBe('note Site/one.md');
	// Its machine hears that there is something, up to the last entry. Many at once are one entry, to compare.
	const socket = await socketOf(agent);
	await hers('ours');
	expect(told().slice(3)).toEqual(['note Site/single.md']);
	const last = sql().all<{ n: number }>('SELECT MAX(seq) AS n FROM log')[0].n;
	await until(() => socket.got.some((m) => m.t === 'head' && m.head === last));
	socket.close();
	await hers();
	expect([(await sees(agent)).length, told().slice(4)]).toEqual([30, ['scope ']]);
});

test('one person’s vault keeps nothing narrower, only what is Private', async () => {
	await write({ 'Site/a.md': 'a\n', 'Site/hushed.md': '#hush\n', 'Site/mine.md': '---\nPrivate: true\n---\nmine\n' });
	await hide(['file.hasTag("hush")']);
	const [agent, made] = await agentIn(EDIT(''));
	expect((await sees(agent)).filter((p) => p.startsWith('Site/'))).toEqual(['Site/a.md', 'Site/hushed.md']);
	expect(await word(agent)).toBe(true);
	expect((await new AgentApi(laptop.engine.api).changes(made.agent.agentId)).leftOut).toBeUndefined();
	expect((await laptop.engine.api.snapshot()).oneAudience).toBeUndefined();
});

test('Private notes can’t be given to an agent, and one that has them on goes without', async () => {
	await write({ 'Site/a.md': 'a\n', 'Site/mine.md': '---\nPrivate: true\n---\nmine\n' });
	const calls = new AgentApi(laptop.engine.api);
	const refused = { code: 'no-private', message: "Agents can't be given Private notes in this version of Oxidian." };
	expect(await calls.create({ name: 'A', folders: EDIT('Site'), includePrivate: true }).catch((e) => ({ code: e.code, message: e.message }))).toEqual(refused);
	const [agent, made] = await agentIn(EDIT('Site'));
	expect(await calls.edit(made.agent.agentId, { includePrivate: true }).catch((e) => ({ code: e.code, message: e.message }))).toEqual(refused);
	expect((await calls.edit(made.agent.agentId, { includePrivate: false, name: 'B' })).name).toBe('B');
	sql().run('UPDATE agents SET include_private = 1');
	expect(await sees(agent)).toEqual(['Site/a.md']);
	expect([(await calls.list())[0].includePrivate, (await agent.calls.me()).includePrivate]).toEqual([false, false]);
});

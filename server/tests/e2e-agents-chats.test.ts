import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { AgentApi, joinWorkspace } from '@oxidian/sync-client';
import { LIMITS, type AgentChatSaid, type AgentFolder, type Principal } from '@oxidian/protocol';
import { putDown } from '../src/core/agent-chats';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, rawAs, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * Which chat changed what: as far as it is known, never guessed, and never anything but a label. (Chats of MCP clients are in
 * e2e-mcp.test.ts, those of lanes in e2e-lanes-beside.test.ts.)
 */
const DAY = 86_400_000;
const FOLDERS: AgentFolder[] = [{ path: 'Site', level: 'edit' }];

let world: World;
let laptop: TestDevice;
let calls: AgentApi;
let made: MadeAgent;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Site/readme.md', 'r\n');
	await laptop.engine.syncNow();
	world.server.advance(LIMITS.holdMs + 1000);
	calls = new AgentApi(laptop.engine.api);
	made = await makeAgent(laptop, 'Whole vault', FOLDERS);
});
afterEach(() => world.stop());

const core = () => world.server.core(world.vault);
const sql = () => (core() as unknown as { sql: Sql }).sql;
const asCaller = (d: TestDevice): Principal => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
/** What a machine's program says of its chats as it signs in: the same machine, another sign-in. */
const says = (d: AgentDevice, chats?: AgentChatSaid[], unnamed?: boolean) =>
	joinWorkspace(fetch, { server: world.server.url, vault: world.vault, key: made.key }, { name: 'cloud', machine: d.info.deviceId, ...(chats ? { chats } : {}), ...(unnamed ? { unnamed } : {}) });
const note = (path: string, text = 'text\n') => ({ op: 'note' as const, path, update: noteOf(text), mtime: 1 });
const typed = async (d: TestDevice, path: string, text: string) => rawAs(world, d, 'POST', `notes/${(await fileAt(laptop, path)).fileId}`, { update: noteOf(text) });
/** Who changed each file, by its name. */
const by = async (chat?: string) => {
	const { changes } = await calls.changes(made.agent.agentId, undefined, chat);
	return Object.fromEntries(changes.map((c) => [c.path.replace('Site/', ''), c.by?.map((b) => `${b.chats.join('|')} ${b.action}`)]));
};
const chatsNow = async () => (await calls.use(made.agent.agentId)).chats;
const LATER = LIMITS.agentChangeEveryMs + 1000;

test('what a machine writes is put down to the chat it named, over every way in; to one of several when they share its folder', async () => {
	const agent = await joinAgent(world, made);
	await says(agent, [{ id: 'one', name: 'Tidy the notes' }]);
	expect((await commitAs(world, agent, note('Site/a.md'), note('Site/b.md')))[0].ok).toBe(true);
	world.server.advance(LATER);
	await says(agent, [{ id: 'two' }]);
	// A live edit, and a move.
	expect((await typed(agent, 'Site/a.md', 'more ')).status).toBe(200);
	const b = await fileAt(laptop, 'Site/b.md');
	await commitAs(world, agent, { op: 'rename', fileId: b.fileId, to: 'Site/c.md', base: b.version });
	world.server.advance(LATER);
	await says(agent, [{ id: 'one' }, { id: 'two' }]);
	await commitAs(world, agent, note('Site/shared.md'));
	await says(agent, [{ id: 'one' }], true);
	await commitAs(world, agent, note('Site/perhaps.md'));
	await says(agent);
	await commitAs(world, agent, note('Site/nobody.md'));

	const self = agent.info.deviceId;
	const either = ['one', self].sort().join('|');
	expect(await by()).toEqual({
		'a.md': ['two changed', 'one new'],
		'c.md': ['two moved', 'one new'],
		'shared.md': ['one|two new'],
		'perhaps.md': [`${either} new`],
		'nobody.md': [`${self} new`]
	});
	// A file two chats changed is found under both, and so is one that was one of the two.
	expect(Object.keys(await by('one')).sort()).toEqual(['a.md', 'c.md', 'perhaps.md', 'shared.md']);
	expect(Object.keys(await by('two')).sort()).toEqual(['a.md', 'c.md', 'shared.md']);
	expect(Object.keys(await by(self)).sort()).toEqual(['nobody.md', 'perhaps.md']);
	expect([await by('three'), await by('')]).toEqual([{}, {}]);

	const { chats, machines } = await calls.use(made.agent.agentId);
	expect(chats.map((c) => [c.id, c.kind, c.name, c.machine, c.files]).sort()).toEqual([['one', 'chat', 'Tidy the notes', 'cloud', 4], ['two', 'chat', undefined, 'cloud', 3], [self, 'unnamed', undefined, 'cloud', 2]].sort());
	expect(machines.map((m) => m.chats)).toEqual([[self]]);
	// Only what its person hasn't looked at yet is new to them.
	await calls.seen(made.agent.agentId, core()['now']());
	expect((await chatsNow()).map((c) => c.unseen)).toEqual([0, 0, 0]);
});

test('a program from before this, and files changed before the server kept it, say what is known: a machine, and nothing', async () => {
	const agent = await joinAgent(world, made);
	await commitAs(world, agent, note('Site/old.md'));
	// As a server 0.4 left both rows.
	sql().run('UPDATE agent_files SET by_chats = NULL');
	sql().run('UPDATE agent_machines SET chats = NULL');
	sql().run('DELETE FROM agent_chats');
	expect([await by(), await by(''), (await calls.use(made.agent.agentId)).unknown]).toEqual([{ 'old.md': undefined }, { 'old.md': undefined }, 1]);
	// It goes on with the session it has, which says nothing of chats.
	world.server.advance(LATER);
	await commitAs(world, agent, note('Site/new.md'));
	await typed(agent, 'Site/old.md', 'more ');
	const self = agent.info.deviceId;
	expect(await by()).toEqual({ 'new.md': [`${self} new`], 'old.md': [`${self} changed`] });
	expect((await chatsNow()).map((c) => [c.id, c.kind, c.files])).toEqual([[self, 'unnamed', 2]]);
});

test('telling chats apart writes no row more with a change, and one for a chat every ten minutes at most', async () => {
	const agent = await joinAgent(world, made);
	await says(agent, [{ id: 'one' }]);
	/** The agents' tables that were written to, one for each statement. */
	const written = (n: () => void) => {
		const run = spyOn((core().people.agents as unknown as { sql: Sql }).sql, 'run');
		n();
		const tables = run.mock.calls.flatMap(([query]) => /\bagent_\w+/.exec(query)?.[0] ?? []);
		run.mockRestore();
		return tables;
	};
	const call = (method: string, ...args: unknown[]) => expect(callCore(core(), method, [asCaller(agent), ...args]).ok).toBe(true);
	call('commit', [note('Site/a.md')]);
	const { fileId } = await fileAt(laptop, 'Site/a.md');
	// Asking for something writes nothing, whichever chat asks.
	expect(written(() => call('noteHeads', []))).toEqual([]);

	const text = (n: number) => call('noteUpdate', fileId, noteOf(`${n} `));
	const changedBy = () => sql().all<{ by_chats: string }>('SELECT by_chats FROM agent_files WHERE file_id = ?', fileId)[0].by_chats;
	world.server.advance(LATER);
	expect(written(() => text(1))).toEqual(['agent_files']);
	const was = changedBy();
	// Within half a minute the same chat's next edit is in the row already.
	expect(written(() => text(2))).toEqual([]);
	expect(changedBy()).toBe(was);
	await says(agent, [{ id: 'two' }]);
	expect(written(() => text(3))).toEqual(['agent_files']);
	expect(changedBy()).not.toBe(was);

	const heard = () => sql().all<{ last_at: number }>("SELECT last_at FROM agent_chats WHERE chat_id = 'one'")[0].last_at;
	const at = heard();
	await says(agent, [{ id: 'one' }]);
	expect(heard()).toBe(at);
	world.server.advance(11 * 60_000);
	await says(agent, [{ id: 'one' }]);
	expect(heard()).toBeGreaterThan(at);
	// Two chats, and the machine itself, which said nothing of them when it joined.
	expect(sql().all('SELECT * FROM agent_chats')).toHaveLength(3);
});

test('a file many chats changed keeps the latest twenty of them', () => {
	let list: ReturnType<typeof putDown> = [];
	for (let i = 0; i < 30; i++) list = putDown(list!, [`c${i}`], i ? 'changed' : 'new', i * LATER);
	expect(list!.map((b) => b.chats[0])).toEqual(Array.from({ length: 20 }, (_, i) => `c${29 - i}`));
	// Who made it still did, whatever they changed after; deleting it is said.
	const mine = putDown([{ chats: ['a'], action: 'new', last: 0 }, { chats: ['b'], action: 'changed', last: 0 }], ['a'], 'changed', LATER)!;
	expect(mine).toEqual([{ chats: ['a'], action: 'new', last: LATER }, { chats: ['b'], action: 'changed', last: 0 }]);
	expect(putDown(mine, ['a'], 'changed', LATER + 10)).toBeNull();
	expect(putDown(mine, ['a'], 'deleted', LATER + 10)![0].action).toBe('deleted');
	expect(putDown(mine, ['a', 'b'], 'changed', LATER + 10)).toHaveLength(3);
});

test('who uses a workspace is its person’s alone to know: not an admin’s, and not an agent’s', async () => {
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	const hers = await makeAgent(basia, 'Hers', FOLDERS);
	const machine = await joinAgent(world, hers);
	// (By its own name: it may sign in again by itself at any time.)
	const { machine: name } = machine;
	await joinWorkspace(fetch, { server: world.server.url, vault: world.vault, key: hers.key }, { name, machine: machine.info.deviceId, chats: [{ id: 'private-chat', name: 'About Arthur' }] });
	await commitAs(world, machine, note('Site/hers.md'));

	const [seen] = (await calls.list()).filter((a) => a.agentId === hers.agent.agentId);
	expect(seen).toMatchObject({ name: 'Hers', folders: [], working: [], unseen: 0, machines: [{ name }] });
	expect(JSON.stringify(seen)).not.toMatch(/private-chat|About Arthur|requestsToday|chats/);
	const mine = (await new AgentApi(basia.engine.api).list())[0];
	expect(mine.machines[0].chats).toEqual(['private-chat']);
	expect(mine.requestsToday).toBeGreaterThan(0);
	for (const [d, code] of [[laptop, 'not-found'], [machine, 'forbidden']] as const) {
		expect(callCore(core(), 'agentUse', [asCaller(d), hers.agent.agentId])).toEqual({ ok: false, code });
		expect(callCore(core(), 'agentChanges', [asCaller(d), hers.agent.agentId, undefined, false, 'private-chat'])).toEqual({ ok: false, code });
	}
	expect((await rawAs(world, laptop, 'GET', `agents/${made.agent.agentId}/changes?chat=a%20b`)).status).toBe(400);
});

test('naming a chat gives and takes nothing: another’s name, a broken one, or one of a machine’s own', async () => {
	const agent = await joinAgent(world, made);
	const other = await makeAgent(laptop, 'Other', [{ path: 'Site', level: 'read' }]);
	const reads = await joinAgent(world, other);
	await says(agent, [{ id: 'known' }]);
	// The other workspace says the same chat, and the other machine's id as one: it may still only read, and is its own.
	const login = { server: world.server.url, vault: world.vault, key: other.key };
	await joinWorkspace(fetch, login, { name: 'x', machine: reads.info.deviceId, chats: [{ id: 'known' }, { id: agent.info.deviceId }] });
	expect(await commitAs(world, reads, note('Site/no.md'))).toMatchObject([{ ok: false }]);
	expect((await chatsNow()).map((c) => c.id)).toEqual(['known']);
	expect((await calls.use(other.agent.agentId)).chats.map((c) => c.files)).toEqual([0, 0]);

	const raw = await fetch(`${world.server.url}/api/vaults/${world.vault}/agents/session`, {
		method: 'POST',
		body: JSON.stringify({ agentId: made.key.agentId, secret: made.key.secret, name: 'cloud', chats: [{ id: 'a\n[error] b', name: '<b>\u202ehi\n\n' }, 7, { id: made.bearer, name: made.bearer }, { id: {} }], unnamed: true })
	});
	expect(raw.status).toBe(200);
	const kept = (await chatsNow()).find((c) => c.id.startsWith('a-'))!;
	expect([kept.id, kept.name]).toEqual(['a--error--b', '<b> hi']);
	expect(JSON.stringify(sql().all('SELECT * FROM agent_chats'))).not.toContain(made.key.secret);
});

test('a chat nobody heard of for ninety days is forgotten; what it changed is still found by its id', async () => {
	const agent = await joinAgent(world, made);
	await says(agent, [{ id: 'long-ago' }]);
	await commitAs(world, agent, note('Site/a.md'));
	world.server.advance(LIMITS.agentForgetMs + 2 * DAY);
	expect(await calls.use(made.agent.agentId)).toEqual({ chats: [], machines: [], unknown: 0 });
	expect(await by('long-ago')).toEqual({ 'a.md': ['long-ago new'] });
});

test('of a client that is a new chat with each call the latest are kept, not all', async () => {
	const agent = await joinAgent(world, made);
	await says(agent, [{ id: 'mine' }]);
	const add = (n: number) => sql().run("INSERT INTO agent_chats (agent_id, chat_id, kind, name, device_id, machine, first_at, last_at) VALUES (?, ?, 'connection', NULL, 'x', '', 1, ?)", made.agent.agentId, `c${n}`, core()['now']() + n);
	sql().tx(() => {
		for (let n = 1; n <= 2500; n++) add(n);
	});
	const { chats } = await calls.use(made.agent.agentId);
	expect([chats.length, chats[0].id]).toEqual([LIMITS.agentPage, 'c2500']);
	world.server.advance(25 * 3_600_000);
	expect(sql().all('SELECT COUNT(*) AS n, MIN(last_at) = (SELECT last_at FROM agent_chats WHERE chat_id = ?) AS latest FROM agent_chats', 'c501')).toEqual([{ n: 2000, latest: 1 }]);
});

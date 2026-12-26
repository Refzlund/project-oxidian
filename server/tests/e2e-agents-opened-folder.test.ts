import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { LIMITS, type AgentFolder, type CommitOp } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import { migrate } from '../src/core/schema';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, renameOp, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, until, World, type TestDevice } from './harness';

/**
 * A folder that is closed as a whole, in which an access with its person's Private files made some of its own, and that its person opens:
 * those wait for them like all it makes, when it was given anything that stays closed. Else they open with the folder.
 */
const LONG = 60_000;
const EDIT = (...paths: string[]): AgentFolder[] => paths.map((path) => ({ path, level: 'edit' }));
const SUMS = 'zebra sums: twelve for the roof, nine for the gate, and the rest in May\n';

let world: World;
let laptop: TestDevice;
let guest: TestDevice;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Ada');
	await online(laptop);
	guest = await world.join(await laptop.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	for (const folder of ['Team', 'Else']) await mark(folder, 'hidden');
	await write(laptop, { 'Open/trip.md': 'trip\n', 'Team/plan.md': 'the plan\n', 'Team/Sub/list.csv': 'a,1\n', 'Else/notes.md': 'zebra notes\n' });
});
afterEach(() => world.stop());

const sql = (): Sql => (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
const quiet = () => world.server.advance(LIMITS.loosenQuietMs + 1000);
const mark = (folder: string, level: 'hidden' | null) => laptop.engine.api.setPathSetting('folder', folder, level);
const markFile = async (path: string, level: 'hidden' | null = 'hidden') => laptop.engine.api.setPathSetting('file', (await fileAt(laptop, path)).fileId, level);
const sees = async (d: TestDevice, folder = 'Team') => (await d.engine.api.snapshot()).files.map((f) => f.path).filter((path) => path.startsWith(`${folder}/`)).sort();
const held = async () => (await laptop.engine.api.heldFiles()).map(({ path, reason }) => `${path} ${reason}`).sort();
const waits = (...paths: string[]) => paths.map((path) => `${path} agent-made`).sort();
const share = async (path: string) => laptop.engine.api.release((await fileAt(laptop, path)).fileId);

async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await d.engine.syncNow();
	quiet();
}
async function claude(folders = EDIT('Team')): Promise<[AgentDevice, MadeAgent]> {
	const made = await makeAgent(laptop, 'Claude', folders, { includePrivate: true });
	const agent = await joinAgent(world, made, folders.map(({ path }) => path));
	await agent.engine.syncNow();
	return [agent, made];
}
/** Its person takes the mark off, and everybody's waits are over. */
async function open(folder = 'Team'): Promise<void> {
	await mark(folder, null);
	quiet();
	await world.settle(3);
}
const MADE = { 'Team/copy.txt': SUMS, 'Team/most.txt': `${SUMS}and one more\n`, 'Team/Sub/as a note.md': SUMS, 'Team/anew.md': 'written anew\n', 'Team/shot.png': '\u0000PNG' };

for (const [what, close] of Object.entries<() => Promise<unknown>>({
	'a mark of its own': () => markFile('Team/sums.txt'),
	'its own words': () => write(laptop, { 'Team/said.md': `---\nPrivate: true\n---\n${SUMS}` }),
	'a mark on a folder in it': () => mark('Team/Sub', 'hidden'),
	'a rule': () => laptop.engine.api.setRules([{ id: 'r', filter: 'file.name == "sums.txt"', who: [guest.info.personId], level: 'hidden' }])
}))
	test(`with a file in the folder that ${what} closes, whatever the access made there waits when the folder opens, until it’s shared`, async () => {
		await write(laptop, { 'Team/sums.txt': SUMS });
		const [agent] = await claude();
		// (Closed only once it had the file, and in time all the same.)
		await close();
		await write(agent, MADE);
		expect([await held(), await sees(guest)]).toEqual([[], []]);
		await open();
		const made = Object.keys(MADE).filter((path) => !what.includes('folder') || !path.includes('Sub'));
		expect(await held()).toEqual(waits(...made));
		expect((await sees(guest)).filter((path) => path in MADE)).toEqual([]);
		expect(await sees(guest)).toContain('Team/plan.md');
		// Nor does whoever is invited now get them, or its person's access without Private files.
		const later = await world.join(await laptop.engine.api.invite('person'), 'Later', 'later', 'Later');
		await online(later);
		const plain = await joinAgent(world, await makeAgent(laptop, 'Plain', EDIT('Team')), ['Team']);
		for (const d of [later, plain]) expect([d.name, (await sees(d)).filter((path) => path in MADE)]).toEqual([d.name, []]);

		await share('Team/anew.md');
		await world.settle(2);
		for (const d of [guest, later, plain]) expect([d.name, (await sees(d)).filter((path) => path in MADE)]).toEqual([d.name, ['Team/anew.md']]);
		// Closed and opened once more, the others wait as before, and the shared one doesn't.
		await mark('Team', 'hidden');
		expect(await held()).toEqual([]);
		await open();
		expect(await held()).toEqual(waits(...made.filter((path) => path !== 'Team/anew.md')));
		expect(await sees(guest)).toContain('Team/anew.md');
	}, LONG);

test('with nothing in the folder that stays closed, what the access made there opens with it, whichever way it got there', async () => {
	const [agent] = await claude();
	await write(agent, { ...MADE, 'Team/quiet.md': '---\nPrivate: true\n---\nits own words\n' });
	await write(agent, { 'Team/plan.md': 'the plan\nand a line of the access\n', 'Team/anew.md': 'written anew\nand more\n' });
	const { laneId, folder } = await agent.calls.openLane({ name: 'try', base: 'Team' });
	await agent.calls.laneTake(laneId, ['plan.md']);
	expect(await commitAs(world, agent, { op: 'note', path: `${folder}/laned.md`, update: noteOf('made in a lane\n'), mtime: 1 })).toMatchObject([{ ok: true }]);
	expect((await agent.calls.laneMerge(laneId)).merged).toContain('laned.md');
	await world.settle(1);
	await open();
	expect(await held()).toEqual([]);
	expect((await sees(guest)).filter((path) => !path.startsWith(folder))).toEqual([...Object.keys(MADE), 'Team/Sub/list.csv', 'Team/laned.md', 'Team/plan.md'].sort());
}, LONG);

test('so do pictures with the notes that show them, whoever’s they are; a file that no note shows stays closed there, and then the rest waits', async () => {
	for (const folder of ['One', 'Two']) await mark(folder, 'hidden');
	await write(laptop, { 'One/shows.md': '![[One/chart.png]]\n', 'One/chart.png': 'chart', 'Two/plan.md': 'the plan\n', 'Two/rows.csv': 'zebra,1\n' });
	const [one] = await claude(EDIT('One'));
	const [two] = await claude(EDIT('Two'));
	await write(one, { 'One/shot.png': 'shot', 'One/mine.md': '![[One/shot.png]] ![[One/chart.png]]\n' });
	await write(two, { 'Two/copy.md': 'zebra,1\n' });
	await open('One');
	await open('Two');
	expect([await sees(guest, 'One'), await sees(guest, 'Two')]).toEqual([['One/chart.png', 'One/mine.md', 'One/shot.png', 'One/shows.md'], ['Two/plan.md']]);
	expect(await held()).toEqual(waits('Two/copy.md'));
}, LONG);

/** One that waits lies in a folder that is closed as a whole by then. */
const PUT_AWAY: Record<string, (agent: AgentDevice) => Promise<unknown>> = {
	'moved there by the access': async (agent) => commitAs(world, agent, await renameOp(agent, 'Open/copy.md', 'Team/copy.md')),
	'moved there by its person': async () => commitAs(world, laptop, await renameOp(laptop, 'Open/copy.md', 'Team/copy.md')),
	'its own folder is closed, and it’s renamed in it': async (agent) => {
		await mark('Open', 'hidden');
		await commitAs(world, agent, await renameOp(agent, 'Open/copy.md', 'Open/Sub/again.md'));
	},
	'its own folder is closed, and its person writes in it': async () => {
		await mark('Open', 'hidden');
		await laptop.engine.syncNow();
		laptop.fs.put('Open/copy.md', `${SUMS}and a line of theirs\n`);
		await laptop.engine.syncNow();
	}
};
for (const [how, act] of Object.entries(PUT_AWAY))
	test(`a file that waits goes on waiting once the folder it lies in opens: ${how}`, async () => {
		await write(laptop, { 'Team/sums.txt': SUMS });
		await markFile('Team/sums.txt');
		const [agent] = await claude(EDIT('Team', 'Open'));
		await write(agent, { 'Open/copy.md': SUMS });
		expect(await held()).toEqual(waits('Open/copy.md'));
		await act(agent);
		quiet();
		await world.settle(1);
		// There is nothing to share of it, as long as the folder is closed.
		expect(await held()).toEqual([]);
		const { path } = (await laptop.engine.api.snapshot()).files.find((f) => /copy|again/.test(f.path))!;
		await open(path.split('/')[0]);
		expect(await held()).toEqual(waits(path));
		expect(sentTo(world, guest)).not.toContain('zebra');

		await share(path);
		await world.settle(2);
		expect(await sees(guest, path.split('/')[0])).toContain(path);
	}, LONG);

test('one that its person shared, and that is put into a closed folder after that, opens with it', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	await markFile('Team/sums.txt');
	const [agent] = await claude(EDIT('Team', 'Open'));
	await write(agent, { 'Open/new.md': 'new\n' });
	await share('Open/new.md');
	quiet();
	await commitAs(world, agent, await renameOp(agent, 'Open/new.md', 'Team/new.md'));
	await open();
	expect([await held(), (await sees(guest)).includes('Team/new.md')]).toEqual([[], true]);
}, LONG);

test('when files begin to wait, their person’s devices hear of it, at the next start too; nobody else’s do, nor the access', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	await markFile('Team/sums.txt');
	const [agent] = await claude(EDIT('Team', 'Open'));
	const heard: string[] = [];
	for (const d of [laptop, guest, agent]) d.engine.on('waits-to-be-shared', () => void heard.push(d === agent ? 'the access' : d.name));
	await write(agent, { 'Team/quiet.md': 'where nobody gets it\n' });
	await world.settle(1);
	expect(heard).toEqual([]);
	await write(agent, { 'Open/copy.md': SUMS });
	await until(() => heard.length > 0);
	expect(heard).toEqual([laptop.name]);

	// Several a moment later are said in one go, and what waits as its folder opens is too.
	world.server.advance(LIMITS.agentNudgeMs + 1000);
	await open();
	await until(() => heard.length > 1);
	expect(new Set(heard)).toEqual(new Set([laptop.name]));

	heard.length = 0;
	for (const d of [laptop, guest]) await offline(d);
	for (const d of [laptop, guest]) await online(d);
	await until(() => heard.length > 0);
	expect(heard).toEqual([laptop.name]);
}, LONG);

test('a rule is saved and a folder opened with about as many reads as without such an access, however many files there are', async () => {
	const many = 120;
	await write(laptop, Object.fromEntries(Array.from({ length: many }, (_, i) => [`Team/s${i % 9}/${i}.${i % 2 ? 'csv' : 'md'}`, `number ${i}\n`])));
	/** What each costs in reads for every file, asked of the vault past everybody's devices. */
	const cost = () => {
		const db = sql();
		let reads = 0;
		const core = new VaultCore({ all: (query, ...args) => (reads++, db.all(query, ...args)), run: (query, ...args) => db.run(query, ...args), tx: (work) => db.tx(work) }, { conns: () => [], now: () => Date.now() + 3_600_000 } as unknown as ConstructorParameters<typeof VaultCore>[1]);
		const who = { vault: world.vault, person: laptop.info.personId, device: laptop.info.deviceId };
		const ask = (method: string, ...args: unknown[]) => {
			reads = 0;
			expect(callCore(core, method, [who, ...args])).toMatchObject({ ok: true });
			return reads / many;
		};
		return {
			rule: ask('setRules', [{ id: 'r', filter: 'file.inFolder("Nowhere")', who: 'everyone', level: 'hidden' }]),
			opens: ask('setPathSetting', 'folder', 'Team', null),
			closes: ask('setPathSetting', 'folder', 'Team', 'hidden')
		};
	};
	const before = cost();
	await claude(EDIT('Team', 'Else'));
	const now = cost();
	expect(now.rule).toBeLessThan(before.rule + 1.5);
	expect(now.opens).toBeLessThan(before.opens + 1.5);
	expect(now.closes).toBeLessThan(before.closes + 1.5);
}, LONG);

test('a folder that a rule closes to everybody is no other', async () => {
	const ruled = (...folders: string[]) => laptop.engine.api.setRules(folders.map((folder, i) => ({ id: `r${i}`, filter: `file.inFolder("${folder}")`, who: 'everyone', level: 'hidden' })));
	await ruled('One', 'Two');
	await write(laptop, { 'One/a.md': 'a\n', 'Two/b.md': 'b\n', 'Two/sums.txt': SUMS });
	await markFile('Two/sums.txt');
	const [one] = await claude(EDIT('One'));
	const [two] = await claude(EDIT('Two'));
	await write(one, { 'One/new.md': 'new\n' });
	await write(two, { 'Two/new.md': 'new\n' });
	expect(await held()).toEqual([]);
	await ruled();
	quiet();
	expect([await sees(guest, 'One'), await sees(guest, 'Two'), await held()]).toEqual([['One/a.md', 'One/new.md'], ['Two/b.md'], waits('Two/new.md')]);
}, LONG);

test('an access with two closed folders: what it made in one waits when that is opened, unless the other is open by then', async () => {
	const [agent] = await claude(EDIT('Team', 'Else'));
	await write(agent, { 'Team/new.md': SUMS, 'Else/new.md': SUMS });
	await open('Team');
	expect([await held(), await sees(guest)]).toEqual([waits('Team/new.md'), ['Team/Sub/list.csv', 'Team/plan.md']]);
	// The first one waits on: its person hasn't shared it.
	await open('Else');
	expect([await held(), await sees(guest, 'Else')]).toEqual([waits('Team/new.md'), ['Else/new.md', 'Else/notes.md']]);
}, LONG);

test('a file it was given in the folder, and that its person moved to where the access doesn’t get, still counts while it’s closed there', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	const [agent] = await claude();
	await write(agent, { 'Team/copy.txt': SUMS });
	expect(await commitAs(world, laptop, await renameOp(laptop, 'Team/sums.txt', 'Else/sums.txt'))).toMatchObject([{ ok: true }]);
	await open();
	expect([await held(), await sees(guest)]).toEqual([waits('Team/copy.txt'), ['Team/Sub/list.csv', 'Team/plan.md']]);
	expect(sentTo(world, guest)).not.toContain('zebra');
}, LONG);

for (const [how, over] of Object.entries<(id: string) => Promise<unknown>>({
	'has ended': (id) => new AgentApi(laptop.engine.api).end(id),
	'gets no Private files any more': (id) => new AgentApi(laptop.engine.api).edit(id, { includePrivate: false }),
	'has another folder now': (id) => new AgentApi(laptop.engine.api).edit(id, { folders: EDIT('Open') })
}))
	test(`a file that its person closes only once the access ${how} counts all the same: it had it`, async () => {
		await write(laptop, { 'Team/sums.txt': SUMS });
		const [agent, { agent: { agentId } }] = await claude();
		await write(agent, { 'Team/copy.txt': SUMS, 'Team/own.md': '---\nPrivate: true\n---\nits own\n' });
		await over(agentId);
		await markFile('Team/sums.txt');
		await open();
		expect([await held(), await sees(guest)]).toEqual([waits('Team/copy.txt'), ['Team/Sub/list.csv', 'Team/plan.md']]);
		expect(sentTo(world, guest)).not.toContain('zebra');
	}, LONG);

test('a file that one access moved out, and that waits there for its person, counts for another one that had it', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	const [agent] = await claude();
	const [mover] = await claude(EDIT('Team', 'Open'));
	await write(agent, { 'Team/copy.txt': SUMS });
	expect(await commitAs(world, mover, await renameOp(mover, 'Team/sums.txt', 'Open/sums.txt'))).toMatchObject([{ ok: true }]);
	expect(await held()).toEqual(['Open/sums.txt held']);
	await open();
	expect([await held(), await sees(guest)]).toEqual([['Open/sums.txt held', ...waits('Team/copy.txt')], ['Team/Sub/list.csv', 'Team/plan.md']]);
}, LONG);

test('somebody else’s file in the folder, that they close themselves, isn’t opened with it', async () => {
	await write(guest, { 'Team/theirs.md': SUMS });
	await world.settle(1);
	const [agent] = await claude();
	expect(agent.fs.text('Team/theirs.md')).toBe(SUMS);
	await write(agent, { 'Team/copy.md': SUMS });
	await guest.engine.api.setPathSetting('folder', 'Team', 'hidden');
	await open();
	expect(await held()).toEqual(waits('Team/copy.md'));
}, LONG);

test('the folder renamed by its person before they open it is the same folder', async () => {
	const [agent] = await claude();
	await write(agent, { 'Team/new.md': 'new\n' });
	const rename = async (from: string, to: string) => {
		const ops = await Promise.all((await sees(laptop, from)).map((path) => renameOp(laptop, path, to + path.slice(from.length))));
		expect((await commitAs(world, laptop, { op: 'folder', from, to } as CommitOp, ...ops)).every((r) => r.ok)).toBe(true);
	};
	await rename('Team', 'Crew');
	await open('Crew');
	expect([await held(), await sees(guest, 'Crew')]).toEqual([[], ['Crew/Sub/list.csv', 'Crew/new.md', 'Crew/plan.md']]);
}, LONG);

test('one its person moves out of the folder by itself waits there too: what it may be made of is still closed', async () => {
	const [agent] = await claude();
	await write(agent, { 'Team/one.md': 'one\n' });
	expect(await commitAs(world, laptop, await renameOp(laptop, 'Team/one.md', 'Open/one.md'))).toMatchObject([{ ok: true }]);
	quiet();
	expect([await held(), await sees(guest, 'Open')]).toEqual([waits('Open/one.md'), ['Open/trip.md']]);
}, LONG);

for (const alone of [false, true])
	test(`one file closed by itself while everybody still waits for the opened folder: what the access made there waits after all${alone ? ', in a vault of one person too' : ''}`, async () => {
		if (alone) await laptop.engine.api.removePerson(guest.info.personId);
		await write(laptop, { 'Team/sums.txt': SUMS });
		const [agent] = await claude();
		await write(agent, { 'Team/copy.txt': SUMS });
		await mark('Team', null);
		world.server.advance(10_000);
		// (Its machine looks in between, too.)
		await agent.engine.syncNow();
		expect(await held()).toEqual([]);
		await markFile('Team/sums.txt');
		quiet();
		await world.settle(2);
		expect(await held()).toEqual(waits('Team/copy.txt'));
		if (alone) await online((guest = await world.join(await laptop.engine.api.invite('person'), 'Later', 'later', 'Later')));
		expect(await sees(guest)).toEqual(['Team/Sub/list.csv', 'Team/plan.md']);
		expect(sentTo(world, guest)).not.toContain('zebra');
	}, LONG);

test('opened with its folder for good, what the access made is a file like any other', async () => {
	const [agent] = await claude(EDIT('Team', 'Else'));
	await mark('Else', null);
	quiet();
	await write(agent, { 'Team/new.md': 'new\n' });
	await open();
	expect([await held(), (await sees(guest)).includes('Team/new.md')]).toEqual([[], true]);
	// The access is given a closed file only now; and the note is written in, and its folder closed and opened once more.
	await mark('Else', 'hidden');
	await agent.engine.syncNow();
	await write(laptop, { 'Team/new.md': 'new\nand more\n' });
	expect([await held(), (await sees(guest)).includes('Team/new.md')]).toEqual([[], true]);
	await mark('Team', 'hidden');
	await open();
	expect([await held(), (await sees(guest)).includes('Team/new.md')]).toEqual([[], true]);
}, LONG);

test('one that another access wrote in counts by what that one was given', async () => {
	const [agent] = await claude();
	await write(agent, { 'Team/new.md': 'new\n' });
	const [other] = await claude(EDIT('Team', 'Else'));
	await write(other, { 'Team/new.md': `new\n${SUMS}` });
	await open();
	expect(await held()).toEqual(waits('Team/new.md'));
}, LONG);

test('what isn’t known of an access from before counts as something closed', async () => {
	const [agent, { agent: { agentId } }] = await claude();
	await write(agent, { 'Team/new.md': 'new\n' });
	sql().run("UPDATE meta SET value = '1' WHERE key = ?", `closed-given:${agentId}`);
	world.server.core(world.vault).sharing.agentMade.forget();
	await open();
	expect(await held()).toEqual(waits('Team/new.md'));
}, LONG);

test('what an access made in a marked folder before the server wrote that down waits as well, and nothing else does', async () => {
	const [agent, { agent: { agentId } }] = await claude();
	await write(agent, { 'Team/new.md': 'new\n', 'Open/none.md': '' });
	const db = sql();
	db.run('DROP TABLE made_closed');
	db.run('DELETE FROM _migrations WHERE n = (SELECT MAX(n) FROM _migrations)');
	db.run("UPDATE meta SET value = '1' WHERE key = ?", `closed-given:${agentId}`);
	migrate(db);
	expect(db.all<{ path: string }>('SELECT f.path FROM made_closed m JOIN files f ON f.file_id = m.file_id').map((f) => f.path)).toEqual(['Team/new.md']);
	world.server.core(world.vault).sharing.agentMade.forget();
	await open();
	expect([await held(), await sees(guest)]).toEqual([waits('Team/new.md'), ['Team/Sub/list.csv', 'Team/plan.md']]);
}, LONG);

test('in a vault of one person too: shared once, it waits no more, whatever is written in it', async () => {
	await laptop.engine.api.removePerson(guest.info.personId);
	const [agent] = await claude(EDIT('Team', 'Else'));
	await write(agent, { 'Team/one.md': 'one\n', 'Team/two.md': 'two\n' });
	await open();
	expect(await held()).toEqual(waits('Team/one.md', 'Team/two.md'));
	await share('Team/one.md');
	await write(laptop, { 'Team/one.md': 'one\nand more\n' });
	expect(await held()).toEqual(waits('Team/two.md'));
	const later = await world.join(await laptop.engine.api.invite('person'), 'Later', 'later', 'Later');
	await online(later);
	expect(await sees(later)).toEqual(['Team/Sub/list.csv', 'Team/one.md', 'Team/plan.md']);
}, LONG);

test('a copy of a marked file that lies in a lane there is as closed as that one when the folder opens', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	await markFile('Team/sums.txt');
	const [agent, made] = await claude();
	const { laneId, folder } = await agent.calls.openLane({ name: 'try', base: 'Team' });
	await agent.calls.laneTake(laneId, ['sums.txt', 'plan.md']);
	const answer = await raw(world, `Bearer ${made.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write', arguments: { path: 'Team/tool.md', text: SUMS } } });
	expect(answer.status).toBe(200);
	await open();
	expect((await sees(guest)).filter((path) => path.includes('sums') || path.includes('tool'))).toEqual([]);
	expect(sentTo(world, guest)).not.toContain('zebra');
	expect(await held()).toContain('Team/tool.md agent-made');
	expect(await sees(laptop)).toContain(`${folder}/sums.txt`);
}, LONG);

test('an access without Private files makes files there as open as the folder is, then as now', async () => {
	await write(laptop, { 'Team/sums.txt': SUMS });
	await markFile('Team/sums.txt');
	const calls = new AgentApi(laptop.engine.api);
	const agent = await joinAgent(world, await makeAgent(laptop, 'Plain', EDIT('Team')), ['Team']);
	expect((await calls.list()).map((a) => a.includePrivate)).toEqual([false]);
	expect(await sees(agent)).toEqual([]);
	await write(agent, { 'Team/new.md': 'new\n' });
	await open();
	expect([await held(), (await sees(guest)).includes('Team/new.md')]).toEqual([[], true]);
}, LONG);

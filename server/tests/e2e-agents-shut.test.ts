import { afterEach, beforeEach, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { AgentApi } from '@oxidian/sync-client';
import { textOf, Y } from '@oxidian/notes';
import { encodeFrame, FRAME, fromBase64, LIMITS, toBase64, utf8, type AgentFolder, type CommitOp, type PersonNotice, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, rawAs, renameOp, sentTo, socketOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * What stays shut to an agent when something around it changes: its machine is dropped or its time is up, a file beside a
 * Private one comes or goes, someone else edits or renames, or a name is written so that it reads as another. And what one
 * with a key can't do to people: use up their server, hide what it did from its log, or go by a person's name.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SITE: AgentFolder[] = [{ path: 'Site', level: 'edit' }];

let world: World;
let laptop: TestDevice;
let calls: AgentApi;

beforeEach(async () => {
	// Five past an hour in the morning, so neither an hour nor a day that is counted ends in the middle of a test.
	world = new World(undefined, false, { startAt: Math.floor(Date.now() / DAY) * DAY + 9 * HOUR + 5 * 60_000 });
	laptop = await world.setup('Arthur');
	await online(laptop);
	calls = new AgentApi(laptop.engine.api);
});
afterEach(() => world.stop());

const pastHold = () => world.server.advance(LIMITS.holdMs + 1000);
const core = (): VaultCore => world.server.core(world.vault);
const sql = (): Sql => (core() as unknown as { sql: Sql }).sql;
const asCaller = (d: TestDevice): Principal => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
const callAs = (d: TestDevice, method: string, ...args: unknown[]) => callCore(core(), method, [asCaller(d), ...args]);
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const secretOf = (made: MadeAgent) => sha256(utf8.encode(made.key.secret));
const kinds = async (made: MadeAgent): Promise<string[]> => (await calls.log(made.agent.agentId)).map((e) => e.kind);
/** Whether the server still holds a socket of this device or machine. */
const connected = (d: TestDevice) => [...(core() as unknown as { options: { conns(): Iterable<{ principal: Principal }> } }).options.conns()].some((c) => c.principal.device === d.info.deviceId);
const put = async (path: string): Promise<CommitOp> => ({ op: 'put', path, base: null, hash: await contentHash([]), size: 0, mtime: 1, chunks: [] });

/** Puts files in the vault, lets the laptop send them, and waits out their hold. */
async function vaultOf(files: Record<string, string>): Promise<void> {
	// (A vault whose one file is a note with an embed is refused for now: that is being repaired apart from this.)
	laptop.fs.put('first.txt', 'first');
	await laptop.engine.syncNow();
	for (const [path, content] of Object.entries(files)) laptop.fs.put(path, content);
	await laptop.engine.syncNow();
	pastHold();
}

const claude = async (folders = SITE, more: Parameters<typeof makeAgent>[3] = {}, name = 'Claude'): Promise<[MadeAgent, AgentDevice]> => {
	const made = await makeAgent(laptop, name, folders, more);
	return [made, await joinAgent(world, made)];
};

/** Stops a machine's own engine, which would sign in again when it's shut out. */
async function stop(d: AgentDevice): Promise<void> {
	await d.engine.stop();
	d.online = false;
}

/** Someone else in the vault, who edits what everyone shares. */
async function basia(): Promise<TestDevice> {
	const device = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(device);
	return device;
}

test('past the machines a workspace may have the one unseen longest is out, its socket too, and a socket nobody has sees nothing', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Diary/a.md': 'a\n' });
	const [made, agent] = await claude();
	const { fileId } = await fileAt(laptop, 'Site/readme.md');
	const socket = await socketOf(agent);
	await stop(agent);
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	await socket.heard('opened');

	const join = async (i: number) => core().agentSignIn(made.agent.agentId, await secretOf(made), { name: `m${i}` });
	world.server.advance(60_000);
	for (let i = 1; i < LIMITS.agentMachinesMax; i++) await join(i);
	expect(connected(agent)).toBe(true);
	await join(0);
	expect(connected(agent)).toBe(false);

	// Whatever forgot to close a socket: once its workspace is over it gets no more of a note it had open, and once nobody
	// knows its machine nothing at all, rather than what its person sees.
	const next = await joinAgent(world, made);
	const other = await socketOf(next);
	await stop(next);
	other.send({ t: 'open', file: fileId, sv: 'AA==' });
	await other.heard('opened');
	const say = (text: string) => rawAs(world, laptop, 'POST', `notes/${fileId}`, { update: noteOf(text) });
	await say('heardwords ');
	expect(sentTo(world, next)).toContain('heardwords');
	sql().run('UPDATE agents SET ended = 1 WHERE agent_id = ?', made.agent.agentId);
	await say('overwords ');
	expect(await other.heard('closed')).toMatchObject([{ file: fileId, reason: 'hidden' }]);
	expect(sentTo(world, next)).not.toContain('overwords');
	const had = other.got.length;
	const bytes = sentTo(world, next).length;
	sql().run('DELETE FROM agent_machines WHERE device_id = ?', next.info.deviceId);
	expect(connected(next)).toBe(true);
	await say('laterwords ');
	await commitAs(world, laptop, { op: 'note', path: 'Diary/b.md', update: 'AAA=', mtime: 1 });
	await makeAgent(laptop, 'Another', SITE);
	expect([other.got.length, sentTo(world, next).length]).toEqual([had, bytes]);
}, 30_000);

test('a machine is cut off the moment its workspace runs out', async () => {
	const [made, agent] = await claude(SITE, { days: 1 });
	const [, longer] = await claude(SITE, { days: 2 }, 'Longer');
	for (const d of [agent, longer]) await stop(d);
	await socketOf(agent);
	await socketOf(longer);
	// Whatever else wakes the vault before, it's due again at that moment.
	const { expires } = (await calls.list()).find((a) => a.agentId === made.agent.agentId)!;
	for (let i = 0; core().nextDue()! < expires && i < 100; i++) world.server.advance(Math.max(1, core().nextDue()! - core()['now']()));
	expect(core().nextDue()).toBe(expires);
	expect([connected(agent), connected(longer)]).toEqual([true, true]);
	world.server.advance(expires - core()['now']());
	expect([connected(agent), connected(longer)]).toEqual([false, true]);
	world.server.advance(DAY + HOUR);
	expect(connected(longer)).toBe(false);
	// Nothing left to wake up for.
	expect((core().people.agents as unknown as { nextExpiry(): number | null }).nextExpiry()).toBeNull();
}, 30_000);

test('a Private picture stays kept from agents when a file beside it comes or goes, or someone else embeds it', async () => {
	await vaultOf({
		'Site/secret.md': '---\nPrivate: true\n---\n![[a/one.png]] ![[1/two.png]] ![[three.png]] ![[1/four.png]]\n',
		'Site/x/a/one.png': 'one',
		'Site/1/two.png': 'two',
		'Site/2/two.png': 'other two',
		'Site/three.png': 'three',
		'Site/1/four.png': 'four',
		'Site/2/four.png': 'other four',
		'Site/open.md': '![[two.png]] ![[four.png]]\n',
		'Site/shared.md': 'shared\n'
	});
	const friend = await basia();
	pastHold();
	const [, agent] = await claude([...SITE, { path: 'a', level: 'edit' }]);
	const seen = ['Site/2/four.png', 'Site/2/two.png', 'Site/open.md', 'Site/shared.md'];
	expect(await sees(agent)).toEqual(seen);

	// A file at an embed's whole path: from then on the embed means that one, which is Private in its turn.
	expect(await commitAs(world, agent, await put('a/one.png'))).toMatchObject([{ ok: true }]);
	expect(await sees(agent)).toEqual(seen);
	// The other file of the name goes, deleted or renamed: an open note's bare name now surely means the Private one.
	const { fileId, version } = await fileAt(laptop, 'Site/2/two.png');
	expect(await commitAs(world, agent, { op: 'delete', fileId, base: version })).toMatchObject([{ ok: true }]);
	expect(await commitAs(world, agent, await renameOp(laptop, 'Site/2/four.png', 'Site/2/five.png'))).toMatchObject([{ ok: true }]);
	const left = ['Site/2/five.png', 'Site/open.md', 'Site/shared.md'];
	expect(await sees(agent)).toEqual(left);

	// Another person puts it in a note that isn't Private: the picture isn't theirs to open.
	const shared = await fileAt(friend, 'Site/shared.md');
	expect((await rawAs(world, friend, 'POST', `notes/${shared.fileId}`, { update: noteOf('![[Site/three.png]] ') })).status).toBe(200);
	expect(await sees(agent)).toEqual(left);
	const held = (await laptop.engine.api.heldFiles()).filter((f) => f.reason === 'held').map((f) => f.path);
	// (The first is no note's any more: let go of by a Private one, which says so by itself.)
	expect(held.sort()).toEqual(['Site/1/four.png', 'Site/1/two.png', 'Site/three.png']);

	// Its owner does the same: theirs to open.
	laptop.fs.put('Site/mine.md', '![[Site/three.png]]\n');
	await laptop.engine.syncNow();
	await laptop.engine.api.release((await fileAt(laptop, 'Site/three.png')).fileId);
	pastHold();
	expect(await sees(agent)).toEqual([...left, 'Site/mine.md', 'Site/three.png'].sort());
}, 60_000);

test('a new note’s embeds are watched though its name is one another note embeds', async () => {
	await vaultOf({ 'Site/secret.md': '---\nPrivate: true\n---\n![[secret.png]]\n', 'Site/secret.png': 'secretpixels' });
	const [, agent] = await claude();
	const [, other] = await claude(SITE, {}, 'Other');
	expect(await sees(agent)).toEqual([]);
	// A file by the name the new note gets, embedded: what the note is made to embed is one of several things to watch.
	expect(await commitAs(world, agent, { ...(await put('Site/k.md')) }, { op: 'note', path: 'Site/uses.md', update: noteOf('![[k.md]]'), mtime: 1 })).toMatchObject([{ ok: true }, { ok: true }]);
	expect(await commitAs(world, agent, { op: 'note', path: 'Site/t/k.md', update: noteOf('![[Site/secret.png]]'), mtime: 1 })).toMatchObject([{ ok: true }]);
	pastHold();
	for (const d of [agent, other]) expect(await sees(d)).not.toContain('Site/secret.png');
	expect(core().sharing.newcomerLevels().find(({ row }) => row.path === 'Site/secret.png')!.level).toBe('hidden');
	expect((await laptop.engine.api.heldFiles()).map((f) => f.path)).toContain('Site/secret.png');
}, 30_000);

test('a file moved by someone other than its owner stays closed to the agents it was kept from', async () => {
	await vaultOf({ 'Site/Quiet/a.txt': 'a', 'Site/Quiet/b.txt': 'b', 'Site/Quiet/c.txt': 'c', 'Site/seen.txt': 's', 'Site/Quiet/note.md': 'words\n' });
	const friend = await basia();
	pastHold();
	const [, mover] = await claude();
	const quiet: AgentFolder[] = [...SITE, { path: 'Site/Quiet', level: 'hidden' }, { path: 'Site/Lanes', level: 'hidden' }];
	const [, kept] = await claude(quiet, {}, 'Kept');
	// One that may see Private notes isn't let into a folder either.
	const [, trusted] = await claude(quiet, { includePrivate: true }, 'Trusted');
	const at = (await kept.engine.api.changes(0)).next;
	const move = async (d: TestDevice, from: string, to: string) => expect(await commitAs(world, d, await renameOp(laptop, from, to))).toMatchObject([{ ok: true }]);
	await move(mover, 'Site/Quiet/a.txt', 'Site/a.txt');
	await move(friend, 'Site/Quiet/b.txt', 'Site/b.txt');
	await move(mover, 'Site/seen.txt', 'Site/seen too.txt');
	for (const d of [kept, trusted]) expect(await sees(d)).toEqual(['Site/seen too.txt']);
	expect((await kept.engine.api.changes(at)).entries.map((e) => (e.action === 'hidden' ? e.path : e.file.path))).toEqual(['Site/seen too.txt']);
	expect(await sees(mover)).toContain('Site/a.txt');
	const held = async () => (await laptop.engine.api.heldFiles()).filter((f) => f.reason === 'held').map((f) => f.path);
	expect(await held()).toEqual(['Site/a.txt', 'Site/b.txt']);

	// What the agent made itself was never kept from anyone; its owner's own move opens at once, and sharing one does.
	await commitAs(world, mover, await put('Site/Quiet/mine.txt'));
	await move(mover, 'Site/Quiet/mine.txt', 'Site/mine.txt');
	await move(laptop, 'Site/Quiet/c.txt', 'Site/c.txt');
	pastHold();
	expect(await sees(kept)).toEqual(['Site/c.txt', 'Site/mine.txt', 'Site/seen too.txt']);
	await laptop.engine.api.release((await fileAt(laptop, 'Site/a.txt')).fileId);
	expect(await sees(kept)).toContain('Site/a.txt');
	// Put back where it was, there is nothing to share.
	await move(friend, 'Site/b.txt', 'Site/Quiet/b.txt');
	expect(await held()).toEqual([]);

	// A lane's copy goes by its original: in a folder the other can't see, nothing was held of it when it was made.
	const { laneId, folder } = await mover.calls.openLane({ name: 'try', base: 'Site' });
	await mover.calls.laneTake(laneId, ['Quiet/note.md']);
	pastHold();
	await move(mover, `${folder}/Quiet/note.md`, 'Site/copied.md');
	pastHold();
	expect(await sees(kept)).not.toContain('Site/copied.md');
	expect(await sees(mover)).toContain('Site/copied.md');
}, 60_000);

test('nobody shuts another person’s agents out by naming folders, and renaming on and on adds no more than one place', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Site/Secret/plan.md': 'plan\n', 'Site/Work/a.md': 'a\n' });
	const friend = await basia();
	pastHold();
	const [made, agent] = await claude([...SITE, { path: 'Site/Secret', level: 'hidden' }]);
	const all = ['Site/Work/a.md', 'Site/readme.md'];
	const hidden = async () => (await calls.list()).find((a) => a.agentId === made.agent.agentId)!.folders.filter((f) => f.level === 'hidden').map((f) => f.path).sort();
	const say = (from: string, to: string, ...ops: CommitOp[]) => commitAs(world, friend, { op: 'folder', from, to }, ...ops);

	// Into a folder that is there, and from one they have nothing in.
	await say('Site/Secret', 'Site/Work');
	const { fileId } = await fileAt(laptop, 'Site/Secret/plan.md');
	await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
	await say('Site/Secret', 'Site/Later');
	expect(await hidden()).toEqual(['Site/Secret']);
	expect(await sees(agent)).toEqual(all);
	await laptop.engine.api.release(fileId);
	await laptop.engine.api.setPathSetting('file', fileId, null);
	pastHold();

	let at = 'Site/Secret';
	for (let i = 0; i < 6; i++) {
		const to = `Site/Moved ${i}`;
		await say(at, to, await renameOp(laptop, `${at}/plan.md`, `${to}/plan.md`));
		at = to;
	}
	// The place its person gave, the one it is at now, and the one before, which they still had a file in.
	expect(await hidden()).toEqual(['Site/Moved 4', 'Site/Moved 5', 'Site/Secret']);
	// What its person makes there next is kept as what was there.
	laptop.fs.put('Site/Moved 5/next.md', 'next\n');
	await laptop.engine.syncNow();
	pastHold();
	expect(await sees(agent)).toEqual(all);
}, 60_000);

test('a file moved out of an agent’s sight is closed where it has it open, and a later delete isn’t told', async () => {
	await vaultOf({ 'Site/plan.md': 'plan\n', 'Diary/a.md': 'a\n' });
	const [, agent] = await claude();
	const { fileId } = await fileAt(laptop, 'Site/plan.md');
	const socket = await socketOf(agent);
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	await socket.heard('opened');
	await commitAs(world, laptop, await renameOp(laptop, 'Site/plan.md', 'Diary/plan.md'));
	expect(await socket.heard('closed')).toMatchObject([{ file: fileId, reason: 'hidden' }]);
	const { version } = await fileAt(laptop, 'Diary/plan.md');
	await commitAs(world, laptop, { op: 'delete', fileId, base: version });
	expect(sentTo(world, agent)).not.toContain('"reason":"deleted"');
}, 30_000);

test('the server reads no content for an agent before the vault says it may have it', async () => {
	await vaultOf({ 'Diary/large.txt': 'diarywords' });
	const [made, agent] = await claude();
	const { chunks } = await fileAt(laptop, 'Diary/large.txt');
	const read: string[] = [];
	const { blobs } = world.server;
	const get = blobs.get.bind(blobs);
	blobs.get = (key: string) => (read.push(key), get(key));
	const guess = async (path: string): Promise<CommitOp> => ({ op: 'put', path, base: null, hash: await contentHash(chunks!), size: 10, mtime: 1, chunks: chunks! });
	for (const path of ['Site/guess.md', 'Site/guess.base'])
		expect((await rawAs(world, agent, 'POST', 'commit', { ops: [await guess(path)] })).body).toMatchObject({ results: [{ ok: false, code: 'missing-chunks' }] });
	// With the session it had: asking its engine for one may find it signed out already.
	const session = await (agent.engine.api as unknown as { session(): Promise<string> }).session();
	await calls.end(made.agent.agentId);
	expect((await raw(world, `Bearer ${session}`, 'POST', 'commit', { ops: [await guess('Site/guess.md')] })).status).toBe(401);
	expect(read).toEqual([]);
	// Someone who may have it is read as before.
	expect((await rawAs(world, laptop, 'POST', 'commit', { ops: [await guess('Diary/copy.md')] })).body).toMatchObject({ results: [{ ok: true }] });
	expect(read).toHaveLength(1);
}, 30_000);

test('a claim and an exact folder hold for both ways an accent is stored', async () => {
	const [one, two] = ['Site/Caf\u00e9', 'Site/Cafe\u0301'];
	await vaultOf({ [`${two}/a.txt`]: 'a' });
	const [, first] = await claude();
	const [, second] = await claude(SITE, {}, 'Two');
	const make = async (d: TestDevice, op: CommitOp) => {
		const [result] = await commitAs(world, d, op);
		return result.ok ? 'ok' : result.code;
	};
	const note = (path: string): CommitOp => ({ op: 'note', path, update: noteOf('n'), mtime: 1 });
	await first.calls.claim(two);
	expect(await make(second, note(`${one}/b.md`))).toBe('claimed');
	await first.calls.releaseClaim(one);
	expect(await make(second, note(`${one}/b.md`))).toBe('ok');

	await calls.setExact(two, true);
	for (const folder of [one, two]) expect(await make(laptop, note(`${folder}/c.md`))).toBe('bad-request');
	// Renamed, the old place goes once it holds nothing, whichever way its files spell it.
	const [a, b] = [await renameOp(laptop, `${two}/a.txt`, 'Site/Raw/a.txt'), await renameOp(laptop, `${one}/b.md`, 'Site/Raw/b.md')];
	await commitAs(world, laptop, { op: 'folder', from: two, to: 'Site/Raw' }, b);
	expect((await calls.folders()).exact.sort()).toEqual([two, 'Site/Raw']);
	await commitAs(world, laptop, a);
	expect((await calls.folders()).exact).toEqual(['Site/Raw']);
	await calls.setExact('Site/Raw', false);
	expect(await make(laptop, note('Site/Raw/c.md'))).toBe('ok');
}, 30_000);

test('a lane’s changes say nothing of what is at a place its agent may not see', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Site/Secret/x.md': 'x\n' });
	await calls.setExact('Site/Secret', true);
	const [, agent] = await claude([...SITE, { path: 'Site/Secret', level: 'hidden' }]);
	const { laneId, folder } = await agent.calls.openLane({ name: 'try', base: 'Site' });
	for (const name of ['Secret', 'Nothing']) await commitAs(world, agent, { op: 'note', path: `${folder}/${name}/new.md`, update: noteOf('new'), mtime: 1 });
	const { files } = await agent.calls.laneDiff(laneId);
	const said = (path: string) => (({ path: _path, version: _version, ...rest }) => rest)(files.find((f) => f.path === path)!);
	expect(said('Secret/new.md')).toEqual(said('Nothing/new.md'));
	expect((await agent.calls.laneMerge(laneId, {})).refused).toEqual(['Secret/new.md']);
}, 30_000);

test('an agent can’t erase what others wrote or deleted by filling the history, and its person hears it tried', async () => {
	await vaultOf({ 'Site/plan.md': 'plan of his\n', 'Site/gone.md': 'gonewords\n', 'Site/other.md': 'other of his\n' });
	const { history } = core();
	history.limits.agent = 200;
	const [made, agent] = await claude();
	const remove = async (d: TestDevice, path: string) => {
		const { fileId, version } = await fileAt(laptop, path);
		return (await commitAs(world, d, { op: 'delete', fileId, base: version }))[0];
	};
	expect(await remove(agent, 'Site/gone.md')).toMatchObject({ ok: true });
	// Its own, made and deleted over and over, take only each other's room.
	for (let i = 0; i < 6; i++) {
		await commitAs(world, agent, { op: 'note', path: `Site/fill ${i}.md`, update: noteOf('f'.repeat(90)), mtime: 1 });
		expect(await remove(agent, `Site/fill ${i}.md`)).toMatchObject({ ok: true });
	}
	const deleted = (await laptop.engine.api.deletedFiles()).map((f) => f.path);
	expect(deleted).toContain('Site/gone.md');
	expect(deleted.filter((path) => path.startsWith('Site/fill')).length).toBeLessThan(3);

	// With no room but what others' texts take, it changes and deletes nothing of theirs, by any way in.
	history.limits.agent = 20;
	expect(await remove(agent, 'Site/plan.md')).toEqual({ ok: false, code: 'history-full' });
	expect(callAs(agent, 'agentTool', 'write', { path: 'Site/plan.md', text: 'mine now' })).toEqual({ ok: false, code: 'history-full' });
	expect(callAs(agent, 'agentTool', 'edit', { path: 'Site/other.md', find: 'other', replace: 'mine', all: false })).toEqual({ ok: false, code: 'history-full' });
	const plan = await fileAt(laptop, 'Site/plan.md');
	expect((await rawAs(world, agent, 'POST', `notes/${plan.fileId}`, { update: noteOf('typed ') })).body).toEqual({ error: 'history-full' });
	expect(core().segments.text(plan.fileId)).toBe('plan of his\n');
	expect((await calls.log(made.agent.agentId)).filter((e) => e.kind === 'limited').map((e) => e.detail)).toEqual(['history']);
	// People, and what it makes itself, go on.
	expect(await remove(laptop, 'Site/other.md')).toMatchObject({ ok: true });
	expect((await laptop.engine.api.deletedFiles()).map((f) => f.path)).toEqual(expect.arrayContaining(['Site/gone.md', 'Site/other.md']));
	expect(await commitAs(world, agent, { op: 'note', path: 'Site/new.md', update: noteOf('new'), mtime: 1 })).toMatchObject([{ ok: true }]);
}, 60_000);

test('an agent’s own clean-up takes no place in Recently deleted from what a person wrote', async () => {
	await vaultOf({ 'Diary/gone.md': 'gonewords\n', 'Diary/gone.txt': 'gone too' });
	const [, agent] = await claude();
	const remove = async (d: TestDevice, ...files: { fileId: string; version: number }[]) =>
		expect((await commitAs(world, d, ...files.map((f) => ({ op: 'delete' as const, fileId: f.fileId, base: f.version })))).every((r) => r.ok)).toBe(true);
	const make = async (n: number, op: (i: number) => CommitOp | Promise<CommitOp>) => {
		const results = await commitAs(world, agent, ...(await Promise.all(Array.from({ length: n }, (_, i) => op(i)))));
		return results.map((r) => (r.ok ? { fileId: r.fileId, version: r.version } : expect.unreachable()));
	};
	for (const path of ['Diary/gone.md', 'Diary/gone.txt']) await remove(laptop, await fileAt(laptop, path));
	// Made by the agent, but the words in it when it went were a person's.
	const [joint] = await make(1, () => ({ op: 'note', path: 'Site/joint.md', update: noteOf('from the agent '), mtime: 1 }));
	expect((await rawAs(world, laptop, 'POST', `notes/${joint.fileId}`, { update: noteOf('from its person ') })).status).toBe(200);
	await remove(agent, joint);
	world.server.advance(60_000);
	await remove(agent, ...(await make(200, (i) => ({ op: 'note', path: `Site/fill ${i}.md`, update: noteOf('fill'), mtime: 1 }))));
	await remove(agent, ...(await make(200, (i) => put(`Site/fill ${i}.txt`))));

	const deleted = (await laptop.engine.api.deletedFiles()).map((f) => f.path);
	expect(deleted).toEqual(expect.arrayContaining(['Diary/gone.md', 'Diary/gone.txt', 'Site/joint.md']));
	expect(deleted.filter((path) => path.startsWith('Site/fill'))).toHaveLength(200);
}, 60_000);

test('what a person just wrote is kept before an agent’s program takes any of it out, however fresh the last version is', async () => {
	await vaultOf({ 'Site/list.md': 'one\ntwo\n' });
	const [, agent] = await claude();
	const { fileId } = await fileAt(laptop, 'Site/list.md');
	/** An edit as a device or the program sends it. */
	const type = (d: TestDevice, edit: (text: Y.Text) => void) => {
		const doc = new Y.Doc();
		const { value } = callAs(d, 'noteState', fileId, toBase64(Y.encodeStateVector(doc))) as { value: { update: string } };
		Y.applyUpdate(doc, fromBase64(value.update));
		const before = Y.encodeStateVector(doc);
		edit(textOf(doc));
		expect(callAs(d, 'noteUpdate', fileId, toBase64(Y.encodeStateAsUpdate(doc, before)))).toEqual({ ok: true, value: null });
	};
	const versions = () => sql().all<{ n: number; own: number }>('SELECT n, own FROM note_versions WHERE file_id = ? ORDER BY n', fileId).map((v) => ({ own: v.own, text: core().history.text(fileId, v.n)! }));
	const task = (n: number) => `task ${n}: ${'w'.repeat(400)}\n`;
	const takeOut = (words: string) => type(agent, (text) => text.delete(text.toString().indexOf(words), words.length));

	for (const [n, wait] of [[1, 45_000], [2, 90_000]] as const) {
		type(laptop, (text) => text.insert(0, task(n)));
		world.server.advance(wait);
		takeOut(task(n));
		expect([n, versions().filter((v) => v.text.includes(task(n))).map((v) => v.own)]).toEqual([n, [0]]);
	}
	// A character added first makes none of it the agent's own.
	type(laptop, (text) => text.insert(0, task(3)));
	world.server.advance(20_000);
	const had = versions().length;
	type(agent, (text) => text.insert(text.length, 'x'));
	expect(versions()).toHaveLength(had);
	world.server.advance(20_000);
	takeOut(task(3));
	expect(versions().filter((v) => v.text.includes(task(3))).map((v) => v.own)).toEqual([0]);
	// From there on the text is its own: it takes out more without a version each time.
	const then = versions().length;
	takeOut('one');
	takeOut('two');
	expect(versions()).toHaveLength(then);
}, 30_000);

test('a folder given to an agent is its own again under a name one kept from it once had', async () => {
	await vaultOf({ 'Diary/a.md': 'a\n', 'Blog/post.md': 'post\n' });
	const [made, agent] = await claude([{ path: 'Diary', level: 'hidden' }, { path: 'Blog', level: 'edit' }]);
	const rename = async (from: string, to: string, file: string) => expect(await commitAs(world, laptop, { op: 'folder', from, to }, await renameOp(laptop, `${from}/${file}`, `${to}/${file}`))).toMatchObject([{ ok: true }, { ok: true }]);
	await rename('Diary', 'Old diary', 'a.md');
	await rename('Blog', 'Diary', 'post.md');
	expect(await sees(agent)).toEqual(['Diary/post.md']);
	const { folders } = (await calls.list()).find((a) => a.agentId === made.agent.agentId)!;
	expect(folders).toEqual([{ path: 'Diary', level: 'edit' }, { path: 'Old diary', level: 'hidden' }]);
	// The other way round: a name one kept from it had, put onto a given one.
	await rename('Old diary', 'Older', 'a.md');
	expect(await commitAs(world, laptop, await put('Old diary/b.txt'))).toMatchObject([{ ok: true }]);
	await rename('Old diary', 'Diary', 'b.txt');
	pastHold();
	expect(await sees(agent)).toEqual(['Diary/b.txt', 'Diary/post.md']);
}, 30_000);

test('a file moved, or copied into a lane, while a workspace had run out is held from it all the same once it goes on', async () => {
	await vaultOf({ 'Site/Quiet/a.txt': 'a', 'Site/Quiet/b.md': 'b\n', 'Site/seen.txt': 's' });
	const [, mover] = await claude(SITE, { days: 30 });
	const [kept, late] = await claude([...SITE, { path: 'Site/Quiet', level: 'hidden' }], { days: 1 }, 'Kept');
	world.server.advance(DAY + HOUR);
	expect(await commitAs(world, mover, await renameOp(laptop, 'Site/Quiet/a.txt', 'Site/a.txt'))).toMatchObject([{ ok: true }]);
	const { laneId, folder } = await mover.calls.openLane({ name: 'try', base: 'Site' });
	await mover.calls.laneTake(laneId, ['Quiet/b.md']);
	expect(await sees(mover)).toContain(`${folder}/Quiet/b.md`);
	pastHold();
	await calls.edit(kept.agent.agentId, { days: 7 });
	late.engine.api.tryKeyAgain();
	pastHold();
	expect(await sees(late)).toEqual(['Site/seen.txt']);
}, 30_000);

test('what agents write is held to half of what a free server may in a day, whatever their requests say', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n' });
	const [, first] = await claude();
	const [, second] = await claude(SITE, {}, 'Two');
	const { agents } = core().people as unknown as { agents: { calls: Map<string, { rows: number }> } };
	const rows = () => [...agents.calls.values()].reduce((n, c) => n + c.rows, 0);
	const make = (d: AgentDevice, from: number, n: number) => callAs(d, 'commit', Array.from({ length: n }, (_, i) => ({ op: 'note', path: `Site/n${from + i}.md`, update: noteOf('text'), mtime: 1 })));
	const before = rows();
	expect(make(first, 0, 100).ok).toBe(true);
	const each = (rows() - before) / 100;
	expect(each).toBeGreaterThan(5);
	// Asking for nothing new, and a mark said twice, write nothing.
	const idle = rows();
	callAs(second, 'mark', 7);
	callAs(second, 'mark', 7);
	callAs(second, 'noteHeads', []);
	expect(rows()).toBe(idle + 1);

	// The rest of the day's, as they'd have written it; one more request may go over.
	[...agents.calls.values()][0].rows += LIMITS.agentRowsDay - rows();
	expect(make(second, 200, 1).ok).toBe(true);
	for (const d of [first, second]) for (const method of ['commit', 'mark', 'snapshot']) expect(callAs(d, method, method === 'mark' ? 9 : [])).toEqual({ ok: false, code: 'rate-limited' });
	expect(callAs(laptop, 'commit', [await put('Diary/his.txt')]).ok).toBe(true);
	// Kept over a sleep, until the next day.
	core().saveAgentCalls();
	const woken = new VaultCore(sql(), { conns: () => [], now: core()['now'] });
	expect(callCore(woken, 'snapshot', [asCaller(first)])).toEqual({ ok: false, code: 'rate-limited' });
	const midnight = (Math.floor(core()['now']() / DAY) + 1) * DAY;
	expect((await calls.list()).map((a) => a.limitedUntil)).toEqual([midnight, midnight]);
	world.server.advance(midnight - core()['now']());
	expect(callAs(first, 'snapshot').ok).toBe(true);
	expect(LIMITS.agentRowsDay).toBeLessThanOrEqual(50_000);
}, 60_000);

test('a note an older server read as Private stays kept when it’s read again, unless its owner wrote it so', async () => {
	await vaultOf({ 'Site/was.md': 'waswords\n', 'Site/never.md': 'neverwords\n', 'Site/pic.png': 'pic' });
	const [, agent] = await claude();
	const all = ['Site/never.md', 'Site/pic.png', 'Site/was.md'];
	expect(await sees(agent)).toEqual(all);
	/** What an older reader made of one, and the pass over every note due again. */
	const older = (path: string, facts: object | null) => sql().run('UPDATE files SET facts = ? WHERE path = ?', facts && JSON.stringify(facts), path);
	older('Site/was.md', { properties: { Private: true }, tags: [], embeds: [] });
	older('Site/never.md', null);
	sql().run("DELETE FROM meta WHERE key = 'facts_read'");
	Object.assign((core() as unknown as { factsReread: object }).factsReread, { finished: false, retried: false });
	world.server.advance(1000);
	expect(sql().all<{ facts: string }>("SELECT facts FROM files WHERE path = 'Site/was.md'")[0].facts).not.toContain('Private');
	// One nobody had read before says nothing of what its person wants: it goes by its first reading.
	expect(await sees(agent)).toEqual(['Site/never.md', 'Site/pic.png']);
	await laptop.engine.api.release((await fileAt(laptop, 'Site/was.md')).fileId);
	expect(await sees(agent)).toEqual(all);
}, 30_000);

test('a lane’s copies are as closed to someone invited later as what they were taken from', async () => {
	await vaultOf({ 'Site/quiet/rule.md': 'ruledwords\n', 'Site/about.md': 'about\n' });
	const setRule = (folder: string) => laptop.engine.api.setRules([{ id: 'quiet', filter: `file.inFolder("${folder}")`, who: 'everyone', level: 'hidden' }]);
	await setRule('Site/quiet');
	const [, agent] = await claude([{ path: 'Agents/Claude', level: 'edit' }, ...SITE]);
	const { laneId, folder } = await agent.calls.openLane({ name: 'try', base: 'Site' });
	await agent.calls.laneTake(laneId, ['quiet/rule.md', 'about.md']);
	/** What someone invited now would get of the lane. */
	const invited = () => Object.fromEntries(core().sharing.newcomerLevels().filter(({ row }) => row.path.startsWith(folder + '/')).map(({ row, level }) => [row.path.slice(folder.length + 1), level]));
	expect(invited()).toEqual({ 'quiet/rule.md': 'hidden', 'about.md': 'edit' });
	// Kept from them since it was taken: brought up to date, the copy is too.
	await setRule('Site');
	laptop.fs.put('Site/about.md', 'about, for him alone\n');
	await laptop.engine.syncNow();
	await agent.calls.laneTake(laneId, ['about.md']);
	expect(invited()).toEqual({ 'quiet/rule.md': 'hidden', 'about.md': 'hidden' });
	expect(await sees(agent)).toEqual([`${folder}/about.md`, `${folder}/quiet/rule.md`, 'Site/about.md', 'Site/quiet/rule.md'].sort());
}, 30_000);

test('a folder kept from an agent stays kept whoever renames it, and nobody else moves the folders it works in', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Site/Secret/plan.md': 'plan\n', 'Site/Secret/deep/x.md': 'x\n' });
	const friend = await basia();
	pastHold();
	const folders: AgentFolder[] = [...SITE, { path: 'Site/Secret', level: 'hidden' }, { path: 'Work', level: 'read' }];
	const [made, agent] = await claude(folders);
	const at = (await agent.engine.api.changes(0)).next;
	expect(await sees(agent)).toEqual(['Site/readme.md']);
	const move = async (d: TestDevice, from: string, to: string) => {
		const paths = (await d.engine.api.snapshot()).files.map((f) => f.path).filter((path) => path.startsWith(from + '/'));
		const results = await commitAs(world, d, { op: 'folder', from, to }, ...(await Promise.all(paths.map((path) => renameOp(d, path, to + path.slice(from.length))))));
		expect(results.every((r) => r.ok)).toBe(true);
	};
	const stored = () => JSON.parse(sql().all<{ folders: string }>('SELECT folders FROM agents WHERE agent_id = ?', made.agent.agentId)[0].folders) as AgentFolder[];
	const hidden = () => stored().filter((f) => f.level === 'hidden').map((f) => f.path).sort();

	await move(friend, 'Site/Secret', 'Site/Open');
	expect(await sees(agent)).toEqual(['Site/readme.md']);
	expect(hidden()).toEqual(['Site/Open', 'Site/Secret']);
	await move(friend, 'Site/Open', 'Site/Again');
	expect(await sees(agent)).toEqual(['Site/readme.md']);
	// The whole of it into a folder the agent may read: what was kept is, there too, and the folder it works in stays where it was.
	await move(friend, 'Site', 'Work');
	expect(await sees(agent)).toEqual(['Work/readme.md']);
	expect(stored().filter((f) => f.level !== 'hidden')).toEqual([SITE[0], { path: 'Work', level: 'read' }]);
	// Its own person's rename moves them on from there.
	await move(laptop, 'Work/Again', 'Work/Final');
	expect(await sees(agent)).toEqual(['Work/readme.md']);
	expect(hidden()).toContain('Work/Final');
	for (const word of ['plan.md', 'x.md']) expect([word, sentTo(world, agent).includes(word)]).toEqual([word, false]);
	const { entries } = await agent.engine.api.changes(at);
	expect([...new Set(entries.map((e) => (e.action === 'hidden' ? e.path : e.file.path)))].sort()).toEqual(['', 'Work/readme.md']);
	// Somewhere it was never given: it doesn't come along.
	await move(friend, 'Work', 'Elsewhere');
	expect(await sees(agent)).toEqual([]);
	expect(stored().filter((f) => f.level !== 'hidden')).toEqual([SITE[0], { path: 'Work', level: 'read' }]);
}, 60_000);

test('a name that is another folder’s on some computer is refused, a person’s only where it opens a hidden one', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Site/Caf\u00e9/plan.md': 'plan\n', 'Site/Cafe\u0301s/plan.md': 'plan\n' });
	const friend = await basia();
	const [, agent] = await claude([{ path: '', level: 'edit' }, { path: 'Site/Cafe\u0301', level: 'hidden' }, { path: 'Site/Caf\u00e9s', level: 'hidden' }]);
	expect(await sees(agent)).toEqual(['Site/readme.md', 'first.txt']);

	const code = async (d: TestDevice, path: string) => {
		const [result] = await commitAs(world, d, await put(path));
		return result.ok ? 'ok' : result.code;
	};
	const hidden = ['OBSIDI~1/plugins/x/main.js', 'obsidi~1/community-plugins.json', '.obsidian\\plugins\\x\\main.js', 'Site\\..\\OXIDIA~1/a.txt', '\ufeff.obsidian/snippets/x.css', 'Code/GIT~1/hooks/pre-commit'];
	for (const path of hidden) for (const d of [laptop, friend, agent]) expect([d.name, path, await code(d, path)]).toEqual([d.name, path, 'bad-request']);
	const { fileId, version } = await fileAt(laptop, 'Site/readme.md');
	expect(await commitAs(world, friend, { op: 'rename', fileId, to: hidden[0], base: version })).toMatchObject([{ ok: false, code: 'bad-request' }]);

	// People have files with odd names; an agent picks its own, and picks plain ones.
	const odd = ['Site/notes~1.txt', 'Site/CLIENT~1/a.txt', 'Site/plans\u00a0/a.txt', 'Site/pla\u200bns/a.txt', 'Site/Cafe\u0301 plans/a.txt'];
	for (const path of odd) expect([path, await code(agent, path), await code(friend, path)]).toEqual([path, 'forbidden', 'ok']);
	expect(callAs(agent, 'agentTool', 'write', { path: 'Site/CLIENT~1/a.md', text: 'x' })).toMatchObject({ ok: true, value: { refused: { why: expect.stringContaining('~ and a number') } } });
	expect(await code(agent, 'Site/plain ~ name.txt')).toBe('ok');
}, 30_000);

test('an agent goes on working in a folder and a file whose odd names a person chose, and gives none itself', async () => {
	// As a Mac stores an accent, and names its screenshots.
	const [folder, shot] = ['Site/Cafe\u0301', 'Shot at 10.15.24\u202fAM.png'];
	await vaultOf({ [`${folder}/${shot}`]: 'old', [`${folder}/${shot}.txt`]: 'old text', [`${folder}/note\u00a0.md`]: 'old note\n' });
	const [, agent] = await claude([{ path: folder, level: 'edit' }]);
	const code = async (op: CommitOp) => {
		const [result] = await commitAs(world, agent, op);
		return result.ok ? 'ok' : result.code;
	};
	const { fileId, version } = await fileAt(laptop, `${folder}/${shot}`);
	expect(await code(await put(`${folder}/new.png`))).toBe('ok');
	expect(await code({ ...(await put(`${folder}/${shot}`)), fileId, base: version } as CommitOp)).toBe('ok');
	expect(await code(await put(`${folder}/${shot}2`))).toBe('forbidden');
	const tool = (name: string, args: object) => callAs(agent, 'agentTool', name, args) as { ok: boolean; value: { done?: object; store?: object; refused?: object } };
	expect(tool('write', { path: `${folder}/${shot}.txt`, text: 'new' }).value.store).toBeDefined();
	expect(tool('write', { path: `${folder}/note\u00a0.md`, text: 'new' }).value.done).toBeDefined();
	expect(tool('write', { path: `${folder}/other\u00a0.md`, text: 'new' }).value.refused).toMatchObject({ code: 'forbidden' });
	expect(tool('move', { from: `${folder}/${shot}`, to: `${folder}/other${shot}` }).value.refused).toMatchObject({ code: 'forbidden' });
	expect(tool('move', { from: `${folder}/${shot}`, to: `${folder}/shot.png` }).value.done).toBeDefined();
	// A file it can't see answers as one that isn't there, whatever is guessed of its name.
	const secret = 'Site/Caf\u00e9\u00a0/x.png';
	laptop.fs.put(secret, 'x');
	await laptop.engine.syncNow();
	const hidden = await fileAt(laptop, secret);
	for (const path of [secret, 'Site/Caf\u00e9\u00a0/y.png']) expect(await code({ ...(await put(path)), fileId: hidden.fileId, base: hidden.version } as CommitOp)).toBe('forbidden');
}, 30_000);

test('signing in is counted with its other requests, and joining over and over erases nothing from its log', async () => {
	const { agent, key } = await makeAgent(laptop, 'Claude', SITE);
	const made = { agent, key, bearer: '' };
	const secret = await secretOf(made);
	await calls.edit(agent.agentId, { name: 'Claude two' });
	const before = await kinds(made);
	expect(before).toContain('made');
	for (let i = 0; i < 260; i++) core().agentSignIn(agent.agentId, secret, { name: `m${i}` });
	const after = await kinds(made);
	expect(after.filter((k) => k !== 'joined')).toEqual(before);
	expect(after.filter((k) => k === 'joined')).toHaveLength(50);

	let answered = 260;
	const signIn = () => {
		try {
			return !!core().agentSignIn(agent.agentId, secret, { tools: true, name: 'Agent tools' });
		} catch (e) {
			expect((e as { code: string }).code).toBe('rate-limited');
			return false;
		}
	};
	while (answered < 2 * LIMITS.agentRequestsHour && signIn()) answered++;
	expect(answered).toBe(LIMITS.agentRequestsHour);
	// With another key it's told nothing of that.
	expect(() => core().agentSignIn(agent.agentId, 'f'.repeat(64), { name: 'x' })).toThrow(expect.objectContaining({ code: 'unauthorized' }));

	// Over HTTP: a tool call says why where the agent reads it, everything else is refused.
	const send = (path: string, body: unknown) => raw(world, `Bearer oxw1.${agent.agentId}.${key.secret}`, 'POST', path, body);
	const rpc = (method: string, params: object) => ({ jsonrpc: '2.0', id: 1, method, params });
	const read = await send('mcp', rpc('tools/call', { name: 'read', arguments: { path: 'Site/readme.md' } }));
	expect(read.body.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('too many requests') }] });
	expect(await send('mcp', rpc('tools/list', {}))).toMatchObject({ status: 429, body: { error: 'rate-limited' } });
	expect(await send('agent-tools/read', { path: 'Site/readme.md' })).toMatchObject({ status: 429, body: { error: 'rate-limited' } });
	world.server.advance(HOUR);
	expect(signIn()).toBe(true);
}, 60_000);

test('all agents together may make no more requests in a day than leaves room for people, and a sleep forgets none', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n' });
	const [one, first] = await claude();
	const [two, second] = await claude(SITE, {}, 'Two');
	const today = () => Math.floor(core()['now']() / DAY);
	const woken = () => new VaultCore(sql(), { conns: () => [], now: core()['now'] });
	core().saveAgentCalls();
	// What they did since this morning, as their rows say it: under the hour's limit now, ten left of the day's.
	const had = LIMITS.agentRequestsDay - 10;
	sql().run('UPDATE agents SET calls_hour = 0, calls = 0, calls_day = ?, day_calls = CASE agent_id WHEN ? THEN ? ELSE 0 END', today(), one.agent.agentId, had);
	const vault = woken();
	const ask = (v: VaultCore, d: TestDevice) => callCore(v, 'noteHeads', [asCaller(d), []]);
	for (let i = 0; i < 10; i++) expect(ask(vault, first).ok).toBe(true);
	for (const d of [second, first]) expect(ask(vault, d)).toEqual({ ok: false, code: 'rate-limited' });
	expect(ask(vault, laptop).ok).toBe(true);

	// Still so after a sleep, and said to its person, once each.
	const again = woken();
	for (const d of [second, first]) expect(ask(again, d)).toEqual({ ok: false, code: 'rate-limited' });
	expect(again.agentList(asCaller(laptop)).map((a) => a.limitedUntil)).toEqual([(today() + 1) * DAY, (today() + 1) * DAY]);
	for (const made of [one, two]) expect((await kinds(made)).filter((k) => k === 'limited')).toHaveLength(1);
	// The next hour doesn't end it; the next day does.
	world.server.advance(HOUR);
	expect(ask(again, first)).toEqual({ ok: false, code: 'rate-limited' });
	world.server.advance((today() + 1) * DAY - core()['now']());
	for (const d of [second, first]) expect(ask(again, d).ok).toBe(true);
	expect(again.agentList(asCaller(laptop)).map((a) => a.limitedUntil)).toEqual([null, null]);
	// Counted by the hour within it all the same.
	expect(LIMITS.agentRequestsDay).toBeLessThan(50_000);
}, 60_000);

test('its person hears on their other devices that a workspace was made, and which device made it', async () => {
	const phone = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Phone');
	await online(phone);
	const old = await world.join(await laptop.engine.api.invite('device'), 'Arthur', 'Old');
	const friend = await basia();
	for (const [d, build] of [[phone, '0.9.0'], [laptop, '0.9.0'], [old, '0.6.1']] as const) core().signedIn(d.info.deviceId, build);
	const { agent } = await makeAgent(laptop, 'Claude', SITE);
	expect((await calls.list()).map((a) => a.madeOn)).toEqual([laptop.info.deviceId]);
	// At once, over its socket.
	const heard = (d: TestDevice) => d.events.filter((e) => e.type === 'notice').map((e) => e.value as PersonNotice);
	await until(() => heard(phone).length > 0);
	expect(heard(phone)[0]).toMatchObject({ kind: 'agent-made', deviceId: laptop.info.deviceId, deviceName: "Arthur's laptop", agent: 'Claude' });
	const told = async (d: TestDevice) => [...heard(d), ...(await d.engine.api.notices())].filter((n) => n.kind === 'agent-made');
	// Not on the device it was made on, nor to anyone else, nor to a plugin that would call it a recovery link used.
	for (const d of [laptop, friend, old]) expect([d.name, await told(d)]).toEqual([d.name, []]);
	// Nor where a server from before agents, put back over this data, would read it as a recovery link used: it asks by the person's id.
	expect(sql().all('SELECT kind FROM notices WHERE person_id = ? AND kind = ?', laptop.info.personId, 'agent-made')).toEqual([]);
	// The workspace itself never hears who has which device.
	const machine = await joinAgent(world, { agent, key: (await makeAgent(laptop, 'Other', SITE)).key, bearer: '' });
	expect(callAs(machine, 'notices')).toMatchObject({ ok: false });
}, 30_000);

test('at its cursor an agent goes by the name its person gave it, whatever it says of itself', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n' });
	const [, agent] = await claude();
	const { fileId } = await fileAt(laptop, 'Site/readme.md');
	const [mine, theirs] = [await socketOf(laptop), await socketOf(agent)];
	for (const socket of [mine, theirs]) {
		socket.send({ t: 'open', file: fileId, sv: 'AA==' });
		await socket.heard('opened');
	}
	// One state as y-protocols writes it: how many, whose, its count, and the JSON with its length (all under 128 here).
	const state = utf8.encode(JSON.stringify({ user: { name: 'Basia', color: '#123456' }, place: { tag: 'herecursor' } }));
	theirs.send(encodeFrame({ type: FRAME.awareness, file: fileId, payload: new Uint8Array([1, 7, 1, state.length, ...state]) }));
	await until(() => sentTo(world, laptop).includes('herecursor'));
	const { color } = (await calls.list())[0];
	expect(sentTo(world, laptop)).toContain(JSON.stringify({ user: { name: 'Claude', color }, place: { tag: 'herecursor' } }));
	expect(sentTo(world, laptop)).not.toContain('Basia');
}, 30_000);

test('no route reads a body without an end: little before someone signed in, a whole note after', async () => {
	const url = (rest: string) => `${world.server.url}/api/vaults/${world.vault}/${rest}`;
	/** A body of so many pieces of 64 KiB that doesn't say how long it is. */
	const unsaid = (pieces: number) => {
		let sent = 0;
		return new ReadableStream<Uint8Array>({
			pull(controller) {
				if (sent++ >= pieces) return controller.close();
				controller.enqueue(new Uint8Array(64 * 1024).fill(32));
			}
		});
	};
	const post = async (rest: string, body: BodyInit, headers: Record<string, string> = {}) => {
		const res = await fetch(url(rest), { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
		return [res.status, ((await res.json().catch(() => null)) as { error?: string } | null)?.error];
	};
	for (const rest of ['claim', 'setup', 'session', 'agents/session']) {
		expect([rest, ...(await post(rest, '{}'))]).toEqual([rest, 400, 'bad-request']);
		expect([rest, ...(await post(rest, JSON.stringify({ code: 'x'.repeat(70_000) })))]).toEqual([rest, 413, 'too-large']);
		expect([rest, ...(await post(rest, unsaid(4)))]).toEqual([rest, 413, 'too-large']);
	}
	const token = await (laptop.engine.api as unknown as { session(): Promise<string> }).session();
	const auth = { authorization: `Bearer ${token}` };
	// Past what a stranger may send, as a commit is.
	const update = noteOf('a line of a long note\n'.repeat(10_000));
	expect(await post('commit', JSON.stringify({ ops: [{ op: 'note', path: 'long.md', update, mtime: 1 }] }), auth)).toEqual([200, undefined]);
	expect(await post('commit', new Uint8Array(4 * LIMITS.noteLiveMax + 2 * 1024 * 1024), auth)).toEqual([413, 'too-large']);
	const chunk = new Uint8Array(LIMITS.chunkMax + 1);
	const res = await fetch(url(`chunks/${await sha256(chunk)}`), { method: 'PUT', body: unsaid(LIMITS.chunkMax / (64 * 1024) + 1), headers: auth, duplex: 'half' } as RequestInit);
	expect(res.status).toBe(413);
}, 60_000);

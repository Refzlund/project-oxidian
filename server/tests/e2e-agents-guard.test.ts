import { afterEach, beforeEach, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { AgentApi } from '@oxidian/sync-client';
import { encodeFrame, FRAME, fromBase64, LIMITS, utf8, type AgentFolder, type CommitOp, type CommitResult, type Principal } from '@oxidian/protocol';
import { callCore } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { VaultCore, type Conn } from '../src/core/vault';
import { getFile } from '../src/core/rows';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, rawAs, renameOp, sentTo, socketOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What holds an agent back besides its folders, against the real router and vault: content it can't name by its hash, its two
 * brakes, what is written down about it, and its machines being told when a file becomes Private or a folder is renamed.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FOLDERS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/Agents/Claude', level: 'edit' }
];
/** The one folder it may change something in. */
const EDIT = 'Site/Agents/Claude';

let world: World;
let laptop: TestDevice;
let calls: AgentApi;

beforeEach(async () => {
	// Five past the hour, so an hour that is counted never ends in the middle of a test.
	world = new World(undefined, false, { startAt: Math.floor(Date.now() / HOUR) * HOUR + 5 * 60_000 });
	laptop = await world.setup('Arthur');
	await online(laptop);
	calls = new AgentApi(laptop.engine.api);
});
afterEach(() => world.stop());

/** Past the time a person's new files are held from everyone else, their agents included. */
const pastHold = () => world.server.advance(LIMITS.holdMs + 1000);

/** Puts files in the vault, lets the laptop send them, and waits out their hold. */
async function vaultOf(files: Record<string, string | Uint8Array>): Promise<void> {
	// (A vault whose one file is a note with an embed is refused for now: that is being repaired apart from this.)
	laptop.fs.put('first.txt', 'first');
	await laptop.engine.syncNow();
	for (const [path, content] of Object.entries(files)) laptop.fs.put(path, content);
	await laptop.engine.syncNow();
	pastHold();
}

const core = (): VaultCore => world.server.core(world.vault);
const sql = (): Sql => (core() as unknown as { sql: Sql }).sql;
const asCaller = (d: TestDevice): Principal => ({ vault: world.vault, person: d.info.personId, device: d.info.deviceId });
/** One vault call as the Worker makes it, without a request around it: for the brakes, which take thousands. */
const callAs = (d: TestDevice, method: string, ...args: unknown[]) => callCore(core(), method, [asCaller(d), ...args]);
const kinds = async (made: MadeAgent) => (await calls.log(made.agent.agentId)).map((e) => e.kind);
const listed = async (made: MadeAgent) => (await calls.list()).find((a) => a.agentId === made.agent.agentId)!;
const claude = async (folders = FOLDERS, more: Parameters<typeof makeAgent>[3] = {}, keep: string[] = [], options: JoinOptions = {}): Promise<[MadeAgent, AgentDevice]> => {
	const made = await makeAgent(laptop, 'Claude', folders, more);
	return [made, await joinAgent(world, made, keep, options)];
};
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();

test('the limits of its folders hold for the files its person owns, whose own level is always edit', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', [`${EDIT}/n.md`]: 'n\n', 'Diary/a.md': 'a\n' });
	const [, agent] = await claude();
	const levels = async (path: string) => {
		const row = getFile(sql(), (await fileAt(laptop, path)).fileId)!;
		return [laptop, agent].map((d) => core().sharing.level(core().people.authorize(asCaller(d)), row));
	};
	expect(await levels('Site/readme.md')).toEqual(['edit', 'read']);
	expect(await levels(`${EDIT}/n.md`)).toEqual(['edit', 'edit']);
	expect(await levels('Diary/a.md')).toEqual(['edit', 'hidden']);
	// A mark that shares a folder (level edit) is no Private mark: it hides nothing from the agent.
	sql().run("INSERT INTO path_settings (owner, kind, target, target_key, level) VALUES (?, 'folder', 'Site', 'site', 'edit')", laptop.info.personId);
	(core().sharing as unknown as { settingCache: Map<string, unknown> }).settingCache.clear();
	expect(await levels('Site/readme.md')).toEqual(['edit', 'read']);
});

test('content is only usable by its hash when the agent can read it or brought it itself', async () => {
	const hidden = utf8.encode('photo of the diary');
	const later = utf8.encode('uploaded, never used');
	await vaultOf({ 'Diary/photo.bin': hidden, 'Site/logo.bin': 'a logo' });
	const [made, agent] = await claude();
	const hash = await sha256(hidden);
	const logo = (await fileAt(laptop, 'Site/logo.bin')).chunks![0].hash;
	const never = '0'.repeat(64);
	const missing = async (d: TestDevice, ...hashes: string[]) => (await rawAs(world, d, 'POST', 'chunks/missing', { hashes })).body.missing;
	const take = async (path: string) => {
		const chunks = [{ hash, size: hidden.length }];
		return (await commitAs(world, agent, { op: 'put', path, base: null, hash: await contentHash(chunks), size: hidden.length, mtime: 1, chunks }))[0];
	};

	// The vault has it, as its person's laptop is told; the agent hears what it would of content nobody has.
	expect(await missing(laptop, hash)).toEqual([]);
	expect(await missing(agent, logo, hash, never)).toEqual([hash, never]);
	expect(await take(`${EDIT}/photo.bin`)).toMatchObject({ ok: false, code: 'missing-chunks' });
	expect(callAs(agent, 'bundleChunks', [logo, hash, never])).toMatchObject({ ok: true, value: [6, null, null] });
	await rawAs(world, agent, 'POST', 'chunks/bundle', { hashes: [logo, hash] });
	expect(sentTo(world, agent)).toContain('a logo');
	expect(sentTo(world, agent)).not.toContain('photo of the diary');

	// Uploaded by itself: it knows the content, and any machine of the workspace may use it.
	await agent.engine.api.putChunk(hash, hidden);
	const second = await joinAgent(world, made);
	expect(await missing(second, hash)).toEqual([]);
	expect(await take(`${EDIT}/photo.bin`)).toMatchObject({ ok: true });

	// An upload that was never used is forgotten after a day, though the vault still has it from someone else.
	await agent.engine.api.putChunk(await sha256(later), later);
	await laptop.engine.api.putChunk(await sha256(later), later);
	expect(await missing(agent, await sha256(later))).toEqual([]);
	world.server.advance(DAY + HOUR);
	expect(sql().all('SELECT hash FROM agent_chunks')).toEqual([]);
	expect(await missing(agent, await sha256(later))).toEqual([await sha256(later)]);
	expect(await missing(agent, hash)).toEqual([]);
}, 30_000);

test('past its requests for the hour a workspace is refused, all its machines, and goes on in the next', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n' });
	const [made, agent] = await claude();
	const second = await joinAgent(world, made);
	const other = await joinAgent(world, await makeAgent(laptop, 'Other', FOLDERS));
	const socket = await socketOf(agent);
	const { fileId } = await fileAt(laptop, 'Site/readme.md');

	const start = core()['now']();
	let answered = 0;
	while (answered < 2 * LIMITS.agentRequestsHour && callAs(agent, 'noteHeads', []).ok) answered++;
	// The rest of the hour's requests went into joining, and saying hello.
	expect(answered).toBeGreaterThan(LIMITS.agentRequestsHour - 60);
	expect(answered).toBeLessThan(LIMITS.agentRequestsHour);

	for (const d of [agent, second]) expect(callAs(d, 'snapshot')).toEqual({ ok: false, code: 'rate-limited' });
	expect((await rawAs(world, agent, 'GET', 'snapshot')).status).toBe(429);
	expect(callAs(other, 'snapshot').ok).toBe(true);
	expect(callAs(laptop, 'snapshot').ok).toBe(true);
	// It can still find out why, give a folder back, and get a socket. Not say how far its edits got: that writes each time.
	expect((await rawAs(world, agent, 'GET', 'agents/me')).body.name).toBe('Claude');
	expect(callAs(agent, 'mark', 1)).toEqual({ ok: false, code: 'rate-limited' });
	expect(callAs(agent, 'releaseClaim', 'Site')).not.toMatchObject({ code: 'rate-limited' });
	expect((await rawAs(world, agent, 'POST', 'ticket')).status).toBe(200);
	// Over a socket the same.
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	expect(await socket.heard('error')).toMatchObject([{ code: 'rate-limited' }]);
	socket.send({ t: 'mark', n: 1 });
	expect(await socket.heard('error', 2)).toMatchObject([{ code: 'rate-limited' }, { code: 'rate-limited' }]);

	const nextHour = (Math.floor(start / HOUR) + 1) * HOUR;
	expect((await listed(made)).limitedUntil).toBe(nextHour);
	expect((await kinds(made)).filter((k) => k === 'limited')).toHaveLength(1);
	world.server.advance(HOUR);
	expect(callAs(agent, 'snapshot').ok).toBe(true);
	expect((await listed(made)).limitedUntil).toBe(null);
	// A message counts as a call does.
	const before = (core().people.agents as unknown as { calls: Map<string, { n: number }> }).calls.get(made.agent.agentId)!.n;
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	await socket.heard('opened');
	expect((core().people.agents as unknown as { calls: Map<string, { n: number }> }).calls.get(made.agent.agentId)!.n).toBe(before + 1);
}, 60_000);

test('what it asked for this hour isn’t forgotten when the vault sleeps', async () => {
	const [made, agent] = await claude();
	const ask = (vault: VaultCore, times: number) => {
		for (let i = 0; i < times; i++) callCore(vault, 'noteHeads', [asCaller(agent), []]);
	};
	const counted = (vault: VaultCore) => (vault.people.agents as unknown as { callsNow(id: string): { n: number } }).callsNow(made.agent.agentId).n;
	/** The vault as it starts again from its database, with nothing it had in memory. */
	const woken = () => new VaultCore(sql(), { conns: () => [], now: core()['now'] });

	// Written every hundred, whatever else happens, and the rest once nobody has asked for a moment (do.vault.ts).
	core().saveAgentCalls();
	const joined = counted(core());
	ask(core(), 250);
	const n = counted(core());
	expect([n, counted(woken())]).toEqual([joined + 250, joined + 200]);
	expect(core().agentCallsUnsaved()).toBe(true);
	core().saveAgentCalls();
	expect(core().agentCallsUnsaved()).toBe(false);
	const next = woken();
	expect(counted(next)).toBe(n);

	// It goes on from there, and one that was stopped still is after another sleep.
	let answered = 0;
	while (answered < 2 * LIMITS.agentRequestsHour && callCore(next, 'noteHeads', [asCaller(agent), []]).ok) answered++;
	expect(answered).toBe(LIMITS.agentRequestsHour - n);
	const again = woken();
	expect(again.agentList(asCaller(laptop))[0].limitedUntil).toBe((Math.floor(core()['now']() / HOUR) + 1) * HOUR);
	expect(callCore(again, 'snapshot', [asCaller(agent)])).toEqual({ ok: false, code: 'rate-limited' });
	expect((await kinds(made)).filter((k) => k === 'limited')).toHaveLength(1);
	world.server.advance(HOUR);
	expect(callCore(woken(), 'snapshot', [asCaller(agent)]).ok).toBe(true);
}, 60_000);

test('a request with the key counts once, also one that is answered without the vault', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n' });
	const { agent, key } = await makeAgent(laptop, 'Claude', FOLDERS);
	const calls = () => (core().people.agents as unknown as { callsNow(id: string): { n: number } }).callsNow(agent.agentId);
	const send = async (path: string, body: unknown) => {
		const before = calls().n;
		const { status, body: answer } = await raw(world, `Bearer oxw1.${agent.agentId}.${key.secret}`, 'POST', path, body);
		return [status, calls().n - before, answer] as const;
	};
	const rpc = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: 1, method, params });
	const read = rpc('tools/call', { name: 'read', arguments: { path: 'Site/readme.md' } });
	const wrong = rpc('tools/call', { name: 'read', arguments: { where: 'Site/readme.md' } });
	const all: [string, unknown, number][] = [
		['mcp', rpc('initialize', { protocolVersion: '2025-11-25' }), 200],
		['mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, 202],
		['mcp', rpc('tools/list'), 200],
		['mcp', rpc('no/such'), 200],
		['mcp', [], 400],
		['mcp', read, 200],
		['mcp', wrong, 200],
		['agent-tools/read', { path: 'Site/readme.md' }, 200],
		['agent-tools/read', { where: 'Site/readme.md' }, 400]
	];
	// The first shows the key to the vault, which counts signing in as well.
	expect((await send('mcp', read)).slice(0, 2)).toEqual([200, 2]);
	for (const [path, body, status] of all) expect([body, ...(await send(path, body)).slice(0, 2)]).toEqual([body, status, 1]);

	// Past its requests none of them is answered; a tool call says why where the agent reads it.
	calls().n = LIMITS.agentRequestsHour;
	for (const [path, body] of all) {
		const [status, , answer] = await send(path, body);
		if (body === read) expect(answer.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('too many requests') }] });
		else expect([body, status, answer?.error]).toEqual([body, 429, 'rate-limited']);
	}
}, 30_000);

test('its deletes stop after a hundred in an hour, until its person allows more', async () => {
	const [made, agent] = await claude();
	const make = (d: TestDevice, names: string[]) => {
		const ops: CommitOp[] = names.map((name) => ({ op: 'note', path: `${EDIT}/${name}.md`, update: 'AAA=', mtime: 1 }));
		const reply = callAs(d, 'commit', ops);
		if (d === laptop) pastHold();
		return (reply as { value: CommitResult[] }).value.map((r) => (r as { fileId: string }).fileId);
	};
	const remove = (ids: string[]) => {
		const reply = callAs(agent, 'commit', ids.map((fileId) => ({ op: 'delete', fileId, base: 1 })));
		return (reply as { value: CommitResult[] }).value.map((r) => (r.ok ? 'ok' : r.code));
	};
	const names = (of: string, n: number) => Array.from({ length: n }, (_, i) => `${of} ${i}`);
	const ok = (n: number) => Array(n).fill('ok');

	const theirs = make(laptop, names('theirs', 130));
	// What it made itself just before is no loss, however much of it.
	expect(remove(make(agent, names('scratch', 120)))).toEqual(ok(120));
	const own = make(agent, names('own', 3));
	expect(remove(theirs.slice(0, 100))).toEqual(ok(100));
	expect((await listed(made)).deletesHeldUntil).toBeGreaterThan(core()['now']());
	expect(await kinds(made)).not.toContain('deletes-held');
	expect(remove(theirs.slice(100, 103))).toEqual(['delete-brake', 'delete-brake', 'delete-brake']);
	expect(remove(own.slice(0, 1))).toEqual(['ok']);
	expect((await kinds(made)).filter((k) => k === 'deletes-held')).toHaveLength(1);
	expect((await fileAt(laptop, `${EDIT}/theirs 100.md`)).deleted).toBe(false);

	// The hour runs out by itself for what was deleted in it.
	world.server.advance(HOUR + 1000);
	expect((await listed(made)).deletesHeldUntil).toBe(null);
	// Its own, made over an hour ago, are files like any other by now.
	expect(remove(own.slice(1))).toEqual(ok(2));
	const more = make(laptop, names('more', 98));
	expect(remove([...more, theirs[100]])).toEqual([...ok(98), 'delete-brake']);

	// Allowed: free for an hour, and what goes in it isn't held against it after.
	await calls.allowDeletes(made.agent.agentId);
	expect((await listed(made)).deletesHeldUntil).toBe(null);
	expect(remove(theirs.slice(100))).toEqual(ok(30));
	world.server.advance(HOUR + 1000);
	expect(remove(make(laptop, names('last', 1)))).toEqual(['ok']);
	expect((await kinds(made)).filter((k) => k === 'deletes-held')).toHaveLength(2);

	// The files of a lane it opened go as they're merged: they don't count, however old.
	const lane = make(agent, names('Lane/taken', 101));
	sql().run("INSERT INTO lanes (lane_id, name, base, folder, person_id, agent_id, created) VALUES ('l', 'l', 'Site', ?, ?, ?, 0)", `${EDIT}/Lane`, laptop.info.personId, made.agent.agentId);
	world.server.advance(3 * HOUR);
	expect(remove(lane)).toEqual(ok(101));
	expect((await listed(made)).deletesHeldUntil).toBe(null);
	expect(await new AgentApi(agent.engine.api).allowDeletes(made.agent.agentId).catch((e: { code: string }) => e.code)).toBe('forbidden');
}, 60_000);

test('its machines are told when a file of its folders becomes Private or stops being it, once per change', async () => {
	await vaultOf({
		'Site/note.md': 'text ![[seen.png]]\n',
		'Site/seen.png': 'a picture',
		'Site/own.md': '---\nPrivate: true\n---\n![[kept.png]]\n',
		'Site/kept.png': 'another',
		'Site/Folder/in.md': 'in\n',
		'Diary/a.md': 'a\n'
	});
	const [, agent] = await claude();
	const trusted = await joinAgent(world, await makeAgent(laptop, 'Trusted', FOLDERS, { includePrivate: true }));
	await until(() => agent.engine.connected);
	const all = ['Site/Folder/in.md', 'Site/note.md', 'Site/seen.png'];
	expect(await sees(agent)).toEqual(all);
	const noteId = (await fileAt(laptop, 'Site/note.md')).fileId;
	const socket = await socketOf(agent);

	let at = (await agent.engine.api.changes(0)).next;
	/** Whether the agent was told to compare since the last look, and how many entries say so. */
	const told = async () => {
		const rows = sql().all("SELECT 1 FROM log WHERE action = 'scope' AND seq > ?", at).length;
		const page = await agent.engine.api.changes(at);
		at = page.next;
		return [page.rescope === true, rows];
	};
	const open = async () => {
		socket.send({ t: 'open', file: noteId, sv: 'AA==' });
		await socket.heard('opened', socket.got.filter((m) => m.t === 'opened').length + 1);
	};
	const write = async (path: string, text: string) => {
		laptop.fs.put(path, text);
		await laptop.engine.syncNow();
	};

	// By its frontmatter. Its picture goes with it, and what the agent had open is closed at once.
	await open();
	await write('Site/note.md', '---\nPrivate: true\n---\ntext ![[seen.png]]\n');
	expect(await told()).toEqual([true, 1]);
	expect(await sees(agent)).toEqual(['Site/Folder/in.md']);
	expect(await socket.heard('closed')).toMatchObject([{ file: noteId, reason: 'hidden' }]);
	await write('Site/note.md', 'text ![[seen.png]]\n');
	// Its person may only be moving that line: it opens once they have left it quiet, as it does for people.
	const quiet = () => world.server.advance(LIMITS.loosenQuietMs);
	expect([await told(), await sees(agent)]).toEqual([[false, 0], ['Site/Folder/in.md']]);
	quiet();
	expect(await told()).toEqual([true, 1]);
	expect(await sees(agent)).toEqual(all);

	// Words, or a file elsewhere: nothing to compare.
	await write('Site/note.md', 'other text #tag ![[seen.png]]\n');
	await write('Diary/a.md', '---\nPrivate: true\n---\na\n');
	expect(await told()).toEqual([false, 0]);

	// By a mark on the file, and on a folder.
	await open();
	await laptop.engine.api.setPathSetting('file', noteId, 'hidden');
	expect(await told()).toEqual([true, 1]);
	expect(await sees(agent)).toEqual(['Site/Folder/in.md']);
	await socket.heard('closed', 2);
	await laptop.engine.api.setPathSetting('file', noteId, null);
	expect([await told(), await sees(agent)]).toEqual([[false, 0], ['Site/Folder/in.md']]);
	quiet();
	expect(await told()).toEqual([true, 1]);
	await laptop.engine.api.setPathSetting('folder', 'Site/Folder', 'hidden');
	expect(await told()).toEqual([true, 1]);
	expect(await sees(agent)).toEqual(['Site/note.md', 'Site/seen.png']);
	await laptop.engine.api.setPathSetting('folder', 'Diary', 'hidden');
	expect(await told()).toEqual([false, 0]);

	// By the notes that embed a picture: one that isn't Private opens it, and the last of those going hides it.
	await write('Site/note.md', '![[seen.png]] ![[kept.png]]\n');
	expect(await told()).toEqual([false, 0]);
	quiet();
	expect(await told()).toEqual([true, 1]);
	expect(await sees(agent)).toEqual(['Site/kept.png', 'Site/note.md', 'Site/seen.png']);
	const note = await fileAt(laptop, 'Site/note.md');
	await commitAs(world, laptop, { op: 'delete', fileId: note.fileId, base: note.version });
	expect(await told()).toEqual([true, 1]);
	// Nothing Private ever embedded the other one: it's a file like any.
	expect(await sees(agent)).toEqual(['Site/seen.png']);
	// The Private note lets go of its picture: what it was in is Private, so it stays kept, also under another name.
	await write('Site/own.md', '---\nPrivate: true\n---\nno picture\n');
	await commitAs(world, laptop, await renameOp(laptop, 'Site/kept.png', 'Site/other.png'));
	expect(await sees(agent)).toEqual(['Site/seen.png']);
	expect(await told()).toEqual([false, 0]);

	// One that may see its person's Private notes had nothing to compare all along.
	expect((await trusted.engine.api.changes(0)).rescope).toBeUndefined();
}, 60_000);

test('a picture is as Private as the notes that surely embed it, whatever else has its name', async () => {
	await vaultOf({
		'Site/a/photo.png': 'one',
		'Site/b/photo.png': 'two',
		'Site/c/photo.png': 'three',
		'Site/loose.png': 'embedded nowhere',
		'Site/partly.png': 'in both',
		'Site/near.png': 'by a path from the note',
		// As a Mac's disk writes the name: the note's `é` is one character, the file's two.
		'Site/caf\u0065\u0301.png': 'split',
		'Site/Notes/secret.md': '---\nPrivate: true\n---\n![[Site/a/photo.png]] ![[c/photo.png]] ![[partly.png]] ![](../near.png) ![[CAF\u00e9.png]]\n',
		// Three files have this name: it may be any of them, so it opens none.
		'Site/open.md': '![[photo.png]] ![[Site/partly.png]]\n'
	});
	const [, agent] = await claude();
	expect(await sees(agent)).toEqual(['Site/b/photo.png', 'Site/loose.png', 'Site/open.md', 'Site/partly.png']);
});

test('what an agent opens up stays closed until its person shares it: to their other agents, and to whoever is invited later', async () => {
	await vaultOf({
		'Site/plan.md': '---\nPrivate: true\n---\nsecretplan ![[plan.png]]\n',
		'Site/plan.png': 'a drawing',
		'Site/other.md': '---\nPrivate: true\n---\n![[other.png]]\n',
		'Site/other.png': 'another',
		'Site/Quiet/in.md': 'quietwords\n',
		'Site/open.md': 'open\n',
		'Site/broken.md': '---\nPrivate: [true\n---\nhalfwords\n',
		'Site/draft.md': '#draft of it\n'
	});
	await laptop.engine.api.setPathSetting('folder', 'Site/Quiet', 'hidden');
	await laptop.engine.api.setRules([{ id: 'drafts', filter: 'file.hasTag("draft")', who: 'everyone', level: 'hidden' }]);
	const edits: AgentFolder[] = [{ path: 'Site', level: 'edit' }];
	const trusted = await joinAgent(world, await makeAgent(laptop, 'Trusted', edits, { includePrivate: true }));
	const plain = await joinAgent(world, await makeAgent(laptop, 'Plain', edits));
	const seen = ['Site/draft.md', 'Site/open.md'];
	expect(await sees(plain)).toEqual(seen);
	const at = (await plain.engine.api.changes(0)).next;
	const edit = (path: string, find: string, replace: string, by: AgentDevice = trusted) =>
		expect([path, callAs(by, 'agentTool', 'edit', { path, find, replace, all: false })]).toMatchObject([path, { ok: true, value: { done: { replaced: 1 } } }]);
	const held = async () => (await laptop.engine.api.heldFiles()).map((f) => `${f.reason} ${f.path}`);
	/** What someone invited now would get of each file. */
	const invited = () => Object.fromEntries(core().sharing.newcomerLevels().map(({ row, level }) => [row.path, level]));

	// `Private: true` taken out, a picture of a Private note put in an open one, a note moved out of a Private folder, one
	// made readable whose person's words nobody could tell, and a tag gone that a rule goes by.
	edit('Site/plan.md', 'Private: true', 'status: done');
	edit('Site/open.md', 'open', 'open ![[Site/other.png]]');
	await commitAs(world, trusted, await renameOp(laptop, 'Site/Quiet/in.md', 'Site/in.md'));
	edit('Site/broken.md', '[true', 'no');
	edit('Site/draft.md', '#draft', 'none');
	expect(await sees(plain)).toEqual(seen);
	expect((await plain.engine.api.changes(at)).rescope).toBeUndefined();
	const kept = ['Site/broken.md', 'Site/draft.md', 'Site/in.md', 'Site/other.png', 'Site/plan.md'];
	expect(await held()).toEqual(kept.map((path) => `held ${path}`));
	expect(invited()).toMatchObject({ ...Object.fromEntries(kept.map((path) => [path, 'hidden'])), 'Site/plan.png': 'hidden', 'Site/open.md': 'edit' });
	for (const word of ['secretplan', 'quietwords', 'halfwords', 'plan.md', 'in.md']) expect([word, sentTo(world, plain).includes(word)]).toEqual([word, false]);

	// Its person's typing isn't sharing it, and nor is anyone being invited. (Typed where the agent moved it to, once that is here.)
	await laptop.engine.syncNow();
	laptop.fs.put('Site/in.md', 'quietwords\nand more #tag\n');
	await laptop.engine.syncNow();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(3);
	expect([...basia.fs.files.keys()].filter((p) => p.startsWith('Site/')).sort()).toEqual(['Site/open.md']);
	expect(await sees(plain)).toEqual(seen);

	// Shared by its person: there for both, the picture in it too.
	const { fileId } = await fileAt(laptop, 'Site/plan.md');
	await laptop.engine.api.release(fileId);
	expect((await plain.engine.api.changes(at)).rescope).toBe(true);
	expect(await sees(plain)).toEqual([...seen, 'Site/plan.md', 'Site/plan.png']);
	await world.settle(3);
	expect(basia.fs.text('Site/plan.md')).toContain('secretplan');
	expect(await held()).toEqual(kept.filter((path) => path !== 'Site/plan.md').map((path) => `held ${path}`));

	// Marked Private by its person, and the mark taken off again: that is sharing it as well.
	const quiet = (await fileAt(laptop, 'Site/in.md')).fileId;
	await laptop.engine.api.setPathSetting('file', quiet, 'hidden');
	await laptop.engine.api.setPathSetting('file', quiet, null);
	expect(await held()).not.toContain('held Site/in.md');
	world.server.advance(LIMITS.loosenQuietMs);
	expect(await sees(plain)).toContain('Site/in.md');
}, 60_000);

test('a frontmatter an agent writes in pieces keeps nothing closed, in an old note or a new one', async () => {
	await vaultOf({ [`${EDIT}/notes.md`]: 'start\n' });
	const [, agent] = await claude();
	const [, second] = await claude();
	const edit = (path: string, find: string, replace: string) => expect(callAs(agent, 'agentTool', 'edit', { path, find, replace, all: false })).toMatchObject({ ok: true, value: { done: { replaced: 1 } } });
	const both = [`${EDIT}/new.md`, `${EDIT}/notes.md`];
	for (const path of both) expect(callAs(agent, 'agentTool', 'write', { path, text: '---\nstatus: [half\n---\n' }).ok).toBe(true);
	pastHold();
	expect([await sees(agent), await sees(second)]).toEqual([both, []]);
	for (const path of both) edit(path, '[half', 'whole');
	expect([await sees(agent), await sees(second)]).toEqual([both, both]);
	expect(await laptop.engine.api.heldFiles()).toEqual([]);
	expect(sql().all('SELECT * FROM kept_closed')).toEqual([]);
}, 30_000);

test('a new file waits out its hold before an agent hears of it, as it does for other people', async () => {
	await vaultOf({ 'Site/secret.md': '---\nPrivate: true\n---\nnothing yet\n', 'Site/open.md': 'open\n' });
	const [, agent] = await claude();
	const trusted = await joinAgent(world, await makeAgent(laptop, 'Trusted', FOLDERS, { includePrivate: true }));
	const before = await sees(agent);
	const at = (await agent.engine.api.changes(0)).next;
	// (A machine that reads the log from before the file finds its first entry too, as it's told now: each once here.)
	const heard = async () => [...new Set((await agent.engine.api.changes(at)).entries.map((e) => (e.action === 'hidden' ? '' : `${e.action} ${e.file.path}`)))];
	const paste = async (path: string, marker: number) => {
		const ops = [{ op: 'put', path, base: null, hash: await contentHash([]), size: 0, mtime: 1, chunks: [] }];
		expect((await rawAs(world, laptop, 'POST', 'commit', { ops, marker, markAfter: true })).body.results).toMatchObject([{ ok: true }]);
	};
	const empty = async (path: string) => {
		const ops = [{ op: 'note', path, update: 'AAA=', mtime: 1, madeEmpty: true }];
		return (await rawAs(world, laptop, 'POST', 'commit', { ops, marker: 1, markAfter: true })).body.results[0].fileId as string;
	};
	const count = core()['appliedMark'](laptop.info.deviceId) + 100;

	// Pasted into a Private note: the picture is there first, the note says so after, and the agent never hears of it.
	await paste('Site/pasted.png', count);
	await paste('Site/shared.png', count);
	expect(await sees(trusted)).toContain('Site/pasted.png');
	world.server.advance(HOUR);
	expect([await sees(agent), await heard()]).toEqual([before, []]);
	laptop.fs.put('Site/secret.md', '---\nPrivate: true\n---\n![[pasted.png]]\n');
	await laptop.engine.syncNow();
	// A note made empty: Private is written in one, plain words in the other.
	const diary = await empty('Site/Untitled.md');
	const plain = await empty('Site/Untitled 1.md');
	await laptop.engine.api.mark(count);
	await rawAs(world, laptop, 'POST', `notes/${diary}`, { update: noteOf('---\nPrivate: true\n---\ndear diary\n') });
	await rawAs(world, laptop, 'POST', `notes/${plain}`, { update: noteOf('plain words\n') });
	expect([await sees(agent), await heard()]).toEqual([before, []]);

	const socket = await socketOf(agent);
	const heads = () => socket.got.filter((m) => m.t === 'head').length;
	const were = heads();
	world.server.advance(LIMITS.newFileHoldMs + 500);
	expect(await heard()).toEqual(['put Site/shared.png']);
	await until(() => heads() > were);
	world.server.advance(LIMITS.holdMs);
	expect(await heard()).toEqual(['put Site/shared.png', 'note Site/Untitled 1.md']);
	expect(await sees(agent)).toEqual(['Site/Untitled 1.md', ...before, 'Site/shared.png'].sort());
	expect(sql().all('SELECT * FROM agent_waits')).toEqual([]);
	// What the agent makes itself is there at once.
	await commitAs(world, agent, { op: 'note', path: `${EDIT}/mine.md`, update: 'AAA=', mtime: 1 });
	expect(await sees(agent)).toContain(`${EDIT}/mine.md`);
}, 30_000);

test('its folders follow when its person renames one, what was kept from it staying kept at both places, and nothing it had at the old', async () => {
	await vaultOf({
		'Site/readme.md': 'r\n',
		'Site/Secret/plan.md': 'plan\n',
		'Site/Secret/late.md': 'late\n',
		[`${EDIT}/notes.md`]: 'n\n'
	});
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const [made, agent] = await claude([...FOLDERS, { path: 'site/secret', level: 'hidden' }]);
	const before = ['Site/Agents/Claude/notes.md', 'Site/readme.md'];
	expect(await sees(agent)).toEqual(before);
	expect((await rawAs(world, agent, 'GET', 'agents/me')).body.folders).toEqual(FOLDERS);

	// The rename of one file never arrives: it stays as hidden as it was.
	const at = (await agent.engine.api.changes(0)).next;
	const plan = await renameOp(laptop, 'Site/Secret/plan.md', 'Site/Open/plan.md');
	await commitAs(world, laptop, { op: 'folder', from: 'Site/Secret', to: 'Site/Open' }, plan);
	expect(await sees(agent)).toEqual(before);
	expect((await listed(made)).folders).toEqual([{ path: 'Site/Open', level: 'hidden' }, ...FOLDERS, { path: 'site/secret', level: 'hidden' }]);
	const page = await agent.engine.api.changes(at);
	expect([page.rescope, page.entries]).toEqual([true, []]);
	// Its last file gone, the old place stays kept: a plugin still set to that name makes the next one there.
	await commitAs(world, laptop, await renameOp(laptop, 'Site/Secret/late.md', 'Diary/late.md'));
	await commitAs(world, laptop, { op: 'note', path: 'Site/Secret/new.md', update: 'AAA=', mtime: 1 });
	pastHold();
	expect(await sees(agent)).toEqual(before);
	// Its person sees both, and may take them off.
	await calls.edit(made.agent.agentId, { folders: FOLDERS });
	const opened = ['Site/Open/plan.md', 'Site/Secret/new.md'];
	expect(await sees(agent)).toEqual([before[0], ...opened, before[1]]);
	expect(sql().all<{ folders: string }>('SELECT folders FROM agents')[0].folders).toBe(JSON.stringify(FOLDERS));

	// The whole project moves: so do both folders, the one it has to itself and its lane, and it goes on working there.
	await agent.calls.claim(EDIT);
	const lane = (await agent.calls.openLane({ name: 'try', base: 'Site' })).folder;
	const held = async () => [(await agent.calls.folders()).claims.map((c) => c.folder), (await agent.calls.lanes()).map((l) => [l.base, l.folder])];
	expect(await held()).toEqual([[EDIT], [['Site', lane]]]);
	const moves = await Promise.all(before.map((path) => renameOp(laptop, path, path.replace('Site', 'Work/Web'))));
	expect(await commitAs(world, laptop, { op: 'folder', from: 'Site', to: 'Work/Web' }, ...moves)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
	expect((await listed(made)).folders).toEqual([
		{ path: 'Work/Web', level: 'read' },
		{ path: 'Work/Web/Agents/Claude', level: 'edit' }
	]);
	// What stayed behind is the agent's no more, nor what comes there later: nothing its person sees says it still had that place.
	await commitAs(world, laptop, { op: 'note', path: `${EDIT}/later.md`, update: 'AAA=', mtime: 1 });
	pastHold();
	expect(await sees(agent)).toEqual(['Work/Web/Agents/Claude/notes.md', 'Work/Web/readme.md']);
	expect(await commitAs(world, agent, { op: 'note', path: `${EDIT}/mine.md`, update: 'AAA=', mtime: 1 })).toMatchObject([{ ok: false, code: 'forbidden' }]);
	expect(await commitAs(world, agent, { op: 'note', path: 'Work/Web/Agents/Claude/b.md', update: 'AAA=', mtime: 1 })).toMatchObject([{ ok: true }]);

	// Another person can't point it elsewhere by saying they renamed a folder.
	expect(await commitAs(world, basia, { op: 'folder', from: 'Work/Web', to: 'Elsewhere' })).toMatchObject([{ ok: true }]);
	expect((await listed(made)).folders.map((f) => f.path)).toEqual(['Work/Web', 'Work/Web/Agents/Claude']);
	expect(await held()).toEqual([['Work/Web/Agents/Claude'], [['Work/Web', lane.replace('Site', 'Work/Web')]]]);
}, 60_000);

test('its person’s plugin is told that it works, when a burst ends, and when it stops', async () => {
	const [made, agent] = await claude();
	world.server.advance(LIMITS.agentNudgeMs);
	const socket = await socketOf(laptop);
	const changed = () => socket.got.filter((m) => m.t === 'changed').length;
	/** The count once whatever was sent has arrived: an answer to a message sent after it. */
	const settled = async () => {
		const n = socket.got.filter((m) => m.t === 'error').length + 1;
		socket.send({ t: 'open', file: 'nothing', sv: 'AA==' });
		await socket.heard('error', n);
		return changed();
	};
	const write = (name: string) => commitAs(world, agent, { op: 'note', path: `${EDIT}/${name}.md`, update: 'AAA=', mtime: 1 });

	await write('a');
	expect(await settled()).toBe(1);
	await write('b');
	await write('c');
	expect(await settled()).toBe(1);
	world.server.advance(LIMITS.agentNudgeMs);
	expect(await settled()).toBe(2);
	expect((await listed(made)).working).toMatchObject([{ folder: EDIT }]);
	// Nothing more until the folder counts as left: then once, and it's no longer listed.
	world.server.advance(LIMITS.agentWorkingMs / 2);
	expect(await settled()).toBe(2);
	world.server.advance(LIMITS.agentWorkingMs / 2);
	expect(await settled()).toBe(3);
	expect((await listed(made)).working).toEqual([]);
	world.server.advance(HOUR);
	expect(await settled()).toBe(3);
	expect(sql().all("SELECT key FROM meta WHERE key LIKE 'nudge:%'")).toEqual([]);
	// The agent's own machine hears nothing of it.
	expect(sentTo(world, agent)).not.toContain('"changed"');
}, 30_000);

test('folders changed in a burst are told of though the vault slept before the last of it was sent', async () => {
	const [, agent] = await claude();
	world.server.advance(LIMITS.agentNudgeMs);
	const socket = await socketOf(agent);
	await calls.setExact('Site/Raw', true);
	await calls.setExact('Site/More', true);
	// The first is told at once, the second waits. (An answer to a message sent after it shows nothing else was sent.)
	socket.send({ t: 'open', file: 'nothing', sv: 'AA==' });
	await socket.heard('error');
	const changed = () => socket.got.filter((m) => m.t === 'changed').map((m) => m.what);
	expect(changed()).toEqual(['folders']);

	// As it wakes for its alarm: nothing in memory, the machines still connected.
	const now = core()['now']();
	let later = 0;
	const { conns } = (core() as unknown as { options: { conns(): Conn[] } }).options;
	const woken = new VaultCore(sql(), { conns, now: () => now + later });
	woken.tick();
	later = woken.nextDue()! - now;
	expect(later).toBeGreaterThan(0);
	expect(later).toBeLessThanOrEqual(LIMITS.agentNudgeMs);
	woken.tick();
	await socket.heard('changed', 2);
	expect(changed()).toEqual(['folders', 'folders']);
	expect(sql().all("SELECT key FROM meta WHERE key LIKE 'nudge:folders:%'")).toEqual([]);
}, 30_000);

test('what it was refused is written once an hour, with how often', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Diary/a.md': 'a\n' });
	const [made, agent] = await claude();
	const diary = (await fileAt(laptop, 'Diary/a.md')).fileId;
	const refused = async () => (await calls.log(made.agent.agentId)).filter((e) => e.kind === 'refused').map((e) => e.detail);
	// Reading what isn't there says nothing about it: a list can be out of date.
	expect((await rawAs(world, agent, 'GET', `files/${diary}`)).status).toBe(404);
	expect(await refused()).toEqual([]);

	const note = (path: string): CommitOp => ({ op: 'note', path, update: 'AAA=', mtime: 1 });
	await commitAs(world, agent, note('Diary/b.md'), note(`${EDIT}/fine.md`), { op: 'delete', fileId: diary, base: 1 });
	expect((await rawAs(world, agent, 'POST', `notes/${diary}`, { update: 'AAA=' })).status).toBe(404);
	expect((await rawAs(world, agent, 'GET', 'people')).status).toBe(403);
	expect(await refused()).toEqual(['4']);
	world.server.advance(HOUR + 1000);
	expect((await rawAs(world, agent, 'GET', 'people')).status).toBe(403);
	expect(await refused()).toEqual(['1', '4']);
	// A path taken, or a file that changed first, is ordinary work.
	await commitAs(world, agent, note(`${EDIT}/fine.md`));
	expect(await refused()).toEqual(['1', '4']);
}, 30_000);

test('its person reads what it did under its own name, where the files are now', async () => {
	await vaultOf({ [`${EDIT}/notes.md`]: 'start\n' });
	const [made, agent] = await claude(FOLDERS, {}, [EDIT]);
	const { fileId } = await fileAt(laptop, `${EDIT}/notes.md`);
	agent.fs.put(`${EDIT}/notes.md`, 'written by the agent\n');
	expect((await agent.engine.flush()).done).toBe(true);
	expect((await laptop.engine.api.noteVersions(fileId)).versions.map((v) => v.by)).toEqual([`agent:${made.agent.agentId}`]);
	expect((await laptop.engine.api.sharingTree()).entries.map((e) => e.path)).toContain(`${EDIT}/notes.md`);

	// A picture it made waits for the edits its machine says it still has: listed with that machine's name.
	const [picture] = (await rawAs(world, agent, 'POST', 'commit', { ops: [{ op: 'put', path: `${EDIT}/p.png`, base: null, hash: await contentHash([]), size: 0, mtime: 1, chunks: [] }], marker: 9, markAfter: true })).body.results;
	expect(picture.ok).toBe(true);
	expect((await laptop.engine.api.heldFiles()).map((f) => [f.path, f.reason, f.device])).toEqual([[`${EDIT}/p.png`, 'waiting', agent.session.agent.name === 'Claude' ? (await listed(made)).machines[0].name : '']]);

	await laptop.engine.syncNow();
	await commitAs(world, laptop, await renameOp(laptop, `${EDIT}/notes.md`, 'Diary/notes.md'));
	const { changes } = await calls.changes(made.agent.agentId);
	expect(changes.map((c) => [c.path, c.action]).sort()).toEqual([
		['Diary/notes.md', 'changed'],
		[`${EDIT}/p.png`, 'new']
	]);
}, 30_000);

test('a folder it may only read from now on: its edits are refused at once and kept on its disk', async () => {
	await vaultOf({ [`${EDIT}/notes.md`]: 'start\n' });
	const [made, agent] = await claude(FOLDERS, {}, [EDIT]);
	const { fileId } = await fileAt(laptop, `${EDIT}/notes.md`);
	const socket = await socketOf(agent);
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	expect(await socket.heard('opened')).toMatchObject([{ level: 'edit' }]);

	await calls.edit(made.agent.agentId, { folders: [{ path: 'Site', level: 'read' }] });
	socket.send(encodeFrame({ type: FRAME.update, file: fileId, payload: fromBase64(noteOf('typed on')) }));
	expect(await socket.heard('error')).toMatchObject([{ code: 'forbidden', file: fileId }]);
	agent.fs.put(`${EDIT}/notes.md`, 'start\nand more\n');
	await agent.engine.syncNow();
	expect(agent.fs.text(`.oxidian/unsaved/${EDIT}/notes.md`)).toBe('start\nand more\n');
	expect(agent.fs.text(`${EDIT}/notes.md`)).toBe('start\n');
	await laptop.engine.syncNow();
	expect(laptop.fs.text(`${EDIT}/notes.md`)).toBe('start\n');

	// Given another folder instead: the note it has open closes at once.
	await calls.edit(made.agent.agentId, { folders: [{ path: 'Elsewhere', level: 'edit' }] });
	expect(await socket.heard('closed')).toMatchObject([{ file: fileId, reason: 'hidden' }]);
}, 30_000);

test('the machine single requests share belongs to one key: a new key makes another', async () => {
	const { agent, key } = await makeAgent(laptop, 'Claude', FOLDERS);
	const info = { tools: true, name: 'Agent tools' };
	const signIn = async (secret: string) => core().agentSignIn(agent.agentId, await sha256(utf8.encode(secret)), info);
	const old = await signIn(key.secret);
	expect((await signIn(key.secret)).device).toBe(old.device);
	expect((await calls.list())[0].machines).toHaveLength(1);
	const next = (await calls.newKey(agent.agentId)).key.split('.')[2];
	const now = await signIn(next);
	expect(now.device).not.toBe(old.device);
	// Whoever still remembers the old machine isn't let back in by the new one having joined.
	expect(callCore(core(), 'snapshot', [{ vault: world.vault, person: old.person, device: old.device }])).toEqual({ ok: false, code: 'unauthorized' });
	expect(callCore(core(), 'snapshot', [{ vault: world.vault, person: now.person, device: now.device }]).ok).toBe(true);
});

test('a note stays with an agent halfway through writing its frontmatter, and goes when its person’s can’t be read', async () => {
	await vaultOf({ [`${EDIT}/notes.md`]: 'start\n', [`${EDIT}/theirs.md`]: 'theirs\n' });
	const [, agent] = await claude();
	const at = (await agent.engine.api.changes(0)).next;
	const broken = '---\nstatus: [half\n---\n';
	expect(callAs(agent, 'agentTool', 'write', { path: `${EDIT}/notes.md`, text: broken }).ok).toBe(true);
	expect(await sees(agent)).toEqual([`${EDIT}/notes.md`, `${EDIT}/theirs.md`]);
	expect((await agent.engine.api.changes(at)).rescope).toBeUndefined();
	laptop.fs.put(`${EDIT}/theirs.md`, broken);
	await laptop.engine.syncNow();
	expect(await sees(agent)).toEqual([`${EDIT}/notes.md`]);
	expect((await agent.engine.api.changes(at)).rescope).toBe(true);
}, 30_000);

test('its changes are listed whole over pages, and a note rewritten at once is one of them, its old text kept', async () => {
	await vaultOf({ [`${EDIT}/long.md`]: 'the old text\n' });
	const [made, agent] = await claude();
	const { fileId } = await fileAt(laptop, `${EDIT}/long.md`);
	const long = 'a line of the new text\n'.repeat(60_000);
	(core() as unknown as { setNoteText(p: Principal, fileId: string, text: string): void }).setNoteText(asCaller(agent), fileId, long);
	expect((await calls.changes(made.agent.agentId)).changes).toMatchObject([{ fileId, action: 'changed' }]);
	const { versions } = await laptop.engine.api.noteVersions(fileId);
	expect(versions.map((v) => v.by)).toEqual([`agent:${made.agent.agentId}`]);
	expect((await laptop.engine.api.noteVersion(fileId, versions[0].n)).text).toBe('the old text\n');

	// Files changed in one commit have one time: a page never ends in the middle of them.
	const total = LIMITS.agentPage + 100;
	for (let i = 0; i < total; i++)
		sql().run("INSERT INTO agent_files (agent_id, file_id, action, path, first_at, last_at) VALUES (?, ?, 'changed', 'x.md', 1, ?)", made.agent.agentId, `f${i}`, i < 10 ? 2000 : 1000);
	const listedIds: string[] = [];
	for (let before: number | undefined; ; ) {
		const page = await calls.changes(made.agent.agentId, before);
		listedIds.push(...page.changes.map((c) => c.fileId));
		if (page.next === undefined) break;
		before = page.next;
	}
	expect(listedIds).toHaveLength(total + 1);
	expect(new Set(listedIds).size).toBe(total + 1);
}, 30_000);

test('given more time after it ran out, a workspace’s machines compare what they have', async () => {
	await vaultOf({ 'Site/readme.md': 'r\n', 'Site/other.md': 'o\n', 'Site/Secret/plan.md': 'plan\n' });
	const [made, agent] = await claude([...FOLDERS, { path: 'Site/Secret', level: 'hidden' }], { days: 1 });
	const at = (await agent.engine.api.changes(0)).next;
	await calls.edit(made.agent.agentId, { name: 'Still Claude' });
	expect((await agent.engine.api.changes(at)).rescope).toBeUndefined();
	world.server.advance(DAY + HOUR);
	expect((await rawAs(world, agent, 'GET', `changes?since=${at}`)).body).toEqual({ error: 'agent-ended' });
	// A note becomes Private meanwhile, which a workspace that has run out isn't told.
	laptop.fs.put('Site/readme.md', '---\nPrivate: true\n---\nr\n');
	await laptop.engine.syncNow();
	await calls.edit(made.agent.agentId, { days: 1 });
	agent.engine.api.tryKeyAgain();
	expect((await agent.engine.api.changes(at)).rescope).toBe(true);
	expect(await sees(agent)).toEqual(['Site/other.md']);

	// The folder kept from it is renamed while it has run out again: kept from it all the same.
	world.server.advance(DAY + HOUR);
	await commitAs(world, laptop, { op: 'folder', from: 'Site/Secret', to: 'Site/Open' }, await renameOp(laptop, 'Site/Secret/plan.md', 'Site/Open/plan.md'));
	await calls.edit(made.agent.agentId, { days: 5 });
	agent.engine.api.tryKeyAgain();
	expect(await sees(agent)).toEqual(['Site/other.md']);
}, 30_000);

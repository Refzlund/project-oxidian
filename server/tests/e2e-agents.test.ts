import { afterEach, expect, test } from 'bun:test';
import { sha256 } from '@oxidian/content';
import { AgentApi, joinWorkspace } from '@oxidian/sync-client';
import { textOf, Y } from '@oxidian/notes';
import { encodeFrame, FRAME, LIMITS, utf8 } from '@oxidian/protocol';
import { AGENT_METHODS, callCore, RPC_METHODS } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { joinAgent, makeAgent, noteOf, raw, rawAs, socketOf, type AgentDevice } from './agent-harness';
import { offline, online, snapshot, until, World, type TestDevice } from './harness';

/**
 * An agent's workspace, end to end against the real router and vault: joining with nothing, what it may see and change
 * over every way in, its key's life, and that nothing it does opens a file to others.
 */
let world: World;
afterEach(() => world.stop());

/** A laptop with a project the agent may read, a folder in it the agent may edit, and things that aren't its to see. */
async function vaultWithProject(): Promise<TestDevice> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	laptop.fs.put('Site/readme.md', '# Site\n');
	laptop.fs.put('Site/plan.md', '---\nPrivate: true\n---\nmine alone\n');
	laptop.fs.put('Site/logo.png', new Uint8Array([1, 2, 3, 4]));
	laptop.fs.put('Site/prod.pem', 'cert');
	laptop.fs.put('Site/Agents/Claude/notes.md', 'start\n');
	laptop.fs.put('Diary/monday.md', 'secret diary words\n');
	laptop.fs.put('.obsidian/app.json', '{}');
	laptop.fs.put('.obsidian/plugins/x/main.js', 'code');
	await world.settle();
	return laptop;
}

const FOLDERS = [
	{ path: 'Site', level: 'read' as const },
	{ path: 'Site/Agents/Claude', level: 'edit' as const }
];

/** What is on a machine's disk, less the engine's own mark. */
const filesOn = (d: TestDevice) => Object.fromEntries(Object.entries(snapshot(d.fs)).filter(([path]) => path !== '.oxidian/folder-id'));
const seenBy = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => `${f.path} ${f.level}`).sort();

test('an agent joins with nothing, fetches what it asks for, and its work reaches its person live', async () => {
	const laptop = await vaultWithProject();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	await world.settle();
	expect(filesOn(agent)).toEqual({});

	await agent.engine.setDeviceMode('Site/Agents/Claude', 'keep');
	expect(filesOn(agent)).toEqual({ 'Site/Agents/Claude/notes.md': 'start\n' });
	await agent.engine.setDeviceMode('Site/readme.md', 'keep');
	expect(Object.keys(filesOn(agent))).toEqual(['Site/Agents/Claude/notes.md', 'Site/readme.md']);

	agent.fs.put('Site/Agents/Claude/result.md', 'done\n');
	agent.fs.put('Site/Agents/Claude/data.csv', 'a,b\n');
	agent.fs.put('Site/Agents/Claude/notes.md', 'start\nand more\n');
	expect(await agent.engine.flush()).toMatchObject({ done: true, stopped: null });
	await until(() => laptop.fs.text('Site/Agents/Claude/result.md') === 'done\n' && laptop.fs.text('Site/Agents/Claude/notes.md') === 'start\nand more\n');
	expect(laptop.fs.text('Site/Agents/Claude/data.csv')).toBe('a,b\n');

	const [listed] = await new AgentApi(laptop.engine.api).list();
	expect(listed).toMatchObject({ name: 'Claude', unseen: 3, ended: null, working: [{ folder: 'Site/Agents/Claude' }] });
	expect(listed.machines).toHaveLength(1);
});

test('the machine goes away; a new one joins with the same key and carries on', async () => {
	const laptop = await vaultWithProject();
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const first = await joinAgent(world, made, ['Site/Agents/Claude']);
	first.fs.put('Site/Agents/Claude/half.md', 'half done\n');
	expect((await first.engine.flush()).done).toBe(true);
	await offline(first);

	const second = await joinAgent(world, made, ['Site/Agents/Claude']);
	await second.engine.syncNow();
	expect(second.fs.text('Site/Agents/Claude/half.md')).toBe('half done\n');
	expect(second.info.deviceId).not.toBe(first.info.deviceId);
	const [listed] = await new AgentApi(laptop.engine.api).list();
	expect(listed.machines.map((m) => m.name).sort()).toEqual(['cloud-1', 'cloud-2']);
});

test('it sees its folders’ files and nothing else, over every route that reads', async () => {
	const laptop = await vaultWithProject();
	const all = (await laptop.engine.api.snapshot()).files;
	const idOf = (path: string) => all.find((f) => f.path === path)!.fileId;
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));

	expect(await seenBy(agent)).toEqual(['Site/Agents/Claude/notes.md edit', 'Site/logo.png read', 'Site/readme.md read']);
	const log = (await agent.engine.api.changes(0)).entries.map((e) => (e.action === 'hidden' ? e.path : e.file.path));
	expect([...new Set(log)].sort()).toEqual(['Site/Agents/Claude/notes.md', 'Site/logo.png', 'Site/readme.md']);

	const diary = idOf('Diary/monday.md');
	const plan = idOf('Site/plan.md');
	const pem = all.find((f) => f.path === 'Site/prod.pem')!;
	for (const id of [diary, plan, pem.fileId, idOf('.obsidian/app.json'), idOf('.obsidian/plugins/x/main.js')]) {
		expect((await rawAs(world, agent, 'GET', `files/${id}`)).status).toBe(404);
		expect((await rawAs(world, agent, 'GET', `notes/${id}`)).status).toBe(404);
		expect((await rawAs(world, agent, 'GET', `notes/${id}/layout`)).status).toBe(404);
	}
	expect((await rawAs(world, agent, 'POST', 'notes/heads', { ids: [diary, plan] })).body).toEqual({ heads: [] });
	expect((await rawAs(world, agent, 'POST', 'notes/texts', { ids: [diary, plan] })).body.missing.sort()).toEqual([diary, plan].sort());
	expect((await rawAs(world, agent, 'GET', `chunks/${pem.chunks![0].hash}`)).status).toBe(404);
	expect((await rawAs(world, agent, 'GET', 'notes/find?q=')).body.notes.map((n: { path: string }) => n.path)).toEqual(['Site/Agents/Claude/notes.md', 'Site/readme.md']);

	const heard = new TextDecoder().decode(Buffer.concat(world.server.sentToDevice(agent.info.deviceId)));
	for (const word of ['Diary', 'diary', 'plan.md', 'prod.pem', '.obsidian', 'mine alone']) expect([word, heard.includes(word)]).toEqual([word, false]);
});

test('an earlier version of its person’s file is not readable by hash', async () => {
	const laptop = await vaultWithProject();
	const before = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/prod.pem')!.chunks![0].hash;
	laptop.fs.put('Site/prod.pem', 'another cert');
	await laptop.engine.syncNow();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	expect((await rawAs(world, laptop, 'GET', `chunks/${before}`)).status).toBe(200);
	expect((await rawAs(world, agent, 'GET', `chunks/${before}`)).status).toBe(404);
});

test('it changes files only in the folders it may edit, and never a hidden or a login file', async () => {
	const laptop = await vaultWithProject();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	const files = (await laptop.engine.api.snapshot()).files;
	const readme = files.find((f) => f.path === 'Site/readme.md')!;
	const notes = files.find((f) => f.path === 'Site/Agents/Claude/notes.md')!;
	const commit = async (op: object) => (await rawAs(world, agent, 'POST', 'commit', { ops: [op] })).body.results[0];
	const note = (path: string) => commit({ op: 'note', path, update: 'AAA=', mtime: 1 });

	for (const path of ['Site/new.md', 'Diary/new.md', 'top.md', 'Site/Agents/Claude/con.md', 'Site/Agents/Claude/.hidden/a.md']) expect([path, await note(path)]).toMatchObject([path, { ok: false, code: 'forbidden' }]);
	const put = (path: string) => commit({ op: 'put', path, base: null, hash: EMPTY, size: 0, mtime: 1, chunks: [] });
	for (const path of ['Site/Agents/Claude/.env', 'Site/Agents/Claude/id_rsa', '.obsidian/plugins/x/data.json', '.obsidian/snippets/a.css', '.trash/x.png']) {
		expect([path, await put(path)]).toMatchObject([path, { ok: false, code: 'forbidden' }]);
	}
	expect(await commit({ op: 'delete', fileId: readme.fileId, base: readme.version })).toMatchObject({ ok: false, code: 'forbidden' });
	expect(await commit({ op: 'rename', fileId: notes.fileId, to: 'Site/notes.md', base: notes.version })).toMatchObject({ ok: false, code: 'forbidden' });
	expect(await commit({ op: 'folder', from: 'Site', to: 'Elsewhere' })).toMatchObject({ ok: false, code: 'forbidden' });
	expect((await rawAs(world, agent, 'POST', `notes/${readme.fileId}`, { update: noteOf('its words') })).status).toBe(403);
	expect(await note('Site/Agents/Claude/ok.md')).toMatchObject({ ok: true });
	expect(await put('Site/Agents/Claude/ok.txt')).toMatchObject({ ok: true });
});

test('every vault method that isn’t listed for agents is refused, those of a phone included', async () => {
	const laptop = await vaultWithProject();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	const p = { vault: world.vault, person: agent.info.personId, device: agent.info.deviceId };
	const open = ['setup', 'claim', 'deviceKey', 'removal', 'peekInvite', 'joinPluginFile', 'joinFolders', 'signedIn', 'agentSignIn'];
	const others = RPC_METHODS.filter((m) => !AGENT_METHODS.has(m) && !open.includes(m) && m !== 'setBaseFacts');
	expect(others.length).toBeGreaterThan(40);
	for (const method of others) expect([method, callCore(world.server.core(world.vault), method, [p])]).toEqual([method, { ok: false, code: 'forbidden' }]);
	expect((await rawAs(world, agent, 'POST', 'invites', { kind: 'device' })).status).toBe(403);
	expect((await rawAs(world, agent, 'POST', 'rules', { rules: [] })).status).toBe(403);
	expect((await rawAs(world, agent, 'POST', 'agents', { name: 'B', folders: FOLDERS })).status).toBe(403);
});

test('an edit of its that gets no answer, as it builds on one that was too large, is over all the same: what others write next isn\'t counted as its', async () => {
	const laptop = await vaultWithProject();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	const { fileId } = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Site/Agents/Claude/notes.md')!;
	const core = world.server.core(world.vault);
	const take = core.message.bind(core);
	/** Whose message the server still thinks it answers, after each one it took. */
	const after: unknown[] = [];
	core.message = (...args: Parameters<typeof take>) => {
		take(...args);
		after.push((core as unknown as { answering: unknown }).answering);
	};
	const socket = await socketOf(agent);
	socket.send({ t: 'open', file: fileId, sv: 'AA==' });
	await socket.heard('opened');

	const doc = new Y.Doc();
	doc.on('update', (payload: Uint8Array) => socket.send(encodeFrame({ type: FRAME.update, file: fileId, payload })));
	const before = after.length;
	textOf(doc).insert(0, 'y'.repeat(LIMITS.segmentHardCap));
	textOf(doc).insert(0, 'more');
	await until(() => after.length === before + 2, 10_000);
	expect(after.slice(before)).toEqual([null, null]);
	expect(await socket.heard('error')).toMatchObject([{ code: 'too-large', file: fileId }]);
	socket.close();
});

test('over the socket it may only follow and edit its notes', async () => {
	const laptop = await vaultWithProject();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS), ['Site']);
	await until(() => agent.engine.connected);
	// Something only its person's own devices are told: a device joined as them with their recovery link.
	const { code } = await laptop.engine.api.createRecovery();
	await world.join(code, 'Arthur again', 'found laptop');
	await until(() => laptop.events.some((e) => e.type === 'notice'));
	const diary = (await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Diary/monday.md')!.fileId;
	const answers = await onSocket(agent, [
		{ t: 'open', file: diary, sv: 'AA==' },
		{ t: 'open', file: diary, sv: 'AA==', presence: true },
		{ t: 'subscribe', sub: { id: 'all', filter: 'true', text: true } }
	]);
	expect(answers.filter((m) => m.t !== 'head')).toMatchObject([
		{ t: 'welcome', notices: [] },
		{ t: 'error', code: 'not-found' },
		{ t: 'error', code: 'not-found' },
		{ t: 'error', code: 'forbidden' }
	]);
	expect(agent.events.filter((e) => e.type === 'notice')).toEqual([]);
});

test('an agent closing its person’s new note doesn’t end the wait before others get it', async () => {
	const laptop = await vaultWithProject();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS));
	const [made] = await laptop.engine.api.commit([{ op: 'note', path: 'Site/idea.md', update: 'AAA=', mtime: 1, madeEmpty: true }], 0);
	const file = made.ok ? made.fileId : '';
	await onSocket(agent, [
		{ t: 'open', file, sv: 'AA==' },
		{ t: 'close', file, left: true },
		{ t: 'open', file: 'nothing', sv: 'AA==' }
	], 3);
	expect((await rawAs(world, basia, 'GET', `files/${file}`)).status).toBe(404);
	world.server.advance(31_000);
	expect((await rawAs(world, basia, 'GET', `files/${file}`)).status).toBe(200);
});

test('its key: a wrong one, a new one, and the end', async () => {
	const laptop = await vaultWithProject();
	const calls = new AgentApi(laptop.engine.api);
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await joinAgent(world, made, ['Site']);
	// Its first pass is over before its key goes.
	await agent.engine.syncNow();
	const login = { server: world.server.url, vault: world.vault, key: made.key };
	const join = (key = made.key) => joinWorkspace(fetch, { ...login, key }, { name: 'box' }).then(() => 'joined', (e: { code: string }) => e.code);

	expect(await join({ ...made.key, secret: 'x'.repeat(43) })).toBe('unauthorized');
	expect(await join({ ...made.key, agentId: 'nobodyknows1' })).toBe('unauthorized');
	expect(await join()).toBe('joined');

	const held = `Bearer ${await (agent.engine.api as unknown as { session(): Promise<string> }).session()}`;
	expect((await raw(world, held, 'GET', 'snapshot')).status).toBe(200);
	const next = await calls.newKey(made.agent.agentId);
	expect(next.agent.machines).toEqual([]);
	expect(await join()).toBe('unauthorized');
	// The session it still holds stops too, not only its next sign-in.
	expect(await raw(world, held, 'GET', 'snapshot')).toEqual({ status: 401, body: { error: 'unauthorized' } });
	await until(() => !agent.engine.connected);

	const key = { agentId: made.key.agentId, secret: next.key.split('.')[2] };
	expect(await join(key)).toBe('joined');
	await calls.end(made.agent.agentId);
	expect(await join(key)).toBe('agent-ended');
	expect(await join()).toBe('unauthorized');
	expect((await calls.list())[0].ended).toBeGreaterThan(0);
	expect((await calls.log(made.agent.agentId)).map((e) => e.kind)).toEqual(['ended', 'joined', 'new-key', 'joined', 'joined', 'made']);
});

test('it stops when its time is up, and when its person is removed', async () => {
	const laptop = await vaultWithProject();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	basia.fs.put('Hers/a.md', 'a\n');
	await world.settle();
	const short = await joinAgent(world, await makeAgent(laptop, 'Short', FOLDERS, { days: 1 }));
	const hers = await joinAgent(world, await makeAgent(basia, 'Hers', [{ path: '', level: 'edit' }]));
	expect((await rawAs(world, short, 'GET', 'snapshot')).status).toBe(200);
	world.server.advance(25 * 3_600_000);
	expect((await rawAs(world, short, 'GET', 'snapshot')).body).toEqual({ error: 'agent-ended' });
	expect((await rawAs(world, hers, 'GET', 'snapshot')).status).toBe(200);
	await laptop.engine.api.removePerson(basia.info.personId);
	expect((await rawAs(world, hers, 'GET', 'snapshot')).body).toEqual({ error: 'unauthorized' });
});

test('the key is nowhere in the vault’s database, and a machine is no device of its person’s', async () => {
	const laptop = await vaultWithProject();
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await joinAgent(world, made);
	const sql = (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
	const dump = sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => JSON.stringify(sql.all(`SELECT * FROM ${t.name}`)));
	expect(dump.join('\n')).not.toContain(made.key.secret);
	expect(dump.join('\n')).toContain(await sha256(utf8.encode(made.key.secret)));
	// A server from before agents looks machines up in `devices` alone, and refuses one it doesn't find.
	expect(sql.all('SELECT 1 FROM devices WHERE device_id = ?', agent.info.deviceId)).toEqual([]);
	expect((await laptop.engine.api.people()).devices).toHaveLength(1);
	expect((await raw(world, null, 'GET', 'agents')).status).toBe(401);
});

test('what an agent changes never opens a file to other people', async () => {
	const laptop = await vaultWithProject();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	laptop.fs.put('Site/Agents/Claude/draft.md', '---\nPrivate: true\n---\ntext\n');
	laptop.fs.put('Site/Agents/Claude/diary.md', '---\nPrivate: true\n---\n![[holiday.png]]\n');
	laptop.fs.put('Site/Agents/Claude/holiday.png', 'a picture');
	await world.settle();
	expect(basia.fs.text('Site/Agents/Claude/draft.md')).toBeUndefined();

	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true }), ['Site/Agents/Claude']);
	agent.fs.put('Site/Agents/Claude/draft.md', 'text for all\n');
	// A private picture in a new note of its own, whose first wait ends later, with nobody's change.
	agent.fs.put('Site/Agents/Claude/shared.md', 'hello ![[holiday.png]]\n');
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle(6);
	expect(laptop.fs.text('Site/Agents/Claude/draft.md')).toBe('text for all\n');
	expect(basia.fs.text('Site/Agents/Claude/draft.md')).toBeUndefined();
	// A file it made itself is shared as its person's new files are.
	expect(basia.fs.text('Site/Agents/Claude/shared.md')).toBe('hello ![[holiday.png]]\n');
	expect(basia.fs.text('Site/Agents/Claude/holiday.png')).toBeUndefined();
	expect((await laptop.engine.api.heldFiles()).map((f) => [f.path, f.reason])).toEqual([['Site/Agents/Claude/draft.md', 'held'], ['Site/Agents/Claude/holiday.png', 'held']]);
});

test('what an agent opens in a vault nobody else is in yet stays closed to whoever is invited later, until its person shares it', async () => {
	const laptop = await vaultWithProject();
	const priv = (words: string) => `---\nPrivate: true\n---\n${words}\n`;
	laptop.fs.put('Site/Agents/Claude/taken out.md', priv('one'));
	laptop.fs.put('Site/Agents/Claude/put back.md', priv('two'));
	laptop.fs.put('Site/Agents/Claude/shows.md', `${priv('three')}![[photo.png]]\n`);
	laptop.fs.put('Site/Agents/Claude/photo.png', 'a picture');
	laptop.fs.put('Site/Agents/Claude/plain.md', '---\nstatus: draft\n---\nfour\n');
	await world.settle();
	const agent = await joinAgent(world, await makeAgent(laptop, 'Claude', FOLDERS, { includePrivate: true }), ['Site/Agents/Claude']);
	const write = async (path: string, text: string) => {
		agent.fs.put(`Site/Agents/Claude/${path}`, text);
		expect((await agent.engine.flush()).done).toBe(true);
	};
	await write('taken out.md', 'one, for all\n');
	// Halfway through a frontmatter: nobody can tell, so what was Private stays closed, and what wasn't stays open.
	await write('put back.md', '---\nPrivate: [\n---\ntwo\n');
	await write('plain.md', '---\nstatus: [\n---\nfour\n');
	await write('put back.md', priv('two again'));
	await write('plain.md', '---\nstatus: done\n---\nfour\n');
	// Its own new picture in its own new note is shared; its person's private one isn't, though both are in that note.
	agent.fs.put('Site/Agents/Claude/chart.png', 'a chart');
	await write('gallery.md', '![[photo.png]] ![[chart.png]]\n');
	await world.settle(6);

	const held = async () => (await laptop.engine.api.heldFiles()).filter((f) => f.reason === 'held');
	expect((await held()).map((f) => f.path)).toEqual(['Site/Agents/Claude/photo.png', 'Site/Agents/Claude/taken out.md']);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(6);
	const theirs = () => Object.keys(filesOn(basia)).filter((p) => p.startsWith('Site/Agents/')).map((p) => p.slice('Site/Agents/Claude/'.length));
	const OPEN = ['chart.png', 'gallery.md', 'notes.md', 'plain.md'];
	expect(theirs()).toEqual(OPEN);

	// Shared by its person, it opens; and a note they made not Private themselves needs no more than that.
	for (const f of await held()) await laptop.engine.api.release(f.fileId);
	laptop.fs.put('Site/Agents/Claude/put back.md', 'two, by Arthur\n');
	await laptop.engine.syncNow();
	await world.settle(6);
	expect(theirs()).toEqual([...OPEN, 'photo.png', 'put back.md', 'taken out.md'].sort());
});

test('files leaving and entering its folders, and its folders changing', async () => {
	const laptop = await vaultWithProject();
	const calls = new AgentApi(laptop.engine.api);
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const agent = await joinAgent(world, made, ['Site']);
	await agent.engine.syncNow();
	const at = (await agent.engine.api.changes(0)).next;
	const files = (await laptop.engine.api.snapshot()).files;
	const readme = files.find((f) => f.path === 'Site/readme.md')!;
	const diary = files.find((f) => f.path === 'Diary/monday.md')!;
	await laptop.engine.api.commit([
		{ op: 'rename', fileId: readme.fileId, to: 'Diary/readme.md', base: readme.version },
		{ op: 'rename', fileId: diary.fileId, to: 'Site/monday.md', base: diary.version }
	]);
	const { entries, rescope } = await agent.engine.api.changes(at);
	// What left isn't named, by a path or an id: its machines compare (`Files.agentChanges`).
	expect(rescope).toBe(true);
	expect(JSON.stringify(entries)).not.toContain(readme.fileId);
	expect(entries.map((e) => (e.action === 'hidden' ? [e.action] : [e.action, e.file.path]))).toEqual([['note', 'Site/monday.md']]);
	expect(JSON.stringify(entries)).not.toContain('Diary');
	await agent.engine.syncNow();
	expect(Object.keys(filesOn(agent))).toEqual(['Site/Agents/Claude/notes.md', 'Site/logo.png', 'Site/monday.md']);

	const from = (await agent.engine.api.changes(at)).next;
	await calls.edit(made.agent.agentId, { folders: [{ path: 'Site/Agents/Claude', level: 'edit' }] });
	expect((await agent.engine.api.changes(from)).rescope).toBe(true);
	expect(await seenBy(agent)).toEqual(['Site/Agents/Claude/notes.md edit']);
	// Its person's own devices are told nothing of it.
	expect((await laptop.engine.api.changes(from)).entries).toEqual([]);
});

test('an admin may end another person’s agent, but isn’t shown its folders', async () => {
	const laptop = await vaultWithProject();
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const { agent } = await makeAgent(basia, 'Hers', [{ path: 'Hidden project', level: 'edit' }]);
	const admin = new AgentApi(laptop.engine.api);
	expect((await admin.list()).map((a) => [a.name, a.folders])).toEqual([['Hers', []]]);
	expect(await admin.changes(agent.agentId).catch((e: { code: string }) => e.code)).toBe('not-found');
	expect(await admin.newKey(agent.agentId).catch((e: { code: string }) => e.code)).toBe('not-found');
	const mine = await makeAgent(laptop, 'Mine', FOLDERS);
	expect(await new AgentApi(basia.engine.api).end(mine.agent.agentId).catch((e: { code: string }) => e.code)).toBe('not-found');
	await admin.end(agent.agentId);
	expect((await new AgentApi(basia.engine.api).list())[0].ended).toBeGreaterThan(0);
});

/** SHA-256 of a file's content hash with no chunks, as `contentHash([])` makes it. */
const EMPTY = await (await import('@oxidian/content')).contentHash([]);

/**
 * Opens a socket of its own as an agent's machine, sends `messages` after hello, and returns every JSON answer once
 * `answers` of them came (the welcome, and one per message unless said otherwise).
 */
async function onSocket(agent: AgentDevice, messages: object[], answers = messages.length + 1): Promise<{ t: string; code?: string; notices?: unknown[] }[]> {
	const ws = new WebSocket(agent.engine.api.socketUrl(await agent.engine.api.ticket()));
	const got: { t: string }[] = [];
	ws.onmessage = (ev) => {
		if (typeof ev.data === 'string') got.push(JSON.parse(ev.data));
	};
	await new Promise((resolve) => (ws.onopen = resolve));
	for (const m of [{ t: 'hello', v: 1 }, ...messages]) ws.send(JSON.stringify(m));
	await until(() => got.filter((m) => m.t !== 'head').length >= answers);
	ws.close();
	return got;
}

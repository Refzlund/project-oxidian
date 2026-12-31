import { afterEach, expect, test } from 'bun:test';
import { contentHash, hashChunk } from '@oxidian/content';
import { AgentApi, joinWorkspace } from '@oxidian/sync-client';
import { utf8, type AgentFolder, type AgentTool, type CommitOp, type CommitResult } from '@oxidian/protocol';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, rawAs, renameOp, sentTo, type AgentDevice, type MadeAgent } from './agent-harness';
import { online, World, type JoinOptions, type TestDevice } from './harness';

/**
 * Hidden folders a person chose for an access: what opens, what stays shut, over every way in, and that it's taken back at
 * once. The rule on names itself is tested in `@oxidian/paths`.
 */
let world: World;
let laptop: TestDevice;
afterEach(() => world.stop());

const FOLDERS: AgentFolder[] = [
	{ path: 'Site', level: 'edit' },
	{ path: 'Docs', level: 'read' }
];
const FILES: Record<string, string> = {
	'Site/readme.md': '# Site\n',
	'Site/.scratch/plan.md': 'a plan\n',
	'Site/.scratch/.gitignore': 'dist\n',
	'Site/.scratch/.cache/x.txt': 'cached\n',
	'Docs/.scratch/tips.txt': 'tips\n',
	// None of these is ever the agent's; each holds the word.
	'Site/.scratch/.env': 'hush\n',
	'Site/.scratch/auth.json': '"hush"\n',
	'Site/.scratch/.ssh/config': 'hush\n',
	'Site/.scratch/mine.md': '---\nPrivate: true\n---\nhush\n',
	'Site/.other/note.md': 'hush\n',
	'Site/.hidden.txt': 'hush\n',
	'Home/.scratch/diary.md': 'hush\n',
	'.scratch/top.md': 'hush\n',
	'.obsidian/app.json': '{"hush":1}'
};
/** What an access that may use `.scratch` sees of those. */
const OPEN = ['Docs/.scratch/tips.txt read', 'Site/.scratch/.cache/x.txt edit', 'Site/.scratch/.gitignore edit', 'Site/.scratch/plan.md edit', 'Site/readme.md edit'];

async function start(files = FILES): Promise<void> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await world.settle();
	world.server.advance(31_000);
}

const join = (made: MadeAgent, keep: string[] = [], options: JoinOptions & { hidden?: boolean } = {}): Promise<AgentDevice> => joinAgent(world, made, keep, { hidden: true, ...options });
const as = (d: TestDevice) => new AgentApi(d.engine.api);
const seenBy = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => `${f.path} ${f.level}`).sort();
const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
/** What became of each; one answer when the request was refused as a whole, for a path that is none. */
const said = (results: CommitResult[] | undefined) => (results ?? [{ ok: false as const, code: 'refused' }]).map((r) => (r.ok ? 'ok' : r.code));
const newNote = (path: string, text = 'x\n'): CommitOp => ({ op: 'note', path, update: noteOf(text), mtime: 1 });
const kinds = async (d: TestDevice, folder: string) => Object.fromEntries((await d.engine.api.snapshot()).files.filter((f) => f.path.startsWith(`${folder}/`)).map((f) => [f.path.slice(folder.length + 1), f.kind]));

/** Sends a text as a whole file, as a device that knows the folder is exact does. */
async function putWhole(d: TestDevice, path: string, text: string): Promise<CommitResult[]> {
	const { bytes, hash, size } = await hashChunk(utf8.encode(text));
	await d.engine.api.putChunk(hash, bytes);
	return commitAs(world, d, { op: 'put', path, base: null, hash: await contentHash([{ hash, size }]), size, mtime: 1, chunks: [{ hash, size }] } as CommitOp);
}

/** One call to a tool, with the key alone: its answer, or the sentence it was refused with. */
async function tool(made: MadeAgent, name: AgentTool, args: object): Promise<string> {
	const { body } = await raw(world, `Bearer ${made.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
	return `${body.result.isError ? 'refused: ' : ''}${JSON.stringify(body.result.structuredContent ?? body.result.content)}`;
}

test('no hidden folder is open until it is chosen; a chosen one is, with what its folder has and all that is in it but logins', async () => {
	await start();
	const plain = await join(await makeAgent(laptop, 'Plain', FOLDERS));
	expect(plain.session.agent).toMatchObject({ hidden: [], hiddenExact: false });
	expect(await seenBy(plain)).toEqual(['Site/readme.md edit']);

	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.Scratch'] });
	expect(made.agent).toMatchObject({ hidden: ['.Scratch'], hiddenExact: false });
	const agent = await join(made, ['Site', 'Docs']);
	expect(await seenBy(agent)).toEqual(OPEN);
	await world.settle();
	expect(agent.fs.text('Site/.scratch/plan.md')).toBe('a plan\n');
	expect(agent.fs.text('Site/.scratch/.gitignore')).toBe('dist\n');

	// What it writes there reaches its person, and what is only read stays so.
	agent.fs.put('Site/.scratch/result.md', 'done\n');
	expect((await agent.engine.flush()).done).toBe(true);
	await world.settle();
	expect(laptop.fs.text('Site/.scratch/result.md')).toBe('done\n');
	expect(said(await commitAs(world, agent, newNote('Docs/.scratch/a.md')))).toEqual(['forbidden']);
	for (const word of ['hush', '.other', '.env', 'auth.json', '.ssh', '.hidden', 'diary', 'top.md', 'app.json']) expect([word, sentTo(world, agent).includes(word)]).toEqual([word, false]);
	// And the first one hears nothing of what was made there.
	expect(sentTo(world, plain)).not.toContain('result.md');
});

test('one chosen by its place is that one alone, and it follows a folder its person renames', async () => {
	await start({ 'Site/a/.x/one.md': '1\n', 'Site/b/.x/two.md': '2\n', 'Site/readme.md': 'r\n' });
	const made = await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'read' }, { path: 'Site/a/.x', level: 'edit' }], { hidden: ['Site/a/.x'] });
	const agent = await join(made);
	expect(await seenBy(agent)).toEqual(['Site/a/.x/one.md edit', 'Site/readme.md read']);

	const moves = await Promise.all(['a/.x/one.md', 'b/.x/two.md', 'readme.md'].map((path) => renameOp(laptop, `Site/${path}`, `Web/${path}`)));
	await commitAs(world, laptop, { op: 'folder', from: 'Site', to: 'Web' }, ...moves);
	expect((await as(laptop).list())[0].hidden).toEqual(['Web/a/.x']);
	expect(await seenBy(agent)).toEqual(['Web/a/.x/one.md edit', 'Web/readme.md read']);
	// Renamed to one no agent may have, it's chosen no more.
	await commitAs(world, laptop, { op: 'folder', from: 'Web/a/.x', to: 'Web/a/.ssh' }, await renameOp(laptop, 'Web/a/.x/one.md', 'Web/a/.ssh/one.md'));
	expect((await as(laptop).list())[0].hidden).toEqual([]);
	expect(await seenBy(agent)).toEqual(['Web/readme.md read']);
});

test('one chosen by its place and moved to the top of the vault is chosen no more, and no other folder of its name is', async () => {
	await start({ 'Site/a/.x/one.md': '1\n', 'Site/b/.x/two.md': '2\n', 'Site/readme.md': 'r\n' });
	const agent = await join(await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'edit' }], { hidden: ['Site/a/.x', '.y'] }));
	expect(await seenBy(agent)).toEqual(['Site/a/.x/one.md edit', 'Site/readme.md edit']);
	await commitAs(world, laptop, { op: 'folder', from: 'Site/a/.x', to: '.x' }, await renameOp(laptop, 'Site/a/.x/one.md', '.x/one.md'));
	expect((await as(laptop).list())[0].hidden).toEqual(['.y']);
	expect(await seenBy(agent)).toEqual(['Site/readme.md edit']);
});

test('nothing gets from a chosen folder into a closed one, or out of one, by a rename, a new file or another spelling', async () => {
	await start();
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] }));
	const closed = ['Site/.other/x.md', 'Site/.x.md', 'Site/.obsidian/plugins/a/main.js', 'Site/.scratch/.obsidian/app.json', 'Site/.scratch/.git/hooks/x', 'Site/.scratch/.GIT/x', 'Site/.scratch/a/.trash/x.md', 'Site/.scratch/.ob\u017fidian/x.md', 'Site/.\u017fcratch/x.md', 'Site/.scr\u0430tch/x.md', 'Site/.scratch\u200b/x.md', 'Site/.scratch/.env', '.scratch/x.md', '.obsidian/x.md', 'Home/.scratch/x.md'];
	for (const path of closed) {
		expect([path, said(await commitAs(world, agent, newNote(path)))[0]]).not.toEqual([path, 'ok']);
		expect([path, said(await commitAs(world, agent, await renameOp(agent, 'Site/.scratch/plan.md', path)))[0]]).not.toEqual([path, 'ok']);
	}
	expect(await seenBy(agent)).toEqual(OPEN);
	// Files it was never told of can't be had by their id, wherever they'd be put.
	for (const path of ['Site/.other/note.md', 'Site/.scratch/.env', 'Home/.scratch/diary.md']) {
		const { fileId, version } = await fileAt(laptop, path);
		expect([path, said(await commitAs(world, agent, { op: 'rename', fileId, to: 'Site/.scratch/mine now.md', base: version }))]).toEqual([path, ['not-found']]);
	}
	// Between a chosen folder and an open one, both of which it may edit, files go as they like.
	expect(said(await commitAs(world, agent, await renameOp(agent, 'Site/.scratch/plan.md', 'Site/plan.md')))).toEqual(['ok']);
	expect(said(await commitAs(world, agent, await renameOp(agent, 'Site/plan.md', 'Site/.SCRATCH/.plans/plan.md')))).toEqual(['ok']);
});

test('what its person moves into a chosen folder is the agent’s to see, and what they move out leaves it at once', async () => {
	await start();
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] }), ['Site']);
	await world.settle();
	await commitAs(world, laptop, await renameOp(laptop, 'Site/.other/note.md', 'Site/.scratch/note.md'), await renameOp(laptop, 'Site/.scratch/plan.md', 'Site/.other/plan.md'));
	await world.settle();
	expect(agent.fs.text('Site/.scratch/note.md')).toBe('hush\n');
	expect(agent.fs.text('Site/.scratch/plan.md')).toBeUndefined();
	expect(await seenBy(agent)).not.toContain('Site/.other/plan.md edit');
	expect(sentTo(world, agent)).not.toContain('.other');
});

test('a folder taken back is closed at once, on its machines and for its tools, and goes on for its person', async () => {
	await start();
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] });
	const agent = await join(made, ['Site']);
	await world.settle();
	const plan = await fileAt(agent, 'Site/.scratch/plan.md');
	const rename = await renameOp(agent, 'Site/.scratch/plan.md', 'Site/taken.md');
	expect(await tool(made, 'read', { path: 'Site/.scratch/plan.md' })).toContain('a plan');

	expect((await as(laptop).edit(made.agent.agentId, { hidden: [] })).hidden).toEqual([]);
	expect(await seenBy(agent)).toEqual(['Site/readme.md edit']);
	expect(said(await commitAs(world, agent, rename, newNote('Site/.scratch/late.md')))).toEqual(['not-found', 'forbidden']);
	for (const route of ['notes/texts', 'notes/states']) expect((await rawAs(world, agent, 'POST', route, { ids: [plan.fileId] })).body).toMatchObject({ notes: [], missing: [plan.fileId] });
	expect(await tool(made, 'read', { path: 'Site/.scratch/plan.md' })).toStartWith('refused: ');
	expect(await tool(made, 'write', { path: 'Site/.scratch/late.md', text: 'x' })).toStartWith('refused: ');
	await world.settle();
	expect(agent.fs.text('Site/.scratch/plan.md')).toBeUndefined();
	expect(agent.fs.text('Site/readme.md')).toBe('# Site\n');
	expect(laptop.fs.text('Site/.scratch/plan.md')).toBe('a plan\n');
});

test('the tools reach a chosen folder as a machine does, and list nothing hidden beside it', async () => {
	await start();
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] });
	const all = await tool(made, 'list', { folder: '', deep: true });
	for (const path of ['Site/.scratch/plan.md', 'Site/.scratch/.gitignore', 'Docs/.scratch/tips.txt']) expect([path, all.includes(path)]).toEqual([path, true]);
	for (const word of ['.other', '.env', 'auth.json', '.ssh', '.hidden', 'Home', 'top.md', 'mine.md']) expect([word, all.includes(word)]).toEqual([word, false]);
	expect(await tool(made, 'write', { path: 'Site/.scratch/new.md', text: 'by a tool\n' })).not.toStartWith('refused');
	expect(await tool(made, 'write', { path: 'Site/.other/new.md', text: 'x\n' })).toMatch(/^refused: .*inside the folders you were given: \.scratch\./);
	expect(await tool(made, 'write', { path: 'Site/.scratch/.git/config', text: 'x\n' })).toStartWith('refused: ');
	expect(await tool(made, 'write', { path: 'Docs/.scratch/new.md', text: 'x\n' })).toStartWith('refused: ');
	await world.settle();
	expect(laptop.fs.text('Site/.scratch/new.md')).toBe('by a tool\n');
});

test('a program from before this sees and writes nothing hidden, and does once it is replaced', async () => {
	await start();
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] });
	const old = await join(made, ['Site'], { hidden: undefined });
	expect(old.session.agent).not.toHaveProperty('hidden');
	expect(old.session.agent).not.toHaveProperty('hiddenExact');
	expect(await seenBy(old)).toEqual(['Site/readme.md edit']);
	expect(said(await commitAs(world, old, newNote('Site/.scratch/a.md')))).toEqual(['forbidden']);
	await world.settle();
	expect(sentTo(world, old)).not.toContain('.scratch');

	// The same machine, started again with today's program: what is there now comes by itself.
	const login = { server: world.server.url, vault: world.vault, key: made.key };
	const { session } = await joinWorkspace(fetch, login, { name: 'cloud', machine: old.info.deviceId, hidden: true });
	expect([session.device, session.agent.hidden]).toEqual([old.info.deviceId, ['.scratch']]);
	await old.engine.syncNow();
	await world.settle();
	expect(old.fs.text('Site/.scratch/plan.md')).toBe('a plan\n');
});

test('what no agent may have can’t be chosen, nor by an agent, and a change that doesn’t name it keeps it', async () => {
	await start();
	const make = (hidden: string[]) => codeOf(as(laptop).create({ name: 'x', folders: FOLDERS, hidden }));
	for (const entry of ['.obsidian', '.OBSIDIAN', 'Site/.git', '.trash', '.oxidian', '.ssh', '.env', 'Site', '.scratch/x/.y', '.x\u200b']) expect([entry, await make([entry])]).toEqual([entry, 'bad-request']);
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch', '.SCRATCH', 'Docs/.tips'], hiddenExact: true });
	expect(made.agent.hidden).toEqual(['.SCRATCH', 'Docs/.tips']);
	const id = made.agent.agentId;
	expect(await codeOf(as(laptop).edit(id, { hidden: ['.scratch', '.git'] }))).toBe('bad-request');
	// As a plugin from before this changes one.
	expect(await as(laptop).edit(id, { name: 'Claude 2', folders: FOLDERS.slice(0, 1) })).toMatchObject({ name: 'Claude 2', hidden: ['.SCRATCH', 'Docs/.tips'], hiddenExact: true });
	const agent = await join(made);
	expect(await codeOf(agent.calls.edit(id, { hidden: ['.other'] }))).toBe('forbidden');
	// Another admin sees that there is one, not what it was given.
	const basia = await world.join(await laptop.engine.api.invite('person', true), 'Basia', 'b', 'Basia');
	const [seen] = await as(basia).list();
	expect(seen).toMatchObject({ agentId: id, folders: [] });
	expect(seen).not.toHaveProperty('hidden');
});

test('files in a chosen folder are kept exact when its person chose that: an agent’s, a tool’s and their own, and not once they take it back', async () => {
	await start();
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'], hiddenExact: true });
	const exact = async () => (await as(laptop).folders()).exact.sort();
	// Those that hold files are so from the start; the one its access doesn't reach isn't.
	expect(await exact()).toEqual(['Docs/.scratch', 'Site/.scratch']);
	const agent = await join(made, ['Site']);
	await world.settle();
	const text = '---\r\nkind: log\r\n---\r\nno end';
	agent.fs.put('Site/.scratch/day.md', text);
	agent.fs.put('Site/day.md', 'live\n');
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await tool(made, 'write', { path: 'Site/new/.scratch/first.md', text: 'one\r\n' })).not.toStartWith('refused');
	expect(await exact()).toEqual(['Docs/.scratch', 'Site/.scratch', 'Site/new/.scratch']);
	// A note its person's phone makes there is refused as a live one, as in every exact folder: it goes up whole.
	expect(said(await commitAs(world, laptop, newNote('Site/more/.scratch/own.md')))).toEqual(['bad-request']);
	expect(said(await putWhole(laptop, 'Site/more/.scratch/own.md', 'mine\r\n'))).toEqual(['ok']);
	await world.settle();
	expect(laptop.fs.text('Site/.scratch/day.md')).toBe(text);
	expect(await kinds(laptop, 'Site')).toMatchObject({ '.scratch/day.md': 'blob', 'day.md': 'note', 'new/.scratch/first.md': 'blob', 'more/.scratch/own.md': 'blob', '.scratch/plan.md': 'note' });

	// Another access keeps one of them so; the rest are as other folders again.
	await makeAgent(laptop, 'Other', FOLDERS, { hidden: ['Docs/.scratch'], hiddenExact: true });
	await as(laptop).edit(made.agent.agentId, { hiddenExact: false });
	expect(await exact()).toEqual(['Docs/.scratch']);
	expect(said(await commitAs(world, laptop, newNote('Site/.scratch/live.md')))).toEqual(['ok']);
	expect((await kinds(laptop, 'Site'))['.scratch/day.md']).toBe('blob');
});

test('they are kept exact for as long as the access lasts: ended, or once it ran out, new notes there are live again', async () => {
	await start();
	const exact = async () => (await as(laptop).folders()).exact.sort();
	const given = { hidden: ['.scratch'], hiddenExact: true };
	const [one, other] = [await makeAgent(laptop, 'One', FOLDERS, given), await makeAgent(laptop, 'Other', [FOLDERS[0]], { ...given, days: 1 })];
	expect(await exact()).toEqual(['Docs/.scratch', 'Site/.scratch']);
	await as(laptop).end(one.agent.agentId);
	expect(await exact()).toEqual(['Site/.scratch']);
	world.server.advance(2 * 86_400_000);
	expect(await exact()).toEqual([]);
	expect(said(await commitAs(world, laptop, newNote('Site/.scratch/live.md')))).toEqual(['ok']);
	// Given more time, it is as it was.
	await as(laptop).edit(other.agent.agentId, { days: 30 });
	expect(await exact()).toEqual(['Site/.scratch']);
	// One's person is removed.
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	expect(said(await putWhole(basia, 'Hers/.scratch/a.txt', 'a\n'))).toEqual(['ok']);
	await makeAgent(basia, 'Hers', [{ path: 'Hers', level: 'edit' }], given);
	world.server.advance(31_000);
	expect(await exact()).toEqual(['Hers/.scratch', 'Site/.scratch']);
	await laptop.engine.api.removePerson(basia.info.personId);
	expect(await exact()).toEqual(['Site/.scratch']);
});

test('an access makes no folder exact by what somebody else puts there first', async () => {
	await start();
	await makeAgent(laptop, 'His', [FOLDERS[0]], { hidden: ['.scratch'], hiddenExact: true });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	expect(said(await commitAs(world, basia, newNote('Site/hers/.scratch/own.md')))).toEqual(['ok']);
	world.server.advance(31_000);
	expect((await as(laptop).folders()).exact).toEqual(['Site/.scratch']);
});

test('a folder that somebody else’s access keeps exact stays so when the first one is over, and goes with theirs', async () => {
	await start();
	const exact = async () => (await as(laptop).folders()).exact.sort();
	const given = { hidden: ['.scratch'], hiddenExact: true };
	const his = await makeAgent(laptop, 'His', [FOLDERS[0]], given);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(2);
	const hers = await makeAgent(basia, 'Hers', [FOLDERS[0]], given);
	const elsewhere = await makeAgent(basia, 'Elsewhere', [{ path: 'Home', level: 'edit' }], given);
	const agent = await join(hers, ['Site']);
	await as(laptop).end(his.agent.agentId);
	expect(await exact()).toEqual(['Site/.scratch']);
	const text = 'as it was written\r\n';
	agent.fs.put('Site/.scratch/hers.md', text);
	expect((await agent.engine.flush()).done).toBe(true);
	expect(await kinds(basia, 'Site')).toMatchObject({ '.scratch/hers.md': 'blob' });
	// (Another one of hers, which doesn't come there, keeps nothing.)
	await as(basia).end(hers.agent.agentId);
	expect((await as(basia).list()).find((a) => a.agentId === elsewhere.agent.agentId)?.hiddenExact).toBe(true);
	expect(await exact()).toEqual([]);
});

test('a folder of somebody else’s that a person doesn’t know of isn’t made or kept exact by their access, nor told them, though its folders cover it', async () => {
	await start();
	await laptop.engine.api.setPathSetting('folder', 'Home', 'hidden');
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	await world.settle(2);
	const [given, all]: [object, AgentFolder[]] = [{ hidden: ['.scratch'], hiddenExact: true }, [{ path: '', level: 'edit' }]];
	const told = async (d: TestDevice) => (await as(d).folders()).exact.filter((path) => path.startsWith('Home'));
	// Hers comes first: his note there is a live one still.
	const hers = await makeAgent(basia, 'Hers', all, given);
	expect([await told(laptop), await told(basia)]).toEqual([[], []]);
	expect(said(await commitAs(world, laptop, newNote('Home/.scratch/live.md')))).toEqual(['ok']);
	// His makes it exact, and hers doesn't take that over.
	const his = await makeAgent(laptop, 'His', all, { ...given, includePrivate: true });
	expect([await told(laptop), await told(basia)]).toEqual([['Home/.scratch'], []]);
	await as(laptop).end(his.agent.agentId);
	expect([await told(laptop), await told(basia)]).toEqual([[], []]);
	expect(said(await commitAs(world, laptop, newNote('Home/.scratch/live again.md')))).toEqual(['ok']);
	// Nor is one told that stands in her name from before.
	const { sql } = world.server.core(world.vault) as unknown as { sql: { run(query: string, ...values: (string | number)[]): void; all(query: string): unknown[] } };
	sql.run('INSERT INTO exact_folders (folder_key, path, by_person, at) VALUES (?, ?, ?, 1)', 'home/.scratch', 'Home/.scratch', basia.info.personId);
	expect([await told(laptop), await told(basia)]).toEqual([['Home/.scratch'], []]);
	// Also once nothing is left in it.
	for (const name of ['diary', 'live', 'live again']) {
		const { fileId, version } = await fileAt(laptop, `Home/.scratch/${name}.md`);
		expect(said(await commitAs(world, laptop, { op: 'delete', fileId, base: version }))).toEqual(['ok']);
	}
	expect([await told(laptop), await told(basia)]).toEqual([[], []]);
	const marked = () => sql.all('SELECT path FROM exact_folders');
	expect(marked()).toContainEqual({ path: 'Home/.scratch' });
	await as(basia).end(hers.agent.agentId);
	expect(marked()).not.toContainEqual({ path: 'Home/.scratch' });
	const sent = sentTo(world, basia);
	expect(['readme.md', 'Home/.scratch', 'diary', 'live'].map((word) => sent.includes(word))).toEqual([true, false, false, false]);
});

test('a folder chosen before no access might have it goes from the list as it is next saved, and stops nothing else', async () => {
	await start();
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] });
	const { sql } = world.server.core(world.vault) as unknown as { sql: { run(query: string, ...values: string[]): void } };
	sql.run('UPDATE agents SET hidden = ? WHERE agent_id = ?', JSON.stringify(['.scratch', '.svn']), made.agent.agentId);
	const save = async (hidden: string[]) => (await as(laptop).edit(made.agent.agentId, { hidden })).hidden;
	expect(await save(['.scratch', '.SVN', '.other'])).toEqual(['.scratch', '.other']);
	// Chosen anew it's refused, as ever.
	expect(await codeOf(save(['.scratch', '.other', '.svn']))).toBe('bad-request');
});

test('a lane’s own copies of a chosen folder are kept exact while there are any', async () => {
	await start();
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'], hiddenExact: true }));
	const exact = async () => (await as(laptop).folders()).exact;
	const inLanes = async () => (await exact()).filter((path) => path.startsWith('Site/Lanes/'));
	// An empty one elsewhere is no lane's to forget.
	expect(said(await putWhole(laptop, 'Site/x/.scratch/once.txt', 'once\n'))).toEqual(['ok']);
	const { fileId, version } = await fileAt(laptop, 'Site/x/.scratch/once.txt');
	expect(said(await commitAs(world, laptop, { op: 'delete', fileId, base: version }))).toEqual(['ok']);
	const lanes = [];
	for (const name of ['gone', 'merged', 'open', 'person']) {
		const lane = await agent.calls.openLane({ name, base: 'Site' });
		await agent.calls.laneTake(lane.laneId, ['.scratch/.gitignore']);
		lanes.push(lane);
	}
	const [gone, merged, open, person] = lanes;
	expect(await inLanes()).toEqual(lanes.map((lane) => `${lane.folder}/.scratch`).sort());
	await agent.calls.laneDiscard(gone.laneId);
	await agent.calls.laneMerge(merged.laneId, {});
	// What a person wrote in a lane's folder stays, and so does what is said of it.
	expect(said(await putWhole(laptop, `${person.folder}/.scratch/mine.txt`, 'mine\r\n'))).toEqual(['ok']);
	await agent.calls.laneDiscard(person.laneId);
	expect(await inLanes()).toEqual([open, person].map((lane) => `${lane.folder}/.scratch`).sort());
	const { sql } = world.server.core(world.vault) as unknown as { sql: { all(query: string): unknown[] } };
	expect(sql.all("SELECT path FROM exact_folders WHERE folder_key = 'site/x/.scratch'")).toEqual([{ path: 'Site/x/.scratch' }]);
});

test('a hidden folder chosen by its place is told no more once it is where the access doesn’t come', async () => {
	await start({ ...FILES, 'Site/a/.x/n.txt': 'n\n' });
	const made = await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch', 'Site/a/.x'] });
	const agent = await join(made);
	expect(agent.session.agent.hidden).toEqual(['.scratch', 'Site/a/.x']);
	expect(said(await commitAs(world, laptop, { op: 'folder', from: 'Site/a', to: 'Home/a client' }))).toEqual(['ok']);
	const again = await join(made);
	expect(again.session.agent.hidden).toEqual(['.scratch']);
	expect(sentTo(world, again)).not.toContain('a client');
	// Its person sees where it is, and it is given once the access comes there.
	expect((await as(laptop).list()).find((a) => a.agentId === made.agent.agentId)?.hidden).toEqual(['.scratch', 'Home/a client/.x']);
	await as(laptop).edit(made.agent.agentId, { folders: [...FOLDERS, { path: 'Home', level: 'read' }] });
	expect((await join(made)).session.agent.hidden).toEqual(['.scratch', 'Home/a client/.x']);
});

test('a folder others have files in is made exact by nobody’s access, but an admin’s', async () => {
	await start({ 'Site/readme.md': 'r\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	laptop.fs.put('Site/.scratch/his.md', 'his\n');
	await world.settle();
	world.server.advance(31_000);
	await makeAgent(basia, 'Hers', FOLDERS, { hidden: ['.scratch'], hiddenExact: true });
	expect((await as(laptop).folders()).exact).toEqual([]);
	expect(said(await commitAs(world, basia, newNote('Site/.scratch/hers.md')))).toEqual(['ok']);
	await makeAgent(laptop, 'His', FOLDERS, { hidden: ['.scratch'], hiddenExact: true });
	expect((await as(laptop).folders()).exact).toEqual(['Site/.scratch']);
});

test('a lane may change a chosen folder, and lie in one', async () => {
	await start();
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] }));
	const { calls } = agent;

	const beside = await calls.openLane({ name: 'tidy', base: 'Site', in: '.scratch' });
	expect(beside.folder).toMatch(/^Site\/\.scratch\/tidy [\w-]{4}$/);
	await calls.laneTake(beside.laneId, ['readme.md']);
	const copy = await fileAt(agent, `${beside.folder}/readme.md`);
	expect(copy.kind).toBe('note');
	expect(said(await commitAs(world, agent, newNote(`${beside.folder}/extra.md`, 'extra\n')))).toEqual(['ok']);
	expect((await calls.laneDiff(beside.laneId)).files.map((f) => `${f.path} ${f.state}`)).toContain('extra.md ready');
	const versions = Object.fromEntries((await as(laptop).laneDiff(beside.laneId)).files.map((f) => [f.path, f.version]));
	expect(await as(laptop).laneMerge(beside.laneId, { paths: ['extra.md'], seen: versions })).toMatchObject({ merged: ['extra.md'] });

	const inside = await calls.openLane({ name: 'deep', base: 'Site/.scratch' });
	expect(inside.folder).toMatch(/^Site\/\.scratch\/Lanes\/deep /);
	await calls.laneTake(inside.laneId, ['plan.md', '.gitignore']);
	expect((await seenBy(agent)).filter((p) => p.startsWith(`${inside.folder}/`))).toHaveLength(2);

	// Nothing closed is a base or a place for one, and a login isn't taken.
	for (const base of ['Site/.other', 'Site/.scratch/.ssh', 'Home/.scratch', '.scratch']) expect([base, await codeOf(calls.openLane({ name: 'n', base }))]).toEqual([base, 'not-found']);
	expect(await codeOf(calls.openLane({ name: 'n', base: 'Site', in: '.other' }))).toBe('forbidden');
	expect(await codeOf(calls.openLane({ name: 'n', base: 'Docs', in: '.scratch' }))).toBe('forbidden');
	for (const place of ['.obsidian', '.git', '.scratch.']) expect([place, await codeOf(calls.openLane({ name: 'n', base: 'Site', in: place }))]).toEqual([place, 'bad-request']);
	expect(await codeOf(calls.laneTake(inside.laneId, ['.env']))).not.toBe('ok');
	expect(sentTo(world, agent)).not.toContain('hush');
});

test('a lane in a hidden folder, its folder renamed there by its person file by file, shows other accesses no more than before', async () => {
	await start({ ...FILES, 'Site/.notes/a.md': 'hush, a note\n', 'Site/pay/b.md': 'hush, pay\n' });
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch', '.notes'] }));
	const lane = await agent.calls.openLane({ name: 'tidy', base: 'Site', in: '.scratch' });
	const taken = ['.notes/a.md', 'pay/b.md'];
	await agent.calls.laneTake(lane.laneId, taken);
	const other = await join(await makeAgent(laptop, 'Other', [...FOLDERS, { path: 'Site/pay', level: 'hidden' }], { hidden: ['.scratch'] }));
	world.server.advance(31_000);
	await world.settle(1);
	const itSees = async () => (await seenBy(other)).filter((path) => /(a|b)\.md/.test(path));
	expect(await itSees()).toEqual([]);
	const move = async (from: string, to: string) => {
		for (const path of taken) expect(said(await commitAs(world, laptop, await renameOp(laptop, `${from}/${path}`, `${to}/${path}`)))).toEqual(['ok']);
	};
	await move(lane.folder, 'Site/.scratch/tidy');
	expect(await itSees()).toEqual([]);
	// Taken out to an ordinary folder by its person, it's a file like any other.
	await move('Site/.scratch/tidy', 'Site/kept');
	expect(await itSees()).toEqual(['Site/kept/pay/b.md edit']);
});

test('a lane in a hidden folder, its folder renamed on the disk where nobody tells of it, shows other accesses no more than before', async () => {
	await start({ ...FILES, 'Site/.notes/a.md': 'hush, a note\n', 'Site/pay/b.md': 'hush, pay\n' });
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch', '.notes'] }));
	const lane = await agent.calls.openLane({ name: 'tidy', base: 'Site', in: '.scratch' });
	await agent.calls.laneTake(lane.laneId, ['.notes/a.md', 'pay/b.md']);
	const other = await join(await makeAgent(laptop, 'Other', [...FOLDERS, { path: 'Site/pay', level: 'hidden' }], { hidden: ['.scratch'] }));
	// One that Claude took is where it doesn't come any more: it keeps what it took.
	expect(said(await commitAs(world, laptop, await renameOp(laptop, 'Site/pay/b.md', 'Home/b.md')))).toEqual(['ok']);
	await world.settle(2);
	for (const path of ['.notes/a.md', 'pay/b.md']) {
		laptop.fs.put(`Site/.scratch/tidy/${path}`, laptop.fs.text(`${lane.folder}/${path}`)!);
		laptop.fs.files.delete(`${lane.folder}/${path}`);
	}
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	await world.settle(2);
	const copies = async (d: TestDevice) => (await seenBy(d)).filter((path) => /tidy.*(a|b)\.md/.test(path));
	expect(await copies(laptop)).toEqual(['Site/.scratch/tidy/.notes/a.md edit', 'Site/.scratch/tidy/pay/b.md edit']);
	expect(await copies(agent)).toEqual(await copies(laptop));
	expect(await copies(other)).toEqual([]);
	expect(sentTo(world, other)).not.toContain('hush');
});

test('a note of a person’s own with the name of a copy that is gone is as shut as its folder, also once an access moves it', async () => {
	await start({ ...FILES, 'Site/plans.md': 'open plans\n' });
	const agent = await join(await makeAgent(laptop, 'Claude', FOLDERS, { hidden: ['.scratch'] }));
	const other = await join(await makeAgent(laptop, 'Other', FOLDERS));
	const lane = await agent.calls.openLane({ name: 'tidy', base: 'Site' });
	await agent.calls.laneTake(lane.laneId, ['plans.md']);
	await agent.calls.laneDiscard(lane.laneId);
	// Beside every lane, and in the folder of one.
	const { folder } = await agent.calls.openLane({ name: 'second', base: 'Site', in: '.scratch' });
	const own = [['Site/.scratch/plans.md', 'Site/ideas.md'], [`${folder}/plans.md`, 'Site/more ideas.md']];
	for (const [path] of own) laptop.fs.put(path, `hush, plans of my own for ${path}\n`);
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	await world.settle(2);
	for (const [path, to] of own) expect(said(await commitAs(world, agent, await renameOp(agent, path, to)))).toEqual(['ok']);
	world.server.advance(31_000);
	await world.settle(2);
	expect(await seenBy(laptop)).toEqual(expect.arrayContaining(own.map(([, to]) => `${to} edit`)));
	expect((await seenBy(other)).filter((path) => path.includes('ideas'))).toEqual([]);
	expect(sentTo(world, other)).not.toContain('hush');
});

test('a copy an access took out of its lane is as open as its original, though the lane’s folder is that access’s alone', async () => {
	await start({ 'Site/plans.md': 'open plans\n', 'Docs/readme.md': 'r\n' });
	const agent = await join(await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'read' }, { path: 'Agents/Claude', level: 'edit' }, { path: 'Docs', level: 'edit' }]));
	const other = await join(await makeAgent(laptop, 'Other', [{ path: 'Site', level: 'read' }, { path: 'Docs', level: 'read' }]));
	const lane = await agent.calls.openLane({ name: 'tidy', base: 'Site' });
	expect(lane.folder).toStartWith('Agents/Claude/');
	await agent.calls.laneTake(lane.laneId, ['plans.md']);
	expect(said(await commitAs(world, agent, await renameOp(agent, `${lane.folder}/plans.md`, 'Docs/plans.md')))).toEqual(['ok']);
	world.server.advance(31_000);
	await world.settle(2);
	expect(await seenBy(other)).toEqual(['Docs/plans.md read', 'Docs/readme.md read', 'Site/plans.md read']);
});

test('what a lane outside a chosen folder took from it is as shut to other accesses as that folder, and goes when the folder is taken back', async () => {
	await start({ ...FILES, 'Work/todo.md': 'todo\n' });
	const vault: AgentFolder[] = [{ path: '', level: 'edit' }];
	const before = await join(await makeAgent(laptop, 'Before', vault));
	// It may only read the base, so its lane lies in the folder it may edit.
	const made = await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'read' }, { path: 'Work', level: 'edit' }], { hidden: ['Site/.scratch'] });
	const agent = await join(made);
	const lane = await agent.calls.openLane({ name: 'deep', base: 'Site/.scratch' });
	expect(lane.folder).toMatch(/^Work\/Lanes\/deep /);
	await agent.calls.laneTake(lane.laneId, ['plan.md']);
	// (Out there, a name that starts with a dot is closed as anywhere.)
	expect(await codeOf(agent.calls.laneTake(lane.laneId, ['.gitignore']))).toBe('forbidden');
	expect(said(await commitAs(world, agent, newNote(`${lane.folder}/extra.md`, 'extra\n')))).toEqual(['ok']);
	const inLane = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).filter((path) => path.startsWith(`${lane.folder}/`)).map((path) => path.slice(lane.folder.length + 1)).sort();
	expect(await inLane(agent)).toEqual(['extra.md', 'plan.md']);

	const after = await join(await makeAgent(laptop, 'After', vault));
	const given = await join(await makeAgent(laptop, 'Given', vault, { hidden: ['.scratch'] }));
	// (Past the moment in which what was just made is kept from every other access.)
	world.server.advance(31_000);
	await world.settle(1);
	for (const other of [before, after]) expect(await inLane(other)).toEqual([]);
	expect(await inLane(given)).toEqual(['extra.md', 'plan.md']);

	// Taken back: what it made itself is all that's left to it.
	await as(laptop).edit(made.agent.agentId, { hidden: [] });
	expect(await inLane(agent)).toEqual(['extra.md']);
});

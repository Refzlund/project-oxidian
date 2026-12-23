import { afterEach, expect, test } from 'bun:test';
import { contentHash, sha256 } from '@oxidian/content';
import { AgentApi } from '@oxidian/sync-client';
import { LIMITS, type AgentFolder, type AgentTool, type AgentToolAnswers, type AgentToolInput } from '@oxidian/protocol';
import type { Sql } from '../src/core/sql';
import { joinAgent, makeAgent, raw, rawAs, type MadeAgent } from './agent-harness';
import { online, until, World, type TestDevice } from './harness';

/**
 * The agent tools against the real router and vault, called as an agent without a machine calls them: over MCP, with the
 * workspace key alone. `e2e-mcp` has the protocol itself; here it is what each tool does, and what it never tells.
 */
let world: World;
let laptop: TestDevice;
let agent: MadeAgent;
afterEach(() => world.stop());

const FOLDERS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/Claude', level: 'edit' },
	{ path: 'Site/Secret', level: 'hidden' },
	{ path: 'Results/2026', level: 'edit' }
];

/** Files of every kind the agent may read, one folder it may edit, and files it may never learn of. */
const FILES: Record<string, string | Uint8Array> = {
	'Site/readme.md': '# Site\nWelcome to the site\n',
	'Site/data.csv': 'name,colour\nleaf,green\n',
	'Site/logo.png': new Uint8Array([137, 80, 78, 71, 0, 1]),
	'Site/Deep/er/one.md': '---\ntags: [a]\nrank: 2\n---\ngreen words\n',
	'Site/Claude/notes.md': 'start\nmiddle\nend\n',
	'Site/Claude/log.txt': 'first\nsecond\n',
	'Site/private.md': '---\nPrivate: true\n---\ngreen hush\n',
	'Site/Claude/private.md': '---\nPrivate: true\n---\ngreen hush\n',
	'Site/Secret/plan.md': 'green hush\n',
	'Site/Secret/plan.csv': 'green hush\n',
	'Site/prod.pem': 'green hush\n',
	'Site/.env': 'green hush\n',
	'Diary/monday.md': 'green hush\n',
	'top.md': 'green hush\n',
	'.obsidian/app.json': '{"green":"hush"}'
};
/** What gives away a file the agent may not see, in any answer. */
const HIDDEN_WORDS = ['private', 'Secret', 'plan.', 'prod.pem', '.env', 'Diary', 'monday', 'top.md', 'app.json', 'hush'];

async function start(files = FILES, folders = FOLDERS): Promise<void> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	for (const [path, content] of Object.entries(files)) laptop.fs.put(path, content);
	await world.settle();
	agent = await makeAgent(laptop, 'Claude', folders);
}

/** Every answer's raw text, for what must never be in one. */
let heard: string[] = [];
afterEach(() => void (heard = []));

/** One tool call over MCP: its answer, or the sentence it was refused with. */
async function call<T extends AgentTool>(tool: T, args: AgentToolInput<T>): Promise<{ data: AgentToolAnswers[T]; refused: null } | { data: null; refused: string }> {
	const { status, body } = await raw(world, `Bearer ${agent.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } });
	heard.push(JSON.stringify(body));
	expect(status).toBe(200);
	const { isError, content, structuredContent } = body.result;
	return isError ? { data: null, refused: content[0].text } : { data: structuredContent, refused: null };
}
const ok = async <T extends AgentTool>(tool: T, args: AgentToolInput<T>): Promise<AgentToolAnswers[T]> => {
	const { data, refused } = await call(tool, args);
	expect(refused).toBeNull();
	return data!;
};
const refusal = async <T extends AgentTool>(tool: T, args: AgentToolInput<T>): Promise<string> => (await call(tool, args)).refused ?? 'not refused';
const paths = (answer: AgentToolAnswers['list']) => answer.entries.map((e) => `${e.path}${e.kind === 'folder' ? `/ ${e.files}` : ''} ${e.level}`);

test('list shows the files and folders it may use, and nowhere a trace of the others', async () => {
	await start();
	expect(paths(await ok('list', {}))).toEqual(['Site/ 6 read', 'Results/ 0 read']);
	expect(paths(await ok('list', { folder: 'site' }))).toEqual(['Site/Claude/ 2 edit', 'Site/data.csv read', 'Site/Deep/ 1 read', 'Site/logo.png read', 'Site/readme.md read']);
	expect(paths(await ok('list', { deep: true }))).toEqual([
		'Site/Claude/log.txt edit',
		'Site/Claude/notes.md edit',
		'Site/data.csv read',
		'Site/Deep/er/one.md read',
		'Site/logo.png read',
		'Site/readme.md read',
		'Results/2026/ 0 edit'
	]);
	expect(paths(await ok('list', { folder: 'Results' }))).toEqual(['Results/2026/ 0 edit']);
	expect(paths(await ok('list', { folder: 'Results/2026' }))).toEqual([]);

	const { entries } = await ok('list', { folder: 'Site/Deep/er', properties: true });
	expect(entries).toMatchObject([{ path: 'Site/Deep/er/one.md', kind: 'note', properties: { tags: ['a'], rank: 2 } }]);
	expect(entries[0].mtime).toBeGreaterThan(Date.now() - 600_000);
	expect((await ok('list', { folder: 'Site/Deep/er' })).entries[0]).not.toHaveProperty('properties');
	expect((await ok('list', { folder: 'Site' })).entries.find((e) => e.path === 'Site/data.csv')).toMatchObject({ kind: 'file', size: 23 });
	for (const word of HIDDEN_WORDS) expect([word, heard.join('\n').includes(word)]).toEqual([word, false]);
});

test('a long list and a long search come in pages that miss nothing and repeat nothing', async () => {
	await start({ 'Site/z/last.txt': 'needle\n' });
	// Hidden ones in between, so a page can't be a slice of what is stored.
	const names = Array.from({ length: 1100 }, (_, i) => `${i % 3 ? 'Site/Many' : 'Site/Secret/Many'}/n${String(i).padStart(4, '0')}${i % 2 ? '.md' : ' x.md'}`);
	for (let i = 0; i < names.length; i += 200) await laptop.engine.api.commit(names.slice(i, i + 200).map((path) => ({ op: 'note' as const, path, update: 'AAA=', mtime: 1 })), 0);
	// A person's new file is held from their agents for a moment, as from other people.
	world.server.advance(31_000);
	const mine = names.filter((n) => n.startsWith('Site/Many')).sort();
	for (const args of [{ folder: 'Site/Many' }, { folder: 'Site/Many', deep: true }]) {
		const got: string[] = [];
		const sizes: number[] = [];
		let after: string | undefined;
		do {
			const page = await ok('list', { ...args, after });
			got.push(...page.entries.map((e) => e.path));
			sizes.push(page.entries.length);
			after = page.next;
		} while (after !== undefined);
		expect(got.sort()).toEqual(mine);
		expect(sizes).toEqual([LIMITS.agentPage, mine.length - LIMITS.agentPage]);
	}
	expect(paths(await ok('list', { folder: 'Site' }))).toEqual([`Site/Many/ ${mine.length} read`, 'Site/z/ 1 read', 'Site/Claude/ 0 edit']);

	const first = await ok('search', { query: 'needle' });
	expect(first.matches).toEqual([]);
	const second = await ok('search', { query: 'needle', after: first.next });
	expect(second).toMatchObject({ matches: [{ path: 'Site/z/last.txt', line: 1, text: 'needle' }] });
	expect(second.next).toBeUndefined();
	expect(heard.join('\n')).not.toContain('Secret');
}, 60_000);

test('listing and searching read only what the workspace was given, not the vault', async () => {
	await start({ 'Site/z.md': 'needle\n' }, [{ path: 'Site', level: 'read' }, { path: 'Site/Secret', level: 'hidden' }, { path: 'Work', level: 'edit' }]);
	const paths = Array.from({ length: 900 }, (_, i) => `${i % 3 ? 'Diary' : 'Site/Secret'}/n${i}.md`);
	for (let i = 0; i < paths.length; i += 200) await laptop.engine.api.commit(paths.slice(i, i + 200).map((path) => ({ op: 'note' as const, path, update: 'AAA=', mtime: 1 })), 0);
	world.server.advance(31_000);
	const sql = (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
	const all = sql.all;
	let rows = 0;
	sql.all = ((query: string, ...params: never[]) => {
		const got = all.call(sql, query, ...params);
		if (query.includes('path_key >=')) rows += got.length;
		return got;
	}) as typeof sql.all;
	expect((await ok('list', {})).entries).toMatchObject([{ path: 'Site', files: 1 }, { path: 'Work', files: 0 }]);
	expect((await ok('list', { deep: true })).entries).toHaveLength(2);
	expect((await ok('list', { folder: 'Site' })).entries).toHaveLength(1);
	expect((await ok('search', { query: 'needle' })).matches).toHaveLength(1);
	expect(await refusal('list', { folder: 'Diary' })).toContain('no such folder');
	expect(rows).toBeLessThan(10);
});

test('a file cut into so many pieces that reading it would cost is passed over', async () => {
	await start({ 'Site/a.md': 'needle in a note\n' });
	const core = world.server.core(world.vault);
	const p = { vault: world.vault, person: laptop.info.personId, device: laptop.info.deviceId };
	const piece = new TextEncoder().encode('needle\n');
	const hash = await sha256(piece);
	world.server.blobs.set(`${world.vault}/${hash}`, piece);
	core.chunkPresent(p, hash, piece.length);
	for (const [path, n] of [['Site/0-costly.txt', 41], ['Site/1-fine.txt', 40]] as const) {
		const chunks = Array.from({ length: n }, () => ({ hash, size: piece.length }));
		core.commit(p, [{ op: 'put', path, base: null, hash: await contentHash(chunks), size: n * piece.length, mtime: 1, chunks }]);
	}
	world.server.advance(31_000);
	const found = new Set<string>();
	let after: string | undefined;
	do {
		const page = await ok('search', { query: 'needle', after });
		page.matches.forEach((m) => found.add(m.path));
		after = page.next;
	} while (after !== undefined);
	expect([...found].sort()).toEqual(['Site/1-fine.txt', 'Site/a.md']);
	expect(await refusal('read', { path: 'Site/0-costly.txt' })).toContain('too large');
	expect((await ok('read', { path: 'Site/1-fine.txt' })).lines).toBe(40);
});

test('what a person typed a moment ago is kept when an agent writes over it, however often', async () => {
	await start();
	const path = 'Site/Claude/notes.md';
	const { fileId } = await ok('read', { path });
	for (const [i, change] of [['write', { path, text: 'agent 0\n' }], ['write', { path, text: 'agent 1\n' }], ['edit', { path, find: 'by hand 2', replace: 'agent 2' }]].entries()) {
		laptop.fs.put(path, `by hand ${i}\n`);
		await laptop.engine.syncNow();
		await until(async () => (await ok('read', { path })).text === `by hand ${i}\n`);
		const { version } = await ok(change[0] as 'write', change[1] as never);
		// The next is typed once the laptop has the agent's text, or the two would merge.
		await until(async () => (await sha256(new TextEncoder().encode(laptop.fs.text(path)))) === version);
	}
	const { versions } = await laptop.engine.api.noteVersions(fileId);
	const texts = await Promise.all(versions.map(async (v) => (await laptop.engine.api.noteVersion(fileId, v.n)).text));
	for (const i of [0, 1, 2]) expect(texts).toContain(`by hand ${i}\n`);
	// Its own writes one after another keep nothing more, so they can't push a person's text out.
	for (let i = 0; i < 5; i++) await ok('write', { path, text: `again ${i}\n` });
	expect((await laptop.engine.api.noteVersions(fileId)).versions).toHaveLength(versions.length);
});

test('read gives any text file, in pages of lines, with the version of its whole text', async () => {
	await start();
	const note = await ok('read', { path: 'site/README.md' });
	expect(note).toMatchObject({ path: 'Site/readme.md', text: '# Site\nWelcome to the site\n', line: 1, lines: 2, more: false });
	expect(note.version).toMatch(/^[0-9a-f]{64}$/);
	expect(await ok('read', { path: 'Site/Claude/notes.md', line: 2, lines: 1 })).toMatchObject({ text: 'middle\n', line: 2, lines: 3, more: true });
	expect(await ok('read', { path: 'Site/data.csv', line: 2 })).toMatchObject({ text: 'leaf,green\n', line: 2, lines: 2, more: false });
	expect(await refusal('read', { path: 'Site/logo.png' })).toContain("isn't text");
	// A picture under a name that could be text: its bytes decide.
	laptop.fs.put('Site/logo.dat', new Uint8Array([137, 80, 78, 71, 0, 1]));
	await world.settle();
	expect(await refusal('read', { path: 'Site/logo.dat' })).toContain("isn't text");
	expect(await refusal('read', { path: 'Site' })).toContain('no such file');
});

test('a note kept in segments reads, searches and changes as one text', async () => {
	const lines = Array.from({ length: 40_000 }, (_, i) => `line ${i + 1} of a long note`);
	await start({ 'Site/Claude/long.md': lines.join('\n') + '\n' });
	const sql = (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
	expect(sql.all('SELECT 1 FROM note_layouts')).toHaveLength(1);

	let line = 1;
	let text = '';
	let version: string;
	for (;;) {
		const page = await ok('read', { path: 'Site/Claude/long.md', line });
		expect(page.text.length).toBeLessThanOrEqual(LIMITS.agentReadChars);
		text += page.text;
		line += page.text.split('\n').length - 1;
		version = page.version;
		if (!page.more) break;
	}
	expect(text).toBe(lines.join('\n') + '\n');
	expect((await ok('search', { query: 'line 39999' })).matches).toEqual([{ path: 'Site/Claude/long.md', line: 39_999, text: 'line 39999 of a long note' }]);
	const edited = await ok('edit', { path: 'Site/Claude/long.md', find: 'line 39999 of', replace: 'the last but one of' });
	expect(edited.version).not.toBe(version);
	await until(() => laptop.fs.text('Site/Claude/long.md')?.includes('\nthe last but one of a long note\nline 40000') ?? false, 10_000);

	// As long as a tool writes: made in segments, as a device makes one.
	const long = lines.slice(0, 30_000).join('\n');
	expect(await ok('write', { path: 'Site/Claude/made.md', text: long })).toMatchObject({ made: true });
	expect(sql.all('SELECT 1 FROM note_layouts')).toHaveLength(2);
	await until(() => laptop.fs.text('Site/Claude/made.md') === long, 10_000);
}, 60_000);

test('search finds lines in notes and text files, and goes on inside a file that has more', async () => {
	await start({ ...FILES, 'Site/many.txt': 'green\n'.repeat(700) });
	expect(await ok('search', { query: 'GREEN', folder: 'Site/Deep' })).toEqual({ about: expect.any(String), matches: [{ path: 'Site/Deep/er/one.md', line: 5, text: 'green words' }] } as never);
	const all: string[] = [];
	let after: string | undefined;
	let calls = 0;
	do {
		const page = await ok('search', { query: 'green', after });
		expect(page.matches.length).toBeLessThanOrEqual(LIMITS.agentPage);
		all.push(...page.matches.map((m) => `${m.path}:${m.line}`));
		after = page.next;
		calls++;
	} while (after !== undefined);
	expect(calls).toBe(2);
	expect(all).toEqual(['Site/data.csv:2', 'Site/Deep/er/one.md:5', ...Array.from({ length: 700 }, (_, i) => `Site/many.txt:${i + 1}`)]);
	expect((await ok('search', { query: 'hush' })).matches).toEqual([]);
	for (const word of HIDDEN_WORDS.filter((w) => w !== 'hush')) expect([word, heard.join('\n').includes(word)]).toEqual([word, false]);
});

test('write makes notes and files, and replaces them, live for its person', async () => {
	await start();
	const made = await ok('write', { path: 'Site/Claude/new/idea.md', text: '# Idea\n' });
	expect(made).toMatchObject({ path: 'Site/Claude/new/idea.md', made: true });
	expect((await ok('read', { path: made.path })).version).toBe(made.version);
	expect(await ok('write', { path: 'Results/2026/out.json', text: '{"a":1}' })).toMatchObject({ made: true });
	expect(await ok('write', { path: 'Results/2026/empty.txt', text: '' })).toMatchObject({ made: true });
	await until(() => laptop.fs.text('Site/Claude/new/idea.md') === '# Idea\n' && laptop.fs.text('Results/2026/out.json') === '{"a":1}' && laptop.fs.text('Results/2026/empty.txt') === '');

	const note = await ok('write', { path: 'Site/Claude/notes.md', text: 'start\nmiddle, changed\nend\n' });
	expect(note.made).toBe(false);
	const file = await ok('write', { path: 'Site/Claude/log.txt', text: 'all new\n' });
	expect(file.made).toBe(false);
	await until(() => laptop.fs.text('Site/Claude/notes.md') === 'start\nmiddle, changed\nend\n' && laptop.fs.text('Site/Claude/log.txt') === 'all new\n');
	// The text from before is in the note's history, for its person to bring back.
	const { fileId } = await ok('read', { path: 'Site/Claude/notes.md' });
	expect((await laptop.engine.api.noteVersions(fileId)).versions).toHaveLength(1);
	const [listed] = await new AgentApi(laptop.engine.api).list();
	expect(listed.unseen).toBe(5);
});

test('`expect` keeps a write from replacing what someone else wrote, in a note and in a file', async () => {
	await start();
	for (const path of ['Site/Claude/notes.md', 'Site/Claude/log.txt']) {
		const { version } = await ok('read', { path });
		laptop.fs.put(path, 'by hand\n');
		await laptop.engine.syncNow();
		await until(async () => (await ok('read', { path })).text === 'by hand\n');
		expect(await refusal('write', { path, text: 'mine\n', expect: version })).toContain('changed since you read it');
		expect(await refusal('write', { path, text: 'mine\n', expect: null })).toContain('already has that path');
		expect((await ok('read', { path })).text).toBe('by hand\n');
		const now = (await ok('read', { path })).version;
		expect(await ok('write', { path, text: 'mine\n', expect: now })).toMatchObject({ made: false });
	}
	expect(await refusal('write', { path: 'Site/Claude/gone.md', text: 'x', expect: 'a'.repeat(64) })).toContain("isn't there any more");
	expect(await ok('write', { path: 'Site/Claude/fresh.md', text: 'x', expect: null })).toMatchObject({ made: true });
	// The plain form says which version there is now, for a program to compare.
	const plain = await raw(world, `Bearer ${agent.bearer}`, 'POST', 'agent-tools/write', { path: 'Site/Claude/fresh.md', text: 'y', expect: 'b'.repeat(64) });
	expect(plain).toMatchObject({ status: 409, body: { error: 'changed' } });
});

test('edit replaces one piece, while someone else’s change elsewhere stays', async () => {
	await start();
	expect(await ok('edit', { path: 'Site/Claude/notes.md', find: 'middle', replace: 'centre' })).toMatchObject({ replaced: 1 });
	expect(await ok('edit', { path: 'Site/Claude/log.txt', find: 'second', replace: '2nd' })).toMatchObject({ replaced: 1 });
	expect((await ok('read', { path: 'Site/Claude/notes.md' })).text).toBe('start\ncentre\nend\n');
	expect((await ok('read', { path: 'Site/Claude/log.txt' })).text).toBe('first\n2nd\n');
	expect(await refusal('edit', { path: 'Site/Claude/notes.md', find: 'middle', replace: 'x' })).toContain("isn't in the file");
	expect(await refusal('edit', { path: 'Site/Claude/log.txt', find: '\n', replace: 'x' })).toContain('there 2 times');
	expect(await ok('edit', { path: 'Site/Claude/notes.md', find: 't', replace: 'T', all: true })).toMatchObject({ replaced: 3 });
	expect((await ok('read', { path: 'Site/Claude/notes.md' })).text).toBe('sTarT\ncenTre\nend\n');
	await until(() => laptop.fs.text('Site/Claude/notes.md') === 'sTarT\ncenTre\nend\n');
	// Changed by hand at the same time, sent only after the agent's edit: both are kept.
	laptop.fs.put('Site/Claude/notes.md', 'sTarT\ncenTre\nend, by hand\n');
	await ok('edit', { path: 'Site/Claude/notes.md', find: 'sTarT', replace: 'start' });
	await laptop.engine.syncNow();
	await until(() => laptop.fs.text('Site/Claude/notes.md') === 'start\ncenTre\nend, by hand\n');
	expect((await ok('read', { path: 'Site/Claude/notes.md' })).text).toBe('start\ncenTre\nend, by hand\n');
});

test('move and delete', async () => {
	await start();
	const { fileId } = await ok('read', { path: 'Site/Claude/notes.md' });
	expect(await ok('move', { from: 'Site/Claude/notes.md', to: 'Results/2026/notes.md' })).toEqual({ path: 'Results/2026/notes.md', fileId });
	await until(() => laptop.fs.text('Results/2026/notes.md') === 'start\nmiddle\nend\n' && laptop.fs.text('Site/Claude/notes.md') === undefined);
	expect(await refusal('move', { from: 'Results/2026/notes.md', to: 'Results/2026/notes.txt' })).toContain("can't turn a note");
	await ok('write', { path: 'Results/2026/other.md', text: 'x' });
	expect(await refusal('move', { from: 'Results/2026/other.md', to: 'Results/2026/notes.md' })).toContain('pick another name');
	expect(await ok('delete', { path: 'Results/2026/notes.md' })).toMatchObject({ fileId });
	expect(await refusal('read', { path: 'Results/2026/notes.md' })).toContain('no such file');
	expect((await laptop.engine.api.deletedFiles()).map((f) => f.path)).toEqual(['Results/2026/notes.md']);
});

test('a hidden file and one that isn’t there answer alike, whatever is asked', async () => {
	await start();
	const before = (await laptop.engine.api.snapshot()).files.map((f) => `${f.path} ${f.version}`).sort();
	const nobody = 'Site/Claude/nobody.md';
	const hidden = ['Site/private.md', 'Site/Claude/private.md', 'Site/Secret/plan.md', 'Site/Secret/plan.csv', 'Site/prod.pem', 'Site/.env', 'Diary/monday.md', 'top.md', '.obsidian/app.json'];
	for (const path of hidden) {
		expect([path, await refusal('read', { path })]).toEqual([path, await refusal('read', { path: nobody })]);
		expect([path, await refusal('edit', { path, find: 'hush', replace: 'x' })]).toEqual([path, await refusal('edit', { path: nobody, find: 'hush', replace: 'x' })]);
		expect([path, await refusal('move', { from: path, to: 'Site/Claude/taken.md' })]).toEqual([path, await refusal('move', { from: nobody, to: 'Site/Claude/taken.md' })]);
		expect([path, await refusal('delete', { path })]).toEqual([path, await refusal('delete', { path: nobody })]);
	}
	for (const folder of ['Diary', 'Site/Secret', '.obsidian', 'Diary/monday.md']) {
		expect([folder, await refusal('list', { folder })]).toEqual([folder, await refusal('list', { folder: 'Nowhere' })]);
		expect([folder, await refusal('search', { folder, query: 'hush' })]).toEqual([folder, await refusal('search', { folder: 'Nowhere', query: 'hush' })]);
	}
	expect(await refusal('list', { folder: 'Nowhere' })).toContain('no such folder');
	expect(await refusal('search', { folder: 'Nowhere', query: 'hush' })).toContain('no such folder');
	// Writing where it may not: the same whether or not a file is there.
	for (const [there, not] of [['Diary/monday.md', 'Diary/friday.md'], ['Site/Secret/plan.md', 'Site/Secret/none.md'], ['Site/private.md', 'Site/none.md']]) {
		expect([there, await refusal('write', { path: there, text: 'x' })]).toEqual([there, await refusal('write', { path: not, text: 'x' })]);
		expect([there, await refusal('move', { from: 'Site/Claude/notes.md', to: there })]).toEqual([there, await refusal('move', { from: 'Site/Claude/notes.md', to: not })]);
	}
	expect((await laptop.engine.api.snapshot()).files.map((f) => `${f.path} ${f.version}`).sort()).toEqual(before);
	expect(heard.join('\n')).not.toContain('hush');
	expect(heard.join('\n')).not.toContain('monday');
	const plain = async (path: string) => raw(world, `Bearer ${agent.bearer}`, 'POST', 'agent-tools/read', { path });
	expect(await plain('Diary/monday.md')).toEqual(await plain('Diary/friday.md'));
	expect((await plain('Diary/monday.md')).status).toBe(404);
});

test('through a person’s own device the tools reach their files, but no login or hidden folder either', async () => {
	await start();
	const ask = async (tool: AgentTool, args: object) => (await rawAs(world, laptop, 'POST', `agent-tools/${tool}`, args)) as { status: number; body: any };
	expect((await ask('read', { path: 'Diary/monday.md' })).body).toMatchObject({ text: 'green hush\n' });
	expect((await ask('list', {})).body.entries.map((e: { path: string }) => e.path)).toEqual(['Diary', 'Site', 'top.md']);
	for (const path of ['Site/prod.pem', 'Site/.env', '.obsidian/app.json']) {
		expect([path, (await ask('read', { path })).status]).toEqual([path, 404]);
		expect([path, (await ask('delete', { path })).status]).toEqual([path, 404]);
		expect([path, (await ask('write', { path, text: 'x' })).status]).toEqual([path, 403]);
	}
});

test('it changes nothing in a folder it may only read, and puts no login and no unsafe name anywhere', async () => {
	await start();
	const only = 'level "edit"';
	expect(await refusal('write', { path: 'Site/new.md', text: 'x' })).toContain(only);
	expect(await refusal('write', { path: 'Site/readme.md', text: 'x' })).toContain(only);
	expect(await refusal('write', { path: 'Site/data.csv', text: 'x' })).toContain(only);
	expect(await refusal('edit', { path: 'Site/readme.md', find: 'Site', replace: 'x' })).toContain(only);
	expect(await refusal('edit', { path: 'Site/data.csv', find: 'leaf', replace: 'x' })).toContain(only);
	expect(await refusal('delete', { path: 'Site/readme.md' })).toContain(only);
	expect(await refusal('move', { from: 'Site/readme.md', to: 'Site/Claude/readme.md' })).toContain(only);
	expect(await refusal('move', { from: 'Site/Claude/notes.md', to: 'Site/notes.md' })).toContain(only);

	for (const [name, why] of [['.env', 'logins'], ['server.pem', 'logins'], ['.hidden/a.md', 'dot'], ['con.md', 'computers'], ['a:b.md', 'computers'], ['node_modules/a.js', "don't sync"], ['pic.png', "isn't text"]]) {
		expect([name, await refusal('write', { path: `Site/Claude/${name}`, text: 'x' })]).toEqual([name, expect.stringContaining(why)]);
	}
	expect(await refusal('move', { from: 'Site/Claude/log.txt', to: 'Site/Claude/id_rsa' })).toContain('logins');
	expect(await refusal('write', { path: 'Site/Claude/k.md', text: `the key is ${agent.bearer}\n` })).toContain('an Oxidian workspace key');
	expect(await refusal('write', { path: `Site/Claude/${agent.bearer}.md`, text: 'x' })).toContain('an Oxidian workspace key');
	expect(await refusal('edit', { path: 'Site/Claude/log.txt', find: 'first', replace: agent.bearer })).toContain('an Oxidian workspace key');
	expect(await refusal('edit', { path: 'Site/Claude/notes.md', find: 'start', replace: agent.bearer })).toContain('an Oxidian workspace key');
	expect(await refusal('move', { from: 'Site/Claude/log.txt', to: `Site/Claude/${agent.bearer}.txt` })).toContain('an Oxidian workspace key');
	expect(heard.join('\n')).not.toContain(agent.key.secret);
	expect((await laptop.engine.api.snapshot()).files.filter((f) => f.path.startsWith('Site/Claude')).map((f) => f.path).sort()).toEqual(['Site/Claude/log.txt', 'Site/Claude/notes.md', 'Site/Claude/private.md']);
});

test('a note in an exact folder is kept whole, with its Private read from its text', async () => {
	await start();
	await new AgentApi(laptop.engine.api).setExact('results', true);
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	await online(basia);
	const text = 'b  \r\na\n';
	expect(await ok('write', { path: 'Results/2026/log.md', text })).toMatchObject({ made: true });
	await ok('write', { path: 'Results/2026/mine.md', text: '---\nPrivate: true\n---\nx\n' });
	await world.settle();
	expect((await laptop.engine.api.snapshot()).files.find((f) => f.path === 'Results/2026/log.md')).toMatchObject({ kind: 'blob' });
	expect(laptop.fs.text('Results/2026/log.md')).toBe(text);
	expect(basia.fs.text('Results/2026/log.md')).toBe(text);
	expect(basia.fs.text('Results/2026/mine.md')).toBeUndefined();
	expect(await ok('edit', { path: 'Results/2026/log.md', find: 'a\n', replace: 'c\n' })).toMatchObject({ replaced: 1 });
	expect((await ok('read', { path: 'Results/2026/log.md' })).text).toBe('b  \r\nc\n');
	expect((await ok('list', { folder: 'Results/2026' })).entries.map((e) => [e.path, e.kind])).toEqual([['Results/2026/log.md', 'note']]);
});

test('a folder another machine claimed is refused in every tool that writes, saying whose it is, until it is given back', async () => {
	await start();
	const holder = await joinAgent(world, await makeAgent(laptop, 'Night shift', [{ path: 'Site/Claude', level: 'edit' }]));
	await holder.calls.claim('Site/Claude');
	const tries: [AgentTool, object][] = [
		['write', { path: 'Site/Claude/new.md', text: 'x' }],
		['write', { path: 'Site/Claude/new.txt', text: 'x' }],
		['write', { path: 'Site/Claude/notes.md', text: 'x' }],
		['write', { path: 'Site/Claude/log.txt', text: 'x' }],
		['edit', { path: 'Site/Claude/notes.md', find: 'start', replace: 'x' }],
		['edit', { path: 'Site/Claude/log.txt', find: 'first', replace: 'x' }],
		['move', { from: 'Site/Claude/notes.md', to: 'Results/2026/notes.md' }],
		['delete', { path: 'Site/Claude/log.txt' }]
	];
	for (const [tool, args] of tries) expect([tool, args, await refusal(tool, args as never)]).toEqual([tool, args, expect.stringContaining('Another machine that uses "Night shift" has that folder to itself')]);
	await ok('write', { path: 'Results/2026/a.txt', text: 'x' });
	expect(await refusal('move', { from: 'Results/2026/a.txt', to: 'Site/Claude/a.txt' })).toContain('"Night shift"');
	expect((await ok('read', { path: 'Site/Claude/notes.md' })).text).toBe('start\nmiddle\nend\n');
	expect((await ok('read', { path: 'Site/Claude/log.txt' })).text).toBe('first\nsecond\n');
	const plain = await raw(world, `Bearer ${agent.bearer}`, 'POST', 'agent-tools/delete', { path: 'Site/Claude/log.txt' });
	expect(plain).toMatchObject({ status: 409, body: { error: 'claimed', current: { folder: 'Site/Claude', name: 'Night shift', mine: false } } });
	// Its machine's name is another agent's own words.
	expect(plain.body.current).not.toHaveProperty('machine');
	await holder.calls.releaseClaim('Site/Claude');
	expect(await ok('write', { path: 'Site/Claude/log.txt', text: 'mine now\n' })).toMatchObject({ made: false });
});

test('another person’s file at the same path is found at the name it’s shown by', async () => {
	await start({ 'Site/Claude/Plan.md': 'mine\n' });
	const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
	const { files } = world.server.core(world.vault);
	const p = { vault: world.vault, person: basia.info.personId, device: basia.info.deviceId };
	// Made while neither had the other's yet: written past the check a device's commit gets.
	(files as unknown as { taken: () => void }).taken = () => {};
	world.server.core(world.vault).commit(p, [{ op: 'note', path: 'Site/Claude/Plan.md', update: 'AAA=', mtime: 1 }]);
	world.server.advance(31_000);
	expect(paths(await ok('list', { folder: 'Site/Claude' })).sort()).toEqual(['Site/Claude/Plan (Basia).md edit', 'Site/Claude/Plan.md edit']);
	expect((await ok('read', { path: 'Site/Claude/Plan (Basia).md' })).text).toBe('');
	expect((await ok('read', { path: 'Site/Claude/plan.md' })).text).toBe('mine\n');
	expect(await refusal('read', { path: 'Site/Claude/Plan (Ada).md' })).toContain('no such file');
	await ok('write', { path: 'Site/Claude/Plan (Basia).md', text: 'hers\n' });
	expect((await ok('read', { path: 'Site/Claude/Plan.md' })).text).toBe('mine\n');
});

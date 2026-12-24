import { afterEach, expect, test } from 'bun:test';
import { appendFile, mkdir, readFile, rename } from 'node:fs/promises';
import { AgentApi } from '@oxidian/sync-client';
import type { AgentFolder } from '@oxidian/protocol';
import { makeAgent, sentTo, type MadeAgent } from './agent-harness';
import { Box, linkTo, USUAL, type Runtime } from './e2e-cli-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * Several machines and people around one workspace, whole: the built program on the agent's machines, engines on the
 * people's devices, and an agent with nothing but `curl`. (One machine and its person: e2e-agents-whole.test.ts.)
 */
const LONG = 900_000;
const SOON = 120_000;
let world: World;
const boxes: Box[] = [];
afterEach(async () => {
	for (const box of boxes.splice(0)) await box.destroy();
	await world?.stop();
}, LONG);

const RUNTIMES = (['node', 'bun'] as const).filter((r) => r === 'bun' || Bun.which('node'));
const FOLDERS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/Claude', level: 'edit' }
];

async function start(files: Record<string, string | Uint8Array>): Promise<TestDevice> {
	world = new World();
	// Cuts files as every real device does (see e2e-cli.test.ts).
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as JoinOptions['agent'] });
	await online(laptop);
	for (const [path, content] of Object.entries(files)) laptop.fs.put(path, content);
	await world.settle();
	return laptop;
}
async function joined(runtime: Runtime, made: MadeAgent, name: string, ...options: string[]): Promise<Box> {
	const box = await Box.make(runtime);
	boxes.push(box);
	expect((await box.ask('join', linkTo(world, made), 'vault', '--name', name, ...options)).code).toBe(0);
	return box;
}

for (const runtime of RUNTIMES)
	test(
		`${runtime}: a session log that only grows, in an exact folder one machine claimed: the next takes over, and it stays one file`,
		async () => {
			const laptop = await start({ 'Site/readme.md': '# Site\n', 'Site/Claude/notes.md': 'start\n' });
			const calls = new AgentApi(laptop.engine.api);
			await calls.setExact('Site/Claude/Logs', true);
			const made = await makeAgent(laptop, 'Claude', FOLDERS);
			const one = await joined(runtime, made, 'box one');
			const two = await joined(runtime, made, 'box two');
			for (const box of [one, two]) await box.ask('add', 'Site/Claude');
			expect((await one.ask('claim', 'Site/Claude/Logs')).json).toMatchObject({ ok: true, kept: true });

			// Both kinds: a `.md` is what would be merged anywhere else. Line endings and a missing last one stay as they are.
			const LOGS = ['Site/Claude/Logs/session.jsonl', 'Site/Claude/Logs/session.md'];
			const written = Object.fromEntries(LOGS.map((path) => [path, '']));
			const grow = async (box: Box, line: string) => {
				await mkdir(box.at('Site/Claude/Logs'), { recursive: true });
				for (const path of LOGS) {
					written[path] += line;
					await appendFile(box.at(path), line);
				}
			};
			for (let i = 0; i < 8; i++, await Bun.sleep(400)) await grow(one, `{"one": ${i}}${i % 2 ? '\r\n' : '\n'}`);
			expect((await one.ask('flush')).json).toMatchObject({ ok: true, conflicts: [] });
			await grow(one, '{"one": "last"}\n');
			expect((await one.ask('flush')).json).toMatchObject({ ok: true, conflicts: [] });

			// The second machine has it to read, is told who writes, and what it adds stays with it meanwhile.
			await until(async () => (await two.text(LOGS[0])) === written[LOGS[0]] && (await two.text(LOGS[1])) === written[LOGS[1]], SOON);
			const told = await two.ask('claim', 'Site/Claude/Logs');
			expect(told).toMatchObject({ code: 7, json: { code: 'claimed', message: expect.stringContaining('box one') } });

			await one.kill();
			world.server.advance(60_000);
			expect(await two.ask('claim', 'Site/Claude/Logs')).toMatchObject({ code: 7, json: { code: 'claimed' } });
			world.server.advance(4 * 60_000 + 5_000);
			expect((await two.ask('claim', 'Site/Claude/Logs')).json).toMatchObject({ ok: true, claim: { machine: 'box two', mine: true } });

			await grow(two, '{"two": 1}\n');
			expect((await two.ask('flush')).json).toMatchObject({ ok: true, conflicts: [] });
			await grow(two, '{"two": "no line end"}');
			expect((await two.ask('flush')).json).toMatchObject({ ok: true, conflicts: [] });
			for (const path of LOGS) {
				await until(() => laptop.fs.text(path) === written[path], SOON);
				expect(await readFile(two.at(path), 'utf8')).toBe(written[path]);
			}
			// One of each, everywhere: no version was set beside it.
			const there = (await laptop.engine.api.snapshot()).files.filter((f) => f.path.startsWith('Site/Claude/Logs/'));
			expect(there.map((f) => [f.path, f.kind]).sort()).toEqual(LOGS.map((path) => [path, 'blob']));
			expect((await two.vault()).filter((p) => p.includes('/Logs/'))).toEqual(LOGS);
			expect([...laptop.fs.files.keys()].filter((p) => p.includes('/Logs/')).sort()).toEqual(LOGS);
		},
		LONG
	);

for (const runtime of RUNTIMES)
	test(
		`${runtime}: a lane over a folder the agent may only read: it proposes, its person merges, and a clash on one line waits`,
		async () => {
			const page = (...lines: string[]) => `${lines.join('\n')}\n`;
			const laptop = await start({ 'Site/home.md': page('# Home', '', 'one', 'two', 'three', 'four', 'five'), 'Site/plan.md': page('# Plan', '', 'we start in May') });
			const made = await makeAgent(laptop, 'Claude', FOLDERS);
			const box = await joined(runtime, made, 'box');
			const { folder } = (await box.ask('lane', 'open', 'better', '--base', 'Site')).json.lanes[0];
			expect((await box.ask('lane', 'take', 'Site/home.md', 'Site/plan.md')).code).toBe(0);
			await box.put(`${folder}/home.md`, page('# Home', '', 'one', 'two', 'three', 'four', 'five, from the agent'));
			await box.put(`${folder}/plan.md`, page('# Plan', '', 'we start in June'));

			// Meanwhile its person changes another line of the one, and the same line of the other.
			laptop.fs.put('Site/home.md', page('# Home', '', 'one, from Arthur', 'two', 'three', 'four', 'five'));
			laptop.fs.put('Site/plan.md', page('# Plan', '', 'we start in April'));
			await laptop.engine.syncNow();
			const diff = await box.ask('lane', 'diff', 'better');
			expect(diff.json).toMatchObject({ ok: true, files: [{ path: 'home.md', state: 'ready' }, { path: 'plan.md', state: 'conflict' }] });

			// Its own merge changes nothing in a folder it may only read.
			const before = [laptop.fs.text('Site/home.md'), laptop.fs.text('Site/plan.md')];
			expect(await box.ask('lane', 'merge')).toMatchObject({ code: 7, json: { ok: false, exit: 7, merged: [] } });
			await laptop.engine.syncNow();
			expect([laptop.fs.text('Site/home.md'), laptop.fs.text('Site/plan.md')]).toEqual(before);

			const calls = new AgentApi(laptop.engine.api);
			const [lane] = await calls.lanes();
			expect(lane).toMatchObject({ name: 'better', base: 'Site', state: 'open' });
			const seen = Object.fromEntries((await calls.laneDiff(lane.laneId)).files.map((f) => [f.path, f.version]));
			expect(await calls.laneMerge(lane.laneId, { seen })).toMatchObject({ merged: ['home.md'], conflicts: [{ path: 'plan.md' }] });
			const both = page('# Home', '', 'one, from Arthur', 'two', 'three', 'four', 'five, from the agent');
			await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/home.md') === both), SOON);
			expect(laptop.fs.text('Site/plan.md')).toBe(page('# Plan', '', 'we start in April'));
			// The clash waits in the lane with the agent's words, and the merged file has left it.
			await until(async () => (await box.text(`${folder}/home.md`)) === undefined, SOON);
			expect(await box.text(`${folder}/plan.md`)).toBe(page('# Plan', '', 'we start in June'));
			expect((await calls.lanes())[0].state).toBe('open');
		},
		LONG
	);

test(
	'with only the key and curl: list, read and write over MCP and plainly, and outside its folders nothing is there',
	async () => {
		const laptop = await start({ 'Site/readme.md': '# Site\n', 'Site/Claude/notes.md': 'start\n', 'Diary/monday.md': 'diarywords\n' });
		const made = await makeAgent(laptop, 'Claude', FOLDERS);
		const base = `${world.server.url}/api/vaults/${world.vault}`;
		/** One `curl`, its header from its standard input: a process's arguments can be read by others on the machine. */
		const curl = async (rest: string, body: object, ...headers: string[]) => {
			const args = ['curl', '-sS', '-K', '-', '-H', 'content-type: application/json', '-H', 'accept: application/json, text/event-stream', ...headers.flatMap((h) => ['-H', h]), '-w', '\n%{http_code}', '--data-binary', JSON.stringify(body), `${base}/${rest}`];
			const child = Bun.spawn(args, { stdin: new Blob([`header = "authorization: Bearer ${made.bearer}"\n`]), stdout: 'pipe', stderr: 'pipe', windowsHide: true });
			const out = await new Response(child.stdout).text();
			const cut = out.lastIndexOf('\n');
			return { status: Number(out.slice(cut + 1)), body: out.slice(0, cut) ? JSON.parse(out.slice(0, cut)) : null };
		};
		let id = 0;
		const rpc = (method: string, params: object) => curl('mcp', { jsonrpc: '2.0', id: ++id, method, params }, ...(id > 1 ? ['mcp-protocol-version: 2025-11-25'] : []));
		const call = async (name: string, args: object) => (await rpc('tools/call', { name, arguments: args })).body.result;

		expect(await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'curl', version: '8' } })).toMatchObject({ status: 200, body: { result: { protocolVersion: '2025-11-25' } } });
		expect(await curl('mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, 'mcp-protocol-version: 2025-11-25')).toEqual({ status: 202, body: null });
		expect((await rpc('tools/list', {})).body.result.tools).toHaveLength(7);
		const listed = await call('list', { deep: true });
		expect(listed.structuredContent.entries.map((e: { path: string }) => e.path)).toEqual(expect.arrayContaining(['Site/Claude/notes.md', 'Site/readme.md']));
		expect(JSON.stringify(listed)).not.toContain('Diary');
		expect((await call('read', { path: 'Site/readme.md' })).structuredContent.text).toBe('# Site\n');
		expect((await call('write', { path: 'Site/Claude/by curl.md', text: 'sent by curl\n' })).isError).toBe(false);
		await until(() => laptop.fs.text('Site/Claude/by curl.md') === 'sent by curl\n', SOON);
		expect((await call('write', { path: 'Site/readme.md', text: 'mine\n' })).isError).toBe(true);

		const plain = (tool: string, args: object) => curl(`agent-tools/${tool}`, args);
		expect(await plain('read', { path: 'Site/Claude/by curl.md' })).toMatchObject({ status: 200, body: { text: 'sent by curl\n' } });
		// The one is there and the other isn't; the answers don't say which.
		const word = (answer: unknown, path: string) => JSON.stringify(answer).replaceAll(path, '…').replace(/"id":\d+/, '');
		for (const [tool, args] of [['read', {}], ['write', { text: 'x' }], ['edit', { find: 'diarywords', replace: 'x' }], ['delete', {}]] as const) {
			const [there, not] = [{ path: 'Diary/monday.md', ...args }, { path: 'Diary/friday.md', ...args }];
			const mcp = [await call(tool, there), await call(tool, not)];
			expect([tool, mcp[0].isError, word(mcp[0], there.path)]).toEqual([tool, true, word(mcp[1], not.path)]);
			const [a, b] = [await plain(tool, there), await plain(tool, not)];
			expect([tool, a.status < 400, word(a, there.path)]).toEqual([tool, false, word(b, not.path)]);
		}
		await laptop.engine.syncNow();
		expect(laptop.fs.text('Diary/monday.md')).toBe('diarywords\n');
		expect((await laptop.engine.api.snapshot()).files.map((f) => f.path)).not.toContain('Diary/friday.md');
	},
	LONG
);

test(
	'whatever an agent that may see everything does to its person’s Private notes, another person never sees one',
	async () => {
		const priv = (words: string) => `---\nPrivate: true\n---\n${words}\n`;
		const laptop = await start({
			'Shared/public.md': 'for everyone\n',
			'Diary/edited on disk.md': `${priv('wordsdisk')}![[secret.png]]\n`,
			'Diary/edited by tool.md': priv('wordstool'),
			'Diary/written over.md': priv('wordsover'),
			'Diary/broken.md': priv('wordsbroken'),
			'Diary/moved on disk.md': priv('wordsmoved'),
			'Diary/moved by tool.md': priv('wordsmovedtool'),
			'Locked/seen moving.md': 'wordslocked\n',
			'Locked/moved while away.md': 'wordsaway\n',
			'Locked/tool.md': 'wordslockedtool\n',
			'Pics/secret.png': 'picturewords'
		});
		await laptop.engine.api.setPathSetting('folder', 'Locked', 'hidden');
		const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		await online(basia);
		await world.settle();
		expect([...basia.fs.files.keys()].filter((p) => p.endsWith('.md') || p.endsWith('.png'))).toEqual(['Shared/public.md']);

		const made = await makeAgent(laptop, 'Claude', [{ path: '', level: 'edit' }], { includePrivate: true });
		const box = await joined(USUAL, made, 'box');
		expect((await box.ask('add', '.')).json.downloaded).toHaveLength(11);
		await Bun.sleep(3_000);

		// Files here, as an agent changes them…
		await box.put('Diary/edited on disk.md', 'wordsdisk, and more\n![[secret.png]]\n');
		await box.put('Diary/broken.md', '---\nPrivate: [\n---\nwordsbroken\n');
		await rename(box.at('Diary/moved on disk.md'), box.at('Shared/moved on disk.md'));
		await rename(box.at('Locked/seen moving.md'), box.at('Shared/seen moving.md'));
		await box.put('Shared/gallery.md', 'look: ![[secret.png]]\n');
		await box.put('Shared/public.md', 'for everyone\nand from the agent\n');
		// The new note holds a line of one that was rewritten here just now, so it waits until the agent says that it's meant; nothing else does.
		const held = await box.ask('flush');
		expect([held.code, held.json.waiting.map((w: { path: string }) => w.path)]).toEqual([5, ['Shared/gallery.md']]);
		expect((await box.ask('flush', '--allow-new', 'Shared/gallery.md')).code).toBe(0);
		// …and with nothing running that could see it was a move.
		await box.run(['stop']);
		await rename(box.at('Locked/moved while away.md'), box.at('Shared/moved while away.md'));
		expect((await box.ask('flush')).code).toBe(0);
		// The same with the tools.
		const tool = async (name: string, args: object) => {
			const res = await fetch(`${world.server.url}/api/vaults/${world.vault}/agent-tools/${name}`, { method: 'POST', headers: { authorization: `Bearer ${made.bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
			expect([name, args, res.status]).toEqual([name, args, 200]);
		};
		await tool('edit', { path: 'Diary/edited by tool.md', find: 'Private: true', replace: 'Private: false' });
		await tool('write', { path: 'Diary/written over.md', text: 'wordsover, rewritten\n' });
		await tool('move', { from: 'Diary/moved by tool.md', to: 'Shared/moved by tool.md' });
		await tool('move', { from: 'Locked/tool.md', to: 'Shared/tool.md' });
		await world.settle(6);
		world.server.advance(60 * 60_000);
		await world.settle(3);

		// All of it happened, for its person…
		expect(laptop.fs.text('Diary/edited on disk.md')).toContain('and more');
		expect(laptop.fs.text('Diary/written over.md')).toBe('wordsover, rewritten\n');
		const MOVED = ['Shared/moved by tool.md', 'Shared/moved on disk.md', 'Shared/moved while away.md', 'Shared/seen moving.md', 'Shared/tool.md'];
		expect([...laptop.fs.files.keys()].filter((p) => /^(Shared|Locked)\//.test(p)).sort()).toEqual(['Shared/gallery.md', ...MOVED, 'Shared/public.md'].sort());
		// …and only what was shared already for the others: those there, and one who comes later. What the agent made waits too.
		const carl = await world.join(await laptop.engine.api.invite('person'), 'Carl', 'c', 'Carl');
		await online(carl);
		await world.settle(4);
		for (const other of [basia, carl]) {
			expect([other.name, ...[...other.fs.files.keys()].filter((p) => p.endsWith('.md') || p.endsWith('.png')).sort()]).toEqual([other.name, 'Shared/public.md']);
			const sent = sentTo(world, other);
			expect(sent).toContain('and from the agent');
			expect(['wordsdisk', 'wordstool', 'wordsover', 'wordsbroken', 'wordsmoved', 'wordslocked', 'wordsaway', 'picturewords', 'gallery', ...MOVED].filter((w) => sent.includes(w))).toEqual([]);
		}
		// Its person is told which wait for them. Shared, the agent's own note is there for the others, and still not the picture it put in it.
		const itsOwn = (await laptop.engine.api.heldFiles()).filter((f) => f.reason === 'agent-made');
		expect(itsOwn.map((f) => f.path)).toEqual(['Shared/gallery.md']);
		await laptop.engine.api.release(itsOwn[0].fileId);
		await world.settle(4);
		for (const other of [basia, carl]) expect([other.fs.text('Shared/gallery.md'), sentTo(world, other).includes('picturewords')]).toEqual(['look: ![[secret.png]]\n', false]);
		expect((await laptop.engine.api.heldFiles()).filter((f) => f.reason === 'held').map((f) => f.path)).toEqual(expect.arrayContaining(['Diary/edited on disk.md', 'Diary/edited by tool.md', 'Diary/written over.md', 'Shared/seen moving.md', 'Shared/tool.md']));
	},
	LONG
);

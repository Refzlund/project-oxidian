import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { makeAgent } from './agent-harness';
import { Box, linkTo } from './e2e-cli-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What the built program asks the server for besides syncing: lists without downloading, claims, lanes, and the tools over
 * MCP. (The syncing itself, and how the program fails, are in e2e-cli.test.ts and e2e-cli-safety.test.ts.)
 */
const LONG = 600_000;
let world: World;
const boxes: Box[] = [];
afterEach(async () => {
	for (const box of boxes.splice(0)) await box.destroy();
	await world?.stop();
}, LONG);

const FOLDERS = [
	{ path: 'Site', level: 'read' as const },
	{ path: 'Site/Claude', level: 'edit' as const }
];

/** A laptop with a project, and as many machines of one workspace as asked for, joined. */
async function start(machines: number): Promise<{ laptop: TestDevice; at: Box[] }> {
	world = new World();
	// Cuts files as the program does (see e2e-cli.test.ts).
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as JoinOptions['agent'] });
	await online(laptop);
	laptop.fs.put('Site/readme.md', '---\nstatus: draft\n---\n# Site\n\none\ntwo\nthree\n');
	laptop.fs.put('Site/logo.png', new Uint8Array([1, 2, 3]));
	laptop.fs.put('Site/Claude/notes.md', 'start\n');
	laptop.fs.put('Diary/monday.md', 'secret diary words\n');
	await world.settle();
	const made = await makeAgent(laptop, 'Claude', FOLDERS);
	const at: Box[] = [];
	for (let i = 0; i < machines; i++) {
		const box = await Box.make();
		boxes.push(box);
		expect((await box.ask('join', linkTo(world, made), 'vault', '--name', `box ${i}`)).code).toBe(0);
		at.push(box);
	}
	return { laptop, at };
}

test(
	'ls says what is there, what it may do with it and what is here, and downloads nothing',
	async () => {
		const { at } = await start(1);
		const [box] = at;
		await box.ask('add', 'Site/Claude');
		const listed = (await box.ask('ls', 'Site', '--deep', '--properties')).json;
		expect(listed).toMatchObject({ ok: true, path: 'Site' });
		const byPath = Object.fromEntries(listed.entries.map((e: { path: string }) => [e.path, e]));
		expect(byPath['Site/readme.md']).toMatchObject({ kind: 'note', level: 'read', here: false, properties: { status: 'draft' } });
		expect(byPath['Site/logo.png']).toMatchObject({ kind: 'file', size: 3, here: false });
		expect(byPath['Site/Claude/notes.md']).toMatchObject({ kind: 'note', level: 'edit', here: true });
		expect(await box.vault()).toEqual(['Site/Claude/notes.md']);
		const all = await box.run(['ls', '--deep']);
		expect(all.out).toContain('Site/logo.png  (3 B, read only)');
		expect(all.out).not.toContain('Diary');
		expect(await box.ask('ls', 'Diary')).toMatchObject({ code: 1, json: { ok: false, exit: 1, code: 'not-found', message: expect.stringContaining('"Diary"') } });
	},
	LONG
);

test(
	'a claimed folder keeps the other machine out until it is given back, and says who has it',
	async () => {
		const { laptop, at } = await start(2);
		const [one, two] = at;
		for (const box of at) await box.ask('add', 'Site/Claude');
		expect((await one.ask('claim', 'Site/Claude')).json).toMatchObject({ ok: true, kept: true, claim: { folder: 'Site/Claude', machine: 'box 0', mine: true } });
		expect(await two.ask('claim', 'Site/Claude')).toMatchObject({ code: 7, json: { ok: false, exit: 7, code: 'claimed', message: expect.stringContaining('box 0') } });
		await two.put('Site/Claude/two.md', 'two\n');
		const held = await two.ask('flush', '--wait', '5');
		expect(held).toMatchObject({ code: 5, json: { waiting: [{ path: 'Site/Claude/two.md', why: expect.stringContaining('box 0') }] } });
		expect((await two.ask('status')).json.claims).toMatchObject([{ folder: 'Site/Claude', mine: false }]);

		await one.put('Site/Claude/one.md', 'one\n');
		expect((await one.ask('flush')).code).toBe(0);
		expect((await one.ask('release', 'Site/Claude')).json).toEqual({ ok: true, released: 'Site/Claude' });
		expect((await two.ask('flush')).code).toBe(0);
		await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/Claude/two.md') === 'two\n'), 60_000);
		expect(await two.ask('claim', 'Site')).toMatchObject({ code: 7, json: { code: 'forbidden' } });
	},
	LONG
);

test(
	'a lane over a folder it may only read: taken, changed, compared, refused to merge, and merged by its person',
	async () => {
		const { laptop, at } = await start(1);
		const [box] = at;
		const opened = (await box.ask('lane', 'open', 'redesign', '--base', 'Site')).json;
		const { folder } = opened.lanes[0];
		expect(opened).toMatchObject({ ok: true, lanes: [{ name: 'redesign', base: 'Site' }] });
		// Named from the base, as the vault names it, or as it lies on this disk: all the same file.
		expect((await box.ask('lane', 'take', 'Site/readme.md')).json).toMatchObject({ ok: true, files: [{ path: 'readme.md', state: 'same' }] });
		expect(await box.text(`${folder}/readme.md`)).toContain('# Site');
		await box.put(`${folder}/readme.md`, '---\nstatus: draft\n---\n# Site\n\none\ntwo\nthree, better\n');
		expect((await box.ask('lane', 'diff', 'redesign')).json).toMatchObject({ ok: true, files: [{ path: 'readme.md', change: 'changed', state: 'ready' }] });
		expect(await box.ask('lane', 'merge')).toMatchObject({ code: 7, json: { ok: false, exit: 7, merged: [], refused: ['readme.md'], hint: expect.stringContaining('from Obsidian') } });
		expect(await box.ask('lane', 'diff', '--lane', 'other')).toMatchObject({ code: 1, json: { code: 'no-lane', hint: expect.stringMatching(/^Open are: "redesign" \(id /) } });

		const calls = new AgentApi(laptop.engine.api);
		const [lane] = await calls.lanes();
		// A person merges what they were shown, as the plugin does.
		const seen = Object.fromEntries((await calls.laneDiff(lane.laneId)).files.map((f) => [f.path, f.version]));
		expect((await calls.laneMerge(lane.laneId, { seen })).merged).toEqual(['readme.md']);
		await until(async () => (await laptop.engine.syncNow(), laptop.fs.text('Site/readme.md')?.includes('three, better') ?? false), 60_000);
	},
	LONG
);

test(
	'the same workspace as MCP tools over standard input and output',
	async () => {
		const { at } = await start(1);
		const lines = [
			{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
			{ jsonrpc: '2.0', method: 'notifications/initialized' },
			{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
			{ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'read', arguments: { path: 'Site/Claude/notes.md' } } },
			{ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'read', arguments: { path: 'Diary/monday.md' } } }
		];
		const ran = await at[0].run(['mcp'], { stdin: lines.map((l) => JSON.stringify(l)).join('\n') });
		expect(ran.code).toBe(0);
		const said = Object.fromEntries(ran.out.trim().split('\n').map((l) => JSON.parse(l)).map((m) => [m.id, m.result]));
		expect(Object.keys(said)).toEqual(['1', '2', '3', '4']);
		expect(said[2].tools.length).toBe(7);
		expect(JSON.stringify(said[3])).toContain('start');
		expect(said[4].isError).toBe(true);
		expect(ran.out).not.toContain('secret diary words');
	},
	LONG
);

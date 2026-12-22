import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { joinCommands, LIMITS } from '@oxidian/protocol';
import { AgentApi, joinWorkspace } from '@oxidian/sync-client';
import { makeAgent, type MadeAgent } from './agent-harness';
import { addressOf, Box, inFront, linkTo, programText, proxy, type Runtime } from './e2e-cli-harness';
import { online, randomBytes, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * The built program, run by Node and Bun as processes of their own, against the real server: what an agent sees of it, and
 * what its person gets. A run takes seconds (each command is a process), so each test tells one story.
 */
const LONG = 600_000;
let world: World;
const boxes: Box[] = [];
const fronts: { stop(): Promise<void> }[] = [];
afterEach(async () => {
	for (const box of boxes.splice(0)) await box.destroy();
	for (const f of fronts.splice(0)) await f.stop();
	await world?.stop();
}, LONG);

const FOLDERS = [
	{ path: 'Site', level: 'read' as const },
	{ path: 'Site/Claude', level: 'edit' as const }
];

async function start(files: Record<string, string | Uint8Array> = {}): Promise<{ laptop: TestDevice; made: MadeAgent }> {
	world = new World();
	// Cuts files as every real device does, the program among them: with the tests' small pieces the same bytes would have
	// another content hash here, and each side would send the other's file back as changed.
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as JoinOptions['agent'] });
	await online(laptop);
	for (const [path, content] of Object.entries({ 'Site/readme.md': '# Site\n', 'Site/Claude/notes.md': 'start\n', 'Diary/monday.md': 'secret diary words\n', ...files })) laptop.fs.put(path, content);
	await world.settle();
	return { laptop, made: await makeAgent(laptop, 'Claude', FOLDERS) };
}
async function newBox(runtime?: Runtime): Promise<Box> {
	const box = await Box.make(runtime);
	boxes.push(box);
	return box;
}
function front(...args: Parameters<typeof inFront>): ReturnType<typeof inFront> {
	const f = inFront(...args);
	fronts.push(f);
	return f;
}
const has = (laptop: TestDevice, path: string, text: string) => until(async () => (await laptop.engine.syncNow(), laptop.fs.text(path) === text), 60_000);

describe.each(['node', 'bun'] as const)('under %s', (runtime) => {
	test.skipIf(runtime === 'node' && !Bun.which('node'))(
		'joins with nothing, fetches what it asks for, sends what it writes, and carries on from an empty machine',
		async () => {
			const { laptop, made } = await start();
			const box = await newBox(runtime);
			const joined = await box.ask('join', linkTo(world, made), 'vault');
			expect([joined.code, joined.err]).toEqual([0, '']);
			expect(joined.json).toMatchObject({ ok: true, folder: join(box.work, 'vault'), workspace: 'Claude', person: 'Arthur', folders: FOLDERS, watching: true, again: false });
			expect(await box.vault()).toEqual([]);

			// Beside the folder, as the instruction has it: the joined folder is found, and named by its path on the disk too.
			expect((await box.ask('add', 'vault/Site/Claude')).json).toMatchObject({ ok: true, paths: ['Site/Claude'], downloaded: ['Site/Claude/notes.md'], missing: [] });
			expect((await box.ask('add', 'Site/readme.md')).json.downloaded).toEqual(['Site/readme.md']);
			expect(await box.vault()).toEqual(['Site/Claude/notes.md', 'Site/readme.md']);

			const bytes = randomBytes(1_500_000, 7);
			await box.put('Site/Claude/result.md', 'done\n');
			await box.put('Site/Claude/data/big.bin', bytes);
			await box.put('Site/Claude/notes.md', 'start\nand more\n');
			const flushed = await box.ask('flush');
			expect(flushed.json).toMatchObject({ ok: true, exit: 0, waiting: [], refused: [], conflicts: [] });
			expect(flushed.code).toBe(0);
			await has(laptop, 'Site/Claude/result.md', 'done\n');
			expect(laptop.fs.text('Site/Claude/notes.md')).toBe('start\nand more\n');
			expect(Bun.deepEquals(laptop.fs.files.get('Site/Claude/data/big.bin')?.bytes, bytes)).toBe(true);

			// What the person writes comes by itself.
			laptop.fs.put('Site/Claude/notes.md', 'start\nand more\nfrom Arthur\n');
			await laptop.engine.syncNow();
			await until(async () => (await box.text('Site/Claude/notes.md')) === 'start\nand more\nfrom Arthur\n', 60_000);

			const status = (await box.ask('status')).json;
			expect(status).toMatchObject({ ok: true, connection: 'live', watching: true, waiting: [], refused: [], deletesHeld: 0, workspace: 'Claude' });
			expect(status.kept.map((k: { path: string; files: number }) => [k.path, k.files])).toEqual([['Site/Claude', 3], ['Site/readme.md', 1]]);

			// The key is on this machine once: in the state folder's own file, not in the synced folder, the log or an answer.
			const holding: string[] = [];
			for (const file of await box.files(box.dir)) if ((await readFile(join(box.dir, file))).includes(made.key.secret)) holding.push(file.replace(/state\/oxidian\/[^/]+/, 'state'));
			expect(holding).toEqual(['state/state.json']);
			expect(joined.out + flushed.out).not.toContain(made.key.secret);

			await box.destroy();
			const next = await newBox(runtime);
			expect((await next.run(['join', addressOf(world), 'vault', '--json'], { env: { OXIDIAN_KEY: made.bearer } })).json).toMatchObject({ ok: true, again: false });
			expect((await next.ask('add', 'Site/Claude')).json.downloaded).toEqual(['Site/Claude/data/big.bin', 'Site/Claude/notes.md', 'Site/Claude/result.md']);
			expect(Bun.deepEquals(new Uint8Array(await readFile(next.at('Site/Claude/data/big.bin'))), bytes)).toBe(true);
		},
		LONG
	);
});

test(
	'every way flush can fail has its exit code, says what to do, and is whole as JSON',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();

		// Before joining, and with the wrong words.
		expect(await box.ask('status')).toMatchObject({ code: 3, json: { ok: false, exit: 3, code: 'not-joined', hint: expect.stringContaining(`\`${box.called} join <link> <folder>\``) } });
		expect(await box.ask('frobnicate')).toMatchObject({ code: 2, json: { ok: false, exit: 2, code: 'usage' } });
		expect(await box.ask('flush', '--fast')).toMatchObject({ code: 2, json: { message: `\`${box.called} flush\` has no option --fast.` } });
		expect(await box.ask('join', 'https://example.com/other')).toMatchObject({ code: 2, json: { message: 'That isn\'t a workspace link.' } });
		expect(await box.ask('join', addressOf(world))).toMatchObject({ code: 2, json: { message: 'The link holds no key.', hint: expect.stringContaining('OXIDIAN_KEY') } });
		const wrong = await box.ask('join', linkTo(world, { ...made, key: { ...made.key, secret: 'x'.repeat(43) } }));
		expect(wrong).toMatchObject({ code: 4, json: { ok: false, exit: 4, code: 'unauthorized' } });
		await mkdir(join(box.work, 'full'));
		await writeFile(join(box.work, 'full', 'mine.txt'), 'x');
		expect(await box.ask('join', linkTo(world, made), 'full')).toMatchObject({ code: 2, json: { hint: expect.stringContaining('--use-existing') } });

		// The key through standard input, and no background process.
		const joined = await box.run(['join', addressOf(world), 'vault', '--stdin', '--no-watch', '--json'], { stdin: `${made.bearer}\n` });
		expect(joined.json).toMatchObject({ ok: true, watching: false });
		expect(await box.holder()).toBeNull();
		await box.ask('add', 'Site/Claude');

		// A login by its name, one by what it holds, a hidden file and a name Windows can't hold; the rest still goes.
		await box.put('Site/Claude/.env', 'A=1');
		await box.put('Site/Claude/deploy.md', `token: ${['ghp', 'a1'.repeat(18)].join('_')}\n`);
		await box.put('Site/Claude/.hidden', 'x');
		await box.put('Site/Claude/fine.md', 'fine\n');
		const refused = await box.ask('flush');
		expect(refused).toMatchObject({ code: 5, json: { ok: false, exit: 5, code: 'not-sent', waiting: [] } });
		expect(refused.json.refused.map((r: { path: string }) => r.path)).toEqual(['Site/Claude/.env', 'Site/Claude/.hidden', 'Site/Claude/deploy.md']);
		expect(refused.json.refused[2].why).toContain('a GitHub token');
		expect(refused.out).not.toContain('a1a1');
		await has(laptop, 'Site/Claude/fine.md', 'fine\n');
		const asText = await box.run(['flush']);
		expect(asText.code).toBe(5);
		expect(asText.out).toContain('Site/Claude/.env: Its name says it holds a login');

		// Listed in the ignore file, they are the agent's own business.
		await box.put('.oxidianignore', '.env\n.hidden\ndeploy.md\n');
		expect((await box.ask('flush')).code).toBe(0);
		// A change where it may only read is kept aside, and said once.
		await box.ask('add', 'Site/readme.md');
		await box.put('Site/readme.md', 'mine now\n');
		const kept = await box.ask('flush');
		expect(kept).toMatchObject({ code: 5, json: { refused: [{ path: 'Site/readme.md', why: expect.stringContaining('.oxidian/unsaved/') }] } });
		expect(await box.text('Site/readme.md')).toBe('# Site\n');

		// Out of reach.
		const f = front(world.server.url);
		const far = await newBox();
		await far.ask('join', linkTo(world, made, f.url), 'vault', '--no-watch');
		await far.ask('add', 'Site/Claude');
		await f.stop();
		await far.put('Site/Claude/later.md', 'later\n');
		const offline = await far.ask('flush');
		expect(offline).toMatchObject({ code: 6, json: { ok: false, exit: 6, code: 'network', message: expect.stringContaining('couldn\'t be reached'), waiting: [{ path: 'Site/Claude/later.md' }] } });
		expect((await far.ask('status')).json).toMatchObject({ ok: true, connection: 'offline' });

		// Ended.
		await new AgentApi(laptop.engine.api).end(made.agent.agentId);
		expect(await box.ask('flush')).toMatchObject({ code: 4, json: { ok: false, exit: 4, code: 'agent-ended', hint: expect.stringContaining(`\`${box.called} join\``) } });
		expect(await box.text('Site/Claude/fine.md')).toBe('fine\n');
	},
	LONG
);

test(
	'many files deleted here aren\'t deleted there until it\'s said that was meant; a moved folder isn\'t deleted at all',
	async () => {
		const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Site/Claude/many/${i}.txt`, `file ${i}`]));
		const { laptop, made } = await start(files);
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		expect((await box.ask('add', 'Site/Claude')).json.downloaded).toHaveLength(31);
		const idOf = async (path: string) => (await laptop.engine.api.snapshot()).files.find((x) => x.path === path)?.fileId;
		const id = await idOf('Site/Claude/many/7.txt');

		// Seen by the background process: a move, with every file's history.
		await Bun.sleep(2_500);
		await rename(box.at('Site/Claude/many'), box.at('Site/Claude/few'));
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect([await idOf('Site/Claude/few/7.txt'), await idOf('Site/Claude/many/7.txt')]).toEqual([id, undefined]);

		await rm(box.at('Site/Claude/few'), { recursive: true });
		const held = await box.ask('flush');
		expect(held).toMatchObject({ code: 8, json: { ok: false, exit: 8, code: 'deletes-held', hint: expect.stringContaining('--allow-deletes') } });
		expect(held.json.message).toContain('30 files');
		expect((await box.ask('status')).json.deletesHeld).toBe(30);
		expect(await idOf('Site/Claude/few/7.txt')).toBe(id);

		// Not meant: they come again.
		expect((await box.ask('drop', 'Site/Claude')).code).toBe(0);
		expect((await box.ask('add', 'Site/Claude')).json.downloaded).toHaveLength(31);
		expect(await idOf('Site/Claude/few/7.txt')).toBe(id);

		await rm(box.at('Site/Claude/few'), { recursive: true });
		expect((await box.ask('flush', '--allow-deletes')).code).toBe(0);
		expect((await laptop.engine.api.deletedFiles()).filter((x) => x.path.startsWith('Site/Claude/few/'))).toHaveLength(30);

		// `drop` never deletes anything there, and leaves what isn't on the server.
		await box.put('Site/Claude/.env', 'x');
		const dropped = await box.ask('drop', 'Site/Claude');
		expect(dropped.json).toMatchObject({ ok: true, removed: ['Site/Claude/notes.md'], left: [{ path: 'Site/Claude/.env' }] });
		expect(await idOf('Site/Claude/notes.md')).toBeDefined();
		expect((await box.ask('drop', 'Nowhere')).json).toMatchObject({ ok: false, exit: 1, code: 'not-kept' });
	},
	LONG
);

test(
	'files left alone after they were synced are never deleted there: a build cleaned away, and a folder made a repository',
	async () => {
		const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Site/Claude/tool/${i}.txt`, `file ${i}`]));
		const { laptop, made } = await start({ ...files, 'Site/Claude/app/dist/a.js': 'built', 'Site/Claude/app/src/a.js': 'source' });
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		// Not a project yet: `dist` is a folder as any other, and comes down.
		expect((await box.ask('add', 'Site/Claude')).json.downloaded).toContain('Site/Claude/app/dist/a.js');
		const there = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted).map((f) => f.path);

		// It becomes one, and its build is cleaned before any process looked again; and once more after that.
		await box.put('Site/Claude/app/package.json', '{}');
		await rm(box.at('Site/Claude/app/dist'), { recursive: true });
		for (let i = 0; i < 2; i++) {
			expect((await box.ask('flush')).json).toMatchObject({ ok: true, waiting: [], refused: [] });
			expect(await there()).toContain('Site/Claude/app/dist/a.js');
			expect(await box.text('Site/Claude/app/dist/a.js')).toBeUndefined();
		}

		// Thirty files at once, which the brake would hold as deletes.
		await mkdir(box.at('Site/Claude/tool/.git'));
		await writeFile(box.at('Site/Claude/tool/.git/HEAD'), 'ref: refs/heads/main');
		for (let i = 0; i < 2; i++) expect((await box.ask('flush')).json).toMatchObject({ ok: true, exit: 0, leftOut: [{ path: 'Site/Claude/tool', why: expect.stringContaining('Git repository') }] });
		expect((await box.run(['flush'])).out).toContain('except what is left out');
		expect((await box.ask('status')).json.deletesHeld).toBe(0);
		await rm(box.at('Site/Claude/tool'), { recursive: true });
		expect((await box.ask('flush')).json.ok).toBe(true);
		expect((await there()).filter((p) => p.startsWith('Site/Claude/tool/'))).toHaveLength(30);
	},
	LONG
);

test(
	'a file removed here comes back with `add`, and what is missing stays held however much is written since',
	async () => {
		const notes = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`Site/Claude/n${i}.md`, `note ${i}\n`]));
		const { laptop, made } = await start(notes);
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		const there = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith('Site/Claude/')).map((f) => f.path);

		await rm(box.at('Site/Claude/n1.md'));
		expect((await box.ask('add', 'Site/Claude/n1.md')).json).toMatchObject({ ok: true, downloaded: ['Site/Claude/n1.md'], missing: [] });
		expect(await box.text('Site/Claude/n1.md')).toBe('note 1\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect(await there()).toContain('Site/Claude/n1.md');

		// Five of twelve, held; fourteen results make them a small share, and change nothing about that.
		for (let i = 0; i < 5; i++) await rm(box.at(`Site/Claude/n${i}.md`));
		expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'deletes-held', hint: expect.stringContaining('add <folder>`') } });
		for (let i = 0; i < 14; i++) await box.put(`Site/Claude/result ${i}.md`, `result ${i}\n`);
		for (let i = 0; i < 2; i++) expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'deletes-held', message: expect.stringContaining('5 files') } });
		expect((await box.ask('status')).json.deletesHeld).toBe(5);
		expect(await there()).toHaveLength(26);

		expect((await box.ask('add', 'Site/Claude')).json.downloaded).toEqual([0, 1, 2, 3, 4].map((i) => `Site/Claude/n${i}.md`));
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, exit: 0 });
		expect(await there()).toHaveLength(26);
	},
	LONG
);

test(
	'a move the vault can\'t take leaves the vault as it was, and says so; a folder\'s asks first when more would go along',
	async () => {
		const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Site/Claude/many/${i}.md`, `note ${i}\n`]));
		const { laptop, made } = await start({ ...many, 'Site/Claude/idea.md': 'idea\n' });
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude/idea.md', 'Site/Claude/many/3.md', 'Site/readme.md');
		const files = async () => (await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith('Site/')).map((f) => f.path).sort();
		const before = await files();

		// Into a folder it may only read.
		await rename(box.at('Site/Claude/idea.md'), box.at('Site/idea.md'));
		for (let i = 0; i < 2; i++) expect(await box.ask('flush')).toMatchObject({ code: 5, json: { code: 'not-sent', refused: [{ path: 'Site/idea.md', why: expect.any(String) }] } });
		expect((await box.ask('status')).json).toMatchObject({ refused: [{ path: 'Site/idea.md' }], deletesHeld: 0 });
		expect(await files()).toEqual(before);
		await rename(box.at('Site/idea.md'), box.at('Site/Claude/idea.md'));
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });

		// One of twelve is here. The background process sees the folder move.
		await box.ask('watch');
		await Bun.sleep(2_500);
		await rename(box.at('Site/Claude/many'), box.at('Site/Claude/drafts'));
		const held = await box.ask('flush');
		expect(held).toMatchObject({ code: 8, json: { code: 'move-held', moves: [{ from: 'Site/Claude/many', to: 'Site/Claude/drafts', others: 11 }], hint: expect.stringContaining('--allow-moves') } });
		expect(held.json.message).toContain('11 files');
		expect((await box.ask('status')).json.moves).toHaveLength(1);
		expect(await files()).toEqual(before);

		expect((await box.ask('flush', '--allow-moves')).json).toMatchObject({ ok: true, moves: [] });
		expect(await files()).toEqual(before.map((p) => p.replace('/many/', '/drafts/')).sort());
	},
	LONG
);

test(
	'a disk that can\'t be written is told as that, and the next command goes on with a fresh process',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		const [id] = await readdir(join(box.state, 'oxidian'));
		const values = join(box.state, 'oxidian', id, 'store', 'values');
		// What it remembers of a long note goes into a file of its own, which has nowhere to go now.
		await rename(values, `${values}.away`);
		await box.put('Site/Claude/long.md', 'a long note\n'.repeat(2_000));
		const stopped = await box.ask('flush');
		expect(stopped).toMatchObject({ code: 9, json: { ok: false, exit: 9, message: expect.stringContaining('ENOENT') } });
		expect(stopped.json.message).not.toContain('reached');
		await rename(`${values}.away`, values).catch(() => undefined);

		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/long.md', 'a long note\n'.repeat(2_000));
		expect((await box.run(['log'])).out).toContain('stopping: what it remembers can\'t be written');
	},
	LONG
);

test(
	'an edit to a synced file in a folder that is left out by now isn\'t passed over; the ignore file can say it stays',
	async () => {
		const { laptop, made } = await start({ 'Site/Claude/tool/plan.md': 'plan\n' });
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		await mkdir(box.at('Site/Claude/tool/.git'));
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, exit: 0 });
		await box.put('Site/Claude/tool/plan.md', 'plan\nchanged\n');
		expect(await box.ask('flush')).toMatchObject({ code: 5, json: { refused: [{ path: 'Site/Claude/tool/plan.md', why: expect.stringContaining('Git repository') }] } });
		await box.put('.oxidianignore', '/Site/Claude/tool\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, exit: 0 });
		expect((await laptop.engine.api.snapshot()).files.some((f) => f.path === 'Site/Claude/tool/plan.md' && !f.deleted)).toBe(true);
	},
	LONG
);

test(
	'the server\'s own limit on deletes is told as what it is',
	async () => {
		const files = Object.fromEntries(Array.from({ length: LIMITS.agentDeletesHour + 5 }, (_, i) => [`Site/Claude/many/${i}.txt`, `file ${i}`]));
		const { laptop, made } = await start(files);
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		await rm(box.at('Site/Claude/many'), { recursive: true });
		expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'deletes-held' } });
		const refused = await box.ask('flush', '--allow-deletes');
		expect(refused).toMatchObject({ code: 7, json: { ok: false, exit: 7, code: 'delete-brake', message: expect.stringContaining('The server stopped'), hint: expect.stringContaining('wait an hour') } });
		expect(refused.json.hint).not.toContain('--allow-deletes');
		expect((await laptop.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith('Site/Claude/many/')).length).toBeGreaterThan(0);
	},
	LONG
);

test(
	'two that join one folder at once end as one: the same machine, and one background process',
	async () => {
		const { made } = await start();
		const box = await newBox();
		const both = await Promise.all([box.ask('join', linkTo(world, made)), box.ask('join', linkTo(world, made))]);
		for (const one of both) expect(one.json).toMatchObject({ ok: true, watching: true });
		expect((await box.files(box.state)).filter((p) => p.endsWith('/state.json'))).toHaveLength(1);
		expect(await box.running()).toHaveLength(1);
		await box.ask('add', 'Site/Claude');
		await box.put('Site/Claude/after.md', 'after\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect((await box.ask('stop')).json.watching).toBe(false);
		await until(async () => (await box.running()).length === 0, 30_000);
	},
	LONG
);

const SHELLS = (['sh', 'powershell', 'pwsh', 'cmd'] as const).filter((shell) => Bun.which(shell));
const PASTED = SHELLS.flatMap((shell) => (['node', 'bun'] as const).filter((r) => Bun.which(r)).map((runtime) => ({ shell, runtime })));
test.each(PASTED)(
	'the lines an agent is given work as they stand, and let go of the shell: $shell, $runtime',
	async ({ shell, runtime }) => {
		const { made } = await start();
		const f = front(world.server.url, { program: await programText() });
		const box = await newBox(runtime);
		const ran = await box.paste(shell, joinCommands({ server: f.url, vault: world.vault, key: made.key }, runtime));
		expect([ran.code, ran.err]).toEqual([0, '']);
		expect(ran.out).toContain(`appear in ${box.at('').replace(/[\\/]$/, '')}`);
		// What it says to run next is what runs here.
		expect(ran.out).toContain(`\`${runtime} oxidian.mjs ls\``);
		expect(ran.out).not.toContain('`oxidian ');
		expect((await box.paste(shell, [`${runtime} oxidian.mjs ls Site`])).out).toContain('Site/readme.md');
	},
	LONG
);

test(
	'the line that fetches the program fails where there is none, and leaves nothing behind',
	async () => {
		await start();
		const none = await newBox();
		const failed = await none.paste(SHELLS[0], [joinCommands({ server: world.server.url, vault: 'x', key: null }, none.runtime)[0]]);
		expect([failed.code === 0, failed.err.includes('HTTP 404'), await readdir(none.work)]).toEqual([false, true, []]);
	},
	LONG
);

test(
	'killed while files come down and go up: nothing half written, nothing lost, and the next command goes on',
	async () => {
		// Large enough to travel in several pieces.
		const bytes = randomBytes(8_000_000, 11);
		const { laptop, made } = await start({ 'Site/Claude/big.bin': bytes });
		let chunks = 0;
		const held: (() => void)[] = [];
		let hold = true;
		const f = front(world.server.url, {
			ask: (path) => {
				if (!/\/chunks\/[0-9a-f]{64}/.test(path) || !hold) return;
				// The first piece passes; the process ends while the second is on its way.
				if (++chunks > 1) return new Promise<void>((resolve) => held.push(resolve));
			}
		});
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url));
		const adding = box.ask('add', 'Site/Claude');
		await until(() => held.length > 0, 60_000);
		expect((await box.files(box.at('Site/Claude'))).filter((p) => p.endsWith('.oxidian-part'))).toHaveLength(1);
		hold = false;
		await box.kill();
		held.splice(0).forEach((go) => go());

		// The command it was doing asks again, of a new process, by itself.
		expect((await adding).json).toMatchObject({ ok: true });
		expect(await box.vault()).toEqual(['Site/Claude/big.bin', 'Site/Claude/notes.md']);
		expect(Bun.deepEquals(new Uint8Array(await readFile(box.at('Site/Claude/big.bin'))), bytes)).toBe(true);

		// Written, and killed before it went: the next run sends it. No socket gets through here, so it asks now and then.
		await box.put('Site/Claude/written.md', 'before the end\n');
		await box.kill();
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/written.md', 'before the end\n');
		expect((await box.ask('status')).json.connection).toBe('polling');
		expect((await box.run(['stop'])).code).toBe(0);
		expect(await box.holder()).toBeNull();
		expect((await box.run(['log'])).out).toContain('stopping: asked to');
	},
	LONG
);

test(
	'a new key stops the machine at once; joining with it in the same folder carries on, unsent work and all',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		const calls = new AgentApi(laptop.engine.api);
		const { key } = await calls.newKey(made.agent.agentId);
		await box.put('Site/Claude/notes.md', 'start\nwritten while signed out\n');
		await box.put('Site/Claude/new.md', 'new\n');
		expect(await box.ask('flush')).toMatchObject({ code: 4, json: { exit: 4, code: 'unauthorized' } });
		expect(laptop.fs.text('Site/Claude/notes.md')).toBe('start\n');

		const next = { ...made, bearer: key, key: { ...made.key, secret: key.split('.')[2] } };
		expect((await box.ask('join', linkTo(world, next))).json).toMatchObject({ ok: true, again: true, watching: true });
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, conflicts: [] });
		await has(laptop, 'Site/Claude/notes.md', 'start\nwritten while signed out\n');
		expect(await box.vault()).toEqual(['Site/Claude/new.md', 'Site/Claude/notes.md']);
		expect((await box.ask('status')).json.kept).toMatchObject([{ path: 'Site/Claude', files: 2 }]);
		// The server lists one machine: the old one went with the old key.
		expect((await calls.list())[0].machines).toHaveLength(1);

		expect((await box.ask('leave')).json).toMatchObject({ ok: true, watching: false });
		expect(await box.files(box.state)).toEqual([]);
		expect(await box.text('Site/Claude/new.md')).toBe('new\n');
		expect((await box.ask('status')).code).toBe(3);
	},
	LONG
);

test(
	'a machine the server dropped for newer ones goes on under a new id, over the same files',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		world.server.advance(60_000);
		const login = { server: world.server.url, vault: world.vault, key: made.key };
		for (let i = 0; i < LIMITS.agentMachinesMax; i++) await joinWorkspace(fetch, login, { name: `newer ${i}` });
		await box.put('Site/Claude/notes.md', 'start\nafter\n');
		await until(async () => (await box.ask('flush')).code === 0, 120_000);
		await has(laptop, 'Site/Claude/notes.md', 'start\nafter\n');
		expect((await box.ask('status')).json).toMatchObject({ watching: true, waiting: [], conflicts: [], kept: [{ path: 'Site/Claude', files: 1 }] });
		// Still told of what others write.
		laptop.fs.put('Site/Claude/notes.md', 'start\nafter\nArthur\n');
		await laptop.engine.syncNow();
		await until(async () => (await box.text('Site/Claude/notes.md')) === 'start\nafter\nArthur\n', 120_000);
		expect((await box.run(['log'])).out).toContain('by a new id');
	},
	LONG
);

// Node learnt to take a proxy from the environment in 22.21 and 24.5.
const nodeVersion = Bun.which('node') ? Bun.spawnSync(['node', '--version'], { windowsHide: true }).stdout.toString() : 'v0.0';
const [major, minor] = nodeVersion.slice(1).split('.').map(Number);
const nodeCan = major > 24 || (major === 24 && minor >= 5) || (major === 22 && minor >= 21);
test.skipIf(!nodeCan)(
	'a machine that reaches the server through a proxy alone, under Node and Bun',
	async () => {
		const { laptop, made } = await start();
		const p = await proxy();
		fronts.push(p);
		for (const runtime of ['node', 'bun'] as const) {
			const box = await newBox(runtime);
			// (The server could be reached without it here; that it wasn't is told by what the proxy was asked for.)
			const env = { HTTP_PROXY: p.url, http_proxy: p.url, NO_PROXY: '', no_proxy: '' };
			const before = p.asked.length;
			const joined = await box.run(['join', linkTo(world, made), 'vault', '--json'], { env });
			expect(joined.json).toMatchObject({ ok: true, watching: true });
			// Everything there is: kept as the whole vault, and dropped as it.
			expect((await box.run(['add', '.', '--json'], { env })).json).toMatchObject({ ok: true, paths: [''], downloaded: expect.arrayContaining(['Site/Claude/notes.md', 'Site/readme.md']) });
			expect((await box.run(['status', '--json'], { env })).json.kept).toMatchObject([{ path: '' }]);
			expect((await box.run(['drop', '.', '--json'], { env })).json).toMatchObject({ ok: true, removed: expect.arrayContaining(['Site/readme.md']) });
			expect((await box.run(['status', '--json'], { env })).json.kept).toEqual([]);
			await box.put(`Site/Claude/by ${runtime}.md`, 'through\n');
			expect((await box.run(['flush', '--json'], { env })).json).toMatchObject({ ok: true });
			await has(laptop, `Site/Claude/by ${runtime}.md`, 'through\n');
			expect((await box.run(['status', '--json'], { env })).json.connection).toBe('live');
			expect(p.asked.length).toBeGreaterThan(before + 2);
			expect(p.asked.join()).not.toContain(made.key.secret);
			await box.run(['stop'], { env });
		}
	},
	LONG
);

test(
	'a list of files from a hostile server, and a link in the folder, lead nowhere outside it',
	async () => {
		const { made } = await start({ 'Site/Claude/evil1.txt': 'evil', 'Site/Claude/evil2.txt': 'evil', 'Site/Claude/evil3.md': 'evil\n', 'Site/Claude/linked.txt': 'evil' });
		const f = front(world.server.url, {
			answer: (_, text) =>
				text
					.replaceAll('Site/Claude/evil1.txt', '../../escaped1.txt')
					.replaceAll('Site/Claude/evil2.txt', 'Site/Claude/../../../../escaped2.txt')
					.replaceAll('Site/Claude/evil3.md', '.oxidian/../../escaped3.md')
					.replaceAll('Site/Claude/linked.txt', 'Site/Claude/away/linked.txt')
		});
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url), 'vault', '--no-watch');
		await mkdir(join(box.dir, 'outside'));
		await writeFile(join(box.dir, 'outside', 'mine.txt'), 'mine');
		await mkdir(box.at('Site/Claude'), { recursive: true });
		await symlink(join(box.dir, 'outside'), box.at('Site/Claude/away'), process.platform === 'win32' ? 'junction' : 'dir');

		const added = await box.ask('add', '.');
		expect(added.json).toMatchObject({ ok: false, exit: 1 });
		expect(await box.vault()).toEqual(['Site/Claude/notes.md', 'Site/readme.md']);
		expect(await readdir(join(box.dir, 'outside'))).toEqual(['mine.txt']);
		expect((await readdir(box.dir)).sort()).toEqual(['outside', 'state', 'work']);
		expect(await readdir(box.work)).toEqual(['vault']);

		// Nor does what the link leads to go up; the agent is told.
		const flushed = await box.ask('flush');
		expect(flushed.code).toBe(5);
		expect(flushed.json.refused.find((r: { path: string }) => r.path === 'Site/Claude/away')?.why).toContain('link');
		expect(JSON.stringify([...world.server.blobs.values()].map((b) => new TextDecoder().decode(b)))).not.toContain('mine');
	},
	LONG
);

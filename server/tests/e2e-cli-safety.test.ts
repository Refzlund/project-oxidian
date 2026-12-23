import { afterEach, expect, test } from 'bun:test';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIMITS } from '@oxidian/protocol';
import { linkTo } from './e2e-cli-harness';
import { until } from './harness';
import { clearStage, front, has, inVault, LONG, newBox, start, world } from './e2e-cli-stage';

/**
 * The built program and what goes missing, moves or is left out on an agent's machine: nothing of the vault is deleted or moved
 * without anyone meaning it, and `flush` never says all is well while something stayed behind.
 */
afterEach(clearStage, LONG);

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
	'of many files deleted here, those that are named are deleted there, and `status` says which are left',
	async () => {
		const files = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`Site/Claude/many/${String(i).padStart(2, '0')}.txt`, `file ${i}`]));
		const paths = Object.keys(files);
		const { laptop, made } = await start(files);
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		for (const path of paths.slice(0, 9)) await rm(box.at(path));
		expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'deletes-held', message: expect.stringContaining('None of them was deleted'), hint: expect.stringContaining('--allow-delete <file>') } });
		expect((await box.ask('status')).json).toMatchObject({ deletesHeld: 9, missing: paths.slice(0, 9) });

		// Nothing without a name, and nothing where it isn't clear what was meant.
		for (const wrong of [['--allow-delete'], ['--allow-delete', '.'], ['--allow-delete', paths[0], '--allow-deletes'], ['--allow-delete', paths[0], paths[1], '--allow-new', 'Site/Claude/x.md']]) expect([wrong, (await box.ask('flush', ...wrong)).code]).toEqual([wrong, 2]);
		expect(await inVault(laptop, 'Site/Claude/many/')).toEqual(paths);

		const eight = await box.ask('flush', '--allow-delete', ...paths.slice(0, 7), `--allow-delete=vault/${paths[7]}`);
		expect(eight).toMatchObject({ code: 8, json: { code: 'deletes-held', message: expect.stringMatching(/^1 file .* It wasn't deleted from the vault\.$/) } });
		expect(await inVault(laptop, 'Site/Claude/many/')).toEqual(paths.slice(8));
		expect((await box.ask('status')).json).toMatchObject({ deletesHeld: 1, missing: [paths[8]] });
		expect((await laptop.engine.api.deletedFiles()).map((x) => x.path).sort()).toEqual(paths.slice(0, 8));

		expect((await box.ask('flush', '--allow-delete', paths[8])).code).toBe(0);
		expect((await box.ask('status')).json).toMatchObject({ deletesHeld: 0, missing: [] });
		// One that isn't missing is said, and stays.
		const none = await box.ask('flush', '--allow-delete', paths[8], paths[9], 'Site/Claude/typo.txt');
		expect(none).toMatchObject({ code: 0, json: { ok: true, notMissing: [paths[8], paths[9], 'Site/Claude/typo.txt'] } });
		expect(await inVault(laptop, 'Site/Claude/many/')).toEqual(paths.slice(9));
	},
	LONG
);

for (const [missing, how] of [[2, 'too few to be asked about'], [8, 'fewer than a share of them']] as const)
	test(
		`${missing} files are deleted here, ${how}, and the first command names all but one: that one stays, also at the next`,
		async () => {
			const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Site/Claude/many/${String(i).padStart(2, '0')}.txt`, `file ${i}`]));
			const paths = Object.keys(files);
			const { laptop, made } = await start(files);
			const box = await newBox();
			await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
			await box.ask('add', 'Site/Claude');
			for (const path of paths.slice(0, missing)) await rm(box.at(path));
			// Nothing runs in the background: the program looks at everything before it does what it's asked.
			const flush = await box.ask('flush', '--allow-delete', ...paths.slice(0, missing - 1));
			expect(flush).toMatchObject({ code: 8, json: { code: 'deletes-held', message: expect.stringMatching(/^1 file /) } });
			expect(flush.json).not.toHaveProperty('notMissing');
			expect(await inVault(laptop, 'Site/Claude/many/')).toEqual(paths.slice(missing - 1));
			expect((await box.ask('flush')).code).toBe(8);
			expect((await box.ask('status')).json).toMatchObject({ missing: [paths[missing - 1]] });
			expect(await inVault(laptop, 'Site/Claude/many/')).toEqual(paths.slice(missing - 1));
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
		const there = () => inVault(laptop, '');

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
		const there = () => inVault(laptop, 'Site/Claude/');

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
		const files = () => inVault(laptop, 'Site/');
		const before = await files();

		// Into a folder it may only read.
		await rename(box.at('Site/Claude/idea.md'), box.at('Site/idea.md'));
		for (let i = 0; i < 2; i++) expect(await box.ask('flush')).toMatchObject({ code: 5, json: { code: 'not-sent', refused: [{ path: 'Site/idea.md', why: expect.any(String) }] } });
		expect((await box.ask('status')).json).toMatchObject({ refused: [{ path: 'Site/idea.md' }], deletesHeld: 0 });
		expect(await files()).toEqual(before);
		await rename(box.at('Site/idea.md'), box.at('Site/Claude/idea.md'));
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });

		// Deleted where it may only read: it stays there, and the way to have it back is said.
		await rm(box.at('Site/readme.md'));
		expect(await box.ask('flush')).toMatchObject({ code: 5, json: { refused: [{ path: 'Site/readme.md', why: expect.stringContaining('add "Site/readme.md"`') }] } });
		expect((await box.ask('add', 'Site/readme.md')).json).toMatchObject({ ok: true, downloaded: ['Site/readme.md'] });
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
	'what was moved where the vault wouldn\'t take it, and then removed, stays in the vault and can be had back',
	async () => {
		const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`Site/Claude/many/${i}.md`, `note ${i}\n`]));
		const { laptop, made } = await start(many);
		const box = await newBox();
		await box.ask('join', linkTo(world, made), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude/notes.md', 'Site/Claude/many/1.md', 'Site/Claude/many/2.md', 'Site/readme.md');
		const files = () => inVault(laptop, 'Site/');
		const before = await files();

		await rename(box.at('Site/Claude/notes.md'), box.at('Site/notes.md'));
		expect((await box.ask('flush')).code).toBe(5);
		// Asked for while it's still here under its new name: said, rather than nothing.
		expect((await box.ask('add', 'Site/Claude/notes.md')).json).toMatchObject({ ok: true, downloaded: [], missing: [{ path: 'Site/Claude/notes.md', why: expect.stringContaining('"Site/notes.md"') }] });
		await rm(box.at('Site/notes.md'));
		expect((await box.ask('add', 'Site/Claude/notes.md')).json).toMatchObject({ ok: true, downloaded: ['Site/Claude/notes.md'], missing: [] });
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect([await files(), await box.text('Site/Claude/notes.md')]).toEqual([before, 'start\n']);

		// Removed without being asked for again: that alone deletes nothing either.
		await rename(box.at('Site/Claude/notes.md'), box.at('Site/notes.md'));
		await box.ask('flush');
		await rm(box.at('Site/notes.md'));
		await box.ask('flush');
		expect(await files()).toEqual(before);

		// A folder, whose move waits for a yes because others' files would go along.
		await box.ask('watch');
		await Bun.sleep(2_500);
		await rename(box.at('Site/Claude/many'), box.at('Site/Claude/drafts'));
		expect(await box.ask('flush')).toMatchObject({ code: 8, json: { code: 'move-held' } });
		await rm(box.at('Site/Claude/drafts'), { recursive: true });
		expect((await box.ask('add', 'Site/Claude/many')).json).toMatchObject({ ok: true, missing: [] });
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, moves: [] });
		expect([await files(), await box.text('Site/Claude/many/1.md')]).toEqual([before, 'note 1\n']);
	},
	LONG
);

test(
	'a file asked for again while the server is out of reach isn\'t deleted there once it answers: it comes back',
	async () => {
		const { laptop, made } = await start();
		let away = false;
		const f = front(world.server.url, { ask: () => (away ? new Response('no', { status: 502 }) : undefined) });
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url), 'vault', '--no-watch');
		await box.ask('add', 'Site/Claude');
		await rm(box.at('Site/Claude/notes.md'));
		away = true;
		expect((await box.ask('add', 'Site/Claude/notes.md')).json.ok).toBe(false);
		away = false;
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect([await inVault(laptop, 'Site/Claude/'), await box.text('Site/Claude/notes.md')]).toEqual([['Site/Claude/notes.md'], 'start\n']);
	},
	LONG
);

test(
	'a disk that can\'t be written is told as that, and the next command goes on with a fresh process',
	async () => {
		const { laptop, made } = await start();
		let losing = false;
		const f = front(world.server.url, {
			ask: async (path) => {
				if (!losing || !path.includes('/commit')) return;
				losing = false;
				await rename(values, `${values}.away`);
			}
		});
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url));
		await box.ask('add', 'Site/Claude');
		const [id] = await readdir(join(box.state, 'oxidian'));
		const values = join(box.state, 'oxidian', id, 'store', 'values');
		// What it remembers of a long note goes into a file of its own, which has nowhere to go now.
		await rename(values, `${values}.away`);
		await box.put('Site/Claude/long.md', 'a long note\n'.repeat(2_000));
		const stopped = await box.ask('flush');
		if (stopped.code === 0) {
			// On a slow computer the watching process met it before the command had begun: a fresh one has sent the note by now.
			await has(laptop, 'Site/Claude/long.md', 'a long note\n'.repeat(2_000));
		} else {
			expect(stopped).toMatchObject({ code: 9, json: { ok: false, exit: 9, message: expect.stringContaining('ENOENT') } });
			expect(stopped.json.message).not.toContain('reached');
			await rm(values, { recursive: true, force: true });
			await rename(`${values}.away`, values);
		}

		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/long.md', 'a long note\n'.repeat(2_000));
		expect((await box.run(['log'])).out).toContain('stopping: what it remembers can\'t be written');

		// A command that works alone says the same, though it begins well.
		await box.ask('stop');
		await rm(`${values}.away`, { recursive: true, force: true });
		losing = true;
		await box.put('Site/Claude/longer.md', 'a longer note\n'.repeat(2_000));
		expect(await box.ask('flush')).toMatchObject({ code: 9, json: { ok: false, exit: 9, message: expect.stringContaining('ENOENT') } });
		expect(losing).toBe(false);
		await rm(values, { recursive: true, force: true });
		await rename(`${values}.away`, values);
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/longer.md', 'a longer note\n'.repeat(2_000));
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
		expect(await inVault(laptop, 'Site/Claude/tool/')).toEqual(['Site/Claude/tool/plan.md']);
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
		expect((await inVault(laptop, 'Site/Claude/many/')).length).toBeGreaterThan(0);
	},
	LONG
);

test(
	'a joined folder deleted whole: nothing of the vault is, and `leave` still takes the key off this machine',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		await rm(join(box.work, 'vault'), { recursive: true });
		expect(await box.ask('flush')).toMatchObject({ code: 3, json: { code: 'not-joined' } });
		// The background process sees it too, and ends: `leave` then finds nobody.
		await until(async () => !(await box.running()).length, 60_000);
		expect(await box.ask('leave')).toMatchObject({ code: 0, json: { ok: true, watching: false } });
		expect(await box.files(box.state)).toEqual([]);
		expect(await box.running()).toEqual([]);
		expect(await inVault(laptop, 'Site/Claude')).toEqual(['Site/Claude/notes.md']);
	},
	LONG
);

test.skipIf(process.platform === 'win32')(
	'run in a folder that was deleted under the caller, it says so',
	async () => {
		const box = await newBox();
		const ran = await box.shell(`mkdir gone; cd gone; rmdir ../gone; set +e; ${box.called} status`);
		expect(ran).toMatchObject({ code: 2, out: '', err: expect.stringMatching(/^oxidian: The folder this was run in is gone\.\n[^\n]+\n$/) });
	},
	LONG
);

test.skipIf(process.platform === 'win32')(
	'told to end by the system, the background process ends in order, and what was just written goes with the next command',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		await box.put('Site/Claude/notes.md', 'start\nwritten as it ended\n');
		process.kill((await box.holder())!.pid, 'SIGTERM');
		await until(async () => !(await box.running()).length, 60_000);
		// It gave its lock back itself: nobody has to find out that it's gone.
		expect(await box.holder()).toBeNull();
		expect((await box.run(['log'])).out).toContain('stopping: SIGTERM');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/notes.md', 'start\nwritten as it ended\n');
	},
	LONG
);

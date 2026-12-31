import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIMITS } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { addressOf, hasSockets, linkTo, proxy } from './e2e-cli-harness';
import { clearStage, FOLDERS, front, has, LONG, newBox, start, toStop, world } from './e2e-cli-stage';
import { randomBytes, until } from './harness';

/**
 * The built program, run by Node and Bun as processes of their own, against the real server: what an agent sees of it, and
 * what its person gets. Each test tells one story. What it must never do to the vault is in e2e-cli-safety.test.ts, the lines an
 * agent pastes in e2e-cli-shells.test.ts, and claims, lanes and tools in e2e-cli-folders.test.ts.
 */
afterEach(clearStage, LONG);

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

			// (What came just now is still being settled for a moment, and a busy computer connects late.)
			const connection = hasSockets(runtime) ? 'live' : 'polling';
			let status = (await box.ask('status')).json;
			await until(async () => {
				status = (await box.ask('status')).json;
				return status.connection === connection && !status.waiting.length;
			}, 60_000);
			expect(status).toMatchObject({ ok: true, connection, watching: true, waiting: [], refused: [], deletesHeld: 0, workspace: 'Claude' });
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
		expect(await box.ask('join', 'https://example.com/other')).toMatchObject({ code: 2, json: { message: 'That isn\'t a link to a vault for agents.' } });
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
	'a folder given to the workspace while its machine runs may be written in, by whatever name it has',
	async () => {
		// A name an agent may not make up, but may use where a person did.
		const { laptop, made } = await start({ 'Site/CLIENT~1/plan.md': 'plan\n' });
		let turnAway = false;
		const f = front(world.server.url, {
			ask: (path) => {
				if (!turnAway || !path.includes('/snapshot')) return;
				turnAway = false;
				return Response.json({ error: 'unauthorized' }, { status: 401 });
			}
		});
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url));
		await box.ask('add', 'Site/Claude');
		await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [...FOLDERS, { path: 'Site/CLIENT~1', level: 'edit' }] });
		// It has to sign in again, as every ten minutes, and is told of the folder then.
		turnAway = true;
		expect((await box.ask('add', 'Site/CLIENT~1')).json).toMatchObject({ ok: true, downloaded: ['Site/CLIENT~1/plan.md'] });
		expect(turnAway).toBe(false);
		await box.put('Site/CLIENT~1/new.md', 'new\n');
		expect((await box.ask('flush')).json).toMatchObject({ ok: true, refused: [] });
		await has(laptop, 'Site/CLIENT~1/new.md', 'new\n');
	},
	LONG
);

test(
	'a machine the server forgot after ninety days goes on under a new id, over the same files, with what it had not sent',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		// Changed while nothing of it runs, and still not sent when the server forgets it.
		await box.run(['stop']);
		await box.put('Site/Claude/notes.md', 'start\nafter\n');
		await box.put('Site/Claude/made meanwhile.txt', 'here');
		const calls = new AgentApi(laptop.engine.api);
		const [before] = (await calls.list())[0].machines;
		world.server.advance(LIMITS.agentForgetMs + 25 * 3_600_000);
		expect((await calls.list())[0].machines).toEqual([]);
		await until(async () => (await box.ask('flush')).code === 0, 120_000);
		await has(laptop, 'Site/Claude/notes.md', 'start\nafter\n');
		await has(laptop, 'Site/Claude/made meanwhile.txt', 'here');
		expect((await calls.list())[0].machines.map((m) => [m.name, m.deviceId === before.deviceId])).toEqual([[before.name, false]]);
		// And once more while the program runs in the background.
		await box.ask('watch');
		world.server.advance(LIMITS.agentForgetMs + 25 * 3_600_000);
		expect((await calls.list())[0].machines).toEqual([]);
		await box.put('Site/Claude/notes.md', 'start\nafter\nand after\n');
		await until(async () => (await box.ask('flush')).code === 0, 120_000);
		await has(laptop, 'Site/Claude/notes.md', 'start\nafter\nand after\n');
		expect((await box.ask('status')).json).toMatchObject({ watching: true, waiting: [], conflicts: [], kept: [{ path: 'Site/Claude', files: 2 }] });
		// Still told of what others write.
		laptop.fs.put('Site/Claude/notes.md', 'start\nafter\nand after\nArthur\n');
		await laptop.engine.syncNow();
		await until(async () => (await box.text('Site/Claude/notes.md')) === 'start\nafter\nand after\nArthur\n', 120_000);
		// It begins anew as that one with its next look at the folder, once no command is at work.
		await until(async () => (await box.run(['log'])).out.includes('by a new id'), 60_000);
		// What it keeps for its next start says so too, and holds nothing of the machine it was any more.
		const [now] = (await calls.list())[0].machines;
		await until(async () => {
			const at = (await box.files(box.state)).find((p) => p.endsWith('/state.json'))!;
			const state = JSON.parse(await readFile(join(box.state, at), 'utf8')) as { adopt?: string; device: { deviceId: string } };
			return state.adopt === undefined && state.device.deviceId === now.deviceId;
		}, 10_000);
		expect((await box.ask('status')).json).toMatchObject({ watching: true, waiting: [], conflicts: [] });
	},
	LONG
);

test(
	'a status says that files which the server failed over are still to come, until they are here',
	async () => {
		const { made } = await start({ 'Site/one.txt': 'one', 'Site/two.txt': 'two' });
		let fails = true;
		const f = front(world.server.url, { ask: (path) => (fails && path.includes('/chunks/') ? Response.json({ error: 'server-error', message: 'The server had a problem.' }, { status: 500 }) : undefined) });
		const box = await newBox();
		await box.ask('join', linkTo(world, made, f.url), 'vault');
		await box.ask('add', 'Site');
		await until(async () => (await box.ask('status')).json.toCome === 2, 60_000);
		expect((await box.run(['status'])).out).toContain('Not here yet: 2 files of what is kept here');
		// Nor is it forgotten with the process that knew it, or told as something that isn't sent.
		await box.run(['stop']);
		const after = (await box.ask('status')).json;
		expect(after).toMatchObject({ waiting: [], watching: false });
		expect([null, 2]).toContain(after.toCome);

		fails = false;
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect((await box.ask('status')).json).not.toHaveProperty('toCome');
		expect(await box.text('Site/two.txt')).toBe('two');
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
		toStop(p);
		for (const runtime of ['node', 'bun'] as const) {
			const box = await newBox(runtime);
			// (The server could be reached without it here; that it wasn't is told by what the proxy was asked for.)
			const env = { HTTP_PROXY: p.url, http_proxy: p.url, NO_PROXY: '', no_proxy: '' };
			const before = p.asked.length;
			const joined = await box.run(['join', linkTo(world, made), 'vault', '--json'], { env });
			expect(joined.json).toMatchObject({ ok: true, watching: true });
			expect(joined.err).toBe('');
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

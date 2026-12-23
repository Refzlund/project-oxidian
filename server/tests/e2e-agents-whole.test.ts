import { afterEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentInstruction, parseWorkspaceLink, type AgentFolder } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { makeAgent, type MadeAgent } from './agent-harness';
import { Box, builtProgram, hasSockets, inFront, linkTo, USUAL, type Runtime } from './e2e-cli-harness';
import { online, randomBytes, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * What an agent and its person live through, whole: the person's engine on one side, and on the other a machine with nothing
 * on it that runs the instruction the person pasted, word for word, and then the file the server gave it. Under Node and Bun.
 * (The program's own corners are in e2e-cli.test.ts, several machines and people in e2e-agents-whole-together.test.ts.)
 */
const LONG = 900_000;
/** What is waited for between processes on a busy computer. */
const SOON = 120_000;
let world: World;
const boxes: Box[] = [];
const fronts: { stop(): Promise<void> }[] = [];
/** Ends what a test has writing on and on, also when it failed before it did so itself. */
let stopWriting: (() => Promise<void>) | null = null;
afterEach(async () => {
	await stopWriting?.();
	stopWriting = null;
	for (const box of boxes.splice(0)) await box.destroy();
	for (const f of fronts.splice(0)) await f.stop();
	await world?.stop();
}, LONG);

const RUNTIMES = (['node', 'bun'] as const).filter((r) => r === 'bun' || Bun.which('node'));
const FOLDERS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/Claude', level: 'edit' },
	{ path: 'Site/Clients', level: 'hidden' }
];

/** A person's vault on a server that hands out the program, and a workspace made in it. */
async function start(files: Record<string, string | Uint8Array> = {}): Promise<{ laptop: TestDevice; made: MadeAgent }> {
	world = new World(undefined, false, { program: builtProgram });
	// Cuts files as every real device does (see e2e-cli.test.ts).
	const laptop = await world.setup('Arthur', { agent: { chunking: undefined } as JoinOptions['agent'] });
	await online(laptop);
	for (const [path, content] of Object.entries({ 'Site/readme.md': '# Site\n', 'Site/Claude/notes.md': 'start\n', 'Site/Clients/acme.md': 'clientwords\n', 'Diary/monday.md': 'diarywords\n', ...files })) laptop.fs.put(path, content);
	await world.settle();
	await until(() => laptop.engine.connected, SOON);
	return { laptop, made: await makeAgent(laptop, 'Claude', FOLDERS) };
}
async function box(runtime: Runtime): Promise<Box> {
	const b = await Box.bare(runtime);
	boxes.push(b);
	return b;
}
/** A server in front of the real one that sockets don't get through, and that counts what is asked. */
function front(): ReturnType<typeof inFront> {
	const f = inFront(world.server.url);
	fronts.push(f);
	return f;
}

/** The commands in what the person pasted, as they stand in it. */
function pasted(made: MadeAgent, server = world.server.url): string {
	const text = agentInstruction({ server, vault: world.vault, key: made.key, name: made.agent.name, folders: made.agent.folders });
	// What is kept from the agent isn't named to it either.
	expect(text).not.toContain('Clients');
	return /```sh\n([\s\S]+?)\n```/.exec(text)![1];
}
/** Pastes it on a machine: the program comes from the server, and joins. */
async function paste(b: Box, made: MadeAgent, server?: string): Promise<void> {
	const ran = await b.shell(pasted(made, server));
	expect([ran.code, ran.err]).toEqual([0, '']);
	expect(ran.out).not.toContain(made.key.secret);
}
/** What the person has, without anyone asking their device to look. */
const has = (laptop: TestDevice, path: string, text: string) => until(() => laptop.fs.text(path) === text, SOON);
const bytesAt = async (b: Box, path: string) => new Uint8Array(await readFile(b.at(path)));

for (const runtime of RUNTIMES)
	for (const sockets of [true, false])
		test(
			`${runtime}, ${sockets ? 'live' : 'where no socket gets through'}: from a pasted instruction to a machine that is gone, and the next one carrying on`,
			async () => {
				const { laptop, made } = await start();
				const server = sockets ? undefined : front().url;
				const first = await box(runtime);
				await paste(first, made, server);
				expect(await first.vault()).toEqual([]);
				expect((await first.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, downloaded: ['Site/Claude/notes.md'] });

				// A note in the making is there for its person as it grows, before anyone says it's done.
				await first.put('Site/Claude/report.md', '# Report\n\nfirst part\n');
				await has(laptop, 'Site/Claude/report.md', '# Report\n\nfirst part\n');
				const open = (await laptop.engine.openNote('Site/Claude/report.md'))!;
				await appendFile(first.at('Site/Claude/report.md'), 'second part\n');
				await until(() => open.text.toString().endsWith('second part\n'), SOON);
				open.close();

				const bytes = randomBytes(5 * 1024 * 1024, 5);
				await first.put('Site/Claude/data/measured.bin', bytes);
				const flushed = await first.ask('flush');
				expect([flushed.code, flushed.json]).toMatchObject([0, { ok: true, waiting: [], refused: [], conflicts: [] }]);
				await until(() => laptop.fs.files.get('Site/Claude/data/measured.bin')?.bytes.length === bytes.length, SOON);
				expect(Bun.deepEquals(laptop.fs.files.get('Site/Claude/data/measured.bin')!.bytes, bytes)).toBe(true);
				await has(laptop, 'Site/Claude/report.md', '# Report\n\nfirst part\nsecond part\n');
				expect((await first.ask('status')).json).toMatchObject({ connection: sockets && hasSockets(runtime) ? 'live' : 'polling', waiting: [] });

				// The machine is gone: program, folder and what it remembered.
				await first.destroy();
				expect(await first.files(first.dir)).toEqual([]);

				const next = await box(runtime);
				await paste(next, made, server);
				const added = await next.ask('add', 'Site/Claude');
				expect(added.json.downloaded).toEqual(['Site/Claude/data/measured.bin', 'Site/Claude/notes.md', 'Site/Claude/report.md']);
				for (const path of added.json.downloaded) expect([path, Bun.deepEquals(await bytesAt(next, path), laptop.fs.files.get(path)!.bytes)]).toEqual([path, true]);

				// And what its person writes meanwhile comes by itself, however slowly.
				laptop.fs.put('Site/Claude/notes.md', 'start\nread this too\n');
				await laptop.engine.syncNow();
				await until(async () => (await next.text('Site/Claude/notes.md')) === 'start\nread this too\n', SOON);
			},
			LONG
		);

test(
	'where no socket gets through, an hour in which nothing happens costs under a hundred requests',
	async () => {
		const { laptop, made } = await start();
		const f = front();
		const b = await box(USUAL);
		// The built program as it is, its background process on a clock and timers that run this many times as fast.
		const TIMES = 30;
		const shim = join(b.dir, 'fast.mjs');
		await writeFile(
			shim,
			`const RealDate = Date, from = Date.now(), wait = setTimeout, every = setInterval;
const now = () => from + (RealDate.now() - from) * ${TIMES};
if (process.argv.includes('background')) {
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };
globalThis.setTimeout = (f, ms = 0, ...a) => wait(f, ms / ${TIMES}, ...a);
globalThis.setInterval = (f, ms = 0, ...a) => every(f, ms / ${TIMES}, ...a);
}
`
		);
		await b.shell(pasted(made, f.url).replace(' join ', ' join --no-watch '));
		await b.ask('add', 'Site/Claude');
		const first: Record<string, string> = USUAL === 'bun' ? { BUN_OPTIONS: `--preload=${shim.replaceAll('\\', '/')}` } : { NODE_OPTIONS: `--import=${pathToFileURL(shim).href}` };
		expect((await b.run(['watch'], { env: first })).code).toBe(0);
		expect((await b.holder())?.kind).toBe('background');
		// Until it has slowed down.
		await Bun.sleep((5 * 60_000) / TIMES);

		const before = f.paths.length;
		await Bun.sleep(3_600_000 / TIMES);
		const asked = f.paths.slice(before);
		const kinds: Record<string, number> = {};
		for (const p of asked) {
			const kind = p.split('?')[0].split('/').slice(4).join('/');
			kinds[kind] = (kinds[kind] ?? 0) + 1;
		}
		console.log(`an idle hour: ${asked.length} requests`, kinds);
		// It did look, or the number means nothing.
		expect(kinds.changes).toBeGreaterThan(30);
		// (The server says by its own, slower clock how long a session lasts, so here nearly every look signs in. Really six an hour.)
		expect(asked.length - (kinds['agents/session'] ?? 0) + 6).toBeLessThan(100);

		laptop.fs.put('Site/Claude/notes.md', 'start\nafter an hour\n');
		await laptop.engine.syncNow();
		await until(async () => (await b.text('Site/Claude/notes.md')) === 'start\nafter an hour\n', SOON);
	},
	LONG
);

describe.each(RUNTIMES)('under %s', (runtime) => {
	test(
		'flush: waits for a file being written; and a login, an ended workspace and a server that is gone each say what to do',
		async () => {
			const { laptop, made } = await start();
			const other = await makeAgent(laptop, 'Other', [{ path: 'Other', level: 'edit' }]);
			const b = await box(runtime);
			await paste(b, made);
			await b.ask('add', 'Site/Claude');

			// Something writes on and on: said, when flush may only wait so long; waited for, when it may.
			const log = b.at('Site/Claude/run.log');
			await mkdir(dirname(log), { recursive: true });
			let text = '';
			let last = 0;
			let writing = true;
			const writer = (async () => {
				for (let i = 0; writing; i++, await Bun.sleep(300)) {
					await appendFile(log, `line ${i}\n`);
					text += `line ${i}\n`;
					last = performance.now();
				}
			})();
			stopWriting = () => ((writing = false), writer);
			const soon = await b.ask('flush', '--wait', '4');
			expect(soon).toMatchObject({ code: 5, json: { ok: false, exit: 5, code: 'not-sent', waiting: [{ path: 'Site/Claude/run.log', why: expect.any(String) }], refused: [], hint: expect.stringContaining(`\`${runtime} oxidian.mjs flush\``) } });
			expect(laptop.fs.text('Site/Claude/run.log')).toBeUndefined();
			const patient = b.ask('flush', '--wait', '300').then((ran) => ({ ran, at: performance.now() }));
			await Bun.sleep(12_000);
			await stopWriting();
			const { ran, at } = await patient;
			expect(ran).toMatchObject({ code: 0, json: { ok: true, exit: 0, waiting: [] } });
			expect(at).toBeGreaterThan(last);
			await has(laptop, 'Site/Claude/run.log', text);

			await b.put('Site/Claude/.env', 'TOKEN=x\n');
			expect(await b.ask('flush')).toMatchObject({ code: 5, json: { exit: 5, refused: [{ path: 'Site/Claude/.env', why: expect.stringContaining('.oxidianignore') }], hint: expect.stringContaining(`\`${runtime} oxidian.mjs flush\``) } });
			const words = await b.run(['flush']);
			expect([words.code, words.out]).toEqual([5, expect.stringContaining('Site/Claude/.env: Its name says it holds a login')]);
			await rm(b.at('Site/Claude/.env'));
			expect((await b.ask('flush')).code).toBe(0);

			await new AgentApi(laptop.engine.api).end(made.agent.agentId);
			await b.put('Site/Claude/late.md', 'late\n');
			expect(await b.ask('flush')).toMatchObject({ code: 4, json: { ok: false, exit: 4, code: 'agent-ended', message: expect.any(String), hint: expect.stringContaining(`\`${runtime} oxidian.mjs join`) } });

			const c = await box(runtime);
			await paste(c, other);
			await c.ask('add', 'Other');
			await world.server.stop();
			await c.put('Other/kept.md', 'kept\n');
			expect(await c.ask('flush')).toMatchObject({ code: 6, json: { ok: false, exit: 6, code: 'network', message: expect.stringContaining('couldn\'t be reached'), hint: expect.any(String), waiting: [{ path: 'Other/kept.md' }] } });
			expect(await c.text('Other/kept.md')).toBe('kept\n');
		},
		LONG
	);

	test(
		'a kept folder of 60 files removed: nothing is deleted from the vault until that is said to be meant',
		async () => {
			const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Site/Claude/many/${i}.md`, `file ${i}\n`]));
			const { laptop, made } = await start(files);
			const b = await box(runtime);
			await paste(b, made);
			expect((await b.ask('add', 'Site/Claude')).json.downloaded).toHaveLength(61);
			const left = async () => (await laptop.engine.api.snapshot()).files.filter((x) => x.path.startsWith('Site/Claude/many/')).length;

			await Bun.sleep(3_000);
			await rm(b.at('Site/Claude'), { recursive: true });
			// Long enough for the background process to see it and look around twice.
			await Bun.sleep(10_000);
			expect(await left()).toBe(60);
			const held = await b.ask('flush');
			expect(held).toMatchObject({ code: 8, json: { ok: false, exit: 8, code: 'deletes-held', message: expect.stringContaining('61 files'), hint: expect.stringContaining('--allow-deletes') } });
			expect(await left()).toBe(60);
			expect(laptop.fs.text('Site/Claude/many/59.md')).toBe('file 59\n');

			expect((await b.ask('flush', '--allow-deletes')).code).toBe(0);
			expect(await left()).toBe(0);
			await until(() => laptop.fs.text('Site/Claude/many/59.md') === undefined, SOON);
			expect((await laptop.engine.api.deletedFiles()).filter((x) => x.path.startsWith('Site/Claude/many/'))).toHaveLength(60);
		},
		LONG
	);

	test(
		'a workspace ended while the program runs: it stops within a request, keeps its files, and sends nothing more',
		async () => {
			const { laptop, made } = await start();
			const f = front();
			const live = await box(runtime);
			await paste(live, made);
			const polling = await box(runtime);
			await paste(polling, made, f.url);
			for (const b of [live, polling]) await b.ask('add', 'Site/Claude');

			const before = f.paths.length;
			await new AgentApi(laptop.engine.api).end(made.agent.agentId);
			await live.put('Site/Claude/after.md', 'after the end\n');
			for (const b of [live, polling]) {
				await until(async () => (await b.holder()) === null, SOON);
				expect((await b.run(['log'])).out).toContain('the access ended');
				expect((await b.vault()).slice(-1)).toEqual(['Site/Claude/notes.md']);
				await b.put('Site/Claude/after.md', 'after the end\n');
				expect((await b.ask('flush')).code).toBe(4);
				expect(await b.text('Site/Claude/after.md')).toBe('after the end\n');
			}
			// The refused look for changes, the key shown once more, and that flush: no more was asked than that.
			const after = f.paths.slice(before).filter((p) => !p.includes('/agent/'));
			console.log('asked after the end:', after.map((p) => p.split('/').slice(4).join('/')));
			expect(after.length).toBeLessThanOrEqual(6);
			await laptop.engine.syncNow();
			expect((await laptop.engine.api.snapshot()).files.map((x) => x.path)).not.toContain('Site/Claude/after.md');
			expect(parseWorkspaceLink(linkTo(world, made))?.key).toEqual(made.key);
		},
		LONG
	);
});

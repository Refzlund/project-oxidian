import { afterEach, expect, test } from 'bun:test';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentApi } from '@oxidian/sync-client';
import { linkTo, programText, proxy, type Box, type Ran } from './e2e-cli-harness';
import { clearStage, FOLDERS, front, has, LONG, newBox, start, toStop, world } from './e2e-cli-stage';
import { until } from './harness';

/*
	`oxidian join` once more in a folder that is joined, with its background process at work: that one goes on when nothing about it
	would change, and otherwise there is another one afterwards. Which it is, is told by its number.
*/
afterEach(clearStage, LONG);

const FILES = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`Site/Claude/many/${i}.md`, `note ${i}\n`]));
/** What a machine asks about itself, and nothing of the vault's files. */
const OF_ITSELF = /\/agents\/(session|me)\b/;

/** A server in front that keeps every question matching `which` waiting, from `close` until `open`. */
function gate(which: (path: string) => boolean, to = world.server.url) {
	let closed = false;
	const held: (() => void)[] = [];
	const { url } = front(to, {
		ask: (path) => {
			if (closed && which(path)) return new Promise<void>((resolve) => held.push(resolve));
		}
	});
	return {
		url,
		held,
		close: () => void (closed = true),
		open: () => {
			closed = false;
			for (const go of held.splice(0)) go();
		}
	};
}

/** What a command answered, or null while it's still at work after `ms`. */
const soon = (ran: Promise<Ran>, ms: number): Promise<Ran | null> => Promise.race([ran, Bun.sleep(ms).then(() => null)]);
/** Waits until `oxidian stop` has reached a process at work: it takes no command any more. */
async function untilStopping(box: Box): Promise<void> {
	await until(async () => !(await soon(box.ask('ls'), 5_000)), 60_000);
}
const pidOf = async (box: Box): Promise<number | undefined> => (await box.holder())?.pid;

/** A file of the program's own in the box's state folder, and what it says. */
async function kept(box: Box, name: string): Promise<{ at: string; json: any }> {
	const at = join(box.state, (await box.files(box.state)).find((path) => path.endsWith(`/${name}`))!);
	return { at, json: JSON.parse(await readFile(at, 'utf8')) };
}

test(
	'joined again while an `add` waits for its files: it answers before they come, and the same process goes on and brings them',
	async () => {
		const { made } = await start(FILES);
		const server = gate((path) => !OF_ITSELF.test(path));
		const box = await newBox();
		const link = linkTo(world, made, server.url);
		const first = (await box.ask('join', link)).json;
		expect(first).toMatchObject({ ok: true, again: false, watching: true });
		const pid = await pidOf(box);
		const state = await kept(box, 'state.json');
		const { mtimeMs } = await stat(state.at);

		server.close();
		const adding = box.ask('add', 'Site/Claude');
		await until(() => server.held.length > 0, 30_000);
		// Twice at once: neither ends what the other one leaves.
		const again = await Promise.all([box.ask('join', link), box.ask('join', link)].map((ran) => soon(ran, 60_000)));
		const waiting = server.held.length;
		server.open();
		for (const ran of again) expect(ran?.json).toEqual({ ...first, again: true });
		expect(waiting).toBeGreaterThan(0);
		expect((await adding).json).toMatchObject({ ok: true, missing: [] });
		expect((await box.vault()).length).toBe(13);
		expect(await box.running()).toEqual([pid!]);
		// Only that process writes there now.
		expect((await kept(box, 'state.json')).json).toEqual(state.json);
		expect((await stat(state.at)).mtimeMs).toBe(mtimeMs);
		expect((await box.ask('status')).json).toMatchObject({ watching: true, kept: [{ path: 'Site/Claude', files: 13 }] });
	},
	LONG
);

test(
	'joined again with something else asked for, there is another process, which has it; and asked for the same once more, that one goes on',
	async () => {
		const { made } = await start();
		const box = await newBox();
		const link = linkTo(world, made);
		await box.ask('join', link);
		let pid = await pidOf(box);
		for (const [options, state] of [
			[['--max-file', '3'], { fileMax: 3 * 1024 * 1024 }],
			[['--name', 'another name'], { machine: 'another name' }],
			// (Not said of a folder that wasn't empty.)
			[['--use-existing'], { joinedEmpty: null }]
		] as const) {
			expect([options, (await box.ask('join', link, 'vault', ...options)).json]).toMatchObject([options, { ok: true, again: true, watching: true }]);
			const next = await pidOf(box);
			expect([options, next]).not.toEqual([options, pid]);
			expect({ joinedEmpty: null, ...(await kept(box, 'state.json')).json }).toMatchObject(state);
			await box.ask('join', link, 'vault', ...options);
			expect([options, await pidOf(box)]).toEqual([options, next]);
			pid = next;
		}

		expect((await box.ask('join', link, 'vault', '--no-watch')).json).toMatchObject({ ok: true, again: true, watching: false });
		expect(await box.holder()).toBeNull();
		expect((await kept(box, 'state.json')).json.watch).toBe(false);
	},
	LONG
);

test(
	'a process of another version, of a program that lies elsewhere, or under the other runtime, doesn’t go on; nor one whose folder has lost its mark, or that isn’t to run by now',
	async () => {
		const { made } = await start();
		const server = gate((path) => path.includes('/agents/session'));
		const box = await newBox();
		const link = linkTo(world, made, server.url);
		await box.ask('join', link);

		const of = await kept(box, 'process.json');
		await writeFile(of.at, JSON.stringify({ ...of.json, version: '0.0.1' }));
		await box.ask('join', link);
		expect((await box.holder())!.pid).not.toBe(of.json.pid);

		// As a command leaves it that gave up waiting for the process to start.
		const second = await pidOf(box);
		const state = await kept(box, 'state.json');
		await writeFile(state.at, JSON.stringify({ ...state.json, watch: false }));
		await box.ask('join', link);
		expect(await pidOf(box)).not.toBe(second);
		expect((await kept(box, 'state.json')).json.watch).toBe(true);

		// And one that was itself started where the state said so: nothing would start it again.
		await box.ask('stop');
		const off = box.run(['background', state.json.id]);
		await until(async () => (await box.holder()) !== null, 30_000);
		await box.ask('status');
		const spare = await pidOf(box);
		expect((await box.ask('join', link)).json).toMatchObject({ ok: true, again: true, watching: true });
		expect(await pidOf(box)).not.toBe(spare);
		await off;
		expect((await kept(box, 'state.json')).json.watch).toBe(true);

		// The process looks for the mark about once a second, and ends without it. Taken away in the middle of a join, it hasn't looked yet.
		const third = await pidOf(box);
		server.close();
		const joining = box.ask('join', link);
		await until(() => server.held.length > 0, 30_000);
		await rm(box.at('.oxidian/workspace.json'));
		server.open();
		expect((await joining).json).toMatchObject({ ok: true, again: true, watching: true });
		expect(await box.text('.oxidian/workspace.json')).toContain(state.json.id);
		expect(await pidOf(box)).not.toBe(third);

		// The state is written in the middle of a join too, as the process that runs may: what it says at the end counts.
		const worksWithout = await pidOf(box);
		server.close();
		const beside = box.ask('join', link);
		await until(() => server.held.length > 0, 30_000);
		await writeFile(state.at, JSON.stringify({ ...(await kept(box, 'state.json')).json, fileMax: 5_000_000 }));
		server.open();
		expect((await beside).json).toMatchObject({ ok: true, again: true, watching: true });
		expect((await kept(box, 'state.json')).json.fileMax).toBe(5_000_000);
		expect(await pidOf(box)).not.toBe(worksWithout);

		const fourth = await pidOf(box);
		await writeFile(join(box.work, 'oxidian.mjs'), await programText());
		const elsewhere = await box.shell(`${box.runtime} oxidian.mjs join "${link}" vault --json`);
		expect(JSON.parse(elsewhere.out)).toMatchObject({ ok: true, again: true });
		expect(await pidOf(box)).not.toBe(fourth);

		const other = box.runtime === 'bun' ? 'node' : process.execPath;
		if (!Bun.which(other)) return;
		await box.ask('join', link);
		const fifth = await pidOf(box);
		expect((await box.run(['join', link, 'vault', '--json'], { exe: other })).json).toMatchObject({ ok: true, again: true });
		expect(await pidOf(box)).not.toBe(fifth);
	},
	LONG
);

test(
	'its rights changed and its process hasn’t heard of it: another one starts, and what join says it may do is so',
	async () => {
		const { laptop, made } = await start({ 'Site/Other/plan.md': 'plan\n' });
		let deaf = false;
		// Without sockets a process hears of anything by the log alone.
		const { url } = front(world.server.url, { ask: (path) => (deaf && !OF_ITSELF.test(path) ? Response.json({ error: 'internal' }, { status: 503 }) : undefined) });
		const box = await newBox();
		await box.ask('join', linkTo(world, made, url));
		// (Once it has read the log for the first time it asks for its rights again, which is to be over by then.)
		await box.ask('flush');
		const pid = await pidOf(box);
		deaf = true;
		await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [...FOLDERS, { path: 'Site/Other', level: 'edit' }] });
		const again = (await box.ask('join', linkTo(world, made, url))).json;
		deaf = false;
		expect(again).toMatchObject({ ok: true, again: true, watching: true });
		expect(again.folders).toContainEqual({ path: 'Site/Other', level: 'edit' });
		expect(await pidOf(box)).not.toBe(pid);
		expect((await kept(box, 'state.json')).json.self.folders).toEqual(again.folders);
		expect((await box.ask('add', 'Site/Other')).json).toMatchObject({ ok: true, downloaded: ['Site/Other/plan.md'] });
	},
	LONG
);

test(
	'joined through one proxy, and again through another: what runs then goes by the second, and the first may end',
	async () => {
		const { laptop, made } = await start();
		const [one, two] = [toStop(await proxy()), toStop(await proxy())];
		const by = (p: { url: string }) => ({ HTTP_PROXY: p.url, http_proxy: p.url, NO_PROXY: '', no_proxy: '' });
		const box = await newBox('bun');
		const joinBy = async (p: { url: string }) => (await box.run(['join', linkTo(world, made), '--json'], { env: by(p) })).json;
		expect(await joinBy(one)).toMatchObject({ ok: true, watching: true });
		const first = await pidOf(box);
		expect(await joinBy(two)).toMatchObject({ ok: true, again: true, watching: true });
		const second = await pidOf(box);
		expect(second).not.toBe(first);
		await one.stop();
		await box.put('Site/Claude/new.md', 'by the second\n');
		expect((await box.run(['flush', '--json'], { env: by(two) })).json).toMatchObject({ ok: true });
		await has(laptop, 'Site/Claude/new.md', 'by the second\n');
		expect(await joinBy(two)).toMatchObject({ ok: true, again: true, watching: true });
		expect(await pidOf(box)).toBe(second);
	},
	LONG
);

test(
	'a process that doesn’t get an answer from the server, or none soon, is replaced, and the join isn’t kept waiting; so is one that hears only then of other rights',
	async () => {
		const { laptop, made } = await start();
		let held: (() => void)[] | null = null;
		let refuses = false;
		const { url } = front(world.server.url, {
			ask: (path) => {
				if (!path.includes('/agents/me')) return;
				if (refuses) return Response.json({ error: 'internal' }, { status: 503 });
				if (held) return new Promise<void>((resolve) => held!.push(resolve));
			}
		});
		const box = await newBox();
		const link = linkTo(world, made, url);
		await box.ask('join', link);
		// A machine that read the log for the first time asks this too, and the process that comes next is to have no reason to.
		await box.ask('flush');
		const pid = await pidOf(box);
		held = [];
		const again = await soon(box.ask('join', link), 60_000);
		for (const go of held.splice(0)) go();
		held = null;
		expect(again?.json).toMatchObject({ ok: true, again: true, watching: true });
		const second = await pidOf(box);
		expect(second).not.toBe(pid);

		refuses = true;
		expect((await box.ask('join', link)).json).toMatchObject({ ok: true, again: true, watching: true });
		refuses = false;
		const third = await pidOf(box);
		expect(third).not.toBe(second);

		held = [];
		const joining = box.ask('join', link);
		await until(() => held!.length > 0, 30_000);
		await new AgentApi(laptop.engine.api).edit(made.agent.agentId, { folders: [...FOLDERS, { path: 'Diary', level: 'read' }] });
		for (const go of held.splice(0)) go();
		held = null;
		expect((await joining).json).toMatchObject({ ok: true, again: true, watching: true });
		expect(await pidOf(box)).not.toBe(third);
	},
	LONG
);

test(
	'a process that was told to stop doesn’t go on, also when that came while it asked the server: a join beside `oxidian stop` waits as that does',
	async () => {
		const { made } = await start(FILES);
		// (A list asks for nothing that waits here, so it answers for as long as the process takes commands.)
		const files = gate((path) => !OF_ITSELF.test(path) && !path.includes('/agent-tools/'));
		const itself = gate((path) => path.includes('/agents/me'), files.url);
		const box = await newBox();
		const link = linkTo(world, made, itself.url);
		await box.ask('join', link);
		await box.ask('flush');
		files.close();
		const adding = box.ask('add', 'Site/Claude');
		await until(() => files.held.length > 0, 30_000);
		itself.close();
		const asking = box.ask('join', link);
		await until(() => itself.held.length > 0, 30_000);
		const stopping = box.ask('stop');
		await untilStopping(box);
		itself.open();
		expect(await soon(asking, 4_000)).toBeNull();
		const later = box.ask('join', link);
		expect(await soon(later, 4_000)).toBeNull();
		files.open();
		expect((await adding).json).toMatchObject({ ok: true, missing: [] });
		expect((await stopping).json).toMatchObject({ ok: true, watching: false });
		for (const ran of [asking, later]) expect((await ran).json).toMatchObject({ ok: true, again: true });
	},
	LONG
);

// (Its process number is told by a shell, whose numbers on Windows are its own.)
test.skipIf(process.platform === 'win32').each(['stop', 'leave'])(
	'its join ended while the process asked the server, and the rights changed: after `%s` the answer brings nothing back into the state',
	async (command) => {
		const { laptop, made } = await start();
		const calls = new AgentApi(laptop.engine.api);
		let turnsAway = false;
		const answers = front(world.server.url, { ask: (path) => (turnsAway && path.includes('/agents/me') ? ((turnsAway = false), Response.json({ error: 'unauthorized' }, { status: 401 })) : undefined) });
		const server = gate((path) => path.includes('/agents/me'), answers.url);
		/** @returns false: the process was gone before the answer came, on a slow computer, and nothing was tried */
		const tried = async (how: 'answered' | 'turned away'): Promise<boolean> => {
			const box = await newBox();
			const link = linkTo(world, made, server.url);
			await box.ask('join', link);
			await box.ask('flush');
			server.close();
			const joining = box.shell(`echo $$ > ../joining; exec ${box.called} join "${link}" vault --json`);
			await until(() => server.held.length > 0, 30_000);
			const { folders } = (await calls.list())[0];
			await calls.edit(made.agent.agentId, { folders: folders.length > 1 ? FOLDERS.slice(1) : FOLDERS });
			process.kill(Number(await readFile(join(box.dir, 'joining'), 'utf8')), 'SIGKILL');
			await joining;
			expect((await box.ask(command, ...(command === 'leave' ? ['--force'] : []))).json).toMatchObject({ ok: true, watching: false });
			const state = command === 'leave' ? null : (await kept(box, 'state.json')).json;
			turnsAway = how === 'turned away';
			// (It waits a moment for its last answers before it ends.)
			const there = (await box.running()).length > 0;
			server.open();
			await until(async () => !(await box.running()).length, 20_000);
			turnsAway = false;
			if (state) expect([how, (await kept(box, 'state.json')).json]).toEqual([how, { ...state, watch: false }]);
			else expect([how, await box.files(box.state)]).toEqual([how, []]);
			return there;
		};
		await until(() => tried('answered'), 120_000);
		// It signs in again then, and that says the rights too.
		await until(() => tried('turned away'), 120_000);
	},
	LONG
);

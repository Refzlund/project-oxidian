import { afterEach, expect, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LIMITS } from '@oxidian/protocol';
import { linkTo, type Box } from './e2e-cli-harness';
import { clearStage, front, LONG, newBox, start, world } from './e2e-cli-stage';
import { until, type TestDevice } from './harness';

/**
 * The built program on a new machine with an empty folder begins at the end of the vault's log (e2e-begins-at-the-end.test.ts), and reads all of it
 * wherever anything speaks against that.
 */
afterEach(clearStage, LONG);

const FILES = { 'Site/Claude/a.md': 'a\n', 'Site/Claude/b.txt': 'b\n', 'Site/Claude/plan/c.md': 'c\n' };
const ALL = [...Object.keys(FILES), 'Site/Claude/notes.md'].sort();

/** A machine that reaches the server through one that tells what was asked of the log and when the list of files was, and may refuse the log or hold it back. */
async function machine(): Promise<{ laptop: TestDevice; box: Box; link: string; asked: () => string[]; line: { down: boolean; held: Promise<void> | null } }> {
	const { laptop, made } = await start(FILES);
	const line: { down: boolean; held: Promise<void> | null } = { down: false, held: null };
	const f = front(world.server.url, {
		ask: async (path) => {
			if (!path.includes('/changes?')) return;
			await line.held;
			if (line.down) return Response.json({ error: 'server-error' }, { status: 503 });
		}
	});
	let from = 0;
	const asked = () => {
		const said = f.paths.slice(from).flatMap((path) => /\/(snapshot\b|changes\?.*)/.exec(path)?.[1] ?? []);
		from = f.paths.length;
		return said.map((one) => (one === 'snapshot' ? 'the list' : one.includes('end=1') ? 'the end' : one.includes('since=0&') ? 'all' : 'the rest'));
	};
	return { laptop, box: await newBox(), link: linkTo(world, made, f.url), asked, line };
}
const change = async (laptop: TestDevice, files: Record<string, string>) => {
	for (const [path, text] of Object.entries(files)) laptop.fs.put(path, text);
	await laptop.engine.syncNow();
	world.server.advance(31_000);
	await laptop.engine.syncNow();
	world.server.advance(31_000);
};

for (const watch of [true, false])
	test(
		`it asks where the log ends before it asks for the list of files, and \`add\` brings what is there by then${watch ? '' : ' (`--no-watch`)'}`,
		async () => {
			const { laptop, box, link, asked } = await machine();
			const joined = (await box.ask('join', link, 'vault', ...(watch ? [] : ['--no-watch']))).json;
			expect(joined).toMatchObject({ ok: true });
			const said: string[] = [];
			// (Watched, it reads as soon as it joined. Else with the first command that needs it.)
			if (watch) await until(() => (said.push(...asked()), said.length > 0), 60_000);
			await change(laptop, { 'Site/Claude/later.md': 'later\n', 'Site/Claude/a.md': 'a, changed\n' });
			expect((await box.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, missing: [], downloaded: [...ALL, 'Site/Claude/later.md'].sort() });
			said.push(...asked());
			expect([said[0], said.indexOf('the list') > 0, said.includes('all')]).toEqual(['the end', true, false]);
			expect(await box.text('Site/Claude/a.md')).toBe('a, changed\n');

			await box.put('Site/Claude/mine.md', 'mine\n');
			expect((await box.ask('flush')).json).toMatchObject({ ok: true });
			// Joined again, it's the same machine, and goes on from its place.
			expect((await box.ask('join', link, 'vault', ...(watch ? [] : ['--no-watch']))).json).toMatchObject({ ok: true });
			expect((await box.ask('flush')).json).toMatchObject({ ok: true });
			const then = asked();
			expect([then.includes('the end'), then.includes('all')]).toEqual([false, false]);
			expect(await box.vault()).toEqual([...ALL, 'Site/Claude/later.md', 'Site/Claude/mine.md'].sort());
		},
		LONG
	);

for (const has of [true, false])
	test(
		`with \`--use-existing\` it reads the whole log, with files in its folder${has ? '' : ' or without'}`,
		async () => {
			const { box, link, asked } = await machine();
			if (has) await box.put('Site/Claude/own.md', 'own\n');
			expect((await box.ask('join', link, 'vault', '--no-watch', '--use-existing')).json).toMatchObject({ ok: true });
			await box.ask('add', 'Site/Claude');
			const said = asked();
			expect([said[0], said.includes('the end')]).toEqual(['all', false]);
			expect(await box.vault()).toEqual([...ALL, ...(has ? ['Site/Claude/own.md'] : [])].sort());
		},
		LONG
	);

for (const put of [false, true])
	test(
		`the server didn’t answer at first: ${put ? 'with a file in its folder by then, it reads the whole log' : 'it asks for the end again'}`,
		async () => {
			const { box, link, asked, line } = await machine();
			line.down = true;
			await box.ask('join', link, 'vault', '--no-watch');
			expect((await box.ask('flush')).json).toMatchObject({ ok: false });
			expect(new Set(asked())).toEqual(new Set(['the end']));
			line.down = false;
			if (put) await box.put('Site/Claude/a.md', 'another\n');
			expect((await box.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, missing: [] });
			const said = asked();
			expect([said[0], said.includes('all')]).toEqual([put ? 'all' : 'the end', put]);
			const files = await box.vault();
			expect(files.filter((path) => !path.includes('conflict'))).toEqual(ALL);
			// What was put there is beside the vault's.
			expect((await Promise.all(files.filter((path) => path.includes('/a')).map((path) => box.text(path)))).sort()).toEqual(put ? ['a\n', 'another\n'] : ['a\n']);
		},
		LONG
	);

test(
	'killed before the server said where the log ends, and started again: it begins there then, and has all',
	async () => {
		const { laptop, box, link, asked, line } = await machine();
		let go = () => {};
		line.held = new Promise((resolve) => (go = resolve));
		const joining = box.ask('join', link, 'vault').catch(() => null);
		const said: string[] = [];
		await until(async () => (said.push(...asked()), said.length > 0 && (await box.holder().catch(() => null)) !== null), 60_000);
		await box.kill();
		line.held = null;
		go();
		await joining;
		await change(laptop, { 'Site/Claude/later.md': 'later\n' });
		await box.ask('join', link, 'vault', '--no-watch');
		said.push(...asked());
		expect((await box.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, missing: [] });
		expect(await box.vault()).toEqual([...ALL, 'Site/Claude/later.md'].sort());
		expect([said[0], said.includes('all')]).toEqual(['the end', false]);
	},
	LONG
);

/** What the program wrote down of its machine, and where. */
async function stateOf(box: Box): Promise<{ at: string; state: Record<string, unknown> }> {
	const at = join(box.state, (await box.files(box.state)).find((path) => path.endsWith('/state.json'))!);
	return { at, state: JSON.parse(await readFile(at, 'utf8')) };
}

test(
	'joined by a program from before this, which didn’t say whether its folder was empty: it reads the whole log, joined again too',
	async () => {
		const { box, link, asked } = await machine();
		await box.ask('join', link, 'vault', '--no-watch');
		const { at, state } = await stateOf(box);
		const { joinedEmpty, ...before } = state;
		expect(joinedEmpty).toBe(true);
		await writeFile(at, JSON.stringify(before));
		expect((await box.ask('join', link, 'vault', '--no-watch')).json).toMatchObject({ ok: true });
		expect((await box.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, missing: [] });
		expect(asked()[0]).toBe('all');
		expect(await box.vault()).toEqual(ALL);
	},
	LONG
);

test(
	'joined again before it read anything, it is as new as before; as another machine, since the server forgot it, it isn’t',
	async () => {
		const { box, link, asked } = await machine();
		for (const name of ['the same', 'the same again']) {
			await box.ask('join', link, 'vault', '--no-watch');
			expect([name, (await stateOf(box)).state.joinedEmpty]).toEqual([name, true]);
		}
		const { deviceId } = (await stateOf(box)).state.device as { deviceId: string };
		world.server.advance(LIMITS.agentForgetMs + 86_400_000);
		await box.ask('join', link, 'vault', '--no-watch');
		const { state } = await stateOf(box);
		expect([state.adopt, state.joinedEmpty]).toEqual([deviceId, undefined]);
		expect((await box.ask('add', 'Site/Claude')).json).toMatchObject({ ok: true, missing: [] });
		expect(asked()[0]).toBe('all');
		expect(await box.vault()).toEqual(ALL);
	},
	LONG
);

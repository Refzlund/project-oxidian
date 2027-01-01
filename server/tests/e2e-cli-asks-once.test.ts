import { afterEach, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { LIMITS } from '@oxidian/protocol';
import { makeAgent, type MadeAgent } from './agent-harness';
import { linkTo, type Box } from './e2e-cli-harness';
import { clearStage, FOLDERS, front, inVault, LONG, newBox, start, world } from './e2e-cli-stage';
import { until } from './harness';

/**
 * How often the built program asks for the server's list of files: in a big vault the whole one is its heaviest answer, and holds everybody else
 * up for seconds. Once for a command, however many paths it names, and for what is at those paths alone.
 */
afterEach(clearStage, LONG);

/** Longer than a test here takes. */
const HOLD = 5 * 60_000;
const { newFileHoldMs } = LIMITS;
afterEach(() => void holdNewFiles(newFileHoldMs));
/** How long a file somebody just made is kept from their agents, from now on: with `HOLD`, until the test lets the time pass. */
const holdNewFiles = (ms: number) => Object.assign(LIMITS, { newFileHoldMs: ms });

const PLAN = Array.from({ length: 40 }, (_, i) => `Site/Claude/plan/${String(i).padStart(2, '0')}.${i % 4 ? 'md' : 'txt'}`);
const FILES = Object.fromEntries([...PLAN, 'Site/Claude/app/a.md', 'Site/Claude/app/lib/b.md'].map((path) => [path, `${path}\n`]));

/** Joins a machine through a server in front of the real one, and tells how many lists a command of it asked for; `whole`: how many of everything. */
async function joined(made: MadeAgent, ask?: (path: string) => Promise<Response | void>): Promise<{ box: Box; lists: (...command: string[]) => Promise<{ lists: number; whole: number; json: any }> }> {
	const f = front(world.server.url, { ask });
	const box = await newBox();
	const lists = async (...command: string[]) => {
		const from = f.paths.length;
		const { json } = await box.ask(...command);
		const asked = f.paths.slice(from).filter((path) => path.includes('/snapshot'));
		return { lists: asked.length, whole: asked.filter((path) => !path.includes('?below=')).length, json };
	};
	expect(await lists('join', linkTo(world, made, f.url), 'vault', '--no-watch')).toMatchObject({ lists: 0, json: { ok: true } });
	return { box, lists };
}

test(
	'many paths are fetched with one list, by a machine new to a vault with a long history too, and removed with none',
	async () => {
		const { laptop, made } = await start(FILES);
		const limits = LIMITS as unknown as { changesPage: number };
		const page = limits.changesPage;
		limits.changesPage = 10;
		try {
			const { box, lists } = await joined(made);
			const paths = [...PLAN, 'Site/Claude/app', 'Site/readme.md'];
			const all = [...Object.keys(FILES), 'Site/readme.md'].sort();
			expect(paths).toHaveLength(42);
			expect(await lists('add', ...paths)).toMatchObject({ lists: 1, whole: 0, json: { ok: true, downloaded: all, missing: [] } });
			expect(await box.vault()).toEqual(all);
			// All here already.
			expect(await lists('add', ...paths)).toMatchObject({ lists: 1, whole: 0, json: { ok: true, downloaded: [] } });

			// One removed here may have been moved: what is found out about it is sent first, and the list is asked for after that.
			await rm(box.at(PLAN[7]));
			expect(await lists('add', ...paths)).toMatchObject({ lists: 2, whole: 1, json: { ok: true, downloaded: [PLAN[7]] } });

			const before = await inVault(laptop, '');
			expect(await lists('drop', ...paths)).toMatchObject({ lists: 0, json: { ok: true, removed: all, left: [] } });
			expect([await box.vault(), await inVault(laptop, '')]).toEqual([[], before]);
			expect(await lists('flush')).toMatchObject({ lists: 0, json: { ok: true } });
		} finally {
			limits.changesPage = page;
		}
	},
	LONG
);

test(
	'`add` waits for eight files’ answers at once, where each is asked for by itself',
	async () => {
		const { made } = await start(FILES);
		const underWay = { now: 0, most: 0 };
		const { box } = await joined(made, async (path) => {
			if (/\/(notes\/states|chunks\/bundle)$/.test(path)) return new Response('', { status: 502 });
			if (!/\/(chunks|notes)\//.test(path)) return;
			underWay.most = Math.max(underWay.most, ++underWay.now);
			// (The very first one goes alone. After it, each waits until so many are under way, but not for ever.)
			await until(() => underWay.most >= 8, 500).catch(() => {});
			underWay.now--;
		});
		expect(await box.ask('add', 'Site/Claude')).toMatchObject({ json: { ok: true, missing: [] } });
		expect(await box.vault()).toEqual(expect.arrayContaining(Object.keys(FILES)));
		expect(underWay.most).toBe(8);
	},
	LONG
);

test(
	'a path that isn\'t there or isn\'t open to it is refused by its name, and nothing of the others comes; folders in folders, a hidden one, one twice and an empty one do',
	async () => {
		const { laptop } = await start({ ...FILES, 'Site/Claude/.scratch/plan.md': 'a plan\n' });
		const { box, lists } = await joined(await makeAgent(laptop, 'Scratch', FOLDERS, { hidden: ['.scratch'] }));
		for (const path of ['Site/none.md', 'Diary/monday.md']) {
			const refused = await lists('add', 'Site/Claude/app', path, PLAN[0]);
			expect(refused).toMatchObject({ lists: 1, json: { ok: false, code: 'not-found', message: expect.stringContaining(`"${path}"`) } });
			expect(await box.vault()).toEqual([]);
		}

		const got = ['Site/Claude/.scratch/plan.md', 'Site/Claude/app/a.md', 'Site/Claude/app/lib/b.md', PLAN[0]];
		const added = await lists('add', 'Site/Claude/app/lib', 'Site/Claude/app', PLAN[0], `vault/${PLAN[0]}`, 'Site/Claude/.scratch', 'Site/Claude/new');
		expect(added).toMatchObject({ lists: 1, json: { ok: true, downloaded: got, missing: [] } });
		expect(await box.vault()).toEqual(got);
		// The empty folder is kept: what others put there comes.
		laptop.fs.put('Site/Claude/new/x.md', 'x\n');
		await world.settle();
		expect((await lists('flush')).json).toMatchObject({ ok: true });
		expect(await box.text('Site/Claude/new/x.md')).toBe('x\n');
	},
	LONG
);

test(
	'what changes in the vault after the list was asked for ends up here as it is there, and there as it was meant',
	async () => {
		const { laptop, made } = await start(FILES);
		let meanwhile: (() => Promise<void>) | null = null;
		// (What the program asks for next, between the list and the first file.)
		const { box, lists } = await joined(made, async (path) => {
			if (!path.endsWith('/lanes') || !meanwhile) return;
			const change = meanwhile;
			meanwhile = null;
			await change();
		});
		meanwhile = async () => {
			for (const path of [PLAN[0], PLAN[1]]) laptop.fs.files.delete(path);
			for (const [from, to] of [[PLAN[4], 'Site/Claude/plan/moved.txt'], [PLAN[5], 'Site/Claude/elsewhere.md']]) {
				await laptop.fs.rename(from, to);
				laptop.engine.fileRenamed(from, to);
			}
			for (const path of [PLAN[8], PLAN[9]]) laptop.fs.put(path, 'changed\n');
			laptop.fs.put('Site/Claude/plan/later.md', 'later\n');
			await laptop.engine.syncNow();
		};
		holdNewFiles(HOLD);
		expect((await lists('add', 'Site/Claude/plan', PLAN[1], 'Site/Claude/app')).lists).toBe(1);
		expect(meanwhile).toBeNull();
		expect((await lists('flush')).json).toMatchObject({ ok: true, waiting: [], refused: [] });

		const now = [...Object.keys(FILES).filter((path) => ![0, 1, 4, 5].some((i) => PLAN[i] === path)), 'Site/Claude/plan/moved.txt', 'Site/Claude/plan/later.md'].sort();
		const there = (await inVault(laptop, 'Site/Claude/')).filter((path) => /\/(plan|app)\//.test(path));
		const here = async () => (await box.vault()).filter((path) => path !== 'Site/Claude/elsewhere.md');
		// A file somebody just made is kept from their agents for a moment, and comes once that is over.
		expect([there, await here()]).toEqual([now, now.filter((path) => path !== 'Site/Claude/plan/later.md')]);
		world.server.advance(HOLD);
		expect((await lists('flush')).json).toMatchObject({ ok: true, waiting: [], refused: [] });
		expect(await here()).toEqual(now);
		expect(await Promise.all([PLAN[8], PLAN[9], 'Site/Claude/plan/later.md'].map((path) => box.text(path)))).toEqual(['changed\n', 'changed\n', 'later\n']);
	},
	LONG
);

test(
	'a file made while a folder is being added, and still kept from agents for its first moment, comes by itself once that is over, though the log was read past it',
	async () => {
		const { laptop, made } = await start(FILES);
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		holdNewFiles(HOLD);
		const adding = box.ask('add', 'Site/Claude/plan');
		laptop.fs.put('Site/Claude/plan/later.md', 'later\n');
		await laptop.engine.syncNow();
		expect((await adding).json).toMatchObject({ ok: true, downloaded: PLAN, missing: [] });
		// Made for certain by now, and the log read to its end.
		expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		expect([await inVault(laptop, 'Site/Claude/plan/later'), await box.text('Site/Claude/plan/later.md')]).toEqual([['Site/Claude/plan/later.md'], undefined]);

		// No command from here on: the machine that watches hears of it.
		const { pid } = (await box.holder())!;
		world.server.advance(HOLD);
		await until(async () => (await box.text('Site/Claude/plan/later.md')) === 'later\n', 60_000);
		expect((await box.holder())?.pid).toBe(pid);
	},
	LONG
);

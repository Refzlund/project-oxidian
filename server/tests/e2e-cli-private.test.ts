import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { makeAgent } from './agent-harness';
import { linkTo, type Box } from './e2e-cli-harness';
import { clearStage, FOLDERS, front, LONG, newBox, start, world } from './e2e-cli-stage';

/** The status as JSON says so. */
async function closed(box: Box): Promise<unknown> {
	const { json } = await box.ask('status');
	return 'closedToOthers' in json ? json.closedToOthers : 'not said';
}

/** The built program and its person's Private files (`Agent.includePrivate`). */
afterEach(clearStage, LONG);

const NOT_GIVEN = "Files marked Private aren't given to this access.";

test(
	'it says whether it’s given Private files, and they come down and go again as its person gives and takes them',
	async () => {
		const { laptop, made } = await start({ 'Site/Claude/mine.md': '---\nPrivate: true\n---\nmine\n' });
		const box = await newBox();
		expect((await box.ask('join', linkTo(world, made))).json).toMatchObject({ ok: true, watching: true, includePrivate: false });
		expect((await box.ask('add', 'Site/Claude')).json.downloaded).toEqual(['Site/Claude/notes.md']);
		const status = async () => [(await box.ask('status')).json.includePrivate, (await box.run(['status'])).out.includes(NOT_GIVEN)];
		expect(await status()).toEqual([false, true]);

		const calls = new AgentApi(laptop.engine.api);
		await calls.edit(made.agent.agentId, { includePrivate: true });
		await box.ask('flush');
		expect([await box.text('Site/Claude/mine.md'), ...(await status())]).toEqual(['---\nPrivate: true\n---\nmine\n', true, false]);

		await calls.edit(made.agent.agentId, { includePrivate: false });
		await box.ask('flush');
		expect([await box.text('Site/Claude/mine.md'), ...(await status())]).toEqual([undefined, false, true]);

		// One that has them from the start says so as it joins.
		const next = await newBox();
		const given = await makeAgent(laptop, 'Given', FOLDERS, { includePrivate: true });
		const joined = await next.run(['join', linkTo(world, given)]);
		expect([joined.code, joined.out.includes(NOT_GIVEN), (await next.ask('status')).json.includePrivate]).toEqual([0, false, true]);
	},
	LONG
);

test(
	'where the server doesn’t say in time whether all is closed, or can’t, the status comes without it',
	async () => {
		const { laptop } = await start();
		const made = await makeAgent(laptop, 'Mine', FOLDERS, { includePrivate: true });
		await laptop.engine.api.setPathSetting('folder', 'Site/Claude', 'hidden');
		let how: 'answers' | 'is silent' | 'fails' = 'answers';
		const late: (() => void)[] = [];
		const between = front(world.server.url, {
			ask: async (path) => {
				if (!path.endsWith('/agents/me?closed') || how === 'answers') return;
				if (how === 'fails') return Response.json({ error: 'internal' }, { status: 500 });
				await new Promise<void>((done) => late.push(done));
			}
		});
		const box = await newBox();
		await box.ask('join', linkTo(world, made).replace(world.server.url, between.url));
		expect(await closed(box)).toBe(true);
		for (how of ['fails', 'is silent'] as const) {
			const began = Date.now();
			expect([how, await closed(box)]).toEqual([how, 'not said']);
			expect(Date.now() - began).toBeLessThan(15_000);
		}
		late.forEach((done) => done());
		how = 'answers';
		expect(await closed(box)).toBe(true);
	},
	LONG
);

test(
	'the status as JSON says whether all it may write in is closed to everybody else, and nothing where that isn’t known',
	async () => {
		const { laptop, made } = await start();
		const box = await newBox();
		await box.ask('join', linkTo(world, made));
		await box.ask('add', 'Site/Claude');
		// Of one without Private files the server says another thing by the same word.
		expect(await closed(box)).toBe('not said');

		const calls = new AgentApi(laptop.engine.api);
		const isGiven = async (includePrivate: boolean) => {
			await calls.edit(made.agent.agentId, { includePrivate });
			expect((await box.ask('flush')).json).toMatchObject({ ok: true });
		};
		await isGiven(true);
		expect(await closed(box)).toBe(false);
		// (A folder that it may only read doesn't count.) It's so of the moment it's said: nothing else is asked in between.
		await laptop.engine.api.setPathSetting('folder', 'Site/Claude', 'hidden');
		expect(await closed(box)).toBe(true);
		await laptop.engine.api.setPathSetting('folder', 'Site/Claude', null);
		expect(await closed(box)).toBe(false);
		await laptop.engine.api.setPathSetting('folder', 'Site/Claude', 'hidden');
		expect(await closed(box)).toBe(true);
		await isGiven(false);
		expect(await closed(box)).toBe('not said');

		await isGiven(true);
		expect(await closed(box)).toBe(true);
		await world.server.stop();
		expect('closedToOthers' in (await box.ask('status')).json).toBe(false);
	},
	LONG
);

import { afterEach, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import { makeAgent } from './agent-harness';
import { linkTo } from './e2e-cli-harness';
import { clearStage, FOLDERS, LONG, newBox, start, world } from './e2e-cli-stage';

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

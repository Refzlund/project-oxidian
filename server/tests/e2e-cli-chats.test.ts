import { afterEach, expect, test } from 'bun:test';
import { readdir, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentApi } from '@oxidian/sync-client';
import { inFront, linkTo, type Box } from './e2e-cli-harness';
import { clearStage, has, LONG, newBox, start, toStop, world } from './e2e-cli-stage';
import { until } from './harness';

/**
 * Which chats the built program names as at work in its folder, and when: what the server puts a file's changes down to is what
 * the last sign-in before them said. (The rules are at `AgentSessionRequest.chats` in the protocol.)
 */
afterEach(clearStage, LONG);

interface SignIn {
	chats: { id: string; name?: string }[];
	unnamed: boolean;
}

/** A server in front of the real one that keeps what is asked of it, in order: each sign-in's chats, and the rest by its path. */
function heard(act: (path: string) => Response | void = () => {}) {
	const asked: (SignIn | string)[] = [];
	const f = toStop(
		inFront(world.server.url, {
			ask: (path, body) => {
				const own = act(path);
				if (path.endsWith('/agents/session')) {
					const { chats, unnamed } = JSON.parse(body) as SignIn;
					asked.push({ chats, unnamed });
				} else asked.push(`${path} ${body}`);
				return own;
			}
		})
	);
	const signIns = () => asked.filter((a): a is SignIn => typeof a !== 'string');
	/** Whom the last sign-in before a new file was told of named. */
	const before = (path: string): string[] | undefined => {
		const at = asked.findIndex((a) => typeof a === 'string' && a.includes('/commit') && a.includes(path));
		return at < 0 ? undefined : named(asked.slice(0, at).filter((a) => typeof a !== 'string').at(-1));
	};
	return { url: f.url, signIns, before, last: () => named(signIns().at(-1)) };
}
const named = (s: SignIn | undefined): string[] => (s ? [...s.chats.map((c) => c.id), ...(s.unnamed ? ['?'] : [])] : []);

/** One chat in Claude Code, whose commands all run on `box`. */
const chatOn = (box: Box, id: string) => async (...args: string[]) => (await box.run([...args, '--json'], { env: { CLAUDE_CODE_SESSION_ID: id } })).json;

test(
	'every sign-in names the chats at work in the folder, and one is named before anything it changed is sent',
	async () => {
		const { laptop, made } = await start();
		let turnAway = false;
		const at = heard((path) => {
			if (!turnAway || path.endsWith('/agents/session')) return;
			turnAway = false;
			return Response.json({ error: 'unauthorized' }, { status: 401 });
		});
		const box = await newBox();
		const [one, two] = [chatOn(box, 'one'), chatOn(box, 'two')];

		expect(await one('join', linkTo(world, made, at.url), 'vault')).toMatchObject({ ok: true, watching: true, expires: null, chat: 'one' });
		await one('add', 'Site/Claude');
		expect(at.signIns().map(named)).toEqual(at.signIns().map(() => ['one']));
		await box.put('Site/Claude/first.md', 'by the first\n');
		expect(await one('flush')).toMatchObject({ ok: true });
		expect(at.before('Site/Claude/first.md')).toEqual(['one']);

		// The process that signs in was started by the first: it learns of the second from its command.
		await box.put('Site/Claude/second.md', 'by the second\n');
		expect(await two('flush', '--chat-name', 'Tidy\nup')).toMatchObject({ ok: true });
		expect(at.before('Site/Claude/second.md')).toEqual(['one', 'two']);
		expect(at.signIns().at(-1)?.chats).toEqual([{ id: 'one' }, { id: 'two', name: 'Tidy up' }]);
		// Told once: not at each command, whichever of them runs it.
		const told = at.signIns().length;
		await one('status');
		await two('ls');
		expect(at.signIns()).toHaveLength(told);

		// It has to sign in again, as every ten minutes, and says it anew.
		turnAway = true;
		await one('ls');
		expect(at.signIns()).toHaveLength(told + 1);
		expect(at.last().sort()).toEqual(['one', 'two']);

		// Somebody without an id; and one who says it, over what the program around it does.
		expect((await box.ask('status')).code).toBe(0);
		expect(at.last().at(-1)).toBe('?');
		await one('status', '--chat', 'three');
		expect(at.last()).toContain('three');

		// The process ends without a word: the next one knows them all.
		await box.kill();
		const known = at.last().sort();
		await box.put('Site/Claude/third.md', 'after the end\n');
		expect(await two('flush')).toMatchObject({ ok: true });
		expect(at.before('Site/Claude/third.md')?.sort()).toEqual(known);
		await has(laptop, 'Site/Claude/third.md', 'after the end\n');

		// And so the person sees whom to ask.
		const { changes } = await new AgentApi(laptop.engine.api).changes(made.agent.agentId);
		const by = Object.fromEntries(changes.map((c) => [c.path, c.by?.map((b) => [...b.chats].sort())]));
		expect(by).toMatchObject({ 'Site/Claude/first.md': [['one']], 'Site/Claude/second.md': [['one', 'two']] });
	},
	LONG
);

test(
	'chats that begin at once are all named, by one process or by none that stays',
	async () => {
		const { made } = await start();
		const at = heard();
		const box = await newBox();
		await box.ask('join', linkTo(world, made, at.url), 'vault', '--chat', 'first');
		const all = ['a', 'b', 'c', 'd'];
		await Promise.all(all.map((id) => chatOn(box, id)('ls')));
		expect(at.last().sort()).toEqual([...all, 'first']);

		await box.ask('stop');
		await box.put('Site/Claude/alone.md', 'alone\n');
		await Promise.all(['e', 'f'].map((id) => chatOn(box, id)('flush')));
		expect(at.last().sort()).toEqual([...all, 'e', 'f', 'first']);
	},
	LONG
);

test(
	'a chat that is quiet for long is left out once what was changed while it was there is sent, and no sooner',
	async () => {
		const { made } = await start();
		let away = false;
		const at = heard((path) => (away && !path.endsWith('/agents/session') ? Response.json({ error: 'server-error' }, { status: 500 }) : undefined));
		const box = await newBox();
		const [one, two] = [chatOn(box, 'one'), chatOn(box, 'two')];
		await one('join', linkTo(world, made, at.url), 'vault', '--no-watch');
		await one('add', 'Site/Claude');
		away = true;
		await box.put('Site/Claude/left.md', 'left behind\n');
		expect(await one('flush', '--wait', '1')).toMatchObject({ ok: false });
		// Five hours go by, for the files that say when a chat was there.
		const [id] = await readdir(join(box.state, 'oxidian'));
		const chats = join(box.state, 'oxidian', id, 'chats');
		const then = new Date(Date.now() - 5 * 3_600_000);
		for (const name of await readdir(chats)) await utimes(join(chats, name), then, then);
		away = false;

		expect(await two('flush')).toMatchObject({ ok: true });
		expect(at.before('Site/Claude/left.md')).toEqual(['one', 'two']);
		await box.put('Site/Claude/later.md', 'later on\n');
		expect(await two('flush')).toMatchObject({ ok: true });
		expect(at.before('Site/Claude/later.md')).toEqual(['two']);
	},
	LONG
);

test(
	'a sign-in that fails holds back what a new chat changed, until one says who it is',
	async () => {
		const { made } = await start();
		let refusing = 0;
		const at = heard((path) => (path.endsWith('/agents/session') && refusing > 0 ? (refusing--, Response.json({ error: 'server-error' }, { status: 500 })) : undefined));
		const box = await newBox();
		await chatOn(box, 'one')('join', linkTo(world, made, at.url), 'vault');
		await chatOn(box, 'one')('add', 'Site/Claude');
		refusing = 1;
		await box.put('Site/Claude/second.md', 'by the second\n');
		await until(async () => (await chatOn(box, 'two')('flush')).ok, 120_000);
		expect(refusing).toBe(0);
		expect(at.before('Site/Claude/second.md')).toEqual(['one', 'two']);
	},
	LONG
);

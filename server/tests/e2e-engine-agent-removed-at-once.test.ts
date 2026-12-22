import { afterEach, expect, test } from 'bun:test';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, until, World, type JoinOptions, type TestDevice } from './harness';

/**
 * A note that comes down is written to its file, and written again by the change that brought it, which waits its turn: on a slow
 * computer that is seconds later. An agent that deletes the file in between must not find it back.
 */
let world: World;
afterEach(() => world.stop());

const DELETES = { agent: { deleteBrake: { share: 0.2, min: 5, max: 50 } } as JoinOptions['agent'] };
const PATHS = Array.from({ length: 8 }, (_, i) => `Site/many/${i}.md`);
const here = (agent: AgentDevice) => [...agent.fs.files.keys()].filter((p) => p.startsWith('Site/many/'));

async function start(): Promise<{ laptop: TestDevice; agent: AgentDevice }> {
	world = new World();
	const laptop = await world.setup('Arthur');
	await online(laptop);
	for (const path of [...PATHS, 'Site/keep.md']) laptop.fs.put(path, `${path}\n`);
	await world.settle();
	return { laptop, agent: await joinAgent(world, await makeAgent(laptop, 'Claude', [{ path: 'Site', level: 'edit' }]), [], DELETES) };
}

test('notes deleted as soon as they came down stay away, and the vault keeps them until that is said to be meant', async () => {
	const { laptop, agent } = await start();
	const { fs } = agent;
	const replace = fs.replaceText.bind(fs);
	const came = new Set<string>();
	fs.replaceText = async (path, was, text) => {
		const done = await replace(path, was, text);
		if (PATHS.includes(path) && !came.has(path)) {
			came.add(path);
			setTimeout(() => void fs.remove(path, false), 0);
		}
		return done;
	};
	await agent.engine.setDeviceMode('Site', 'keep');
	await until(() => came.size === PATHS.length, 10_000);
	await agent.engine.syncNow();
	expect(here(agent)).toEqual([]);
	expect(await agent.engine.flush()).toMatchObject({ done: false, stopped: 'delete-brake' });
	expect((await laptop.engine.api.snapshot()).files.filter((f) => PATHS.includes(f.path))).toHaveLength(PATHS.length);
}, 30_000);

test('one deleted here and changed elsewhere since comes back, as ever', async () => {
	const { laptop, agent } = await start();
	await agent.engine.setDeviceMode('Site', 'keep');
	await agent.engine.syncNow();
	expect(here(agent).sort()).toEqual(PATHS);
	await agent.fs.remove(PATHS[0], false);
	laptop.fs.put(PATHS[0], 'more\n');
	await laptop.engine.syncNow();
	await until(() => agent.fs.text(PATHS[0]) === 'more\n', 10_000);
}, 30_000);

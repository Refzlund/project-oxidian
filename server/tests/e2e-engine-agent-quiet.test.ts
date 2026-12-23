import { afterEach, expect, test } from 'bun:test';
import { LIMITS } from '@oxidian/protocol';
import type { Outgoing, Stat } from '@oxidian/sync-client';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * `flush` right after a file was changed and made another kind of file: it waits until the file is quiet, and then it goes, or is
 * said to be what holds it. A look at a file that waits must not put off the pass that decides on it.
 */
let world: World;
afterEach(() => world.stop());

const LETTER = '# The letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n';
const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
/** As the program's own gate: a file waits until nothing wrote to it for a moment. */
const outgoing = async (_path: string, stat: Stat): Promise<Outgoing> => (Date.now() - stat.mtime < LIMITS.agentQuietMs ? 'wait' : 'send');

/** @param kept - a rule keeps somebody from the folder that the letter is in */
async function place(kept: boolean, more: Record<string, string> = {}): Promise<{ ada: TestDevice; agent: AgentDevice }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	if (kept) await ada.engine.api.setRules([{ id: 'quiet', filter: 'file.inFolder("Work/Quiet")', who: [guest.info.personId], level: 'hidden' }]);
	for (const [path, text] of Object.entries({ ...more, 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', 'Work/Quiet/letter.md': LETTER })) ada.fs.put(path, text);
	await world.settle(2);
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], { agent: { deleteBrake, outgoing } });
	await agent.engine.syncNow();
	return { ada, agent };
}

/** `echo … >> letter.md && mv letter.md ../letter.txt`, with nothing here that tells the engine of it. */
async function changedAndMoved({ fs }: AgentDevice): Promise<void> {
	await fs.remove('Work/Quiet/letter.md', false);
	fs.put('Work/letter.txt', `${LETTER}One line more.\n`);
}
const vault = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const REST = ['Work/one.md', 'Work/three.md', 'Work/two.md'];
/** Long enough for the file to be quiet, and for one pass after that. */
const waitMs = 3 * LIMITS.agentQuietMs;

for (const [when, kept, allowNew] of [
	['nobody is kept from it', false, []],
	['it’s named as a new one', true, ['Work/letter.txt']]
] as const)
	test(`a file changed and made another kind of file goes up with the flush right after, where ${when}`, async () => {
		const { ada, agent } = await place(kept);
		await changedAndMoved(agent);
		expect(await agent.engine.flush({ waitMs, allowNew: [...allowNew] })).toMatchObject({ done: true, waiting: [] });
		expect(await vault(ada)).toEqual(['Work/letter.txt', ...REST]);
	}, 30_000);

test('a picture drawn anew under another name goes up with the flush right after once it’s named, and the old one goes from the vault with it', async () => {
	const { ada, agent } = await place(true, { 'Work/Quiet/plan.png': '\u0000PNG the first plan' });
	await agent.fs.remove('Work/Quiet/plan.png', false);
	agent.fs.put('Work/drawing.png', '\u0000PNG another drawing altogether');
	expect(await agent.engine.flush({ waitMs, allowNew: ['Work/drawing.png'] })).toMatchObject({ done: true, waiting: [] });
	expect(await vault(ada)).toEqual(['Work/Quiet/letter.md', 'Work/drawing.png', ...REST]);
}, 30_000);

test('a file changed and made another kind of file is said to be what it may be by the flush right after, not to be written to', async () => {
	const { ada, agent } = await place(true);
	await changedAndMoved(agent);
	expect((await agent.engine.flush({ waitMs })).waiting).toEqual([{ path: 'Work/letter.txt', why: expect.stringContaining('It may be "Work/Quiet/letter.md"') }]);
	expect(await vault(ada)).toEqual(['Work/Quiet/letter.md', ...REST]);
}, 30_000);

test('a file that something goes on writing to waits as long as flush does', async () => {
	const { agent } = await place(true);
	await changedAndMoved(agent);
	const writes = setInterval(() => agent.fs.put('Work/letter.txt', `${agent.fs.text('Work/letter.txt')}more\n`), 200);
	const { waiting } = await agent.engine.flush({ waitMs });
	clearInterval(writes);
	expect(waiting).toEqual([
		{ path: 'Work/letter.txt', why: 'Something is still writing to it.' },
		{ path: 'Work/Quiet/letter.md', why: expect.stringContaining('the vault keeps it for now') }
	]);
}, 30_000);

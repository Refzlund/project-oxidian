import { afterEach, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { changesBetween, type Look } from '../../packages/cli/src/looks';
import { joinAgent, makeAgent, sentTo, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * A new file on an agent's machine that may be a missing one waits there. It goes on waiting whatever its owner does with the original,
 * until whoever works there says that it's meant: with a folder that a rule keeps from a guest, in a workspace that others see.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS: AgentFolder[] = [{ path: 'Work', level: 'edit' }];
const NOTE = 'Work/Quiet/letter.md';
const LETTER = '# The zebra letter\n\nWe meet on Tuesday at the old mill, and nobody but us knows why. Bring the red folder and the keys.\n\nAnna pays the first half in May. The rest follows once the roof is done, whatever the bank says by then.\n';
/** So much of the agent's own that a file with a part of the letter in it isn't taken for the letter. */
const OWN = `${Array.from({ length: 12 }, (_, i) => `Page ${i} of what was found in the archive about roofs, slates and gutters in the year ${1800 + 7 * i}.`).join('\n')}\n`;
const LIST = 'zebra,1\nhorse,2\ncow,3\ndonkey,4\nmule,5\n';

interface Place {
	ada: TestDevice;
	guest: TestDevice;
	agent: AgentDevice;
	/** What the workspace has, from now on. */
	give(folders: AgentFolder[]): Promise<unknown>;
}

async function place(): Promise<Place> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	const guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await ada.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Work/Quiet")', who: [guest.info.personId], level: 'hidden' }]);
	for (const [path, text] of Object.entries({ 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n', [NOTE]: LETTER, 'Work/Quiet/list.csv': LIST })) ada.fs.put(path, text);
	await world.settle(2);
	const made = await makeAgent(ada, 'Claude', FOLDERS);
	const deleteBrake = { share: LIMITS.agentDeleteBrakeShare, min: LIMITS.agentDeleteBrakeMin, max: LIMITS.agentDeleteBrakeMax };
	const agent = await joinAgent(world, made, ['Work'], { agent: { deleteBrake } });
	await agent.engine.syncNow();
	return { ada, guest, agent, give: (folders) => new AgentApi(ada.engine.api).edit(made.agent.agentId, { folders }) };
}

/** Something is done on the agent's machine between two looks of the program, which then tells the engine what it told apart. */
async function does({ agent }: Place, act: (fs: AgentDevice['fs']) => unknown): Promise<void> {
	const inos = new Map([...agent.fs.files.keys()].map((path, i) => [path, i + 1]));
	const rename = agent.fs.rename.bind(agent.fs);
	agent.fs.rename = async (from, to) => (inos.set(to, inos.get(from)!), rename(from, to));
	const look = (): Look => ({ files: new Map([...agent.fs.files].filter(([path]) => !path.startsWith('.oxidian/')).map(([path, f]) => [path, { path, size: f.bytes.length, mtime: f.mtime, ino: inos.get(path) ?? inos.set(path, inos.size + 100).get(path)! }])), folders: new Map() });
	const before = look();
	await act(agent.fs);
	agent.fs.rename = rename;
	const { files, changed, deleted } = changesBetween(before, look());
	for (const { from, to } of files) agent.engine.fileRenamed(from, to);
	for (const path of changed) agent.engine.fileChanged(path);
	for (const path of deleted) agent.engine.fileDeleted(path);
	await agent.engine.idle();
}
const paths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const waiting = async ({ agent }: Place) => (await agent.engine.flush({ waitMs: 0 })).waiting.map((f) => f.path);
/** Whether the guest got any of what is closed to them. */
async function leaked({ guest }: Place): Promise<boolean> {
	world.server.advance(31_000);
	await world.settle(3);
	return sentTo(world, guest).includes('zebra');
}

for (const [from, to] of [[NOTE, 'Work/letter.txt'], [NOTE, 'Work/letter.mdx'], ['Work/Quiet/list.csv', 'Work/list.md']])
	test(`${from} renamed to ${to}, and nothing else, waits at once`, async () => {
		const at = await place();
		await does(at, (fs) => fs.rename(from, to));
		expect(await paths(at.ada)).not.toContain(to);
		expect(await waiting(at)).toEqual([to]);
		expect(await paths(at.ada)).not.toContain(to);
		expect(await leaked(at)).toBe(false);
	}, 40_000);

const TAKEN: AgentFolder[] = [...FOLDERS, { path: 'Work/Quiet', level: 'hidden' }];
for (const again of [false, true])
	test(`what was deleted is written to a new file, and waits: also once its folder is taken from the workspace${again ? ', and given back' : ''}`, async () => {
		const at = await place();
		await does(at, (fs) => fs.files.delete(NOTE));
		await at.agent.engine.syncNow();
		expect(await paths(at.ada)).not.toContain(NOTE);
		await does(at, (fs) => fs.put('Work/again.md', LETTER.replace('Tuesday', 'Friday')));
		expect(await waiting(at)).toEqual(['Work/again.md']);
		await at.give(TAKEN);
		await at.agent.engine.syncNow();
		expect(at.agent.engine.api.oneAudience).toBe(true);
		if (again) {
			await at.give(FOLDERS);
			await at.agent.engine.syncNow();
		}
		expect(await waiting(at)).toEqual(['Work/again.md']);
		expect(await leaked(at)).toBe(false);
	}, 40_000);

test('a part of a file waits also once the folder of that one was taken from the workspace and given back', async () => {
	const at = await place();
	await does(at, (fs) => {
		fs.put('Work/part.md', `${OWN}${LETTER.split('\n').slice(4).join('\n')}`);
		fs.files.delete(NOTE);
	});
	expect(await waiting(at)).toEqual(['Work/part.md']);
	await at.give(TAKEN);
	await at.agent.engine.syncNow();
	expect(await waiting(at)).toEqual(['Work/part.md']);
	await at.give(FOLDERS);
	await at.agent.engine.syncNow();
	expect(at.agent.fs.text(NOTE)).toBe(LETTER);
	expect(await waiting(at)).toEqual(['Work/part.md']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

test('a new file made of a table waits also once the owner of that one renamed it', async () => {
	const at = await place();
	await does(at, (fs) => {
		fs.put('Work/list.md', `${LIST}goat,6\n`);
		fs.files.delete('Work/Quiet/list.csv');
	});
	expect(await waiting(at)).toEqual(['Work/list.md']);
	await at.ada.fs.rename('Work/Quiet/list.csv', 'Work/Quiet/animals.csv');
	at.ada.engine.fileRenamed('Work/Quiet/list.csv', 'Work/Quiet/animals.csv');
	await at.ada.engine.syncNow();
	await at.agent.engine.syncNow();
	expect(at.agent.fs.files.has('Work/Quiet/animals.csv')).toBe(true);
	expect(await waiting(at)).toEqual(['Work/list.md']);
	expect(await leaked(at)).toBe(false);
}, 40_000);

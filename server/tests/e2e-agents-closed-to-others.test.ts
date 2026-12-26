import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { AgentFolder } from '@oxidian/protocol';
import { fileAt, joinAgent, makeAgent, rawAs, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * Whether what an access with its person's Private files writes is closed to everybody else (`AgentSelfNow.closedToOthers`): a program goes
 * by it before it writes something Private, so it's never said when it isn't so at that moment.
 */
const LONG = 30_000;
let world: World;
let ada: TestDevice;
let guest: TestDevice;

beforeEach(async () => {
	world = new World();
	ada = await world.setup('Ada');
	await online(ada);
	guest = await world.join(await ada.engine.api.invite('person'), 'Guest', 'laptop', 'Guest');
	await online(guest);
	await write(ada, { 'Mine/a.md': 'a\n', 'Read/b.md': 'b\n', 'Open/c.md': 'c\n' });
});
afterEach(() => world.stop());

async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await world.settle(2);
}
const mark = (folder: string, level: 'hidden' | null) => ada.engine.api.setPathSetting('folder', folder, level);
const rule = (filter: string, who: 'everyone' | string[] = 'everyone') => ada.engine.api.setRules([{ id: 'r', filter, who, level: 'hidden' }]);
async function claude(folders: AgentFolder[], includePrivate = true): Promise<AgentDevice> {
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', folders, { includePrivate }), folders.map((f) => f.path));
	await agent.engine.syncNow();
	return agent;
}
const MINE: AgentFolder[] = [{ path: 'Mine', level: 'edit' }, { path: 'Read', level: 'read' }];

test('it goes by what is so as it’s asked, whether a mark closes the folder or a rule, and by all it may write in', async () => {
	const agent = await claude(MINE);
	expect(await agent.calls.closed()).toBe(false);
	await mark('Mine', 'hidden');
	expect(await agent.calls.closed()).toBe(true);
	// Nothing went to its machine between these.
	await mark('Mine', null);
	expect(await agent.calls.closed()).toBe(false);
	await rule('file.inFolder("Mine")');
	expect(await agent.calls.closed()).toBe(true);
	await rule('file.inFolder("Mine")', [guest.info.personId]);
	expect(await agent.calls.closed()).toBe(false);
	await rule('file.inFolder("Mine") && file.hasTag("quiet")');
	expect(await agent.calls.closed()).toBe(false);

	await mark('Mine', 'hidden');
	expect(await (await claude([...MINE, { path: 'Open', level: 'edit' }])).calls.closed()).toBe(false);
	expect(await (await claude([{ path: 'Mine/Sub', level: 'edit' }])).calls.closed()).toBe(true);
}, LONG);

test('not while a file of somebody else’s lies there that it may write in, as that one’s own rules say who sees it', async () => {
	await write(guest, { 'Mine/theirs.md': 'theirs\n' });
	await mark('Mine', 'hidden');
	const agent = await claude(MINE);
	expect(await sees(agent)).toContain('Mine/theirs.md');
	expect(await agent.calls.closed()).toBe(false);
	guest.fs.files.delete('Mine/theirs.md');
	await write(guest, {});
	await guest.engine.flush({ allowDeletes: true });
	expect(await sees(agent)).not.toContain('Mine/theirs.md');
	expect(await agent.calls.closed()).toBe(true);
}, LONG);

test('a file there that its person can’t see changes nothing of it, so that nobody learns of it', async () => {
	await mark('Mine', 'hidden');
	const agent = await claude(MINE);
	await write(guest, { 'Mine/theirs.md': 'theirs\n' });
	await guest.engine.api.setPathSetting('file', (await fileAt(guest, 'Mine/theirs.md')).fileId, 'hidden');
	expect(await sees(ada)).not.toContain('Mine/theirs.md');
	expect(await agent.calls.closed()).toBe(true);
}, LONG);

test('one that may only read, or write anywhere, is never told yes; one without Private files is told nothing, nor is a program that doesn’t ask', async () => {
	await mark('Mine', 'hidden');
	expect(await (await claude([{ path: 'Mine', level: 'read' }])).calls.closed()).toBe(false);
	expect(await (await claude([{ path: '', level: 'edit' }])).calls.closed()).toBe(false);
	expect(await (await claude(MINE, false)).calls.closed()).toBeUndefined();
	const agent = await claude(MINE);
	expect((await rawAs(world, agent, 'GET', 'agents/me')).body).not.toHaveProperty('closedToOthers');
	expect((await rawAs(world, agent, 'GET', 'agents/me?closed')).body).toMatchObject({ includePrivate: true, closedToOthers: true });
}, LONG);

const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path);

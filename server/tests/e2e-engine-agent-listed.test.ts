import { afterEach, expect, test } from 'bun:test';
import type { FileMeta } from '@oxidian/protocol';
import { whereListed } from '../../packages/cli/src/listed';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * What an agent's machine knows of files that a list from a moment ago has somewhere else: what others did since, what it moved itself and the vault
 * hasn't got, and what nobody can say. Only the second is ever something to be done about, and it's never to be undone.
 */
let world: World;
afterEach(() => world.stop());

const FOLDERS = [
	{ path: 'Read', level: 'read' as const },
	{ path: 'Work', level: 'edit' as const }
];

async function place(files: readonly string[], keep: string[]): Promise<{ ada: TestDevice; agent: AgentDevice; list: () => Promise<FileMeta[]>; requests: string[] }> {
	world = new World();
	const ada = await world.setup('Ada');
	await online(ada);
	for (const path of files) ada.fs.put(path, `${path}\n`);
	await world.settle(2);
	const requests: string[] = [];
	const counted = ((url: string, init?: RequestInit) => {
		requests.push(new URL(url).pathname.replace(/^.*\/vaults\/[^/]*\//, ''));
		return fetch(url, init);
	}) as typeof fetch;
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', FOLDERS), keep, { fetch: counted });
	await agent.engine.syncNow();
	return { ada, agent, list: async () => (await agent.engine.api.snapshot()).files, requests };
}
async function moves(d: TestDevice, from: string, to: string): Promise<void> {
	await d.fs.rename(from, to);
	d.engine.fileRenamed(from, to);
	await d.engine.syncNow();
}
const asks = ({ engine, fs }: AgentDevice, there: readonly FileMeta[], paths: string[]) => whereListed({ engine, fs, gate: { ignored: () => false, whyIgnored: () => '' } as never }, there, paths);
const said = (path: string, ...words: string[]) => ({ path, why: expect.stringMatching(new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'))) });

test('moved by others since the list: said where it is outside of what was asked for, and nothing within it; and no request is made for that', async () => {
	const { ada, agent, list, requests } = await place(['Work/a.txt', 'Work/b.md', 'Work/c.txt'], ['Work']);
	const there = (await list()).filter((f) => /[ab]\./.test(f.path));
	await moves(ada, 'Work/a.txt', 'Work/x/a.txt');
	await moves(ada, 'Work/b.md', 'Work/x/b.md');
	await agent.engine.syncNow();
	const before = requests.length;
	expect(await asks(agent, there, ['Work'])).toMatchObject({ missing: [], movedOrDeleted: [], failed: 0, now: new Map([['Work/a.txt', 'Work/x/a.txt'], ['Work/b.md', 'Work/x/b.md']]) });
	const { missing, movedOrDeleted, failed } = await asks(agent, there, ['Work/a.txt', 'Work/b.md']);
	expect([missing, failed, requests.length]).toEqual([[], 0, before]);
	expect(movedOrDeleted.sort((x, y) => x.path.localeCompare(y.path))).toEqual([said('Work/a.txt', 'moved in the vault to "Work/x/a.txt" while this ran', 'Nothing needs doing'), said('Work/b.md', 'moved in the vault to "Work/x/b.md" while this ran', 'Nothing needs doing')]);
});

test('a list that is newer than what the machine has read, and one that says nothing of which came first', async () => {
	const { ada, agent, list } = await place(['Work/a.txt', 'Work/b.txt'], ['Work']);
	await agent.engine.stop();
	await moves(ada, 'Work/a.txt', 'Work/x/a.txt');
	const a = (await list()).find((f) => f.path === 'Work/x/a.txt')!;
	expect(agent.engine.pathOfFile(a.fileId)).toBe('Work/a.txt');
	expect(agent.engine.placeInVault(a)).toEqual({ by: 'listed' });
	expect((await asks(agent, [a], ['Work/x'])).movedOrDeleted).toEqual([said('Work/x/a.txt', 'as "Work/a.txt" still', 'the next sync moves it here too', 'Nothing needs doing')]);
	expect(await asks(agent, [a], ['Work'])).toMatchObject({ missing: [], movedOrDeleted: [] });

	const b = { ...(await list()).find((f) => f.path === 'Work/b.txt')!, path: 'Work/x/b.txt' };
	expect(agent.engine.placeInVault(b)).toBeNull();
	expect(await asks(agent, [b], ['Work/x'])).toMatchObject({ missing: [], movedOrDeleted: [{ path: 'Work/x/b.txt', why: 'It is on this machine as "Work/b.txt".' }] });
});

test('moved here: said as that until the vault has it, whatever came in between, and refused with why', async () => {
	const { ada, agent, list } = await place(['Work/a.txt', 'Work/many/1.md', 'Work/many/2.md'], ['Work/a.txt', 'Work/many/1.md']);
	const there = await list();
	const of = (path: string) => there.filter((f) => f.path === path);

	// A folder with files of others in it that aren't here: its move waits for a yes.
	await agent.fs.rename('Work/many/1.md', 'Work/drafts/1.md');
	agent.engine.folderRenamed('Work/many', 'Work/drafts');
	expect(await agent.engine.flush()).toMatchObject({ done: false, moves: [{ from: 'Work/many', to: 'Work/drafts' }] });
	// (What is kept of it went along. Asked for by its old name, that is kept too.)
	await agent.engine.setDeviceMode('Work/many/1.md', 'keep');
	const held = said('Work/many/1.md', 'as "Work/drafts/1.md": it was moved there here', 'doesn\'t have that move yet', 'flush` sends it');
	expect(await asks(agent, of('Work/many/1.md'), ['Work/many'])).toMatchObject({ missing: [held], movedOrDeleted: [], failed: 0 });
	expect(await asks(agent, of('Work/many/1.md'), ['Work'])).toMatchObject({ missing: [], movedOrDeleted: [held], failed: 0 });
	// Others change it meanwhile: it's this machine's move still.
	await moves(ada, 'Work/many/1.md', 'Work/many/one.md');
	await agent.engine.syncNow();
	expect(agent.engine.placeInVault(of('Work/many/1.md')[0])).toMatchObject({ by: 'move' });
	await agent.engine.flush({ allowMoves: true });
	expect(agent.engine.placeInVault(of('Work/many/1.md')[0])).toEqual({ by: 'here' });

	await moves(agent, 'Work/a.txt', 'Read/a.txt');
	expect((await asks(agent, of('Work/a.txt'), ['Work'])).missing).toEqual([said('Work/a.txt', 'as "Read/a.txt": it was moved there here', 'didn\'t take that move', 'You may not write here', 'still "Work/a.txt"')]);
});

test('not here: gone from the vault, moved to where nothing is kept, out of its sight, or really still to come; many are asked about with one list', async () => {
	const many = Array.from({ length: 12 }, (_, i) => `Work/m/${i}.txt`);
	const { ada, agent, list, requests } = await place(['Work/in/gone.txt', 'Work/in/out.txt', 'Work/in/closed.txt', 'Work/in/late.txt', ...many], ['Work/m']);
	const there = await list();
	await agent.engine.setDeviceMode('Work/m', 'skip');
	await agent.engine.stop();
	ada.fs.files.delete('Work/in/gone.txt');
	await moves(ada, 'Work/in/out.txt', 'Work/other/out.txt');
	await moves(ada, 'Work/in/closed.txt', 'Diary/closed.txt');
	const modes = agent.engine.deviceModes();
	// (As kept, with nothing of it come down.)
	const engine = Object.assign(Object.create(agent.engine), { deviceModes: () => [...modes, { path: 'Work/in', mode: 'keep' as const }, { path: 'Work/m', mode: 'keep' as const }] });
	const of = (folder: string) => there.filter((f) => f.path.startsWith(folder));

	const from = requests.length;
	const { missing, movedOrDeleted, failed } = await asks({ ...agent, engine }, of('Work/in/'), ['Work/in']);
	expect([failed, missing]).toEqual([1, [said('Work/in/late.txt', 'didn\'t come down yet')]]);
	const byPath = Object.fromEntries(movedOrDeleted.map((f) => [f.path, f.why]));
	expect(byPath).toEqual({
		'Work/in/gone.txt': expect.stringContaining('isn\'t in the vault any more'),
		'Work/in/closed.txt': expect.stringContaining('or not where you may see it'),
		'Work/in/out.txt': expect.stringContaining('`oxidian add "Work/other/out.txt"`')
	});
	expect(JSON.stringify(movedOrDeleted)).not.toContain('Diary');
	expect(requests.slice(from).filter((r) => r.startsWith('files/'))).toHaveLength(4);

	const next = requests.length;
	expect(await asks({ ...agent, engine }, of('Work/m/'), ['Work/m'])).toMatchObject({ failed: 12, movedOrDeleted: [] });
	expect(requests.slice(next)).toEqual(['snapshot']);
});

test('a folder that this disk spells with other letters is no move', async () => {
	const { agent, list } = await place(['Work/a.txt'], ['Work']);
	const [a] = (await list()).filter((f) => f.path === 'Work/a.txt');
	expect(await asks(agent, [{ ...a, path: 'WORK/a.txt', version: a.version + 1 }], ['WORK/a.txt'])).toMatchObject({ missing: [], movedOrDeleted: [], failed: 0 });
});

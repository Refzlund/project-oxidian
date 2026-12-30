import { afterEach, expect, test } from 'bun:test';
import { LIMITS, type FileMeta } from '@oxidian/protocol';
import { whereListed } from '../../packages/cli/src/listed';
import { joinAgent, makeAgent, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * What an agent's machine knows of files that a list from a moment ago has somewhere else: what others did since, what it moved itself and the vault
 * hasn't got, and what nobody can say. Only the second is ever something to be done about, and it's never to be undone.
 */
let world: World;
const { newFileHoldMs } = LIMITS;
/** How long a file somebody just made is kept from their agents. */
const holdNewFiles = (ms: number) => Object.assign(LIMITS, { newFileHoldMs: ms });
afterEach(async () => {
	holdNewFiles(newFileHoldMs);
	await world.stop();
});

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
const asks = ({ engine, fs }: Pick<AgentDevice, 'engine' | 'fs'>, there: readonly FileMeta[], paths: string[], downloaded: string[] = []) =>
	whereListed({ engine, fs, gate: { ignored: () => false, whyIgnored: () => '' } as never }, there, paths, downloaded);
const said = (path: string, ...words: string[]) => ({ path, why: expect.stringMatching(new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'))) });

test('moved by others since the list: said where it is outside of what was asked for, and nothing within it; and no request is made for that', async () => {
	const { ada, agent, list, requests } = await place(['Work/a.txt', 'Work/b.md', 'Work/c.txt'], ['Work']);
	const there = (await list()).filter((f) => /[ab]\./.test(f.path));
	await moves(ada, 'Work/a.txt', 'Work/x/a.txt');
	await moves(ada, 'Work/b.md', 'Work/x/b.md');
	await agent.engine.syncNow();
	const before = requests.length;
	expect(await asks(agent, there, ['Work'], ['Work/a.txt', 'Work/b.md'])).toEqual({ missing: [], movedOrDeleted: [], failed: 0, closed: [], downloaded: ['Work/x/a.txt', 'Work/x/b.md'] });
	const { missing, movedOrDeleted, failed } = await asks(agent, there, ['Work/a.txt', 'Work/b.md']);
	expect([missing, failed, requests.length]).toEqual([[], 0, before]);
	expect(movedOrDeleted.sort((x, y) => x.path.localeCompare(y.path))).toEqual([said('Work/a.txt', 'moved in the vault to "Work/x/a.txt" while this ran', 'Nothing needs doing'), said('Work/b.md', 'moved in the vault to "Work/x/b.md" while this ran', 'Nothing needs doing')]);
});

test('a list that is newer than what the machine has read: that is read then, or said while it can\'t be; and one that says nothing of which came first', async () => {
	const { ada, agent, list } = await place(['Work/a.txt', 'Work/b.txt'], ['Work']);
	const before = await list();
	await agent.engine.stop();
	await moves(ada, 'Work/a.txt', 'Work/x/a.txt');
	const a = (await list()).find((f) => f.path === 'Work/x/a.txt')!;
	expect(agent.engine.pathOfFile(a.fileId)).toBe('Work/a.txt');
	expect(await agent.engine.placeInVault(a)).toEqual({ by: 'listed', isSure: false });
	expect((await asks(agent, [a], ['Work/x'])).movedOrDeleted).toEqual([said('Work/x/a.txt', 'as "Work/a.txt" still', 'the next sync moves it here too', 'Nothing needs doing')]);
	expect(await asks(agent, [a], ['Work'])).toMatchObject({ missing: [], movedOrDeleted: [] });

	const b = { ...(await list()).find((f) => f.path === 'Work/b.txt')!, path: 'Work/x/b.txt' };
	expect(await agent.engine.placeInVault(b)).toBeNull();
	expect(await asks(agent, [b], ['Work/x'])).toMatchObject({ missing: [], movedOrDeleted: [{ path: 'Work/x/b.txt', why: 'It is on this machine as "Work/b.txt".' }] });

	await agent.engine.start();
	await agent.engine.idle();
	await moves(ada, 'Work/x/a.txt', 'Work/y/a.txt');
	const now = (await list()).find((f) => f.path === 'Work/y/a.txt')!;
	expect(await asks(agent, [now], ['Work/y'], ['Work/y/a.txt'])).toMatchObject({ missing: [], movedOrDeleted: [], downloaded: ['Work/y/a.txt'] });
	expect(agent.fs.text('Work/y/a.txt')).toBe('Work/a.txt\n');
	expect(before).toHaveLength(2);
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
	expect(await agent.engine.placeInVault(of('Work/many/1.md')[0])).toMatchObject({ by: 'move' });
	await agent.engine.flush({ allowMoves: true });
	expect(await agent.engine.placeInVault(of('Work/many/1.md')[0])).toMatchObject({ by: 'here' });

	await moves(agent, 'Work/a.txt', 'Read/a.txt');
	expect((await asks(agent, of('Work/a.txt'), ['Work'])).missing).toEqual([said('Work/a.txt', 'as "Read/a.txt": it was moved there here', 'didn\'t take that move', 'You may not write here', 'Move it to "Work/a.txt", where the vault has it')]);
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
	const all = await asks({ ...agent, engine }, of('Work/in/'), ['Work/in']);
	// In the vault, asked for and not here: missing, wherever it is by now.
	expect(all).toMatchObject({ failed: 2, closed: [], missing: expect.arrayContaining([said('Work/in/late.txt', 'didn\'t come down yet'), said('Work/in/out.txt', 'was moved in the vault', '`oxidian add "Work/other/out.txt"` gets it')]) });
	expect(all.movedOrDeleted.sort((x, y) => x.path.localeCompare(y.path))).toEqual([said('Work/in/closed.txt', 'You may not see the file that was there any more'), said('Work/in/gone.txt', 'was deleted in the vault', 'look with `oxidian ls`')]);
	expect(JSON.stringify(all)).not.toContain('Diary');
	expect(requests.slice(from).filter((r) => r.startsWith('files/'))).toHaveLength(4);

	// Deleted is no failure; out of sight, with nothing else there, is one.
	for (const [path, closed] of [['Work/in/gone.txt', []], ['Work/in/closed.txt', ['Work/in/closed.txt']]] as const) expect(await asks({ ...agent, engine }, of(path), [path])).toMatchObject({ failed: 0, missing: [], closed });

	const next = requests.length;
	expect(await asks({ ...agent, engine }, of('Work/m/'), ['Work/m'])).toMatchObject({ failed: 12, movedOrDeleted: [] });
	expect(requests.slice(next)).toEqual(['snapshot']);
});

test('others deleted or moved a file and made another one at its name: that one is here, and nobody is told that nothing is there', async () => {
	const names = ['Work/a.md', 'Work/b.txt', 'Work/c.txt', 'Work/old.txt'];
	const { ada, agent, list } = await place(names, ['Work']);
	holdNewFiles(0);
	const there = await list();
	for (const path of ['Work/a.md', 'Work/b.txt']) ada.fs.files.delete(path);
	await ada.engine.syncNow();
	await moves(ada, 'Work/c.txt', 'Other/c.txt');
	await moves(ada, 'Work/old.txt', 'Work/x/old.txt');
	for (const path of names) ada.fs.put(path, 'made anew\n');
	await ada.engine.syncNow();
	expect(await asks(agent, there, names, names)).toEqual({ downloaded: ['Work/a.md', 'Work/b.txt', 'Work/c.txt', 'Work/old.txt', 'Work/x/old.txt'], missing: [], movedOrDeleted: [], failed: 0, closed: [] });
	expect(names.map((path) => agent.fs.text(path))).toEqual(names.map(() => 'made anew\n'));
	// Two that changed names are each where the other was.
	const swap = (await list()).filter((f) => ['Work/b.txt', 'Work/c.txt'].includes(f.path));
	await moves(ada, 'Work/b.txt', 'Work/t.txt');
	await moves(ada, 'Work/c.txt', 'Work/b.txt');
	await moves(ada, 'Work/t.txt', 'Work/c.txt');
	await agent.engine.syncNow();
	expect(await asks(agent, swap, ['Work/b.txt', 'Work/c.txt'], ['Work/b.txt', 'Work/c.txt'])).toMatchObject({ downloaded: ['Work/b.txt', 'Work/c.txt'], missing: [], movedOrDeleted: [], failed: 0 });
});

test('another file made at the name of one that is gone, which this disk doesn\'t take: that one is missing', async () => {
	const { ada, agent, list } = await place(['Work/in/a.txt', 'Work/in/b.txt'], ['Work']);
	holdNewFiles(0);
	const there = await list();
	ada.fs.files.delete('Work/in/a.txt');
	await ada.engine.syncNow();
	ada.fs.put('Work/in/a.txt', 'made anew\n');
	const { rename } = agent.fs;
	agent.fs.rename = async (from, to) => {
		if (to === 'Work/in/a.txt') throw new Error('the disk says no');
		return rename.call(agent.fs, from, to);
	};
	const { write } = agent.fs;
	agent.fs.write = async (path, ...rest) => (path === 'Work/in/a.txt' ? Promise.reject(new Error('the disk says no')) : write.call(agent.fs, path, ...rest));
	await ada.engine.syncNow();
	expect(await asks(agent, there, ['Work/in'], ['Work/in/a.txt'])).toMatchObject({ failed: 1, missing: [{ path: 'Work/in/a.txt', why: 'the disk says no' }], movedOrDeleted: [], downloaded: [] });
});

test('others rename the whole folder that was asked for: its files are here, and it\'s said that what comes there later isn\'t', async () => {
	const { ada, agent, list } = await place(['Work/plan/a.md', 'Work/plan/in/b.txt', 'Work/plan/c.txt', 'Work/z.txt'], ['Work/plan', 'Work/kept']);
	const there = (await list()).filter((f) => f.path.startsWith('Work/plan/'));
	const names = there.map((f) => f.path);
	const renamed = async (from: string, to: string) => {
		for (const path of [...ada.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) await ada.fs.rename(path, to + path.slice(from.length));
		ada.engine.folderRenamed(from, to);
		await ada.engine.syncNow();
	};
	ada.fs.files.delete('Work/plan/c.txt');
	await renamed('Work/plan', 'Work/ideas');
	const whole = await asks(agent, there, ['Work/plan'], names);
	expect(whole).toMatchObject({ failed: 0, closed: [], missing: [], downloaded: ['Work/ideas/a.md', 'Work/ideas/in/b.txt'] });
	expect(whole.movedOrDeleted).toEqual([said('Work/plan', 'files were moved in the vault to "Work/ideas"', 'put there later isn\'t fetched', '`oxidian add "Work/ideas"`'), said('Work/plan/c.txt', 'was deleted')]);
	// It's true, and so is what to do about it.
	ada.fs.put('Work/ideas/late.txt', 'late\n');
	await world.settle();
	expect(agent.fs.text('Work/ideas/late.txt')).toBeUndefined();
	await agent.engine.setDeviceMode('Work/ideas', 'keep');
	expect(agent.fs.text('Work/ideas/late.txt')).toBe('late\n');
	// Into a folder that is kept: nothing to add.
	const again = (await list()).filter((f) => f.path.startsWith('Work/ideas/'));
	await renamed('Work/ideas', 'Work/kept/ideas');
	const kept = await asks(agent, again, ['Work/ideas']);
	expect([kept.movedOrDeleted.length, JSON.stringify(kept).includes('oxidian add')]).toEqual([3, false]);
});

test('others put a folder\'s files into one that was there already: nobody is told that the folder was renamed', async () => {
	const { ada, agent, list } = await place(['Work/plan/a.txt', 'Work/plan/b.txt', 'Work/Archive/old.txt'], ['Work/plan']);
	const there = (await list()).filter((f) => f.path.startsWith('Work/plan/'));
	for (const name of ['a.txt', 'b.txt']) await moves(ada, `Work/plan/${name}`, `Work/Archive/${name}`);
	const json = await asks(agent, there, ['Work/plan']);
	expect(json.movedOrDeleted).toEqual([said('Work/plan', 'Its files were moved in the vault to "Work/Archive"', 'unless you keep that folder too', '`oxidian add "Work/Archive"`')]);
	expect(JSON.stringify(json)).not.toContain('renamed');
});

test('a move of its own that was refused, and others rename the file: the place it has by then is named, never where it came from, and going there undoes nothing', async () => {
	const { ada, agent, list } = await place(['Work/a.txt', 'Work/b.md', 'Read/r.txt'], ['Work', 'Read']);
	const there = await list();
	await moves(agent, 'Work/a.txt', 'Read/a.txt');
	await moves(agent, 'Work/b.md', 'Read/b.md');
	await moves(agent, 'Read/r.txt', 'Work/r.txt');
	const says = async () => {
		const { refused } = await agent.engine.unsent();
		const flushed = await agent.engine.flush();
		return [refused, flushed.refused].map((all) => Object.fromEntries(all.map((f) => [f.path, f.why])));
	};
	for (const why of await says())
		expect(why).toEqual({
			'Read/a.txt': 'You may not write here, so it wasn’t moved. Move it to "Work/a.txt", where the vault has it, or to a folder you may write in.',
			'Read/b.md': 'You may not write here, so it wasn’t moved. Move it to "Work/b.md", where the vault has it, or to a folder you may write in.',
			'Work/r.txt': 'You may only read this file, so it can’t be moved. Move it to "Read/r.txt", where the vault has it, and copy it if you want it here too.'
		});

	await moves(ada, 'Work/a.txt', 'Work/z.txt');
	await moves(ada, 'Work/b.md', 'Work/y.md');
	const listed = (path: string) => there.filter((f) => f.path === path);
	for (const [was, now] of [['Work/a.txt', 'Work/z.txt'], ['Work/b.md', 'Work/y.md']]) {
		await agent.engine.syncNow();
		const { missing } = await asks(agent, listed(was), [was]);
		expect(missing).toEqual([said(was, `Move it to "${now}", where the vault has it`)]);
		expect(missing[0].why).not.toMatch(/back|still/);
	}
	for (const why of await says()) expect([why['Read/a.txt'], why['Read/b.md']]).toEqual([expect.stringContaining('Move it to "Work/z.txt"'), expect.stringContaining('Move it to "Work/y.md"')]);

	// Another file is at that place here: nobody is sent there.
	agent.fs.put('Work/z.txt', 'its own\n');
	for (const why of await says()) expect(why['Read/a.txt']).toBe('You may not write here, so it wasn’t moved. Move it to a folder you may write in. In the vault it is "Work/z.txt", and this machine has another file there: don\'t replace that one.');
	expect((await asks(agent, listed('Work/a.txt'), ['Work/a.txt'])).missing).toEqual([said('Work/a.txt', 'another file there: don\'t replace that one')]);
	agent.fs.files.delete('Work/z.txt');
	await agent.engine.syncNow();

	// Done as it was said.
	await moves(agent, 'Read/a.txt', 'Work/z.txt');
	await moves(agent, 'Read/b.md', 'Work/y.md');
	await moves(agent, 'Work/r.txt', 'Read/r.txt');
	expect(await agent.engine.flush()).toMatchObject({ done: true, refused: [] });
	expect((await list()).map((f) => f.path).sort()).toEqual(['Read/r.txt', 'Work/y.md', 'Work/z.txt']);
});

test('a refused move while others may have moved the file and that can\'t be asked: no place is named', async () => {
	const { ada, agent, list } = await place(['Work/a.txt'], ['Work', 'Read']);
	await moves(agent, 'Work/a.txt', 'Read/a.txt');
	await agent.engine.stop();
	await moves(ada, 'Work/a.txt', 'Work/z.txt');
	const { missing } = await asks(agent, (await list()).filter((f) => f.path === 'Work/z.txt'), ['Work/z.txt']);
	expect(missing).toEqual([said('Work/z.txt', 'You may not write here', 'Others may have moved it in the vault meanwhile: leave that as it is.')]);
	expect(missing[0].why).not.toContain('Work/a.txt');
});

test('a folder that this disk spells with other letters is no move', async () => {
	const { agent, list } = await place(['Work/a.txt'], ['Work']);
	const [a] = (await list()).filter((f) => f.path === 'Work/a.txt');
	expect(await asks(agent, [{ ...a, path: 'WORK/a.txt', version: a.version + 1 }], ['WORK/a.txt'])).toMatchObject({ missing: [], movedOrDeleted: [], failed: 0 });
});

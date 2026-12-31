import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import type { SyncEngine } from '@oxidian/sync-client';
import type { TreeRecord } from '../../packages/sync-client/src/tree';
import { joinAgent, makeAgent } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/*
	An agent deletes a file that somebody has written in, with words that it never saw: the file is there again. `flush` says so, once, whichever way the
	agent's machine heard of the words: from the log before the delete was sent, or from the refusal of it.
*/

setDefaultTimeout(60_000);
let world: World;
afterEach(() => world?.stop());

const TEXT = Array.from({ length: 12 }, (_, i) => `line ${i} of the plan\n`).join('');
const NEW = `${TEXT}and more\n`;
const inside = (d: TestDevice) =>
	d.engine as unknown as {
		tree: { get(path: string): TreeRecord | undefined; set(rec: TreeRecord): Promise<void> };
		ctx: { comesLater(path: string, hasWords?: boolean): Promise<boolean> };
		movePlaceholdersHere(moves: { rec: TreeRecord; to: string }[], made: object): Promise<void>;
	};

/** Its person and the agent, both with the vault, and the agent's line, which can be `down`. */
async function two(path: string) {
	// (The server tells of what is written in a note at once.)
	world = new World(undefined, false, { noteLogMs: undefined });
	const ada = await world.setup('Ada');
	for (const [at, text] of Object.entries({ [path]: TEXT, 'Work/one.md': 'one\n', 'Work/two.md': 'two\n', 'Work/three.md': 'three\n' })) ada.fs.put(at, text);
	await online(ada);
	await world.settle(2);
	const line = { down: false, afterDelete: null as (() => Promise<void> | void) | null };
	const agent = await joinAgent(world, await makeAgent(ada, 'Claude', [{ path: 'Work', level: 'edit' }]), ['Work'], {
		fetch: (async (url: string, init?: RequestInit) => {
			if (line.down) throw new TypeError('no network');
			const answer = await fetch(url, init);
			const then = line.afterDelete;
			if (then && url.endsWith('/commit') && String(init?.body).includes('"op":"delete"')) {
				line.afterDelete = null;
				await then();
			}
			return answer;
		}) as typeof fetch
	});
	await online(agent);
	await world.settle(3);
	expect(agent.fs.text(path)).toBe(TEXT);
	const writes = async (text: string, at = path) => {
		ada.fs.put(at, text);
		ada.engine.fileChanged(at);
		await ada.engine.syncNow();
		await ada.engine.idle();
	};
	/** Something happens as the agent's next changes are on their way. */
	const justBefore = (happens: () => Promise<unknown>) => {
		const { api } = agent.engine as unknown as { api: SyncEngine['api'] };
		const commit = api.commit.bind(api);
		api.commit = async (ops, marker) => {
			api.commit = commit;
			await happens();
			return commit(ops, marker);
		};
	};
	return { ada, agent, line, writes, justBefore };
}

/** What is said of one that is here again for its words: where it was deleted, or at `now`. */
const again = (path: string, now?: string) => ({
	path,
	why: `Someone else wrote in it before it was deleted here, so it's here again${now ? `, at "${now}" now` : ''}. If you still mean to delete it, delete it ${now ? 'there' : 'once more'}.`
});
const says = async (agent: TestDevice) => {
	const { done, refused, waiting, stopped } = await agent.engine.flush({ allowDeletes: true });
	expect([done, waiting, stopped]).toEqual([!refused.length, [], null]);
	return refused;
};

for (const path of ['Work/plan.md', 'Work/plan.csv'])
	for (const first of ['written in', 'deleted'])
		test(`${path}, first ${first}, and the log tells of it before the delete is sent: it’s here again, said once, and goes when it’s deleted once more`, async () => {
			const { ada, agent, line, writes } = await two(path);
			line.down = true;
			if (first === 'deleted') agent.fs.files.delete(path);
			await writes(NEW);
			agent.fs.files.delete(path);
			line.down = false;
			expect(await says(agent)).toEqual([again(path)]);
			expect([ada.fs.text(path), agent.fs.text(path)]).toEqual([NEW, NEW]);
			expect(await says(agent)).toEqual([]);
			agent.fs.files.delete(path);
			expect(await says(agent)).toEqual([]);
			await world.settle(2);
			expect([ada.fs.text(path), agent.fs.text(path)]).toEqual([undefined, undefined]);
		});

for (const ext of ['md', 'csv'])
	for (const [how, to, edited] of [
		['renamed', 'plan 2', false],
		['renamed and written in', 'plan 2', true],
		['moved with its folder', 'other/plan', false]
	] as const)
		for (const told of [false, true])
			test(`a file (.${ext}) that the agent itself ${how} is no deleted one, whoever wrote in it meanwhile (${told ? 'told of' : 'found by a look'})`, async () => {
				const [from, place] = [`Work/in/plan.${ext}`, `Work/${to}.${ext}`];
				const { ada, agent, line, writes } = await two(from);
				line.down = true;
				await agent.fs.rename(from, place);
				if (told) agent.engine.fileRenamed(from, place);
				if (edited) agent.fs.put(place, `${TEXT}its own\n`);
				await writes(NEW);
				line.down = false;
				expect(await says(agent)).toEqual([]);
				await world.settle(2);
				for (const d of [ada, agent]) expect([d.fs.text(from), d.fs.text(place)]).toEqual([undefined, NEW]);
			});

/** The agent deletes a file whose delete is refused, and has it again before it asks what became of that. */
async function back(path: string, happens: (all: Awaited<ReturnType<typeof two>>) => Promise<void>) {
	const all = await two(path);
	const { agent, justBefore } = all;
	justBefore(() => happens(all));
	agent.fs.files.delete(path);
	agent.engine.fileDeleted(path);
	await agent.engine.syncNow();
	await agent.engine.idle();
	return all;
}

for (const ext of ['md', 'csv'])
	for (const what of ['a file', 'a stand-in'])
		for (const how of ['told of', ...(what === 'a stand-in' ? [] : ['found by a look']), 'without a connection at first'])
			test(`${what} (.${ext}) that is here again, and that the agent then moves itself (${how}): that is named once, where it is now`, async () => {
				const [from, to] = [`Work/plan.${ext}`, `Work/other.${ext}`];
				const { ada, agent, line } = await back(from, ({ writes }) => writes(NEW));
				expect(agent.fs.text(from)).toBe(NEW);
				line.down = how === 'without a connection at first';
				const rec = inside(agent).tree.get(from)!;
				await agent.fs.rename(from, to);
				// (As a stand-in goes: at once, and written down until the server has it.)
				if (what === 'a stand-in') await inside(agent).movePlaceholdersHere([{ rec, to }], {});
				else if (how !== 'found by a look') agent.engine.fileRenamed(from, to);
				if (line.down) expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ refused: [], stopped: 'offline' });
				line.down = false;
				expect(await says(agent)).toEqual([again(from, to)]);
				await world.settle(2);
				for (const d of [ada, agent]) expect([d.fs.text(from), d.fs.text(to)]).toEqual([undefined, NEW]);
				expect(await says(agent)).toEqual([]);
			});

for (const ext of ['md', 'csv'])
	for (const when of [
		'after it’s here again',
		'after it’s here again, which only a look finds',
		'after it’s here again, without a connection at first',
		'before its delete is looked at',
		'after its delete was looked at',
		'as its delete was refused, before it’s here again',
		'just before it’s here again'
	])
		test(`a folder that the agent moves ${when}, and a file of it (.${ext}) that it had deleted: that is named once, where it is now`, async () => {
			const [from, to, neighbour] = [`Work/in/plan.${ext}`, `Work/out/plan.${ext}`, 'Work/in/neighbour.md'];
			const all = await two(from);
			const { ada, agent, line, writes, justBefore } = all;
			await writes('a neighbour\n', neighbour);
			await world.settle(3);
			expect(agent.fs.text(neighbour)).toBe('a neighbour\n');
			const { engine, fs } = agent;
			const moves = async () => {
				for (const at of [...fs.files.keys()].filter((path) => path.startsWith('Work/in/'))) await fs.rename(at, at.replace('/in/', '/out/'));
				if (!when.includes('a look finds')) engine.folderRenamed('Work/in', 'Work/out');
			};
			const deletes = () => {
				fs.files.delete(from);
				engine.fileDeleted(from);
			};
			if (when.startsWith('after it’s here')) {
				justBefore(() => writes(NEW));
				deletes();
				await engine.syncNow();
				await engine.idle();
				expect(fs.text(from)).toBe(NEW);
				line.down = when.endsWith('at first');
				await moves();
			} else if (when.startsWith('just before')) {
				justBefore(async () => {
					await writes(NEW);
					await moves();
				});
				deletes();
				await engine.syncNow();
				await engine.idle();
			} else if (when.startsWith('as its')) {
				justBefore(async () => {
					await writes(NEW);
					line.afterDelete = () => void (line.down = true);
				});
				deletes();
				await engine.syncNow().catch(() => undefined);
				await engine.idle();
				expect([line.down, fs.text(from)]).toEqual([true, undefined]);
				await moves();
				line.down = false;
			} else {
				line.down = true;
				await writes(NEW);
				if (when.startsWith('before')) {
					fs.files.delete(from);
					await moves();
					engine.fileDeleted(from);
				} else {
					deletes();
					await moves();
				}
				line.down = false;
			}
			if (line.down) expect(await engine.flush({ allowDeletes: true })).toMatchObject({ refused: [], stopped: 'offline' });
			line.down = false;
			// (Gone as its folder moved, it was deleted at its new place. Only a note may come down at the old one even then, and go along.)
			const gone = !when.startsWith('after it’s here') && !(when.startsWith('just before') && ext === 'md');
			expect(await says(agent)).toEqual([gone ? again(to) : again(from, to)]);
			expect(fs.text(to)).toBe(NEW);
			await world.settle(2);
			for (const d of [ada, agent]) expect([d.fs.text(from), d.fs.text(to), d.fs.text(neighbour.replace('/in/', '/out/'))]).toEqual([undefined, NEW, 'a neighbour\n']);
			expect(await says(agent)).toEqual([]);
			fs.files.delete(to);
			expect(await says(agent)).toEqual([]);
			await world.settle(2);
			expect([ada.fs.text(to), fs.text(to)]).toEqual([undefined, undefined]);
		});

for (const ext of ['md', 'csv'])
	test(`a file (.${ext}) that is here again, and that somebody else renames: that is named`, async () => {
		const [from, to] = [`Work/plan.${ext}`, `Work/theirs.${ext}`];
		const { ada, agent } = await back(from, ({ writes }) => writes(NEW));
		await ada.fs.rename(from, to);
		ada.engine.fileRenamed(from, to);
		await ada.engine.syncNow();
		await ada.engine.idle();
		await world.settle(2);
		expect(await says(agent)).toEqual([again(from, to)]);
		expect(agent.fs.text(to)).toBe(NEW);
		expect(await says(agent)).toEqual([]);
	});

for (const path of ['Work/plan.md', 'Work/plan.csv'])
	test(`${path}, which can’t be written at the first try: nothing says that it’s here again before it is`, async () => {
		const { agent, line, writes } = await two(path);
		line.down = true;
		agent.fs.files.delete(path);
		await writes(NEW);
		// (As it's about to be written, something else turns out to have taken it away just now. And the line goes, so its delete isn't sent.)
		const { ctx } = inside(agent);
		const { comesLater } = ctx;
		let asked = 0;
		ctx.comesLater = async (...of) => {
			if (++asked < (path.endsWith('.md') ? 2 : 1)) return comesLater(...of);
			return (line.down = true);
		};
		line.down = false;
		expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: false, refused: [], stopped: 'offline' });
		expect([line.down, agent.fs.text(path) === undefined]).toEqual([true, true]);
		ctx.comesLater = comesLater;
		line.down = false;
		expect(await says(agent)).toEqual([again(path)]);
		expect(agent.fs.text(path)).toBe(NEW);
		expect(await says(agent)).toEqual([]);
	});

for (const path of ['Work/plan.md', 'Work/plan.csv'])
	test(`${path}, there all the time, is no deleted one as somebody writes in it`, async () => {
		const { agent, writes } = await two(path);
		await writes(NEW);
		expect(await says(agent)).toEqual([]);
		expect(agent.fs.text(path)).toBe(NEW);
	});

test('the line goes right after the delete was refused: said once it’s here again', async () => {
	const path = 'Work/plan.md';
	const { agent, line, writes, justBefore } = await two(path);
	justBefore(async () => {
		await writes(NEW);
		line.afterDelete = () => void (line.down = true);
	});
	agent.fs.files.delete(path);
	expect(await agent.engine.flush({ allowDeletes: true })).toMatchObject({ done: false, refused: [], stopped: 'offline' });
	line.down = false;
	expect(await says(agent)).toEqual([again(path)]);
	expect(agent.fs.text(path)).toBe(NEW);
	expect(await says(agent)).toEqual([]);
});

for (const path of ['Work/plan.md', 'Work/plan.csv'])
	for (const refused of [false, true])
		test(`${path}, whose place a stand-in was moved to: here again with what was written in it, and said once (${refused ? 'its delete was refused' : 'the log told of it first'})`, async () => {
			const { ada, agent, line, writes, justBefore } = await two(path);
			await agent.engine.setDeviceMode('Work/Library', 'demand');
			const book = path.replace('plan', 'Library/book');
			await writes('a book\n', book);
			await world.settle(3);
			expect(agent.fs.text(book)).toBe('');
			line.down = !refused;
			if (refused) justBefore(() => writes(NEW));
			else await writes(NEW);
			const stand = inside(agent).tree.get(book)!;
			await agent.fs.remove(path, false);
			await agent.fs.rename(book, path);
			await inside(agent).movePlaceholdersHere([{ rec: stand, to: path }], {});
			line.down = false;
			const said = [];
			for (let i = 0; i < 3; i++) said.push(...(await agent.engine.flush({ allowDeletes: true })).refused);
			expect(said).toEqual([again(path)]);
			await world.settle(2);
			const texts = [...ada.fs.files.keys()].map((at) => ada.fs.text(at));
			expect([ada.fs.text(path), agent.fs.text(path), texts.includes('a book\n')]).toEqual([NEW, NEW, true]);
		});

test('somebody else deletes it right after the delete was refused: it’s gone, and nothing failed', async () => {
	const path = 'Work/plan.md';
	const { ada, agent, line, writes, justBefore } = await two(path);
	const errors: string[] = [];
	agent.engine.on('error', (e) => errors.push(e.message));
	justBefore(async () => {
		await writes(NEW);
		line.afterDelete = async () => {
			ada.fs.files.delete(path);
			ada.engine.fileDeleted(path);
			await ada.engine.syncNow();
		};
	});
	agent.fs.files.delete(path);
	for (let i = 0; i < 2; i++) await agent.engine.flush({ allowDeletes: true });
	expect(await says(agent)).toEqual([]);
	expect(errors).toEqual([]);
	expect([ada.fs.text(path), agent.fs.text(path)]).toEqual([undefined, undefined]);
});

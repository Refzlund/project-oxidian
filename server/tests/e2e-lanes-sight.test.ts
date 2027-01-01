import { ReadAhead } from '../src/core/read-ahead';
import { afterEach, describe, expect, test } from 'bun:test';
import { AgentApi } from '@oxidian/sync-client';
import type { AgentFolder, CommitOp, Lane } from '@oxidian/protocol';
import { LanePlaces } from '../src/core/lane-places';
import { pathKey } from '../src/core/rows';
import { bunSql } from '../src/local/bun-sql';
import type { Sql } from '../src/core/sql';
import { commitAs, fileAt, joinAgent, makeAgent, noteOf, raw, renameOp, sentTo, socketOf, type AgentDevice, type MadeAgent } from './agent-harness';
import { offline, online, World, type TestDevice } from './harness';

/**
 * Lanes follow what an access may see: a file in a lane is seen by an access only where it may see the place in the base that
 * the file stands for, unless it made the file itself, and a copy only while it may see the file it was taken from. Whenever
 * that access was made or changed, whoever made the file, and whatever became of the lane since.
 */
let world: World;
let laptop: TestDevice;
afterEach(() => world?.stop());

const ALL: AgentFolder[] = [{ path: '', level: 'edit' }];
const LESS: AgentFolder[] = [
	{ path: 'Site', level: 'read' },
	{ path: 'Site/pay', level: 'hidden' }
];
/** Past the first wait of a file just made, in which only its owner's own devices have it. */
const FIRST_WAIT = 31_000;
/** Words of what is kept in `Site/pay`, in the base and in the lane. */
const KEPT = ['salary words', 'salary,table', 'bonus words', 'salaries.md', 'table.csv', 'bonus.md'];

const as = (d: TestDevice) => new AgentApi(d.engine.api);
const codeOf = (call: Promise<unknown>) => call.then(() => 'ok', (e: { code: string }) => e.code);
const sql = () => (world.server.core(world.vault) as unknown as { sql: Sql }).sql;
const paths = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();

async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await d.engine.syncNow();
	world.server.advance(FIRST_WAIT);
	await world.settle(2);
}
const claude = async (folders: AgentFolder[], name: string): Promise<[AgentDevice, MadeAgent]> => {
	const made = await makeAgent(laptop, name, folders);
	return [await joinAgent(world, made), made];
};
/** The server is one that doesn't know a lane's copy by what may be missing on the device that sends it, and doesn't say so. `isCut`: nothing gets there. */
function withOlderServer(d: TestDevice): { isCut: boolean } {
	const api = d.engine.api as unknown as { fetcher: (url: string, init?: RequestInit) => Promise<Response> };
	const { fetcher } = api;
	const without = (json: string, ...keys: string[]) => JSON.stringify(JSON.parse(json, (key, value) => (keys.includes(key) ? undefined : value)));
	const line = { isCut: false };
	api.fetcher = async (url, init) => {
		if (line.isCut) throw new TypeError('no network');
		const answer = await fetcher(url, typeof init?.body === 'string' ? { ...init, body: without(init.body, 'mayBe') } : init);
		return url.includes('/files/closed') && answer.ok ? new Response(without(await answer.text(), 'copies'), answer) : answer;
	};
	return line;
}
const noteAt = async (d: TestDevice, path: string) => (await fileAt(d, path))?.fileId;
const commit = async (d: TestDevice, ...ops: CommitOp[]) => (await commitAs(world, d, ...ops)).map((r) => (r.ok ? 'ok' : r.code));
/** Renames a folder as a plugin does: the folder's name, and then each of its files. */
async function renameFolder(d: TestDevice, from: string, to: string): Promise<string[]> {
	const files = (await paths(d)).filter((p) => p.startsWith(`${from}/`));
	return commit(d, { op: 'folder', from, to }, ...(await Promise.all(files.map((p) => renameOp(d, p, to + p.slice(from.length))))));
}

/**
 * A site with a folder `pay`, and a lane on it by an access that sees everything: copies from both, and new files in both.
 * @param before - what is made before there is a lane
 */
async function start(before = async (): Promise<void> => {}): Promise<{ worker: AgentDevice; made: MadeAgent; lane: Lane }> {
	world = new World();
	laptop = await world.setup('Arthur');
	await online(laptop);
	await write(laptop, { 'Site/about.md': 'About\n', 'Site/pay/salaries.md': 'salary words\n', 'Site/pay/table.csv': 'salary,table\n' });
	await before();
	const [worker, made] = await claude(ALL, 'Worker');
	const lane = await worker.calls.openLane({ name: 'review', base: 'Site' });
	await worker.engine.setDeviceMode(lane.folder, 'keep');
	await worker.calls.laneTake(lane.laneId, ['about.md', 'pay/salaries.md', 'pay/table.csv']);
	await worker.engine.syncNow();
	await write(worker, { [`${lane.folder}/new.md`]: 'new\n', [`${lane.folder}/pay/bonus.md`]: 'bonus words\n' });
	return { worker, made, lane };
}
const openFiles = (lane: Lane) => [`${lane.folder}/about.md`, `${lane.folder}/new.md`, 'Site/about.md'].sort();

/** That an access learns nothing of what is in `pay`, in the base or in the lane, whichever way it asks. */
async function learnsNothing(d: AgentDevice, made: MadeAgent, lane: Lane, files = openFiles(lane)): Promise<void> {
	expect(await paths(d)).toEqual(files);
	const { entries } = await d.engine.api.changes(0);
	expect([...new Set(entries.flatMap((e) => (e.action === 'hidden' ? [`hidden ${e.path}`] : [e.file.path])))].filter((p) => p.includes('pay'))).toEqual([]);
	expect(await d.calls.tool('list', { folder: lane.folder, deep: true })).toMatchObject({ entries: files.filter((p) => p.startsWith(lane.folder)).map((path) => ({ path })) });
	expect(await d.calls.tool('search', { query: 'salary' })).toMatchObject({ matches: [] });
	for (const path of [`${lane.folder}/pay/salaries.md`, `${lane.folder}/pay/bonus.md`, `${lane.folder}/pay/table.csv`]) expect(await codeOf(d.calls.tool('read', { path }))).toBe('not-found');
	// The files themselves, by ids that somebody told it.
	const ids = (await laptop.engine.api.snapshot()).files.filter((f) => f.path.includes('/pay/'));
	const socket = await socketOf(d);
	for (const { fileId, kind } of ids) {
		if (kind !== 'note') continue;
		const nothing = { notes: [], missing: [fileId], large: [], later: [] };
		expect([await d.engine.api.noteTexts([fileId]), await d.engine.api.noteStates([fileId])]).toEqual([nothing, nothing]);
		socket.send({ t: 'open', file: fileId });
	}
	await socket.heard('error', ids.filter((f) => f.kind === 'note').length);
	socket.close();
	// With the key alone, as an MCP client.
	const mcp = await raw(world, `Bearer ${made.bearer}`, 'POST', 'mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: 'words' } } });
	expect(JSON.stringify(mcp.body)).toContain('structuredContent');
	expect(JSON.stringify(mcp.body)).not.toContain('pay');
	expect((await d.calls.lanes()).map((l) => l.files)).toEqual([files.filter((p) => p.startsWith(lane.folder)).length]);
	expect((await d.calls.laneDiff(lane.laneId)).files.map((f) => f.path)).toEqual(files.filter((p) => p.startsWith(lane.folder)).map((p) => p.slice(lane.folder.length + 1)));
	expect(KEPT.filter((words) => sentTo(world, d).includes(words))).toEqual([]);
}

describe('an access that may not see a folder of the base', () => {
	test('there before the lane: neither copies nor files made in the lane', async () => {
		let there: [AgentDevice, MadeAgent];
		const { lane } = await start(async () => {
			there = await claude(LESS, 'Other');
		});
		await learnsNothing(...there!, lane);
	});

	test('made after the lane was at work, and one narrowed after', async () => {
		const { lane } = await start();
		const [wide, wideMade] = await claude([{ path: 'Site', level: 'read' }], 'Wide');
		expect(await paths(wide)).toContain(`${lane.folder}/pay/salaries.md`);
		await wide.engine.setDeviceMode(lane.folder, 'keep');
		await wide.engine.syncNow();
		expect(wide.fs.text(`${lane.folder}/pay/bonus.md`)).toBe('bonus words\n');
		await as(laptop).edit(wideMade.agent.agentId, { folders: LESS });
		await world.settle(3);
		await wide.engine.syncNow();
		expect(await paths(wide)).toEqual(openFiles(lane));
		// Gone from its machine too, and what is made there from now on doesn't come.
		expect([...wide.fs.files.keys()].filter((p) => p.startsWith(lane.folder)).sort()).toEqual([`${lane.folder}/about.md`, `${lane.folder}/new.md`]);

		const [later, made] = await claude(LESS, 'Later');
		await learnsNothing(later, made, lane);
	});

	test('the lane’s own, narrowed while it works: the copies it has there go, and what it made itself stays with it', async () => {
		const { worker, made, lane } = await start();
		const EDITS: AgentFolder[] = [{ path: 'Site', level: 'edit' }, { path: 'Site/pay', level: 'hidden' }];
		await as(laptop).edit(made.agent.agentId, { folders: EDITS });
		await world.settle(3);
		const mine = `${lane.folder}/pay/bonus.md`;
		expect(await paths(worker)).toEqual([...openFiles(lane), mine].sort());
		// Nothing says that there is a folder `pay` in the base, or a copy where it makes a file: any name is as good as another.
		const note = (path: string): CommitOp => ({ op: 'note', path, update: noteOf('x'), mtime: 1 });
		expect(await commit(worker, note(`${lane.folder}/pay/salaries.md`), note(`${lane.folder}/none/salaries.md`))).toEqual(['ok', 'ok']);
		expect(await worker.calls.laneMerge(lane.laneId, { paths: ['new.md', 'pay/bonus.md'] })).toMatchObject({ merged: ['new.md'], conflicts: [], refused: ['pay/bonus.md'] });
		// Written in by its person, it isn't its own work any more.
		await write(laptop, { [mine]: 'bonus words of his\n' });
		expect(await paths(worker)).not.toContain(mine);
		expect((await worker.calls.laneDiff(lane.laneId)).files.map((f) => f.path)).toEqual(['about.md', 'none/salaries.md', 'pay/salaries.md']);
	});

	test('a person writes in the lane, and the lane is a person’s own', async () => {
		const { lane } = await start();
		const [other, made] = await claude(LESS, 'Other');
		await write(laptop, { [`${lane.folder}/pay/bonus.md`]: 'bonus words of his\n', [`${lane.folder}/pay/more.csv`]: 'bonus words\n' });
		await learnsNothing(other, made, lane);
		const his = await as(laptop).openLane({ name: 'his', base: 'Site' });
		await as(laptop).laneTake(his.laneId, ['pay/salaries.md', 'about.md']);
		await write(laptop, { [`${his.folder}/pay/bonus.md`]: 'bonus words\n' });
		expect((await paths(other)).filter((p) => p.startsWith(his.folder))).toEqual([`${his.folder}/about.md`]);
	});
});

describe('whatever becomes of the lane', () => {
	test('its access ends, and later the lane is forgotten: its files stay what they were', async () => {
		const { made: worker, lane } = await start();
		await as(laptop).end(worker.agent.agentId);
		const [other] = await claude(LESS, 'Other');
		expect(await paths(other)).toEqual(openFiles(lane));
		world.server.advance(31 * 86_400_000);
		await as(laptop).openLane({ name: 'next', base: 'Site' });
		expect(sql().all('SELECT 1 FROM lanes WHERE lane_id = ?', lane.laneId)).toEqual([]);
		const [later] = await claude(LESS, 'Later');
		for (const d of [other, later]) expect(await paths(d)).toEqual(openFiles(lane));
		// Its person's calendar still takes it for a lane; an access isn't told of folders.
		expect((await as(laptop).lanesAnswer()).folders).toEqual([lane.folder]);
		expect((await other.calls.lanesAnswer()).folders).toEqual([]);
		// A copy still goes by its original, though nothing else is left of the lane.
		expect(await commit(laptop, await renameOp(laptop, 'Site/about.md', 'Site/pay/about.md'))).toEqual(['ok']);
		for (const d of [other, later]) expect(await paths(d)).toEqual([`${lane.folder}/new.md`]);
	});

	test('the base is renamed, by its person or by someone else, or the folder itself is', async () => {
		const { lane } = await start();
		const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		await online(basia);
		await world.settle(3);
		const at = (site: string, pay = 'pay'): AgentFolder[] => [{ path: site, level: 'read' }, { path: `${site}/${pay}`, level: 'hidden' }];
		const shown = (site: string) => openFiles(lane).map((p) => p.replace(/^Site/, site)).sort();
		const [first] = await claude(at('Site'), 'First');

		expect(new Set(await renameFolder(laptop, 'Site', 'Web'))).toEqual(new Set(['ok']));
		const [second] = await claude(at('Web'), 'Second');
		for (const d of [first, second]) expect(await paths(d)).toEqual(shown('Web'));

		// Hers to rename, though neither the lane nor the accesses are: the lane stays where she leaves it, and stands for the new place.
		expect(new Set(await renameFolder(basia, 'Web', 'Page'))).toEqual(new Set(['ok']));
		const [third] = await claude(at('Page'), 'Third');
		expect(await paths(third)).toEqual(shown('Page'));

		// The folder in the base has a new name; the lane's own `pay` stands for that.
		expect(new Set(await renameFolder(laptop, 'Page/pay', 'Page/wages'))).toEqual(new Set(['ok']));
		const [fourth] = await claude(at('Page', 'wages'), 'Fourth');
		for (const d of [third, fourth]) expect(await paths(d)).toEqual(shown('Page'));
	});

	test('an original goes into the folder, is made Private or is under a mark since: its copies go with it, but for whoever took them', async () => {
		const { worker, lane } = await start();
		await write(laptop, { 'Site/plan.md': 'plan\n', 'Site/list.csv': 'list\n', 'Site/quiet/a.md': 'a\n' });
		await worker.calls.laneTake(lane.laneId, ['plan.md', 'list.csv', 'quiet/a.md']);
		await worker.engine.syncNow();
		await write(worker, { [`${lane.folder}/quiet/b.md`]: 'b\n' });
		const [other] = await claude(LESS, 'Other');
		const inLane = async (d: TestDevice) => (await paths(d)).filter((p) => p.startsWith(lane.folder)).map((p) => p.slice(lane.folder.length + 1));
		expect(await inLane(other)).toEqual(['about.md', 'list.csv', 'new.md', 'plan.md', 'quiet/a.md', 'quiet/b.md']);

		await write(laptop, { 'Site/plan.md': '---\nPrivate: true\n---\nplan\n' });
		expect(await commit(laptop, await renameOp(laptop, 'Site/list.csv', 'Site/pay/list.csv'))).toEqual(['ok']);
		await laptop.engine.api.setPathSetting('folder', 'Site/quiet', 'hidden');
		await world.settle(3);
		const [later] = await claude(LESS, 'Later');
		for (const d of [other, later]) expect(await inLane(d)).toEqual(['about.md', 'new.md']);
		// What it took and works on stays with it; what lies under a mark is Private, whoever made it.
		expect(await inLane(worker)).toEqual(['about.md', 'list.csv', 'new.md', 'pay/bonus.md', 'pay/salaries.md', 'pay/table.csv', 'plan.md']);
	});

	test('a file is moved out of the lane by its agent: whoever didn’t see it there doesn’t see it now', async () => {
		const { worker, lane } = await start();
		const [other] = await claude(LESS, 'Other');
		expect(await commit(worker, await renameOp(worker, `${lane.folder}/pay/bonus.md`, 'Site/bonus.md'), await renameOp(worker, `${lane.folder}/new.md`, 'Site/moved.md'))).toEqual(['ok', 'ok']);
		expect(await paths(other)).toEqual([`${lane.folder}/about.md`, 'Site/about.md', 'Site/moved.md']);
		// Its owner shares it as it is, or takes a copy out of the lane himself: it's a file like any other then.
		await laptop.engine.api.release((await fileAt(laptop, 'Site/bonus.md')).fileId);
		expect(await commit(laptop, await renameOp(laptop, `${lane.folder}/pay/salaries.md`, 'Site/shared.md'))).toEqual(['ok']);
		world.server.advance(120_000);
		const [later] = await claude(LESS, 'Later');
		for (const d of [other, later]) expect(await paths(d)).toEqual([`${lane.folder}/about.md`, 'Site/about.md', 'Site/bonus.md', 'Site/moved.md', 'Site/shared.md']);
	});
});

describe('what an access doesn’t see is not lost, and not told by a way round', () => {
	const PLAN = '---\nPrivate: true\n---\nplan words\n';
	const inLane = async (d: TestDevice, lane: Lane) => (await paths(d)).filter((p) => p.startsWith(`${lane.folder}/`)).map((p) => p.slice(lane.folder.length + 1));

	test('a lane whose access was narrowed closes only once its person sees nothing left in it', async () => {
		const { worker, made, lane } = await start();
		const second = await worker.calls.openLane({ name: 'second', base: 'Site' });
		await worker.calls.laneTake(second.laneId, ['pay/table.csv']);
		await worker.calls.laneTake(second.laneId, ['about.md'], true);
		await worker.engine.syncNow();
		await write(worker, { [`${lane.folder}/pay/salaries.md`]: 'salary words, raised\n' });
		await as(laptop).edit(made.agent.agentId, { folders: [{ path: 'Site', level: 'edit' }, { path: 'Site/pay', level: 'hidden' }] });
		await world.settle(3);
		await worker.calls.laneMerge(lane.laneId);
		await worker.calls.laneDiscard(second.laneId);
		const [his, hers] = [lane, second].map(({ laneId }) => async () => (await as(laptop).lanes()).find((l) => l.laneId === laneId)!);
		expect(await his()).toMatchObject({ state: 'open', files: 3 });
		expect((await as(laptop).laneDiff(lane.laneId)).files.map((f) => [f.path, f.state])).toEqual([['pay/bonus.md', 'ready'], ['pay/salaries.md', 'ready'], ['pay/table.csv', 'same']]);
		expect(await hers()).toMatchObject({ state: 'open', files: 1 });
		const seen = async (laneId: string) => Object.fromEntries((await as(laptop).laneDiff(laneId)).files.map((f) => [f.path, f.version]));
		await as(laptop).laneMerge(lane.laneId, { seen: await seen(lane.laneId) });
		await as(laptop).laneDiscard(second.laneId, await seen(second.laneId));
		expect([(await his()).state, (await hers()).state]).toEqual(['merged', 'discarded']);
	});

	test('a copy taken again of another file at the same place goes by that one', async () => {
		const { worker, lane } = await start();
		await write(laptop, { 'Site/plan.md': 'old plan\n' });
		await worker.calls.laneTake(lane.laneId, ['plan.md']);
		const { fileId, version } = await fileAt(laptop, 'Site/plan.md');
		expect(await commit(laptop, { op: 'delete', fileId, base: version }, { op: 'note', path: 'Site/plan.md', update: noteOf('plan words\n'), mtime: 1 })).toEqual(['ok', 'ok']);
		await write(laptop, {});
		const copy = (await fileAt(laptop, `${lane.folder}/plan.md`)).fileId;
		await worker.calls.laneTake(lane.laneId, ['plan.md']);
		expect((await fileAt(laptop, `${lane.folder}/plan.md`)).fileId).toBe(copy);
		await write(laptop, { 'Site/plan.md': PLAN });
		const [later] = await claude(LESS, 'Later');
		expect(await inLane(later, lane)).toEqual(['about.md', 'new.md']);
	});

	test('a copy of a copy that a closed lane left goes by the first original', async () => {
		const { worker, lane } = await start();
		await write(laptop, { 'Site/plan.md': 'plan words\n' });
		await worker.calls.laneTake(lane.laneId, ['plan.md']);
		await write(laptop, {});
		await write(laptop, { [`${lane.folder}/plan.md`]: 'plan words of his\n' });
		await worker.calls.laneDiscard(lane.laneId);
		const second = await worker.calls.openLane({ name: 'second', base: 'Site' });
		await worker.calls.laneTake(second.laneId, [`${lane.folder.slice('Site/'.length)}/plan.md`]);
		await write(laptop, {});
		const [other] = await claude(LESS, 'Other');
		expect((await paths(other)).filter((p) => p.endsWith('plan.md'))).toHaveLength(3);
		await write(laptop, { 'Site/plan.md': PLAN });
		expect((await paths(other)).filter((p) => p.endsWith('plan.md'))).toEqual([]);
	});

	test('a folder of the lane, or the lane’s own, is renamed by its owner: in Obsidian, or file by file outside it', async () => {
		const { lane } = await start();
		const [other] = await claude(LESS, 'Other');
		expect(new Set(await renameFolder(laptop, `${lane.folder}/pay`, `${lane.folder}/money`))).toEqual(new Set(['ok']));
		const [later] = await claude(LESS, 'Later');
		for (const d of [other, later]) expect(await paths(d)).toEqual(openFiles(lane));

		const files = (await paths(laptop)).filter((p) => p.startsWith(lane.folder));
		await commit(laptop, ...(await Promise.all(files.map((p) => renameOp(laptop, p, `Site/Lanes/kept${p.slice(lane.folder.length)}`)))));
		const [last] = await claude(LESS, 'Last');
		// The copies go by their originals; what was made in the lane is a file like any other there, as in the base itself.
		expect((await paths(last)).filter((p) => p.startsWith('Site/Lanes/kept'))).toEqual(['Site/Lanes/kept/about.md', 'Site/Lanes/kept/money/bonus.md', 'Site/Lanes/kept/new.md']);
	});

	/** A folder is renamed on a person's disk and nothing tells the device: what was in it is gone, and new files are there. */
	async function renameUnseen(d: TestDevice, from: string, to: string, text = (_path: string, was: string) => was): Promise<void> {
		for (const path of [...d.fs.files.keys()].filter((p) => p.startsWith(`${from}/`))) {
			d.fs.put(to + path.slice(from.length), text(path, d.fs.text(path)!));
			d.fs.files.delete(path);
		}
		await write(d, {});
	}

	for (const written of [false, true])
		test(`the lane’s folder is renamed on the disk, unseen${written ? ', and its files are written to' : ''}: the copies are as shut as before`, async () => {
			const { worker, lane } = await start();
			const [other] = await claude(LESS, 'Other');
			const before = await noteAt(laptop, `${lane.folder}/pay/salaries.md`);
			await renameUnseen(laptop, lane.folder, 'Site/Lanes/kept', (path, was) => (written && /salaries|table/.test(path) ? `${was}and more\n` : was));
			expect(await noteAt(laptop, 'Site/Lanes/kept/pay/salaries.md')).toBe(before);
			const [later] = await claude(LESS, 'Later');
			// (They are the same files, and what was made in the lane's `pay` goes by that place still, as with a folder renamed in Obsidian.)
			for (const d of [other, later]) expect((await paths(d)).filter((p) => p.startsWith('Site/Lanes/'))).toEqual(['Site/Lanes/kept/about.md', 'Site/Lanes/kept/new.md']);
			for (const d of [other, later]) for (const words of ['salary words', 'salary,table', 'bonus words']) expect([words, sentTo(world, d).includes(words)]).toEqual([words, false]);
			// The access that took them has them still.
			expect(await paths(worker)).toEqual(expect.arrayContaining(['Site/Lanes/kept/pay/salaries.md', 'Site/Lanes/kept/pay/table.csv']));
		});

	for (const [first, many, isOlder] of [['the new ones', false, false], ['the old ones', false, false], ['the old ones', true, false], ['the old ones', false, true], ['the old ones', true, true]] as const)
		test(`a program moves the lane’s files and writes to them while Obsidian is open, which tells of ${first} first${many ? '; so many that the person is asked' : ''}${isOlder ? ', with an older server' : ''}: the copies are as shut as before`, async () => {
			const more = many ? Array.from({ length: 30 }, (_, i) => `pay/list ${i}.md`) : [];
			const { worker, lane } = await start(() => write(laptop, Object.fromEntries(more.map((path) => [`Site/${path}`, `salary words of ${path}\n`]))));
			if (many) await worker.calls.laneTake(lane.laneId, more);
			if (isOlder) withOlderServer(laptop);
			await write(laptop, {});
			const [other] = await claude(LESS, 'Other');
			// (Those that are kept from it are told of first.)
			const isShut = (path: string) => Number(path.includes('/pay/'));
			const old = [...laptop.fs.files.keys()].filter((path) => path.startsWith(`${lane.folder}/`)).sort((a, b) => isShut(b) - isShut(a));
			const to = (path: string) => path.replace(lane.folder, 'Site/Lanes/kept');
			for (const path of old) {
				laptop.fs.put(to(path), `${laptop.fs.text(path)}and more\n`);
				laptop.fs.files.delete(path);
			}
			const tells = [() => old.forEach((path) => laptop.engine.fileChanged(to(path))), () => old.forEach((path) => laptop.engine.fileDeleted(path))];
			for (const tell of first === 'the new ones' ? tells : tells.reverse()) {
				tell();
				await Bun.sleep(100);
			}
			await write(laptop, {});
			// (There, they go before anybody could be asked, as ever: only a delete that it has heard of keeps a copy shut.)
			expect(laptop.engine.progress.state).toBe(many && !isOlder ? 'paused' : 'idle');
			expect((await paths(laptop)).filter((path) => path.startsWith('Site/Lanes/kept/'))).toEqual(old.map(to).sort());
			expect((await paths(other)).filter((path) => /^Site\/Lanes\/kept\/.*(salaries|table|list)/.test(path))).toEqual([]);
			for (const words of ['salary words', 'salary,table']) expect([words, sentTo(world, other).includes(words)]).toEqual([words, false]);
		}, 30_000);

	test('a copy renamed unseen is kept from the people its original is kept from', async () => {
		const { lane } = await start();
		const basia = await world.join(await laptop.engine.api.invite('person'), 'Basia', 'b', 'Basia');
		await online(basia);
		await laptop.engine.api.setRules([{ id: 'pay', filter: 'file.inFolder("Site/pay") || file.inFolder("Site/Lanes")', who: 'everyone', level: 'hidden' }]);
		await renameUnseen(laptop, lane.folder, 'Site/.kept/x');
		// (All of the lane was kept from her by its place, so each waits here for its owner to share it.)
		const seen = async () => (await paths(basia)).filter((p) => p.startsWith('Site/.kept/'));
		expect(await seen()).toEqual([]);
		const { files } = await laptop.engine.api.held();
		expect(files).toHaveLength(5);
		for (const { fileId, path } of files) if (!/salaries|table/.test(path)) await laptop.engine.api.release(fileId);
		await write(laptop, {});
		expect(await seen()).toEqual(['Site/.kept/x/about.md', 'Site/.kept/x/new.md', 'Site/.kept/x/pay/bonus.md']);
	});

	for (const how of ['', ', with an older server', ', with an older server, and Obsidian is closed as that happens', ', with an older server that is out of reach as that happens'] as const)
		test(`of several copies of one name, a new file is the one whose folders are named most alike${how}`, async () => {
			const plans = { 'Site/docs/plan.md': 'an open plan\n', 'Site/pay/plan.md': 'a shut plan\n', 'Site/docs/pay/list.md': 'an open list\n', 'Site/pay/list.md': 'a shut list\n' };
			const { worker, lane } = await start(() => write(laptop, plans));
			await worker.calls.laneTake(lane.laneId, Object.keys(plans).map((path) => path.slice('Site/'.length)));
			await write(laptop, {});
			const [other] = await claude(LESS, 'Other');
			const line = how ? withOlderServer(laptop) : null;
			if (how.includes('closed')) await offline(laptop);
			if (how.includes('out of reach')) line!.isCut = true;
			await renameUnseen(laptop, lane.folder, 'Site/Lanes/kept', (_, was) => `${was}and more\n`);
			if (how.includes('closed')) await online(laptop);
			if (line) line.isCut = false;
			await write(laptop, {});
			expect((await paths(other)).filter((p) => /kept.*(plan|list)\.md$/.test(p))).toEqual(['Site/Lanes/kept/docs/pay/list.md', 'Site/Lanes/kept/docs/plan.md']);
		});

	test('a copy its owner shared as it is opens no new file that holds the same: that one goes by its place', async () => {
		const { lane } = await start();
		const [other] = await claude(LESS, 'Other');
		await laptop.engine.api.release((await fileAt(laptop, `${lane.folder}/pay/table.csv`)).fileId);
		await write(laptop, { [`${lane.folder}/pay/again.csv`]: 'salary,table\n' });
		expect((await paths(other)).filter((p) => p.startsWith(`${lane.folder}/pay/`))).toEqual([`${lane.folder}/pay/table.csv`]);
	});

	test('a new file is taken for a copy only where lanes lie, and by a name alone only soon after that copy was deleted', async () => {
		const { lane } = await start();
		const [other] = await claude(LESS, 'Other');
		const seen = async (path: string) => (await paths(other)).includes(path);
		// The same words and the same name, but in a folder of the person's own: theirs to open.
		await write(laptop, { 'Site/mine/salaries.md': 'salary words\n' });
		expect(await seen('Site/mine/salaries.md')).toBe(true);
		// While the copy is there, its name says nothing, and what it holds does.
		await write(laptop, { 'Site/Lanes/own/salaries.md': 'other words\n', 'Site/Lanes/own/table.csv': 'salary,table\n', 'Site/Lanes/own/again.csv': 'salary,table\n' });
		expect([await seen('Site/Lanes/own/salaries.md'), await seen('Site/Lanes/own/table.csv'), await seen('Site/Lanes/own/again.csv')]).toEqual([true, false, false]);
		laptop.fs.files.delete(`${lane.folder}/pay/salaries.md`);
		await write(laptop, { 'Site/Lanes/soon/salaries.md': 'some words\n' });
		world.server.advance(86_400_000);
		await write(laptop, { 'Site/Lanes/late/salaries.md': 'late words\n' });
		expect([await seen('Site/Lanes/soon/salaries.md'), await seen('Site/Lanes/late/salaries.md')]).toEqual([false, true]);
		// What an access makes is its own, whatever it's called.
		const [maker] = await claude([{ path: 'Site/Lanes', level: 'edit' }], 'Maker');
		await maker.engine.setDeviceMode('Site/Lanes', 'keep');
		await write(maker, { 'Site/Lanes/theirs/table.csv': 'salary,table\n' });
		expect(await seen('Site/Lanes/theirs/table.csv')).toBe(true);
	});

	test('places are found by whichever way leads to them, and renames there and back come to an end', () => {
		const db = bunSql();
		db.run('CREATE TABLE lanes (folder TEXT, base TEXT, person_id TEXT)');
		db.run('CREATE TABLE lane_places (folder TEXT, base TEXT, PRIMARY KEY (folder, base))');
		const add = (folder: string, base: string) => db.run("INSERT INTO lanes VALUES (?, ?, 'a')", folder, base);
		const lanes = new LanePlaces(db, new ReadAhead(db));
		const hides = (path: string, folder: string) => lanes.sees(path, { folders: [{ path: '', level: 'edit' }, { path: folder, level: 'hidden' }], hidden: [] }) === 'hidden';
		add('Site/Lanes/old', 'Site');
		add('Work/Lanes/new', 'Site/Lanes/old/draft');
		lanes.moved('a', 'Site/Lanes/old/draft', 'Site/Lanes/old/pay', () => true);
		for (const folder of ['Site/draft', 'Site/pay', 'Site/Lanes/old/pay']) expect([folder, hides('Work/Lanes/new/a.md', folder)]).toEqual([folder, true]);
		expect(hides('Work/Lanes/new/a.md', 'Site/else')).toBe(false);
		// Where such files lie: one range for a folder in another, and an accented letter in both ways it may be stored.
		add('site/lanes/OLD/Lanes/in it', 'Site/Lanes/old');
		add('Caf\u00e9/Lanes/x', 'Caf\u00e9');
		lanes.changed();
		const lies = (path: string) => lanes.standing().filter(({ start, end }) => pathKey(path, 'vault', '') >= start && pathKey(path, 'vault', '') < end).length;
		for (const path of ['Caf\u00e9/Lanes/x/a.md', 'cafe\u0301/Lanes/x/a.md', 'Site/Lanes/old/a.md', 'Site/lanes/Old/Lanes/in it/a.md', 'Work/Lanes/new/a.md']) expect([path, lies(path)]).toEqual([path, 1]);
		for (const path of ['Site/a.md', 'Site/Lanes/older/a.md', 'Work/a.md']) expect([path, lies(path)]).toEqual([path, 0]);

		// A base moved into its own lane, and names that go round.
		lanes.moved('a', 'Site', 'Work/Lanes/new/Site', () => true);
		const names = ['Work', 'Web', 'Page', 'Home'];
		for (let i = 0; i < 40; i++) lanes.moved('a', names[i % 4], names[(i + 1) % 4], () => true);
		expect(lanes.places('Work/Lanes/new/a.md').length).toBeLessThan(400);
	});
});

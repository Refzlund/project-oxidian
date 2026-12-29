import { afterEach, beforeEach, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder, type CommitOp } from '@oxidian/protocol';
import { AgentApi } from '@oxidian/sync-client';
import { commitAs, fileAt, joinAgent, makeAgent, renameOp, type AgentDevice } from './agent-harness';
import { online, World, type TestDevice } from './harness';

/**
 * A folder's Private mark, taken off or set, and the accesses of the other people here: each hears of what it gets by that and of what it
 * has to let go of, once it's so, and of nothing else.
 */
const LONG = 60_000;
const QUIET = LIMITS.loosenQuietMs;
const FOLDERS = ['Team', 'Open', 'Pics', 'Site'];

let world: World;
/** Whose folders they are. */
let laptop: TestDevice;
let guest: TestDevice;
let carl: TestDevice;

beforeEach(async () => {
	world = new World();
	laptop = await world.setup('Ada');
	await online(laptop);
	guest = await person('Guest');
	carl = await person('Carl');
	await before({ 'Open/plan.md': 'plan\n', 'Open/list.csv': 'a,1\n', 'Team/in.md': 'in\n' });
});
afterEach(() => world.stop());

const pass = (ms = QUIET + 1000) => world.server.advance(ms);
/** Files that lie there quietly, open to everybody who may have them, before anything is asked. */
async function before(files: Record<string, string>): Promise<void> {
	await write(laptop, files);
	// (A picture opens after the note that shows it.)
	for (let i = 0; i < 3; i++) {
		pass();
		await world.settle(1, false);
	}
}
const mark = (folder: string, level: 'hidden' | null) => laptop.engine.api.setPathSetting('folder', folder, level);
const sees = async (d: TestDevice) => (await d.engine.api.snapshot()).files.map((f) => f.path).sort();
const local = (d: TestDevice) => [...d.fs.files.keys()].filter((path) => !path.startsWith('.')).sort();
async function person(name: string): Promise<TestDevice> {
	const d = await world.join(await laptop.engine.api.invite('person'), name, name.toLowerCase(), name);
	await online(d);
	return d;
}
async function write(d: TestDevice, files: Record<string, string>): Promise<void> {
	for (const [path, text] of Object.entries(files)) d.fs.put(path, text);
	await d.engine.syncNow();
	await d.engine.syncNow();
}
async function move(d: TestDevice, from: string, to: string): Promise<void> {
	expect(await commitAs(world, d, await renameOp(d, from, to))).toMatchObject([{ ok: true }]);
	await world.settle(1, false);
}
async function accessOf(owner: TestDevice, folders = FOLDERS, name = `${owner.name}'s`): Promise<AgentDevice> {
	const reach: AgentFolder[] = folders.map((path) => ({ path, level: 'edit' }));
	const agent = await joinAgent(world, await makeAgent(owner, name, reach), folders);
	await world.settle(2, false);
	return agent;
}
const head = async () => (await laptop.engine.api.snapshot()).head;
/** What the log says to an access from there on: the files it names, and whether to compare. */
async function told(agent: AgentDevice, since: number): Promise<{ files: string[]; compare: boolean }> {
	const { entries, rescope } = await agent.engine.api.changes(since);
	return { files: entries.map((e) => ('file' in e ? e.file.path : e.fileId)), compare: rescope === true };
}
const NOTHING = { files: [], compare: false };
interface Inside {
	sql: { all(query: string, ...params: unknown[]): Partial<Record<string, unknown>>[] };
	agentPrivacy: { letGo?(): void; turningBeside(owner: string, folder: string): void };
}
/** The server's own database, and what works out what accesses get. */
const inside = () => world.server.core(world.vault) as unknown as Inside;
/** Everybody's disk holds what they may see, with nobody asked to look again. */
async function allHave(...devices: TestDevice[]): Promise<void> {
	await world.settle(3, false);
	for (const d of devices) expect([d.name, local(d)]).toEqual([d.name, await sees(d)]);
}

for (const [how, come, paths] of [
	['its owner moves there', () => move(laptop, 'Open/plan.md', 'Team/plan.md'), ['Team/plan.md']],
	['somebody else moves there', () => move(guest, 'Open/plan.md', 'Team/plan.md'), ['Team/plan.md']],
	['an access moves there', () => move(world.devices.find((d) => d.name === "Guest's")!, 'Open/plan.md', 'Team/plan.md'), ['Team/plan.md']],
	['its owner’s access moves there', () => move(world.devices.find((d) => d.name === "Ada's")!, 'Open/plan.md', 'Team/plan.md'), ['Team/plan.md']],
	['its owner makes there', () => write(laptop, { 'Team/new.md': 'new\n' }), ['Team/new.md']],
	['its owner’s access makes there', () => write(world.devices.find((d) => d.name === "Ada's")!, { 'Team/new.md': 'new\n' }), ['Team/new.md']],
	['its owner shares there', async () => laptop.engine.api.release((await fileAt(laptop, 'Team/in.md')).fileId), []],
	['its owner moves into a folder in it', () => move(laptop, 'Open/list.csv', 'Team/Sub/list.csv'), ['Team/Sub/list.csv']]
] as [string, () => Promise<unknown>, string[]][])
	test(`a file that ${how} while an opened folder waits comes to everybody’s accesses with the folder`, async () => {
		await mark('Team', 'hidden');
		const [hers, own] = [await accessOf(guest), await accessOf(laptop)];
		await mark('Team', null);
		pass(5000);
		await come();
		// (Its own first hold is over well before the folder’s wait.)
		pass(15_000);
		await world.settle(2, false);
		for (const path of [...paths, 'Team/in.md']) expect([path, (await sees(hers)).includes(path), local(hers).includes(path)]).toEqual([path, false, false]);
		pass();
		for (const path of [...paths, 'Team/in.md']) expect([path, (await sees(hers)).includes(path)]).toEqual([path, true]);
		await allHave(laptop, guest, carl, hers, own);
	}, LONG);

test('a picture elsewhere goes and comes with the note that shows it, also to an access that hasn’t got the folder', async () => {
	await before({ 'Pics/a.png': 'a picture', 'Open/shows.md': '![[a.png]]\n' });
	await mark('Team', 'hidden');
	const [hers, only] = [await accessOf(guest), await accessOf(guest, ['Pics'], 'Only pictures')];
	await mark('Team', null);
	await move(laptop, 'Open/shows.md', 'Team/shows.md');
	expect([await sees(only), await sees(guest)]).toEqual([[], ['Open/list.csv', 'Open/plan.md', 'Pics/a.png', 'Team/shows.md']]);
	await allHave(hers, only);
	const since = await head();
	pass();
	expect(await sees(only)).toEqual(['Pics/a.png']);
	expect(await told(only, since)).toEqual({ files: ['Pics/a.png'], compare: false });
	await allHave(guest, hers, only);
}, LONG);

/** Of two pictures of a name, one that Guest has by an open note, whatever becomes of `Team`; accesses go by the note in `Team` as well. */
const TWICE = { 'Pics/a.png': 'a picture', 'Site/Far/Off/a.png': 'another', 'Open/shows.md': '![[a.png]]\n', 'Team/shows.md': '![[Pics/a.png]]\n' };

test('a mark that is set takes from others’ accesses what their person goes on seeing, and gives it back once that is over', async () => {
	await before(TWICE);
	const only = await accessOf(guest, ['Pics'], 'Only pictures');
	expect(local(only)).toEqual(['Pics/a.png']);
	await mark('Team', 'hidden');
	expect([(await sees(guest)).includes('Pics/a.png'), await sees(only)]).toEqual([true, []]);
	await allHave(guest, only);

	await mark('Team', null);
	expect(await sees(only)).toEqual([]);
	await allHave(only);
	pass();
	expect(await sees(only)).toEqual(['Pics/a.png']);
	await allHave(guest, only);
}, LONG);

test('two folders whose waits are over at once: accesses of everybody hear of both', async () => {
	await before({ 'Pics/a.png': 'a picture', 'Pics/b.png': 'b picture', 'Site/x.md': 'x\n', 'Site/A/a.png': 'another', 'Site/B/b.png': 'another', 'Open/shows.md': '![[a.png]] ![[b.png]]\n', 'Team/shows.md': '![[Pics/a.png]]\n', 'Site/shows.md': '![[Pics/b.png]]\n' });
	await mark('Team', 'hidden');
	await mark('Site', 'hidden');
	const single = [await accessOf(guest, ['Team'], 'Team alone'), await accessOf(guest, ['Site'], 'Site alone')];
	const agents = [await accessOf(guest), await accessOf(carl), await accessOf(guest, ['Pics'], 'Guest’s pictures'), await accessOf(carl, ['Pics'], 'Carl’s pictures')];
	for (const agent of agents) expect(await sees(agent)).not.toContain('Pics/a.png');
	await mark('Team', null);
	await mark('Site', null);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	await move(laptop, 'Open/list.csv', 'Site/list.csv');
	await allHave(...agents);
	pass();
	for (const agent of agents.slice(0, 2)) for (const path of ['Site/list.csv', 'Team/plan.md', 'Pics/a.png', 'Pics/b.png']) expect(await sees(agent)).toContain(path);
	for (const agent of agents.slice(2)) expect(await sees(agent)).toEqual(['Pics/a.png', 'Pics/b.png']);
	expect(await sees(single[0]!)).toContain('Team/plan.md');
	expect(await sees(single[1]!)).toContain('Site/list.csv');
	await allHave(guest, carl, ...agents, ...single);
}, LONG);

test('so does a folder that is renamed to where such a note is, and takes its mark along', async () => {
	await before({ ...TWICE, 'Quiet/x.md': 'x\n' });
	await mark('Quiet', 'hidden');
	const only = await accessOf(guest, ['Pics'], 'Only pictures');
	expect(await commitAs(world, laptop, { op: 'folder', from: 'Quiet', to: 'Team', read: await head() }, await renameOp(laptop, 'Quiet/x.md', 'Team/x.md'))).toMatchObject([{ ok: true }, { ok: true }]);
	expect([(await sees(guest)).includes('Pics/a.png'), await sees(only)]).toEqual([true, []]);
	await allHave(guest, only);
}, LONG);

test('what lies in a lane goes and comes with the folder it stands for', async () => {
	await before({ 'Site/Pay/a.md': 'a\n', 'Site/b.md': 'b\n', 'Pics/a.png': 'a picture' });
	const own = await accessOf(laptop);
	const { folder } = await own.calls.openLane({ name: 'try', base: 'Site' });
	await before({ [`${folder}/Pay/new.md`]: '![[a.png]]\n', [`${folder}/c.md`]: 'c\n' });
	const [hers, only] = [await accessOf(guest, ['Site']), await accessOf(guest, ['Pics'], 'Only pictures')];
	const all = [`${folder}/Pay/new.md`, `${folder}/c.md`, 'Site/Pay/a.md', 'Site/b.md'].sort();
	expect([local(hers), local(only)]).toEqual([all, ['Pics/a.png']]);
	await mark('Site/Pay', 'hidden');
	expect([(await sees(guest)).includes(`${folder}/Pay/new.md`), await sees(hers), await sees(only)]).toEqual([true, [`${folder}/c.md`, 'Site/b.md'].sort(), []]);
	await allHave(guest, hers, only, own);
	await mark('Site/Pay', null);
	await allHave(hers, only);
	pass();
	expect([await sees(hers), await sees(only)]).toEqual([all, ['Pics/a.png']]);
	await allHave(guest, hers, only, own);
}, LONG);

test('so it does where an access moves a file out of a marked folder into one that is marked by that', async () => {
	await before({ 'Quiet/x.md': 'x\n', 'Site/b.md': 'b\n' });
	await mark('Quiet', 'hidden');
	const own = await joinAgent(world, await makeAgent(laptop, 'With all', ['Quiet', 'Site'].map((path) => ({ path, level: 'edit' })), { includePrivate: true }), ['Quiet', 'Site']);
	await world.settle(2, false);
	const { folder } = await own.calls.openLane({ name: 'try', base: 'Site' });
	await before({ [`${folder}/New/n.md`]: 'n\n' });
	const [hers, his] = [await accessOf(guest, ['Site']), await accessOf(laptop, ['Site'])];
	for (const d of [hers, his]) expect(local(d)).toEqual([`${folder}/New/n.md`, 'Site/b.md'].sort());
	await move(own, 'Quiet/x.md', 'Site/New/x.md');
	expect((await laptop.engine.api.pathSettings()).map((s) => s.target)).toContain('Site/New');
	for (const d of [hers, his]) expect(await sees(d)).toEqual(['Site/b.md']);
	await allHave(guest, hers, his, own);
}, LONG);

test('so it does where the lane’s folder is spelled with one accent apart from its letter, and one not', async () => {
	await before({ 'Caf\u00e9/a.md': 'a\n', 'Site/b.md': 'b\n' });
	const made = await makeAgent(laptop, 'Worker', [{ path: 'Caf\u00e9', level: 'edit' }, { path: 'Site', level: 'read' }]);
	const worker = await joinAgent(world, made, ['Caf\u00e9', 'Site']);
	await world.settle(2, false);
	const { folder } = await worker.calls.openLane({ name: 'r\u00e9d', base: 'Site' });
	expect(folder).toStartWith('Caf\u00e9/Lanes/r\u00e9d');
	await before({ [`${folder}/New/new.md`]: 'n\n' });
	await new AgentApi(laptop.engine.api).end(made.agent.agentId);
	const there = (await sees(laptop)).filter((path) => path.startsWith('Caf\u00e9/'));
	const to = (path: string) => path.replace('Caf\u00e9', 'Cafe\u0301');
	const moves = await Promise.all(there.map((path) => renameOp(laptop, path, to(path))));
	expect((await commitAs(world, laptop, { op: 'folder', from: 'Caf\u00e9', to: 'Cafe\u0301', read: await head() }, ...moves)).every((r) => r.ok)).toBe(true);
	pass();
	const hers = await accessOf(guest, ['Caf\u00e9', 'Site']);
	const lies = to(`${folder}/New/new.md`);
	expect(await sees(hers)).toContain(lies);
	const since = await head();
	await mark('Site/New', 'hidden');
	expect([(await sees(guest)).includes(lies), (await sees(hers)).includes(lies), await told(hers, since)]).toEqual([true, false, { files: [], compare: true }]);
}, LONG);

test('an access that gets nothing by it, and loses nothing, isn’t told: not that a folder was closed, nor that one opened', async () => {
	await before({ 'Pics/a.png': 'a picture', 'Open/shows.md': '![[a.png]]\n', 'Team/shows.md': '![[a.png]]\n', 'Pics/b.png': 'another', 'Team/b.md': '![[b.png]]\n' });
	await laptop.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team") || file.name == "b.png"', who: [carl.info.personId], level: 'hidden' }]);
	pass();
	const quiet = [await accessOf(carl), await accessOf(carl, ['Team'], 'Carl’s Team'), await accessOf(guest, ['Open', 'Site'], 'Elsewhere')];
	const heard = async (since: number) => Promise.all(quiet.map((agent) => told(agent, since)));
	const none = quiet.map(() => NOTHING);
	expect(await sees(quiet[0])).toEqual(['Open/list.csv', 'Open/plan.md', 'Open/shows.md', 'Pics/a.png']);

	const start = await head();
	await mark('Team', 'hidden');
	await world.settle(1, false);
	expect(await heard(start)).toEqual(none);
	await mark('Team', null);
	await write(laptop, { 'Team/new.md': 'new\n' });
	pass();
	await world.settle(1, false);
	expect(await sees(guest)).toContain('Team/new.md');
	expect(await heard(start)).toEqual(none);
	expect(await sees(quiet[1])).toEqual([]);
}, LONG);

test('marked again meanwhile it stays closed, and the end of the first wait says nothing; nor does a folder in it that keeps its own mark', async () => {
	await before({ 'Team/Sub/x.md': 'x\n' });
	await mark('Team', 'hidden');
	await mark('Team/Sub', 'hidden');
	const hers = await accessOf(guest);
	await mark('Team', null);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	await mark('Team', 'hidden');
	await allHave(guest, hers);
	const closed = await head();
	pass();
	expect(await told(hers, closed)).toEqual(NOTHING);
	expect(await sees(hers)).toEqual(['Open/list.csv']);

	await mark('Team', null);
	await move(laptop, 'Open/list.csv', 'Team/Sub/list.csv');
	pass();
	expect(await sees(hers)).toEqual(['Team/in.md', 'Team/plan.md']);
	await allHave(guest, hers);
	// (And once that one is opened as well.)
	const sub = await head();
	await mark('Team/Sub', null);
	expect(await told(hers, sub)).toEqual(NOTHING);
	pass();
	expect(await sees(hers)).toEqual(['Team/Sub/list.csv', 'Team/Sub/x.md', 'Team/in.md', 'Team/plan.md']);
	await allHave(guest, hers);
}, LONG);

test('a mark on a file alone, and a file moved out of a folder that waits, are told to everybody’s accesses too', async () => {
	await before({ ...TWICE, 'Team/out.md': 'out\n' });
	const [hers, only] = [await accessOf(guest), await accessOf(guest, ['Pics'], 'Only pictures')];
	const { fileId } = await fileAt(laptop, 'Team/shows.md');
	await laptop.engine.api.setPathSetting('file', fileId, 'hidden');
	expect(await sees(only)).toEqual([]);
	await allHave(guest, hers, only);
	await laptop.engine.api.setPathSetting('file', fileId, null);
	pass();
	expect(await sees(only)).toEqual(['Pics/a.png']);
	await allHave(guest, hers, only);

	await mark('Team', 'hidden');
	await mark('Team', null);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	await move(laptop, 'Team/plan.md', 'Open/plan.md');
	await move(laptop, 'Team/out.md', 'Open/out.md');
	await allHave(hers);
	expect(await sees(hers)).not.toContain('Open/plan.md');
	pass();
	expect(await sees(hers)).toEqual(expect.arrayContaining(['Open/out.md', 'Open/plan.md']));
	await allHave(guest, hers, only);
}, LONG);

test('what opens with its folder is told as people hear of it, file by file; only what they had all the while has an access compare', async () => {
	await mark('Team', 'hidden');
	const [hers, own] = [await accessOf(guest), await accessOf(laptop)];
	const first = await head();
	await mark('Team', null);
	pass();
	expect(await told(hers, first)).toEqual({ files: ['Team/in.md'], compare: false });
	await allHave(guest, hers, own);

	await mark('Team', 'hidden');
	await mark('Team', null);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	const second = await head();
	pass();
	expect(await told(hers, second)).toEqual({ files: ['Team/in.md'], compare: true });
	await allHave(guest, hers, own);
}, LONG);

test('a file that one person gets only then, and another had all the while, comes to the access of that other', async () => {
	// (Guest keeps Carl from that folder too: else what he lacks there is kept from Guest's accesses.)
	for (const d of [laptop, guest]) await d.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Open")', who: [carl.info.personId], level: 'hidden' }]);
	pass();
	await mark('Team', 'hidden');
	const hers = await accessOf(guest);
	expect(local(hers)).toEqual(['Open/list.csv', 'Open/plan.md']);
	await mark('Team', null);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	expect([(await sees(guest)).includes('Team/plan.md'), await sees(carl)]).toEqual([true, []]);
	pass();
	expect([await sees(hers), await sees(carl)]).toEqual([['Open/list.csv', 'Team/in.md', 'Team/plan.md'], ['Team/in.md', 'Team/plan.md']]);
	await allHave(guest, carl, hers);
}, LONG);

test('the end of a wait asks no more of the database for each access, nor for each file, and still finds the one file an access gets', async () => {
	// (More than are asked about at once.)
	const names = [...Array.from({ length: 120 }, (_, i) => `Open/a ${i}.csv`), 'Open/z.md'];
	const inTeam = (name: string) => name.replace('Open', 'Team');
	const moveAll = async (from: string[], to: string[]) => {
		const { files, head: read } = await laptop.engine.api.snapshot();
		const ops = from.map((path, i): CommitOp => {
			const { fileId, version } = files.find((f) => f.path === path)!;
			return { op: 'rename', fileId, base: version, to: to[i]!, read };
		});
		expect((await commitAs(world, laptop, ...ops)).every((r) => r.ok)).toBe(true);
	};
	await before(Object.fromEntries(names.map((name) => [name, `${name}\n`])));
	const hers = await accessOf(guest);
	/** The mark is set and taken off, the files come in meanwhile, and the wait ends: how often that end asks, and what it tells. */
	const end = async (come: string[]): Promise<{ asked: number; compare: boolean }> => {
		await mark('Team', 'hidden');
		await mark('Team', null);
		await moveAll(come, come.map(inTeam));
		const since = await head();
		const { sql, agentPrivacy } = inside();
		const [all, letGo] = [sql.all, agentPrivacy.letGo!];
		let count = 0;
		let asked = 0;
		sql.all = (...args) => (count++, all(...args));
		agentPrivacy.letGo = () => {
			const from = count;
			letGo.call(agentPrivacy);
			asked = Math.max(asked, count - from);
		};
		pass();
		sql.all = all;
		delete agentPrivacy.letGo;
		const { compare } = await told(hers, since);
		await moveAll(come.map(inTeam), come);
		return { asked, compare };
	};
	const ends = [await end(names)];
	// Carl doesn’t get these by what they are called, so wherever they lie they’re kept from Guest’s accesses.
	await laptop.engine.api.setRules([{ id: 'r', filter: 'file.ext == "csv"', who: [carl.info.personId], level: 'hidden' }]);
	pass();
	ends.push(await end(names.slice(0, -1)), await end(names));
	for (let i = 0; i < 4; i++) await accessOf(guest, FOLDERS, `More ${i}`);
	ends.push(await end(names));
	expect(ends.map(({ compare }) => compare)).toEqual([true, false, true, true]);
	expect(Math.max(...ends.map(({ asked }) => asked))).toBeLessThan(names.length);
}, LONG);

test('each access hears of what it gets itself, where one folder gives it to one person’s and another folder to another’s', async () => {
	await before({ 'Open/a.csv': 'a,1\n', 'Open/b.csv': 'b,1\n', 'Open/c.md': 'c\n' });
	const dora = await person('Dora');
	const gone = await person('Gone');
	await laptop.engine.api.removePerson(gone.info.personId);
	// Carl doesn’t get tables. A new file of Guest’s in Team/B he wouldn’t either, so there it’s kept from Guest’s accesses no more.
	await laptop.engine.api.setRules([{ id: 'r', filter: 'file.ext == "csv"', who: [carl.info.personId], level: 'hidden' }]);
	await guest.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Team/B")', who: [carl.info.personId], level: 'hidden' }]);
	pass();
	await mark('Team', 'hidden');
	const hers = await accessOf(dora);
	const his = await accessOf(guest, ['Team/A', 'Team/B']);
	await mark('Team', null);
	await move(laptop, 'Open/a.csv', 'Team/A/a.csv');
	await move(laptop, 'Open/b.csv', 'Team/B/b.csv');
	await move(laptop, 'Open/c.md', 'Team/C/c.md');
	const since = await head();
	pass();
	expect([await sees(hers), await sees(his)]).toEqual([['Open/plan.md', 'Team/C/c.md', 'Team/in.md'], ['Team/B/b.csv']]);
	expect([(await told(hers, since)).compare, (await told(his, since)).compare]).toEqual([true, true]);
	await allHave(guest, dora, hers, his);
}, LONG);

test('who only waits for a file keeps it from no access', async () => {
	for (const d of [laptop, guest]) await d.engine.api.setRules([{ id: 'r', filter: 'file.inFolder("Open")', who: [carl.info.personId], level: 'hidden' }]);
	pass();
	await mark('Team', 'hidden');
	await mark('Team', null);
	pass(10_000);
	await move(laptop, 'Open/plan.md', 'Team/plan.md');
	const hers = await accessOf(guest);
	const since = await head();
	pass(21_000);
	expect([(await sees(carl)).includes('Team/plan.md'), (await told(hers, since)).compare]).toEqual([false, true]);
	await allHave(guest, hers);
	expect(local(hers)).toContain('Team/plan.md');
}, LONG);

test('where a lane stands for a marked folder, only the files in lanes are looked through for it', async () => {
	await before({ 'Site/Pay/a.md': 'a\n', ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Open/${i}.md`, `${i}\n`])) });
	const { folder } = await (await accessOf(laptop)).calls.openLane({ name: 'try', base: 'Site' });
	await before({ [`${folder}/Pay/new.md`]: 'n\n', [`${folder}/c.md`]: 'c\n' });
	const hers = await accessOf(guest, ['Site']);
	const { sql, agentPrivacy } = inside();
	const { all } = sql;
	const files = new Set<string>();
	sql.all = (...args) => {
		const rows = all(...args);
		for (const row of rows) if (row.file_id && typeof row.path === 'string') files.add(row.path);
		return rows;
	};
	agentPrivacy.turningBeside(laptop.info.personId, 'Site/Pay');
	sql.all = all;
	expect([...files].sort()).toEqual([`${folder}/Pay/new.md`, `${folder}/c.md`, 'Site/Pay/a.md'].sort());
	await mark('Site/Pay', 'hidden');
	await allHave(guest, hers);
	expect(await sees(hers)).toEqual([`${folder}/c.md`]);
}, LONG);

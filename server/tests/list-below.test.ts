import { afterAll, describe, expect, test } from 'bun:test';
import { LIMITS, type AgentFolder, type CommitOp, type FileMeta, type Principal, type RuleInput } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf, raw, rawAs } from './agent-harness';
import { online, World } from './harness';
import { PRIVATE, updatedVault } from './updated-vault';

/**
 * The list of what is at some paths or below them (`GET snapshot?below=`) is the whole list without the rest of it, for everybody.
 */

/** Numbers that look random, the same each time for a seed. */
function numbers(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

// (Names that differ by the letter after the folder's, and the same ones in other letters and in the other Unicode form.)
const FOLDERS = ['', 'One/', 'one/', 'One/Two/', 'One/Two/Three/', 'One Two/', 'One0/', 'One./', 'Two/', 'É/', 'É/'.normalize('NFD'), 'İ/', 'One/.scratch/', '.tools/'];
const NOTES = ['Plan.md', 'PLAN.md', 'Plan (Basia).md', 'Plan (Arthur).md', 'Été.md', 'Été.md'.normalize('NFD')];
const PICTURES = ['p.png', 'P.png', 'One', 'p.png.txt'];
const OWN = ['.obsidian/workspace.json', '.obsidian/appearance.json', '.obsidian/hotkeys.json', '.obsidian/snippets/a.css', '.obsidian/plugins/dataview/data.json'];
const HEADS = ['', '', '', PRIVATE, '---\ntags: [hush]\n---\n', '---\nPrivate: tr'];
const REACHES: AgentFolder[][] = [
	[{ path: '', level: 'edit' }],
	[{ path: '', level: 'read' }, { path: 'One', level: 'edit' }],
	[{ path: '', level: 'edit' }, { path: 'One/Two', level: 'hidden' }],
	[{ path: 'One/Two', level: 'edit' }, { path: 'É', level: 'read' }]
];
const RULES = ['file.inFolder("One")', 'file.hasTag("hush")', 'file.ext == "png"'];

/** What the random vaults came to, to be sure that there was something to compare. */
const seen = { asked: 0, files: 0, left: 0, elsewhere: 0, own: 0 };

/** A path is one of these or below one, in any letter case: what the question says. */
const isBelow = (path: string, tops: readonly string[]) => tops.some((top) => top === '' || path.toLowerCase() === top.toLowerCase() || path.toLowerCase().startsWith(`${top.toLowerCase()}/`));

/** A random vault of two or three people and some accesses, with files made, moved, marked, shared and deleted; and everybody's questions about it. */
function compare(seed: number): void {
	const random = numbers(seed);
	const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
	const chance = (p: number) => random() < p;
	const some = <T>(most: number, make: () => T) => Array.from({ length: 1 + Math.floor(random() * most) }, make);
	let now = 1_800_000_000_000;
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => now });
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const arthur = as(core.setup('Arthur', 'Laptop', 'A'));
	const people = [arthur, ...['Basia', 'Carl'].slice(0, 1 + (seed % 2)).map((name) => as(core.claim(core.invite(arthur, 'person'), name, name, name)))];
	const agents: Principal[] = [];
	const wait = (ms: number) => {
		now += ms;
		core.tick();
	};
	let made = 0;
	const content = () => ({ hash: `content ${made}`, size: 3, mtime: 1, chunks: [{ hash: `chunk ${made++}`, size: 3 }] });
	const create = (): CommitOp => {
		if (chance(0.6)) return { op: 'note', path: pick(FOLDERS) + pick(NOTES), update: noteOf(`${pick(HEADS)}![[${pick(PICTURES)}]]\n`), mtime: 1 };
		return { op: 'put', path: chance(0.3) ? pick(OWN) : pick(FOLDERS) + pick(PICTURES), base: null, ...content() };
	};
	const commit = (by: Principal, ops: CommitOp[]) => {
		for (const op of ops) if (op.op === 'put') for (const { hash, size } of op.chunks) core.chunkPresent(by, hash, size);
		core.commit(by, ops, []);
	};
	const change = (by: Principal) => {
		const files = core.snapshot(by).files;
		if (!files.length) return;
		const { fileId, version: base, kind, path } = pick(files);
		if (chance(0.3)) return commit(by, [{ op: 'delete', fileId, base }]);
		if (chance(0.3)) return core.setPathSetting(by, 'file', fileId, 'hidden');
		if (!path.startsWith('.obsidian/')) commit(by, [{ op: 'rename', fileId, base, to: pick(FOLDERS) + pick(kind === 'note' ? NOTES : PICTURES) }]);
	};
	const agent = (owner: Principal) => {
		const request = { name: `Access ${agents.length}`, folders: pick(REACHES), includePrivate: chance(0.5), hidden: chance(0.5) ? ['One/.scratch'] : [], hiddenExact: false, days: 30 };
		const { agentId } = core.agentCreate(owner, request, `key ${agents.length}`);
		agents.push({ vault: 'v', ...core.agentSignIn(agentId, `key ${agents.length}`, { name: 'cloud', hidden: true }) });
	};
	/** One that is refused, as it would be to anybody, changes nothing. */
	const tried = (run: () => unknown) => {
		try {
			run();
		} catch (error) {
			if (!('code' in (error as object))) throw error;
		}
	};

	for (const by of people) for (const _ of some(12, () => 0)) tried(() => commit(by, [create()]));
	wait(31_000);
	agent(arthur);
	agent(pick(people));
	if (chance(0.5)) tried(() => core.setRules(pick(people), [{ id: 'r', filter: pick(RULES), who: 'everyone', level: pick(['hidden', 'read'] as const) } as RuleInput]));
	if (chance(0.5)) tried(() => core.setPathSetting(pick(people), 'folder', pick(['One', 'One/Two', 'É']), 'hidden'));
	const letters = (path: string) => (chance(0.2) ? path.toUpperCase() : chance(0.2) ? path.toLowerCase() : path);
	const folders = [...FOLDERS.filter(Boolean).map((folder) => folder.slice(0, -1)), '.obsidian', '.obsidian/plugins', 'Nowhere', 'On'];
	const questions = (by: Principal) => {
		const rows = sql.all<{ file_id: string; path: string; scope: string }>('SELECT file_id, path, scope FROM files WHERE deleted = 0');
		const byId = new Map(rows.map((row) => [row.file_id, row]));
		let paths = some(3, () => letters(pick(folders)));
		const ask = () => {
			const first = core.snapshot(by, paths);
			// (Twice: the first closed file that an access is given opens to it what waits, also what stands before that one in the list.)
			core.snapshot(by);
			const whole = core.snapshot(by);
			const asked = core.snapshot(by, paths);
			const says = [seed, paths];
			const files = whole.files.filter((file) => isBelow(file.path, paths));
			expect([...says, asked]).toEqual([...says, { ...whole, files, ...(paths.includes('') ? {} : { below: true }) }]);
			// Asked before the whole list was: the same, but for what waits until an access was given a closed file (`AgentMade.gives`).
			const missing = files.filter((file) => !first.files.some((one) => one.fileId === file.fileId));
			if (!core.people.authorize(by).agent?.includePrivate) expect([...says, first]).toEqual([...says, asked]);
			else expect([...says, first.files, first.head]).toEqual([...says, files.filter((file) => !missing.includes(file)), asked.head]);
			for (const { fileId } of missing) expect([...says, sql.all('SELECT 1 FROM files WHERE file_id = ? AND created > ?', fileId, now - 31_000).length]).toEqual([...says, 1]);
			seen.asked++;
			seen.files += files.length;
			seen.left += whole.files.length - files.length;
			seen.elsewhere += files.filter((file) => byId.get(file.fileId)!.path !== file.path).length;
			seen.own += files.filter((file) => byId.get(file.fileId)!.scope === 'person').length;
			return whole.files;
		};
		const there = ask();
		// And files by their own names: as this reader is shown them, and as they're called where they are.
		if (there.length) paths = some(3, () => letters(chance(0.5) ? pick(there).path : chance(0.3) ? pick(folders) : pick(rows).path));
		if (chance(0.1)) paths.push('');
		ask();
	};

	for (let round = 0; round < 4; round++) {
		if (chance(0.5)) wait(31_000);
		for (const _ of some(6, () => 0)) tried(() => change(pick([...people, ...agents])));
		if (chance(0.5)) wait(31_000);
		for (const _ of some(4, () => 0)) tried(() => commit(pick([...people, ...agents]), [create()]));
		if (chance(0.3)) wait(2000);
		if (chance(0.3)) agent(pick(people));
		for (const by of [...people, ...agents]) questions(by);
	}
}

/** More of them: `SEEDS=2000 bun test --timeout 3600000 tests/list-below.test.ts`. `FROM`: the first one. */
const SEEDS = Number(process.env.SEEDS ?? 50);
const FROM = Number(process.env.FROM ?? 1);

test('the list of some paths is the whole list without the rest, for everybody, in random vaults', () => {
	for (let seed = FROM; seed < FROM + SEEDS; seed++) compare(seed);
	if (process.env.SEEDS) console.log(seen);
	for (const count of [seen.files, seen.left]) expect(count).toBeGreaterThan(SEEDS * 10);
	for (const count of [seen.elsewhere, seen.own]) expect(count).toBeGreaterThan(SEEDS / 10);
}, 3_600_000);

test('a new file waits for an access with Private files that was given no closed one yet, and is in the list once it was', () => {
	const v = updatedVault();
	v.put({ 'Closed/diary.md': PRIVATE, 'New/old.md': 'old\n' });
	const request = { folders: [{ path: '', level: 'edit' as const }], includePrivate: true, hidden: [], hiddenExact: false, days: 30 };
	const [asksAtOnce, asksLater] = ['One', 'Two'].map((name): Principal => {
		const { agentId } = v.core.agentCreate(v.arthur, { ...request, name }, name);
		return { vault: 'v', ...v.core.agentSignIn(agentId, name, { name: 'cloud' }) };
	});
	v.add({ 'New/new.md': 'new\n' });
	const list = (who: Principal, paths?: string[]) => v.core.snapshot(who, paths).files.map((file) => file.path);
	expect(list(asksAtOnce, ['New'])).toEqual(['New/old.md']);
	expect(list(asksAtOnce)).toEqual(['Closed/diary.md', 'New/new.md', 'New/old.md']);
	expect(list(asksAtOnce, ['New'])).toEqual(['New/new.md', 'New/old.md']);
	v.wait();
	expect(list(asksLater, ['New'])).toEqual(['New/new.md', 'New/old.md']);
});

test('a file that is shown with its owner\'s name is found by that name, also in Greek capitals', () => {
	const v = updatedVault();
	const both = ['Site/ΟΔΟΣ.md', 'Site/Plan.md'];
	for (const who of [v.arthur, v.basia!]) v.core.commit(who, both.map((path) => ({ op: 'note', path, update: noteOf(`by ${who.person}\n`), mtime: 1 }) satisfies CommitOp), []);
	v.wait();
	for (const who of [v.arthur, v.basia!, v.agent('Access')]) {
		const shown = v.core.snapshot(who).files.map((file) => file.path).filter((path) => path.startsWith('Site/'));
		expect(shown.filter((path) => path.includes('('))).toHaveLength(2);
		for (const path of shown) expect([path, v.core.snapshot(who, [path]).files.map((file) => file.path)]).toEqual([path, [path]]);
	}
});

test('the files come in the order of the whole list, whatever letters they begin with', () => {
	const v = updatedVault();
	v.put({ 'One/\u{1f600}.md': 'a\n', 'One/\uff21.md': 'b\n', 'One/z.md': 'c\n' });
	const files = v.core.snapshot(v.arthur).files.map((file) => file.path);
	expect(v.core.snapshot(v.arthur, ['One']).files.map((file) => file.path)).toEqual(files.filter((path) => path.startsWith('One/')));
});

test('nothing is read of the files elsewhere, however a path is written and how often it is named', () => {
	const v = updatedVault();
	v.put(Object.assign({}, ...Array.from({ length: 100 }, (_, i) => ({ [`Else/${i}.png`]: `PNG ${i}` }))));
	v.put({ 'One/Two/a.md': 'a\n', 'One/b.png': 'b', 'One.md': 'one\n', 'One Two/c.md': 'c\n' });
	const { files } = (v.core as unknown as { files: { sql: { all(query: string, ...params: unknown[]): unknown[] } } });
	const all = files.sql.all;
	const read = (who: Principal, paths: string[]) => {
		let rows = 0;
		files.sql.all = function (query, ...params) {
			const got = all.call(this, query, ...params);
			if (query.startsWith('SELECT * FROM files')) rows += got.length;
			return got;
		};
		try {
			return [v.core.snapshot(who, paths).files.map((file) => file.path), rows];
		} finally {
			files.sql.all = all;
		}
	};
	for (const who of [v.arthur, v.basia!, v.agent('Access')]) {
		for (const paths of [['One'], ['ONE', 'one'], ['One', 'One/Two', 'one/two/a.md']]) expect(read(who, paths)).toEqual([['One/b.png', 'One/Two/a.md'], 2]);
		expect(read(who, ['One/Two', 'One.md'])).toEqual([['One.md', 'One/Two/a.md'], 2]);
		expect(read(who, ['Nowhere', 'One/b'])).toEqual([[], 0]);
	}
});

describe('as a device asks for it', () => {
	const world = new World();
	afterAll(() => world.stop());
	const device = (async () => {
		const laptop = await world.setup('Arthur');
		await online(laptop);
		for (const [path, text] of Object.entries({ 'One/a.md': 'a\n', 'One/b & c.txt': 'b', 'Two/d.md': 'd\n' })) laptop.fs.put(path, text);
		await world.settle(2);
		return laptop;
	})();
	const list = async (question: string) => rawAs(world, await device, 'GET', `snapshot${question}`);
	const paths = (answer: { body: { files: FileMeta[] } }) => answer.body.files.map((file) => file.path).sort();

	test('of one path, and of several', async () => {
		const { files, head } = (await list('')).body;
		expect((await list('?below=one')).body).toEqual({ files: files.filter((file: FileMeta) => file.path.startsWith('One/')), head, below: true });
		expect(paths(await list(`?below=${encodeURIComponent('One/b & c.txt')}&below=Two`))).toEqual(['One/b & c.txt', 'Two/d.md']);
	});

	test('of everything, as by a device that doesn\'t know the question', async () => {
		const whole = await list('');
		expect(paths(whole)).toEqual(['One/a.md', 'One/b & c.txt', 'Two/d.md']);
		expect(Object.keys(whole.body).sort()).toEqual(['files', 'head']);
		for (const question of ['?below=', '?below=One&below=']) expect(await list(question)).toEqual(whole);
	});

	test('of what is no path, or of too many', async () => {
		for (const bad of ['?below=/One', '?below=One/', '?below=One//a.md', '?below=One&below=..', `?below=${'a'.repeat(1025)}`]) expect([bad, await list(bad)]).toEqual([bad, { status: 400, body: { error: 'bad-request' } }]);
		const many = (count: number) => `?${Array.from({ length: count }, (_, i) => `below=${i}`).join('&')}`;
		expect((await list(many(LIMITS.belowMost))).body.files).toEqual([]);
		expect((await list(many(LIMITS.belowMost + 1))).status).toBe(400);
		expect((await raw(world, null, 'GET', 'snapshot?below=One')).status).toBe(401);
	});
});

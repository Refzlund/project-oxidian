import { afterEach, describe, expect, test } from 'bun:test';
import type { CommitOp } from '@oxidian/protocol';
import { Api, claimInvite, generateKeys, keysFrom } from '@oxidian/sync-client';
import { AGENT_METHODS } from '../src/core/rpc';
import type { Sql } from '../src/core/sql';
import { textHash } from '../src/core/text-hash';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { joinAgent, makeAgent, noteOf } from './agent-harness';
import { offline, online, World, type TestDevice } from './harness';

/** The question about Private folders with nothing in them. */
let world: World;
let anna: TestDevice;
let ben: TestDevice;

const DIARY = { 'Diary/1.md': 'plum on Monday, and a walk by the sea\n', 'Diary/2.csv': 'plum;anvil;the numbers of this week\n', 'Diary/2024/3.md': 'plum of last year, and what came of it\n' } as const;
const put = (files: Record<string, string>, d = anna) => Object.entries(files).forEach(([path, text]) => d.fs.put(path, text));
const hide = (folder: string, level: 'hidden' | null = 'hidden') => anna.engine.api.setPathSetting('folder', folder, level);
const asked = async (d = anna) => (await d.engine.api.lookBack()).map(({ folder, now }) => ({ folder, now }));
const core = () => world.server.core(world.vault);
const line = (about: string) => `${about}, in a line that is long enough to say which file it is\n`;
const days = (n: number, folder = 'Diary') => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/${i}.md`, line(`day ${i}`)]));
const renamed = (from: string, to: string) => (path: string, text: string): [string, string][] => [[path.replace(from, to), text]];

async function start(files: Record<string, string>): Promise<void> {
	world = new World();
	anna = await world.setup('Anna');
	await online(anna);
	ben = await world.join(await anna.engine.api.invite('person'), 'Ben', "Ben's laptop", 'Ben');
	await online(ben);
	put({ 'Open/a.md': 'for everybody to read\n', ...files });
	await world.settle();
}
afterEach(() => world.stop());

/**
 * Files deleted, and new ones under other names, without anything told of a move.
 * @param isSeen - the server may recognise them by itself (left-closed.ts)
 */
async function anew(to: (path: string, text: string) => [path: string, text: string][], folder = 'Diary/', isSeen = false): Promise<TestDevice> {
	const { leftClosed } = core().sharing;
	if (!isSeen) Object.assign(leftClosed, { leaves: () => {}, arrives: () => {} });
	const files = (await anna.engine.api.snapshot()).files.filter((f) => !f.deleted && f.path.startsWith(folder) && f.owner === anna.info.personId);
	const texts = files.map((f) => [f.path, anna.fs.text(f.path)!] as const);
	await offline(anna);
	for (const [path] of texts) anna.fs.files.delete(path);
	const other = await world.join(await anna.engine.api.invite('device'), 'Anna', "Anna's PC");
	await other.engine.api.commit(files.map((f): CommitOp => ({ op: 'delete', fileId: f.fileId, base: f.version })));
	for (const [path, text] of texts) for (const now of to(path, text)) other.fs.put(...now);
	await online(other);
	await world.settle();
	return other;
}

test('a folder with another name: it’s named, and nothing changes by asking', async () => {
	await start(DIARY);
	await hide('Diary');
	expect(await asked()).toEqual([]);
	await anew((path, text) => [[path.replace('Diary/', 'Journal/'), path.endsWith('1.md') ? `${text}and on Tuesday\n` : text]]);
	expect(await asked()).toEqual([{ folder: 'Diary', now: 'Journal' }]);
	// (With those of its files that it was found by.)
	const known = new Map((await ben.engine.api.snapshot()).files.map((f) => [f.fileId, f.path]));
	expect((await anna.engine.api.lookBack())[0].files.map((id) => known.get(id)).sort()).toEqual(['Journal/2.csv', 'Journal/2024/3.md']);
	expect((await anna.engine.api.pathSettings()).map((mark) => mark.target)).toEqual(['Diary']);
	await hide('Journal');
	expect(await asked()).toEqual([]);
});

test('a folder that is deleted: there is no new one to name', async () => {
	await start(DIARY);
	await hide('Diary');
	await anew(() => []);
	expect(await asked()).toEqual([{ folder: 'Diary', now: null }]);
});

test('the outermost of two marks, and the folder above it that has another name', async () => {
	await start({ 'Life/Diary/1.md': DIARY['Diary/1.md'], 'Life/Diary/2024/2.csv': DIARY['Diary/2.csv'], 'Life/b.md': 'for everybody, about the garden\n' });
	await hide('Life/Diary');
	await hide('Life/Diary/2024');
	await anew(renamed('Life/', 'Past/'), 'Life/');
	expect(await asked()).toEqual([{ folder: 'Life/Diary', now: 'Past/Diary' }]);
});

test('one that has files, or never had any, isn’t asked about', async () => {
	await start({ ...DIARY, 'Work/a.md': line('work'), 'Work/b.csv': line('more') });
	for (const folder of ['Diary', 'Work', 'Later']) await hide(folder);
	await anew(renamed('Work/', 'Job/'), 'Work/');
	expect(await asked()).toEqual([{ folder: 'Work', now: 'Job' }]);
});

describe('who is asked, and of what', () => {
	test('each person of their own folders and files, whatever others have', async () => {
		await start(days(3));
		const bens = { ...days(3, 'Common'), ...days(3, 'Kept'), 'Later/his.md': line('his') };
		put(bens, ben);
		await ben.engine.api.setPathSetting('folder', 'Kept', 'hidden');
		for (const folder of ['Diary', 'Later']) await hide(folder);
		await world.settle();
		expect(await asked()).toEqual([]);
		ben.fs.files.delete('Later/his.md');
		await anew(() => []);
		// (Nothing of hers has another place. That his hold the same, and that he deleted one in “Later”, isn't hers to hear.)
		expect(await asked()).toEqual([{ folder: 'Diary', now: null }]);
		expect(await asked(ben)).toEqual([]);
	});

	test('a file of somebody else’s in the old folder or in the new one counts only where the person sees it', async () => {
		await start(days(3));
		await hide('Diary');
		await anew(renamed('Diary/', 'Journal/'));
		const his = async (path: string, level: 'hidden' | null) => {
			const { fileId } = (await ben.engine.api.snapshot()).files.find((f) => f.path === path)!;
			await ben.engine.api.setPathSetting('file', fileId, level);
			await world.settle();
		};
		// (Made long before hers went there, for all that the server knows.)
		put({ 'Journal/his.md': line('his'), 'Diary/his.md': line('his too') }, ben);
		await world.settle();
		(core() as unknown as { sql: Sql }).sql.run("UPDATE files SET created = 1 WHERE path LIKE '%/his.md'");
		await his('Journal/his.md', 'hidden');
		await his('Diary/his.md', 'hidden');
		expect(await asked()).toEqual([{ folder: 'Diary', now: 'Journal' }]);
		await his('Journal/his.md', null);
		expect(await asked()).toEqual([{ folder: 'Diary', now: null }]);
		await his('Diary/his.md', null);
		expect(await asked()).toEqual([]);
	});

	test('no AI access, by either of the two checks', async () => {
		await start(DIARY);
		const access = await joinAgent(world, await makeAgent(anna, 'Claude', [{ path: '', level: 'edit' }]));
		const refused = await asked(access).catch((e: Error) => (e as { code?: string }).code);
		expect(refused).toBe('forbidden');
		expect(AGENT_METHODS.has('lookBack')).toBe(false);
		expect(() => core().lookBack({ vault: world.vault, person: anna.info.personId, device: access.info.deviceId })).toThrow('allowed');
	});

	test('no phone with a limited key', async () => {
		await start(DIARY);
		const keys = keysFrom(await generateKeys());
		const info = await claimInvite(fetch, world.server.url, world.vault, { code: await anna.engine.api.invite('widget', false, ['Diary']), deviceName: 'Phone' }, keys);
		const phone = new Api(fetch, info, keys, Date.now);
		expect(await phone.lookBack().catch((e: Error) => (e as { code?: string }).code)).toBe('forbidden');
	});
});

describe('a folder is named by most of what was in the old one', () => {
	const now = async () => (await asked()).map((mark) => mark.now);
	const cases: [what: string, files: number, to: (path: string, text: string) => [string, string][], is: string | null][] = [
		['one of ten is in another folder', 10, (path, text) => (path === 'Diary/3.md' ? [['Work/3.md', text]] : []), null],
		['half of them are', 4, (path, text) => (path < 'Diary/2' ? [['Journal' + path.slice(5), text]] : []), null],
		['more than half are', 3, (path, text) => (path < 'Diary/2' ? [['Journal' + path.slice(5), text]] : []), 'Journal'],
		['all are, and half of them were written to since', 4, (path, text) => [['Journal' + path.slice(5), path < 'Diary/2' ? text : text + 'and more\n']], null],
		['they went apart', 3, (path, text) => [[path.replace('Diary/', `Part ${path[6]}/`), text]], null],
		['all of them are in two folders', 3, (path, text) => [[path.replace('Diary', 'Backup'), text], [path.replace('Diary', 'Journal'), text]], null],
		['all are in one folder, and most in another', 3, (path, text) => [[path.replace('Diary', 'Journal'), text], ...(path < 'Diary/2' ? [['Backup' + path.slice(5), text] as [string, string]] : [])], 'Journal'],
		['they are in the folder above', 3, (path, text) => [[path.replace('Diary/', ''), text]], null]
	];
	for (const [what, files, to, is] of cases)
		test(what, async () => {
			await start(days(files));
			await hide('Diary');
			await anew(to);
			expect(await now()).toEqual([is]);
		});

	test('not when they are in one folder, but not at their places in it', async () => {
		await start(days(3, 'Diary/2024'));
		await hide('Diary');
		await anew(renamed('Diary/2024/', 'Journal/'));
		expect(await now()).toEqual([null]);
	});

	test('of all that ever went from it, also when they went days apart', async () => {
		await start(days(5));
		await hide('Diary');
		const known = new Map((await anna.engine.api.snapshot()).files.map((f) => [f.path, f]));
		await offline(anna);
		Object.assign(core().sharing.leftClosed, { leaves: () => {}, arrives: () => {} });
		const goes = async (files: number[], to: string | null) => {
			for (const i of files) {
				const { fileId, version } = known.get(`Diary/${i}.md`)!;
				const made: CommitOp[] = to ? [{ op: 'note', path: `${to}/${i}.md`, update: noteOf(line(`day ${i}`)), mtime: 1 }] : [];
				await anna.engine.api.commit([...made, { op: 'delete', fileId, base: version }]);
			}
			world.server.advance(2 * 24 * 60 * 60_000);
		};
		await goes([0, 1], 'Journal');
		await goes([2], 'Journal');
		await goes([3], null);
		await goes([4], 'Work');
		expect(await now()).toEqual(['Journal']);
	});

	test('not the last of them alone, when the others were deleted before', async () => {
		await start(days(9));
		await hide('Diary');
		for (let i = 4; i < 9; i++) anna.fs.files.delete(`Diary/${i}.md`);
		await world.settle();
		world.server.advance(3 * 24 * 60 * 60_000);
		await anew(renamed('Diary/', 'Journal/'));
		expect(await now()).toEqual([null]);
	});

	test('not by one page, once or many times: others may have it from the same template', async () => {
		const page = '# Day\n\n## Tasks\n- [ ] \n\n## Notes\n\n## Thanks\n';
		await start({ 'Diary/1.md': page, 'Log/1.md': page, 'Log/2.md': page, 'Log/3.md': page });
		for (const folder of ['Diary', 'Log']) await hide(folder);
		await anew(renamed('Diary/', 'Team/'));
		anna = world.devices.at(-1)!;
		await anew(renamed('Log/', 'Club/'), 'Log/');
		expect(await asked()).toEqual([{ folder: 'Diary', now: null }, { folder: 'Log', now: null }]);
	});

	test('not a folder that had other files before', async () => {
		await start({ ...days(3), 'Work/plan.md': line('the plan') });
		await hide('Diary');
		world.server.advance(3 * 24 * 60 * 60_000);
		const pc = await anew((path, text) => [[path.replace('Diary', 'Work'), text]]);
		expect(await now()).toEqual([null]);
		for (const path of [...pc.fs.files.keys()].filter((path) => path.startsWith('Work/') && path !== 'Work/plan.md')) {
			pc.fs.put(path.replace('Work/', 'Journal/'), pc.fs.text(path)!);
			pc.fs.files.delete(path);
		}
		await world.settle();
		expect(await now()).toEqual(['Journal']);
	});

	test('an untouched page from a template elsewhere says nothing, when the others were written to since', async () => {
		const page = '# Day\n\n## Tasks\n- [ ] \n\n## Notes\n\n## Thanks\n';
		await start({ ...days(2), 'Diary/new.md': page });
		await hide('Diary');
		await anew((path, text) => (path === 'Diary/new.md' ? [['Team/new.md', text]] : [[path.replace('Diary', 'Journal'), text + 'and more\n']]));
		expect(await now()).toEqual([null]);
	});
});

describe('a folder that is Private under its new name already isn’t asked about', () => {
	test('marked by the server itself, and with that mark taken off by its person, also when little of it is there any more', async () => {
		await start(DIARY);
		await hide('Diary');
		const pc = await anew(renamed('Diary/', 'Journal/'), 'Diary/', true);
		const marks = async () => (await anna.engine.api.pathSettings()).map((mark) => mark.target);
		expect(await marks()).toEqual(['Diary', 'Journal']);
		expect(await asked()).toEqual([]);
		await hide('Journal', null);
		await world.settle();
		expect(await marks()).toEqual(['Diary']);
		expect(await asked()).toEqual([]);
		for (const path of Object.keys(DIARY)) pc.fs.files.delete(path.replace('Diary/', 'Journal/'));
		await world.settle();
		expect(await asked()).toEqual([]);
	});

	test('nor is another one whose files are in a folder that its person took the mark off', async () => {
		await start({ ...DIARY, ...days(3, 'Log') });
		for (const folder of ['Diary', 'Log']) await hide(folder);
		await anew(renamed('Diary/', 'Journal/'), 'Diary/', true);
		await hide('Journal', null);
		await world.settle();
		anna = world.devices.at(-1)!;
		await anew(renamed('Log/', 'Journal/Log/'), 'Log/');
		expect(await asked()).toEqual([]);
	});
});

/** Cloudflare counts each row that is read, 5 million a day on its free plan, and each that is written, 100,000. */
describe('what it costs', () => {
	/** A person with files under `Clients/c<n>`, each folder Private, all of them deleted, and made anew under `Customers`. */
	function clients(folders: number, files: number) {
		const sql = bunSql();
		const vault = new VaultCore(sql, { conns: () => [] });
		const { personId, deviceId } = vault.setup('Anna', 'PC', 'AAAA');
		const p = { vault: 'v', person: personId, device: deviceId };
		const paths = Array.from({ length: folders * files }, (_, i) => `c${i % folders}/${Math.floor(i / folders)}.md`);
		const notes = (top: string): CommitOp[] => paths.map((path) => ({ op: 'note', path: `${top}/${path}`, update: noteOf(line(path)), mtime: 1 }));
		sql.tx(() => {
			const made = vault.commit(p, notes('Clients'));
			for (let i = 0; i < folders; i++) vault.setPathSetting(p, 'folder', `Clients/c${i}`, 'hidden');
			vault.commit(p, made.map((is): CommitOp => ({ op: 'delete', fileId: is.ok ? is.fileId : '', base: 1 })));
			vault.commit(p, notes('Customers'));
		});
		const mark = (folder: string, level: 'hidden' | null) => vault.setPathSetting(p, 'folder', folder, level);
		return { ask: () => vault.lookBack(p), mark, sql: sql as Sql };
	}

	/** What an answer asks of the database: each query with how SQLite goes about it, and the rows it reads for that. */
	function during(sql: Sql, work: () => void): { query: string; plan: string; rows: number }[] {
		const { all, run } = sql;
		const queries: { query: string; plan: string; rows: number }[] = [];
		sql.all = ((query: string, ...args: never[]) => {
			const plan = (all.call(sql, `EXPLAIN QUERY PLAN ${query}`, ...args) as { detail: string }[]).map(({ detail }) => detail).join('; ');
			const given = all.call(sql, query, ...args);
			const table = /SCAN (\w+)(?! VIRTUAL)/.exec(plan)?.[1];
			// (A search reads what it finds, and one row to see that there is nothing.)
			queries.push({ query, plan, rows: table ? (all.call(sql, `SELECT COUNT(*) AS n FROM ${table}`)[0] as { n: number }).n : Math.max(1, given.length) });
			return given;
		}) as Sql['all'];
		sql.run = () => {
			throw new Error('it writes');
		};
		try {
			work();
		} finally {
			Object.assign(sql, { all, run });
		}
		return queries;
	}

	test('40 folders and 1,000 deleted files: the files are read through once, nothing else is, and nothing is written', () => {
		const { ask, sql } = clients(40, 25);
		let answer: ReturnType<typeof ask> = [];
		const queries = during(sql, () => (answer = ask()));
		expect(answer).toHaveLength(40);
		expect(answer.every(({ folder, now }) => now === folder.replace('Clients', 'Customers'))).toBe(true);
		const scans = queries.filter(({ plan }) => /SCAN (?!\w+ VIRTUAL)/.test(plan));
		expect(scans.map(({ plan, rows }) => [plan, rows])).toEqual([['SCAN files', 2000]]);
		const rows = queries.reduce((all, query) => all + query.rows, 0);
		expect(rows).toBeLessThan(6000);
	});

	test('4,000 texts are read for an answer and no more, and what that can’t tell isn’t named', () => {
		for (const [notes, isNamed] of [[4000, true], [4001, false]] as const) {
			const sql = bunSql();
			const vault = new VaultCore(sql, { conns: () => [] });
			const { personId, deviceId } = vault.setup('Anna', 'PC', 'AAAA');
			const p = { vault: 'v', person: personId, device: deviceId };
			vault.setPathSetting(p, 'folder', 'Diary', 'hidden');
			sql.tx(() => {
				const add = (id: string, folder: string, name: string, kind: string, hash: string, deleted: number) =>
					sql.run("INSERT INTO files (file_id, path, scope, owner, kind, version, hash, size, deleted, path_key, created) VALUES (?, ?, 'vault', ?, ?, 1, ?, 9, ?, ?, 9)", id, `${folder}/${name}`, personId, kind, hash, deleted, `\0${folder.toLowerCase()}/${name}`);
				for (let i = 0; i < notes; i++) {
					const text = line(`day ${i}`);
					add(`was${i}`, 'Diary', `${i}.md`, 'note', '', 1);
					sql.run('INSERT INTO note_versions (file_id, n, created, size, parts) VALUES (?, 1, 9, 9, 1)', `was${i}`);
					sql.run('INSERT INTO note_version_parts (file_id, n, part, data) VALUES (?, 1, 0, ?)', `was${i}`, new TextEncoder().encode(text));
					// (Not as a note, so that only those that went have a text to read.)
					add(`is${i}`, 'Journal', `${i}.md`, 'blob', textHash(text), 0);
				}
			});
			let answer: ReturnType<VaultCore['lookBack']> = [];
			const queries = during(sql, () => (answer = vault.lookBack(p)));
			expect(answer.map(({ now, files }) => [now, files.length])).toEqual([isNamed ? ['Journal', 100] : [null, 0]]);
			expect(queries.filter(({ query }) => query.includes('note_version_parts'))).toHaveLength(4000);
		}
	});

	test('no marked folder is empty: the files aren’t read through at all', () => {
		const { ask, mark, sql } = clients(3, 2);
		for (let i = 0; i < 3; i++) {
			mark(`Clients/c${i}`, null);
			mark(`Customers/c${i}`, 'hidden');
		}
		const queries = during(sql, () => expect(ask()).toEqual([]));
		expect(queries.filter(({ plan }) => plan.includes('SCAN files'))).toEqual([]);
	});
});

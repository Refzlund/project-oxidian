import { expect, test } from 'bun:test';
import { createFactsReader, isPrivate, storedFacts } from '@oxidian/metadata';
import { LIMITS, type AgentFolder, type CommitOp, type FileMeta, type Principal } from '@oxidian/protocol';
import type { Reader } from '../src/core/access';
import type { WorkerFacts } from '../src/core/files';
import { Batch, type ReadAhead } from '../src/core/read-ahead';
import type { FileRow } from '../src/core/rows';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';
import { updatedVault } from './updated-vault';

/**
 * Lists read what they go by for many files at once (src/core/read-ahead.ts). That they say of each file what is said when it's asked about
 * by itself, to everybody, and note down the same, is asked of random vaults; what it saves is counted in questions to the database.
 */

/** What these look into of a vault. */
interface Inside {
	sql: Sql;
	sharing: { ahead: ReadAhead; level(reader: Reader, row: FileRow): string };
	setNoteText(p: Principal, id: string, text: string): void;
}
const inside = (core: VaultCore) => core as unknown as Inside;

/** Has a vault ask about each file by itself. */
function oneByOne(core: VaultCore): VaultCore {
	inside(core).sharing.ahead.batchOf = () => new Batch([], -1);
	return core;
}
/** So few files at once that a list has many batches. */
function few(core: VaultCore): VaultCore {
	(inside(core).sharing.ahead as unknown as { most: number }).most = 3;
	return core;
}

/** The vault that lists are compared with: this one asking `oneByOne`, or an earlier version's (`BEFORE=<its server folder>`). */
const Before = process.env.BEFORE ? ((await import(`${process.env.BEFORE}/src/core/vault`)) as { VaultCore: typeof VaultCore }).VaultCore : null;

/** Numbers that look random, the same each time for a seed. */
function numbers(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const PICTURES = ['p.png', 'p.png', 'q.png', 'P.PNG', 'Été.png', 'table.csv', 'logo.svg', '.env'];
const FOLDERS = ['', 'One/', 'Two/', 'One/One/', 'A/', 'one/', 'É/', 'One/.scratch/', '.claude/', 'One/node_modules/'];
const NOTES = ['Diary.md', 'Trip.md', 'Plan.md', 'Plan (Basia).md'];
const HEADS = ['', '', '', '---\nPrivate: true\n---\n', '---\nPrivate: false\ntags: [hush]\n---\n', '---\nPrivate: tr', '---\nnot: [closed\n---\n'];
const REACHES: AgentFolder[][] = [
	[{ path: '', level: 'edit' }],
	[{ path: '', level: 'read' }, { path: 'One', level: 'edit' }],
	[{ path: '', level: 'edit' }, { path: 'One/One', level: 'hidden' }],
	[{ path: 'One', level: 'edit' }],
	[{ path: 'Two', level: 'read' }, { path: 'A', level: 'edit' }]
];
/** What is stored of who may see what, of what they were told and of what they were given. */
const TABLES = ['files', 'access', 'embed_access', 'kept_closed', 'made_closed', 'embeds', 'log', 'agent_waits', 'agent_files', 'private_pictures', 'lane_copies', 'lane_places', 'left_closed', "meta WHERE key LIKE 'closed-given:%'"];

/** What the Worker tells of a note sent as a whole file. */
function wholeFacts(path: string, text: string): WorkerFacts {
	const reader = createFactsReader(path);
	reader.push(text);
	const { facts } = reader.end(true);
	return { private: facts.ok ? isPrivate(facts.value.properties) : true, facts: JSON.stringify(storedFacts(facts)) };
}

/** What a random vault came to, to be sure that there was something to compare. */
interface Seen {
	lists: number;
	/** Files that a list leaves out, of those that are there. */
	left: number;
	files: number;
	/** Files shown elsewhere than where they are, as another one is there. */
	elsewhere: number;
}

/** The same random changes to two vaults, one of them asking about each file by itself: everybody's lists, and every table, compared after each. */
function compare(seed: number, steps: number, seen: Seen): void {
	const random = numbers(seed);
	const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
	const chance = (p: number) => random() < p;
	let now = 1_800_000_000_000;
	let draws = 0;
	const sides = [0, 1].map((i) => {
		const sql = bunSql();
		const options = { conns: () => [], now: () => now };
		const boot = (): VaultCore => (i ? few(new VaultCore(sql, options)) : Before ? new Before(sql, options) : oneByOne(new VaultCore(sql, options)));
		return { sql, boot, core: boot() };
	});
	const [before, after] = sides;
	const { getRandomValues } = crypto;
	/** One call to both, that make up the same ids. Both answer the same, or refuse the same. */
	const both = <T>(what: string, call: (core: VaultCore) => T): T => {
		draws++;
		const [was, is] = sides.map(({ core }) => {
			const ids = numbers(seed * 7919 + draws);
			crypto.getRandomValues = ((bytes: Uint8Array) => bytes.map((_, i) => (bytes[i] = Math.floor(ids() * 256)))) as never;
			try {
				return { value: call(core), error: null };
			} catch (error) {
				return { value: undefined, error };
			} finally {
				crypto.getRandomValues = getRandomValues;
			}
		});
		const said = ({ value, error }: { value?: T; error: unknown }) => [seed, draws, what, error ? String((error as Error).message) : (JSON.stringify(value) ?? '')];
		expect(said(is)).toEqual(said(was));
		if (is.error) throw is.error;
		return is.value as T;
	};
	const tried = (what: string, call: (core: VaultCore) => unknown) => {
		try {
			both(what, call);
		} catch (error) {
			// RECOVER: refused, as it would be to anybody. (Unless the two didn't say the same.)
			if ((error as Error).name === 'Error' && String(error).includes('toEqual')) throw error;
		}
	};
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const arthur = as(both('setup', (core) => core.setup('Arthur', 'Laptop', 'A')));
	const people = [arthur];
	const agents: (Principal & { agentId: string })[] = [];
	const join = (name: string) => people.push(as(both('claim', (core) => core.claim(core.invite(arthur, 'person'), name, name, name))));
	if (seed % 3) join('Basia');
	if (seed % 3 === 2) join('Carl');
	const text = () => `${pick(HEADS)}${chance(0.2) ? '#hush\n' : ''}${Array.from({ length: Math.floor(random() * 4) }, () => `![[${chance(0.3) ? pick(FOLDERS) : ''}${pick(PICTURES)}]]`).join(' ')}\n`;
	const put = (path: string, over: { fileId?: string; base: number | null }): CommitOp => {
		const parts = Array.from({ length: Math.floor(random() * 4) }, (_, i) => ({ hash: `chunk ${draws} ${i} ${Math.floor(random() * 1e9)}`, size: 3 }));
		return { op: 'put', path, ...over, hash: `content ${draws} ${Math.floor(random() * 1e9)}`, size: 3 * parts.length, mtime: 1, chunks: parts };
	};
	let marker = 0;
	const commit = (by: Principal, ops: CommitOp[], facts: (WorkerFacts | null)[] = [], fromDevice = chance(0.5)) =>
		tried('commit', (core) => {
			for (const op of ops) if (op.op === 'put') for (const { hash, size } of op.chunks) core.chunkPresent(by, hash, size);
			return core.commit(by, ops, facts, fromDevice ? marker : null, fromDevice, fromDevice);
		});
	const addAgent = () => {
		if (agents.length >= 4) return;
		const [owner, secret, folders] = [chance(0.7) ? arthur : pick(people), `key ${draws}`, pick(REACHES)];
		const request = { name: `Claude ${draws}`, folders, includePrivate: chance(0.5), hidden: chance(0.4) ? [pick(['One/.scratch', '.claude'])] : [], hiddenExact: false, days: 30 };
		tried('agent', (core) => {
			const { agentId } = core.agentCreate(owner, request, secret);
			const { person, device } = core.agentSignIn(agentId, secret, { name: 'cloud', hidden: true });
			if (core === after.core) agents.push({ vault: 'v', person, device, agentId });
			return agentId;
		});
	};
	// (Some files that nobody waits for any more, and accesses that go by different things.)
	const begin = Array.from({ length: 14 }, (_, i): CommitOp => (i % 2 ? put(pick(FOLDERS) + pick(PICTURES), { base: null }) : { op: 'note', path: pick(FOLDERS) + pick(NOTES), update: noteOf(text()), mtime: 1 }));
	for (const op of begin) commit(pick(people), [op], [], false);
	for (let i = 0; i < 2; i++) {
		now += 31_000;
		both('tick', (core) => core.tick());
	}
	addAgent();
	addAgent();

	const step = () => {
		const by = chance(0.5) ? arthur : pick([...people, ...agents]);
		const files: FileMeta[] = both('files', (core) => core.snapshot(by)).files;
		const file = files.length ? pick(files) : null;
		const some = (): CommitOp[] => {
			if (!file || chance(0.6)) return [chance(0.4) ? put(pick(FOLDERS) + pick(PICTURES), { base: null }) : { op: 'note', path: pick(FOLDERS) + pick(NOTES), update: noteOf(text()), mtime: 1 }];
			const { fileId, version: base } = file;
			if (chance(0.3)) return [{ op: 'delete', fileId, base }];
			if (file.kind === 'blob' && chance(0.3)) return [put(file.path, { fileId, base })];
			return [{ op: 'rename', fileId, base, to: pick(FOLDERS) + pick(file.kind === 'note' ? NOTES : PICTURES) }];
		};
		const lane = () => after.sql.all<{ lane_id: string; folder: string; base: string }>("SELECT lane_id, folder, base FROM lanes WHERE state = 'open'");
		pick([
			() => commit(by, some()),
			() => commit(by, some()),
			() => commit(by, Array.from({ length: 6 }, some).flat()),
			() => commit(by, Array.from({ length: 6 }, some).flat()),
			() => file?.kind === 'note' && ((t) => tried('text', (core) => inside(core).setNoteText(by, file.fileId, t)))(text()),
			() => {
				const [kind, target, level] = [pick(['file', 'folder'] as const), pick(['One', 'Two', 'A', 'One/One']), pick(['hidden', 'hidden', null] as const)];
				tried('mark', (core) => core.setPathSetting(by, kind, kind === 'file' ? (file?.fileId ?? '') : target, level));
			},
			() => {
				const who = chance(0.5) ? ('everyone' as const) : [pick(people).person];
				const rules = chance(0.4) ? [] : [{ id: 'r', filter: pick(['file.inFolder("One")', 'file.hasTag("hush")', 'file.ext == "png"', 'true']), who, level: pick(['hidden', 'read'] as const) }];
				tried('rules', (core) => core.setRules(by, rules));
			},
			() => {
				const held = after.core.heldFiles(by);
				if (held.length) ((id) => tried('release', (core) => core.release(by, id)))(pick(held).fileId);
			},
			addAgent,
			() => {
				if (!agents.length) return;
				const agent = pick(agents);
				const change = pick([{ includePrivate: chance(0.5) }, { folders: pick(REACHES) }]);
				tried('access', (core) => core.agentEdit(people.find((one) => one.person === agent.person)!, agent.agentId, change));
			},
			// A note sent as a whole file.
			() => {
				const [path, body] = [file?.kind === 'blob' && file.path.endsWith('.md') ? file.path : pick(FOLDERS) + pick(NOTES), text()];
				commit(by, [put(path, file?.path === path ? { fileId: file.fileId, base: file.version } : { base: null })], [wholeFacts(path, body)]);
			},
			() => (marker++, commit(by, [put(pick(FOLDERS) + pick(PICTURES), { base: null })], [], true)),
			() => tried('arrived', (core) => core.mark(by, marker)),
			() => commit(by, [put('.obsidian/appearance.json', { base: null })]),
			() => commit(by, [put('.obsidian/plugins/dataview/main.js', { base: null })]),
			() => {
				const [from, to] = [pick(['One', 'Two', 'A']), pick(['One', 'Two', 'A', 'New'])];
				const moved = files.filter(({ path }) => path.startsWith(`${from}/`)).map(({ fileId, version, path }): CommitOp => ({ op: 'rename', fileId, base: version, to: to + path.slice(from.length) }));
				if (from !== to) commit(by, [{ op: 'folder', from, to }, ...moved]);
			},
			// A lane, what is taken into it, and what is made beside that.
			() => {
				if (!agents.length) return;
				const [agent, base] = [pick(agents), pick(['One', 'Two', 'A'])];
				let folder = '';
				let laneId = '';
				tried('lane', (core) => {
					const opened = core.laneOpen(agent, { name: 'try', base });
					[folder, laneId] = [opened.folder, opened.laneId];
					return opened;
				});
				if (!laneId) return;
				const there = both('files', (core) => core.snapshot(agent)).files.filter(({ path }) => path.startsWith(`${base}/`)).map(({ path }) => path.slice(base.length + 1));
				if (there.length) ((paths) => tried('take', (core) => core.laneTake(agent, laneId, paths, false)))(there.slice(0, 3));
				commit(agent, [{ op: 'note', path: `${folder}/${pick(NOTES)}`, update: noteOf(text()), mtime: 1 }]);
			},
			// Files taken out of a lane, by whoever sees them.
			() => {
				const inLane = files.filter(({ path }) => /\/Lanes\//.test(path));
				if (inLane.length) ((f) => commit(by, [{ op: 'rename', fileId: f.fileId, base: f.version, to: pick(FOLDERS) + f.path.slice(f.path.lastIndexOf('/') + 1) }]))(pick(inLane));
			},
			() => {
				const open = lane();
				if (!open.length || !agents.length) return;
				const [{ lane_id }, agent, merges] = [pick(open), pick(agents), chance(0.6)];
				tried('lane done', (core) => (merges ? core.laneMerge(agent, lane_id, {}) : core.laneDiscard(agent, lane_id, {})));
			},
			// The server starts again as after an update: it works out every file's limit anew, and lists go by that meanwhile.
			() => {
				if (!chance(0.4)) return;
				for (const side of sides) {
					side.sql.run('DELETE FROM embed_access');
					side.sql.run("DELETE FROM meta WHERE key = 'embed_access'");
					side.core = side.boot();
				}
			},
			() => {
				if (!chance(0.3)) return;
				if (people.length < 3) return join(`Person ${draws}`);
				const [gone] = people.splice(1, 1);
				agents.splice(0, agents.length, ...agents.filter(({ person }) => person !== gone.person));
				tried('removed', (core) => core.removePerson(arthur, gone.person));
			},
			() => chance(0.4) && sides.forEach((side) => (side.core = side.boot()))
		])();
	};

	/** Everybody's lists, in both. */
	const lists = () => {
		for (const by of [...people, ...agents]) {
			const { files } = both('snapshot', (core) => core.snapshot(by));
			const there = after.sql.all<FileRow>('SELECT * FROM files WHERE deleted = 0');
			seen.lists++;
			seen.files += there.length;
			seen.left += there.length - files.length;
			const byId = new Map(there.map((row) => [row.file_id, row]));
			seen.elsewhere += files.filter((f) => byId.get(f.fileId)!.path !== f.path).length;
			// Whoever isn't noted to have been given something is asked about each file by the one question there is.
			const reader = after.core.people.authorize(by);
			if (!reader.agent?.includePrivate) {
				const levels = new Map(files.map((f) => [f.fileId, f.level]));
				for (const row of there) expect([seed, draws, row.path, levels.get(row.file_id) ?? 'hidden']).toEqual([seed, draws, row.path, inside(after.core).sharing.level(reader, row)]);
			}
			const head = after.core.files.head();
			for (const since of [0, Math.floor(random() * head)]) both('changes', (core) => core.files.changes(core.people.authorize(by), since));
			const folder = pick(['', 'One', 'Two']);
			for (const args of [{ folder }, { folder: '', deep: true, properties: chance(0.5) }]) tried('list', (core) => core.agentTool(by, 'list', args as never));
			tried('search', (core) => core.agentTool(by, 'search', { folder, query: 'p' } as never));
		}
	};

	for (let i = 0; i < steps; i++) {
		step();
		if (chance(0.5)) {
			now += pick([500, 2000, 31_000]);
			both('tick', (core) => core.tick());
		}
		if (chance(0.6)) lists();
		for (const table of TABLES) {
			const [was, is] = sides.map(({ sql }) => sql.all(`SELECT * FROM ${table}`).map((row) => JSON.stringify(row)).sort());
			expect([seed, i, table, is]).toEqual([seed, i, table, was]);
		}
	}
	expect(before.core.nextDue()).toBe(after.core.nextDue());
}

/** More of them: `SEEDS=2000 bun test --timeout 3600000 tests/lists-alike.test.ts`. `FROM`: the first one. */
const SEEDS = Number(process.env.SEEDS ?? 12);
const FROM = Number(process.env.FROM ?? 1);

test('lists that read about many files at once say to everybody what is said of each file by itself, in random vaults', () => {
	const seen: Seen = { lists: 0, left: 0, files: 0, elsewhere: 0 };
	for (let seed = FROM; seed < FROM + SEEDS; seed++) compare(seed, 25, seen);
	if (process.env.SEEDS) console.log(seen);
	expect(seen.lists).toBeGreaterThan(SEEDS * 20);
	expect(seen.left).toBeGreaterThan(SEEDS * 20);
	expect(seen.elsewhere).toBeGreaterThan(0);
}, 3_600_000);

/** A vault of Arthur and Basia with pictures and notes that show them; and all that can be asked of a file, as text. */
function asking() {
	const v = updatedVault();
	v.put(Object.assign({}, ...Array.from({ length: 5 }, (_, i) => ({ [`${i}/pic.png`]: `PNG ${i}`, [`${i}/Note.md`]: '![[pic.png]]\n' }))));
	const { ahead } = inside(v.core).sharing;
	const { sql } = inside(v.core);
	const rows = () => sql.all<FileRow>('SELECT * FROM files ORDER BY path_key');
	const about = ({ file_id: id, path_key, owner, version }: FileRow) => {
		const now = ahead.file(id)!;
		const people = [v.arthur.person, v.basia!.person, 'agent:x'];
		return JSON.stringify([now.path, people.map((who) => [ahead.access(id, who), ahead.isHeld(id, who), ahead.limit(id, who)]), ahead.shutOut(id, owner), ahead.isLacked(id, owner), ahead.copyOf(id), ahead.waitsForAgents(id), ahead.wasPrivate(id), ahead.lastChange(id), ahead.chunks(id, version), ahead.isAlone({ file_id: id, path_key }) ? 1 : sql.all('SELECT file_id FROM files WHERE path_key = ? AND deleted = 0', path_key).length]);
	};
	return { ahead, sql, rows, about };
}

test('what was read of many files is no answer any more once anything was written, however it is asked', () => {
	const { ahead, sql, rows, about } = asking();
	const all = rows();
	const [first, last] = [all[0], all.at(-1)!];
	const writes: [string, ...string[]][] = [
		["UPDATE access SET level = 'read' WHERE file_id = ?", last.file_id],
		["UPDATE access SET level = 'hidden', held = 1 WHERE file_id = ?", last.file_id],
		["INSERT INTO access (file_id, person_id, level, held) VALUES (?, 'agent:x', 'hidden', 1)", last.file_id],
		["INSERT OR REPLACE INTO embed_access (file_id, person_id, level, held) SELECT ?, person_id, 'read', 0 FROM people", last.file_id],
		["INSERT INTO lane_copies (file_id, base_file_id, by_agent) VALUES (?, 'b', 'x')", last.file_id],
		['INSERT OR IGNORE INTO agent_waits (file_id) VALUES (?)', last.file_id],
		['INSERT OR IGNORE INTO private_pictures (file_id) VALUES (?)', last.file_id],
		["INSERT INTO log (file_id, action, path, at) VALUES (?, 'note', 'x', 9000000000000)", last.file_id],
		["INSERT INTO log (file_id, action, path, at) VALUES (?, 'note', 'x', 8900000000000)", last.file_id],
		["INSERT INTO log (file_id, action, path, person, at) VALUES (?, 'note', 'x', 'p', 9100000000000)", last.file_id],
		["INSERT INTO log (file_id, action, path, at) VALUES (?, 'rename', 'x', 9200000000000)", last.file_id],
		["UPDATE file_chunks SET hash = 'another' WHERE file_id = ?", last.file_id],
		['UPDATE files SET path = ? WHERE file_id = ?', 'moved', last.file_id],
		['UPDATE files SET path_key = ? WHERE file_id = ?', first.path_key, last.file_id]
	];
	for (const [query, ...params] of writes) {
		const batch = ahead.batchOf(rows());
		ahead.during(batch, () => rows().forEach(about));
		sql.run(query, ...params);
		const now = rows();
		expect([query, ahead.during(batch, () => now.map(about))]).toEqual([query, now.map(about)]);
		// Read anew, it says the same as well.
		expect([query, ahead.each(now, about)]).toEqual([query, now.map(about)]);
		// (Each table is what it's asked for, and nothing is held on to.)
		const has = (table: string) => sql.all(`SELECT 1 FROM ${table} WHERE file_id = ?`, last.file_id).length > 0;
		expect([ahead.waitsForAgents(last.file_id), ahead.wasPrivate(last.file_id), (ahead as unknown as { batch: unknown }).batch]).toEqual([has('agent_waits'), has('private_pictures'), null]);
	}
	// Undone, it's as before.
	const was = rows().map(about);
	const undone = new Error('undone');
	ahead.during(ahead.batchOf(rows()), () => {
		expect(() =>
			sql.tx(() => {
				sql.run('DELETE FROM access');
				rows().forEach(about);
				throw undone;
			})
		).toThrow(undone);
		expect(rows().map(about)).toEqual(was);
	});
});

test('an access is noted to have been given what a page of its list holds, and nothing that comes after', () => {
	const v = updatedVault();
	// More than a page, and the one that is closed to others stands behind it, among those read at once with the page's last.
	const notes = Array.from({ length: LIMITS.agentPage + 10 }, (_, i) => ({ op: 'note', path: `n${String(i).padStart(4, '0')}.md`, update: noteOf(i === LIMITS.agentPage + 5 ? '---\nPrivate: true\n---\n' : 'x'), mtime: 1 }));
	for (let i = 0; i < notes.length; i += 100) v.core.commit(v.arthur as never, notes.slice(i, i + 100) as never, [], null, false, false);
	v.wait();
	const made = v.core.agentCreate(v.arthur as never, { name: 'C', folders: [{ path: '', level: 'edit' }], includePrivate: true, hidden: [], hiddenExact: false, days: 30 } as never, 'k');
	const { person, device } = v.core.agentSignIn(made.agentId, 'k', { name: 'cloud' } as never);
	const page = (after?: string) => (v.core.agentTool({ vault: 'v', person, device }, 'list', { folder: '', deep: true, after } as never) as unknown as { done: { entries: unknown[]; next?: string } }).done;
	const given = () => v.sql.all("SELECT key FROM meta WHERE key LIKE 'closed-given:%'").length;

	const first = page();
	expect([first.entries.length, given()]).toEqual([LIMITS.agentPage, 0]);
	expect([page(first.next).entries.length > 0, given()]).toEqual([true, 1]);
});

test('a list asks the database hardly more of many files than of a few, whoever asks', () => {
	const costs = (files: number) => {
		const v = updatedVault();
		v.put(Object.assign({}, ...Array.from({ length: files }, (_, i) => ({ [`${i % 7}/pic ${i}.png`]: `PNG ${i}`, [`${i % 7}/Note ${i}.md`]: `![[pic ${i}.png]]\n` }))));
		const claude = v.agent('Claude');
		const { sql } = v;
		const { all } = sql;
		let asked = 0;
		sql.all = ((query: string, ...params: never[]) => (asked++, all.call(sql, query, ...params))) as typeof all;
		return [v.arthur, v.basia!, claude].flatMap((by) =>
			[(core: VaultCore) => core.snapshot(by), (core: VaultCore) => core.changes(by, 0), (core: VaultCore) => core.agentTool(by, 'list', { folder: '' } as never), (core: VaultCore) => core.agentTool(by, 'list', { folder: '', deep: true } as never)].map((list) => {
				// (What is kept from one look to the next was worked out before.)
				list(v.core);
				asked = 0;
				list(v.core);
				return asked;
			})
		);
	};
	const [few, many] = [costs(10), costs(120)];
	for (const [i, asked] of many.entries()) expect([i, asked < few[i] + 25]).toEqual([i, true]);
}, 30_000);

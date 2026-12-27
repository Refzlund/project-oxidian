import { expect, test } from 'bun:test';
import type { CommitOp, PathSetting, Principal } from '@oxidian/protocol';
import type { Attachments } from '../src/core/attachments';
import type { Reader } from '../src/core/access';
import { FILE as LISTED } from '../src/core/last-shown';
import { getFile, type FileRow } from '../src/core/rows';
import type { Sql } from '../src/core/sql';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { noteOf } from './agent-harness';
import { createFactsReader, isPrivate, storedFacts } from '@oxidian/metadata';
import type { WorkerFacts } from '../src/core/files';
import { PRIVATE, updatedVault, type UpdatedVault } from './updated-vault';

/**
 * Only the attachments that something may come of are worked out again when a note changes (src/core/attachments.ts). That it is the same as
 * working out all of them is asked of random vaults, and what it saves is counted in questions to the database and not in time.
 */

/** What these look into of `Sharing`. */
interface Inside {
	level(reader: Reader, row: FileRow): string;
	agentMade: { forget(): void };
	attachments: Attachments;
	recompute(id: string, editor: unknown, created?: boolean, was?: string, making?: boolean, via?: string): string[];
	recomputeAttachments(note: FileRow, editor: unknown, embedded?: boolean): void;
	changerOf(id: string, editor: unknown): unknown;
	embedders(row: FileRow): FileRow[];
	naming(notes: FileRow[], row: FileRow): FileRow[];
}
const inside = (core: VaultCore) => (core as unknown as { sharing: Inside }).sharing;

/** Which attachments of an owner an embed counts for, as the database was asked for them before they were kept. Its LIKE stops at the NUL, so: all. */
function resolve(sql: Sql, target: string, owner: string): string[] {
	const escaped = target.replace(/[%_\\]/g, (c) => '\\' + c);
	const exact = sql.all<{ file_id: string }>(
		"SELECT file_id FROM files WHERE deleted = 0 AND kind = 'blob' AND owner = ? AND path_key LIKE ? ESCAPE '\\' AND path_key NOT LIKE '%.md'",
		owner,
		'%\u0000' + escaped
	);
	if (exact.length || target.includes('/')) return exact.map((r) => r.file_id);
	const named = sql.all<{ file_id: string; owner: string; kind: string }>(
		"SELECT file_id, owner, kind FROM files WHERE deleted = 0 AND (path_key LIKE ? ESCAPE '\\' OR path_key LIKE ? ESCAPE '\\')",
		'%\u0000' + escaped,
		'%/' + escaped
	);
	return named.length === 1 && named[0].owner === owner && named[0].kind !== 'note' ? [named[0].file_id] : [];
}

/** Has a vault work out every attachment that `resolve` finds, each time, and keep nothing of what it was told. */
function asBefore(core: VaultCore, sql: Sql): VaultCore {
	const sharing = inside(core);
	for (const [what, make] of [['ofFile', 2], ['ofName', 2], ['ofEmbeds', 2], ['ofAll', 1]] as const) sharing.attachments[what] = ((...args: unknown[]) => (args[make] as () => unknown)()) as never;
	sharing.embedders = (row) => {
		const path = row.path.toLowerCase();
		const notes = sql
			.all<FileRow & { target: string }>(
				'SELECT f.*, e.target FROM embeds e JOIN files f ON f.file_id = e.note_id WHERE f.deleted = 0 AND f.owner = ? AND (e.target = ? OR e.target = ?)',
				row.owner,
				path,
				path.slice(path.lastIndexOf('/') + 1)
			)
			.filter((note) => resolve(sql, note.target, row.owner).includes(row.file_id));
		return sharing.naming(notes, row);
	};
	// What a note embedded until now counts too, when it embeds nothing any more (`embedded`).
	sharing.recomputeAttachments = (note, editor, embedded = false) => {
		const targets = sql.all<{ target: string }>('SELECT target FROM embeds WHERE note_id = ?', note.file_id).map((e) => e.target);
		const all = targets.length || !embedded ? targets : [''];
		for (const id of new Set(all.flatMap((target) => resolve(sql, target, note.owner)))) sharing.recompute(id, sharing.changerOf(id, editor), false, undefined, false, note.file_id);
	};
	return core;
}

/** Numbers that look random, the same each time for a seed. */
function numbers(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const NAMES = ['p.png', 'p.png', 'q.png', 'P.PNG', 'Été.png', 'E\u0301te\u0301.png', 'J\u030cx.png', 'a%_b.png', '\u{1d4b3}.png', '\uff21.png', 'scan'];
const FOLDERS = ['', 'One/', 'Two/', 'One/One/', 'A/', 'one/', 'É/'];
const NOTES = ['Diary.md', 'Trip.md', 'Plan.md'];
/** All that is stored of who may see what, and of what they were told. */
const TABLES = ['files', 'access', 'embed_access', 'kept_closed', 'embeds', 'log', 'agent_waits', 'agent_files', 'private_pictures', 'path_settings', 'rules', 'lifted_marks'];

/** What the Worker tells of a note sent as a whole file (http/agent-tools.ts `factsFor`). */
function wholeFacts(path: string, text: string): WorkerFacts {
	const reader = createFactsReader(path);
	reader.push(text);
	const { facts } = reader.end(true);
	return { private: facts.ok ? isPrivate(facts.value.properties) : true, facts: JSON.stringify(storedFacts(facts)) };
}

/**
 * The same random changes to two vaults, one of them `asBefore`; every table compared after each. `look` is asked of the other one then.
 * @param withPrivate - some agents get their person's Private files, switched on and off, in a vault of one person at first or of three. In
 *   the first vault, each of them is asked after every change about every file it has: whether it was given a closed one is then noted there
 */
function compare(seed: number, steps: number, look: (core: VaultCore, sql: Sql) => void, withPrivate = false): number {
	const random = numbers(seed);
	const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
	const chance = (p: number) => random() < p;
	let now = 1_800_000_000_000;
	let draws = 0;
	let failsAt: string | null = null;
	const sides = [bunSql(), bunSql()].map((sql, i) => {
		const { run } = sql;
		sql.run = (query, ...params) => {
			if (failsAt && new RegExp(`^\\s*(INSERT|DELETE|UPDATE)[^(]*\\b${failsAt}\\b`).test(query)) throw new Error(`no more writes to ${failsAt}`);
			return run.call(sql, query, ...params);
		};
		const boot = () => {
			const core = new VaultCore(sql, { conns: () => [], now: () => now });
			return i ? core : asBefore(core, sql);
		};
		return { sql, boot, core: boot() };
	});
	const [before, after] = sides;
	const { getRandomValues } = crypto;
	/** One call to both, that make up the same ids. */
	const both = <T>(call: (core: VaultCore) => T): T => {
		draws++;
		const [, answer] = sides.map(({ core }) => {
			const ids = numbers(seed * 7919 + draws);
			crypto.getRandomValues = ((bytes: Uint8Array) => bytes.map((_, i) => (bytes[i] = Math.floor(ids() * 256)))) as never;
			try {
				return { value: call(core) };
			} catch (error) {
				return { error };
			} finally {
				crypto.getRandomValues = getRandomValues;
			}
		});
		if ('error' in answer) throw answer.error;
		return answer.value;
	};
	/** A change the server may refuse, as it would from anybody. */
	const tried = (call: (core: VaultCore) => unknown) => {
		try {
			both(call);
		} catch {
			// RECOVER: refused; the tables are compared all the same.
		}
	};
	const as = (made: { personId: string; deviceId: string }): Principal => ({ vault: 'v', person: made.personId, device: made.deviceId });
	const arthur = as(both((core) => core.setup('Arthur', 'Laptop', 'A')));
	const people = [arthur];
	const agents: Principal[] = [];
	const join = (name: string) => people.push(as(both((core) => core.claim(core.invite(arthur, 'person'), name, name, name))));
	if (!withPrivate || seed % 2) {
		join('Basia');
		join('Carl');
	}
	/** What the machine of each agent with Private files got the last time it asked, by the agent's id. */
	const has = new Map<string, { fileId: string; version: number }[]>();
	/** What a device gets now: asked in both vaults when that may be noted there. */
	const filesOf = (by: Principal) => {
		if (!withPrivate) return after.core.snapshot(by).files;
		const { files } = both((core) => core.snapshot(by));
		const agent = after.core.people.agents.notEnded().find(({ agent }) => agent.agentId === agentOf.get(by.device));
		if (agent?.agent.includePrivate) has.set(agent.agent.agentId, files.map(({ fileId, version }) => ({ fileId, version })));
		return files;
	};
	/** The agents by their machines. */
	const agentOf = new Map<string, string>();
	/** (Of a file it made, that somebody else has written in since, it has what it made itself.) */
	const askOf = (reader: Reader, { fileId, version }: { fileId: string; version: number }) => {
		const row = getFile(before.sql, fileId);
		if (!row || row.deleted || (row.version !== version && before.core.people.agents.made(reader.agent!.agentId, fileId))) return 'hidden';
		return inside(before.core).level(reader, row);
	};
	const askOfAll = () => {
		for (const reader of before.core.people.agents.notEnded()) if (reader.agent.includePrivate) for (const file of has.get(reader.agent.agentId) ?? []) askOf(reader, file);
	};
	/** Those that were given a closed file go on as if they weren't, with what they would have then: so that what closes next is asked about too. */
	const startAnew = () => {
		const { sql } = before.core as unknown as { sql: Sql };
		for (const reader of before.core.people.agents.notEnded()) {
			const [agentId, key] = [reader.agent.agentId, `closed-given:${reader.agent.agentId}`];
			const isNoted = () => sql.all('SELECT 1 FROM meta WHERE key = ?', key).length > 0;
			if (!isNoted()) continue;
			const getsOpen = (file: { fileId: string; version: number }) => {
				let gets = false;
				const undone = new Error();
				try {
					sql.tx(() => {
						sql.run('DELETE FROM meta WHERE key = ?', key);
						inside(before.core).agentMade.forget();
						gets = askOf(reader, file) !== 'hidden' && !isNoted();
						throw undone;
					});
				} catch (error) {
					if (error !== undone) throw error;
				}
				return gets;
			};
			has.set(agentId, (has.get(agentId) ?? []).filter(getsOpen));
			for (const side of sides) {
				side.sql.run('DELETE FROM meta WHERE key = ?', key);
				inside(side.core).agentMade.forget();
			}
		}
	};

	const embed = () => pick([(n: string) => `![[${n}]]`, (n: string) => `![[${n}#page=2|200]]`, (n: string) => `![[${pick(FOLDERS)}${n}]]`, (n: string) => `![](../${encodeURI(n)})`, (n: string) => `![[${n.toUpperCase()}]]`])(pick(NAMES));
	const text = () => `${chance(0.35) ? PRIVATE : ''}${chance(0.2) ? '#hush\n' : ''}${Array.from({ length: Math.floor(random() * 3) }, embed).join(' ')}\n`;
	const picture = (path: string, over: { fileId?: string; base: number | null }): CommitOp => {
		const hash = `content ${draws} ${Math.floor(random() * 1e9)}`;
		return { op: 'put', path, ...over, hash, size: 3, mtime: 1, chunks: [{ hash: `chunk ${hash}`, size: 3 }] };
	};
	const commit = (by: Principal, ops: CommitOp[]) =>
		tried((core) => {
			for (const op of ops) if (op.op === 'put') for (const { hash, size } of op.chunks) core.chunkPresent(by, hash, size);
			core.commit(by, ops);
		});
	/** What a device sends itself, with the marker its new files wait for. */
	let marker = 0;
	const fromDevice = (by: Principal, op: CommitOp, facts: WorkerFacts | null = null) =>
		tried((core) => {
			if (op.op === 'put') for (const { hash, size } of op.chunks) core.chunkPresent(by, hash, size);
			core.commit(by, [op], [facts], marker, true, true);
		});
	const step = () => {
		const by = chance(0.65) ? arthur : pick([...people, ...agents]);
		const files = filesOf(by);
		const file = files.length ? pick(files) : null;
		const some = (): CommitOp[] => {
			if (!file || chance(0.55)) return [chance(0.4) ? picture(pick(FOLDERS) + pick(NAMES), { base: null }) : { op: 'note', path: pick(FOLDERS) + pick(NOTES), update: noteOf(text()), mtime: 1 }];
			const { fileId, version: base } = file;
			if (chance(0.3)) return [{ op: 'delete', fileId, base }];
			if (file.kind === 'blob' && chance(0.3)) return [picture(file.path, { fileId, base })];
			return [{ op: 'rename', fileId, base, to: pick(FOLDERS) + pick(file.kind === 'note' ? NOTES : NAMES) }];
		};
		pick([
			() => commit(by, some()),
			() => commit(by, some()),
			() => commit(by, Array.from({ length: 5 }, some).flat()),
			() => file?.kind === 'note' && ((t) => tried((core) => (core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(by, file.fileId, t)))(text()),
			() => {
				const [kind, target, level] = [pick(['file', 'folder'] as const), pick(['One', 'Two', 'A']), pick(['hidden', null] as const)];
				tried((core) => core.setPathSetting(by, kind as PathSetting['kind'], kind === 'file' ? (file?.fileId ?? '') : target, level));
			},
			() => {
				const rules = chance(0.5) ? [] : [{ id: 'r', filter: pick(['file.inFolder("One")', 'file.hasTag("hush")', 'file.ext == "png"']), who: 'everyone' as const, level: pick(['hidden', 'read'] as const) }];
				tried((core) => core.setRules(by, rules));
			},
			() => {
				const held = after.core.heldFiles(by);
				if (held.length) ((id) => tried((core) => core.release(by, id)))(pick(held).fileId);
			},
			() => {
				// (More than `Attachments` keeps lists of, and of several people, some with a folder alone.)
				if (agents.length >= 10) return;
				const includePrivate = withPrivate && chance(0.7);
				const [owner, folders, secret] = [chance(0.7) ? arthur : pick(people), pick([[''], ['One'], ['Two', 'A']]), `key ${draws}`];
				let made: { person: string; device: string; agent: { agentId: string } } | null = null;
				tried((core) => {
					const { agentId } = core.agentCreate(owner, { name: `Claude ${draws}`, folders: folders.map((path) => ({ path, level: 'edit' as const })), includePrivate, hidden: [], hiddenExact: false, days: 30 }, secret);
					made = core.agentSignIn(agentId, secret, { name: 'cloud' });
				});
				if (!made) return;
				const { person, device, agent } = made as { person: string; device: string; agent: { agentId: string } };
				agents.push({ vault: 'v', person, device });
				agentOf.set(device, agent.agentId);
			},
			// Whether one gets Private files is changed. (Its machine then asks for all it may have.)
			() => {
				if (!withPrivate || !agents.length) return;
				const [{ person, device }, includePrivate] = [pick(agents), chance(0.7)];
				tried((core) => core.agentEdit(people.find((one) => one.person === person)!, agentOf.get(device)!, { includePrivate }));
				has.delete(agentOf.get(device)!);
			},
			// A note sent as a whole file: it's an attachment by its kind and a note by its name, until it's renamed to a picture's.
			() => {
				const [path, body] = [file?.kind === 'blob' && file.path.endsWith('.md') ? file.path : pick(FOLDERS) + pick(NOTES), text()];
				const op = picture(path, file?.path === path ? { fileId: file.fileId, base: file.version } : { base: null });
				fromDevice(by, op, wholeFacts(path, body));
			},
			// A picture whose device has edits on the way, and those arriving.
			() => (marker++, fromDevice(by, picture(pick(FOLDERS) + pick(NAMES), { base: null }))),
			() => tried((core) => core.mark(by, marker)),
			// Somebody's own file, that is nobody else's.
			() => fromDevice(by, picture('.obsidian/appearance.json', { base: null })),
			// A folder renamed: its marks first, then each of its files; the last one may never come.
			() => {
				const [from, to] = [pick(['One', 'Two', 'A']), pick(['One', 'Two', 'A', 'New'])];
				const moved = files.filter(({ path }) => path.startsWith(`${from}/`)).map(({ fileId, version, path }): CommitOp => ({ op: 'rename', fileId, base: version, to: to + path.slice(from.length) }));
				if (from !== to) commit(by, [{ op: 'folder', from, to }, ...moved.slice(0, chance(0.7) ? moved.length : -1)]);
			},
			// A lane, and what is taken into it.
			() => {
				if (!agents.length) return;
				const [agent, base] = [pick(agents), pick(['One', 'Two', 'A'])];
				let laneId = '';
				tried((core) => (laneId = core.laneOpen(agent, { name: 'try', base }).laneId));
				const there = filesOf(agent).filter(({ path }) => path.startsWith(`${base}/`)).map(({ path }) => path.slice(base.length + 1));
				if (laneId && there.length) ((paths) => tried((core) => core.laneTake(agent, laneId, paths, false)))([pick(there)]);
			},
			// The server starts again as after an update: it works out every file anew.
			() => {
				if (!chance(0.3)) return;
				for (const side of sides) {
					side.sql.run('DELETE FROM embed_access');
					side.sql.run("DELETE FROM meta WHERE key = 'embed_access'");
					side.core = side.boot();
				}
			},
			// A change that is undone halfway. (Tables both write in the same, whatever is passed over.)
			() => {
				const [ops, target, level] = [some().slice(0, 1), pick(['One', 'Two', 'A']), pick(['hidden', null] as const)];
				failsAt = pick(['log', 'embeds']);
				if (chance(0.5)) commit(by, ops);
				else tried((core) => core.setPathSetting(by, 'folder', target, level));
				failsAt = null;
			},
			() => {
				if (!chance(0.3)) return;
				if (people.length < 3) return join(`Person ${draws}`);
				const [gone] = people.splice(1, 1);
				agents.splice(0, agents.length, ...agents.filter(({ person }) => person !== gone.person));
				tried((core) => core.removePerson(arthur, gone.person));
			},
			() => chance(0.4) && sides.forEach((side) => (side.core = side.boot()))
		])();
	};

	let rows = 0;
	for (let i = 0; i < steps; i++) {
		if (withPrivate && chance(0.7)) startAnew();
		step();
		if (chance(0.5)) {
			now += pick([500, 2000, 31_000]);
			both((core) => core.tick());
		}
		askOfAll();
		for (const table of [...TABLES, "meta WHERE key LIKE 'closed-given:%'", `meta WHERE key LIKE '${LISTED}%'`]) {
			const [was, is] = sides.map(({ sql }) => sql.all(`SELECT * FROM ${table}`).map((row) => JSON.stringify(row)).sort());
			rows += is.length;
			expect([seed, i, table, is]).toEqual([seed, i, table, was]);
		}
		look(after.core, after.sql);
	}
	expect(before.core.nextDue()).toBe(after.core.nextDue());
	return rows;
}

/** More of them: `SEEDS=2000 bun test --timeout 3600000 tests/attachments.test.ts`. */
const SEEDS = Number(process.env.SEEDS ?? 60);

test('passing over the attachments nothing would come of leaves every table as working out all of them does, in random vaults', () => {
	let [rows, asked] = [0, 0];
	for (let seed = 1; seed <= SEEDS; seed++)
		rows += compare(seed, 25, (core, sql) => {
			// An embed counts for the attachments it did, in their order.
			const [embeds, owners] = [sql.all<{ target: string }>('SELECT DISTINCT target FROM embeds LIMIT 4'), sql.all<{ person_id: string }>('SELECT person_id FROM people')];
			for (const { target } of [...embeds, { target: 'none.png' }])
				for (const { person_id } of owners) {
					const was = resolve(sql, target, person_id);
					expect(inside(core).attachments.of(person_id).map((file) => file.id)).toEqual(was);
					asked += was.length;
				}
		});
	expect(rows).toBeGreaterThan(SEEDS * 500);
	expect(asked).toBeGreaterThan(SEEDS * 50);
}, 600_000);

test('that an access was given a closed file is noted as if it were asked about every file it has after every change, in random vaults', () => {
	let noted = 0;
	for (let seed = 1; seed <= SEEDS; seed++) compare(seed, 40, (_, sql) => (noted += sql.all("SELECT 1 FROM meta WHERE key LIKE 'closed-given:%'").length), true);
	expect(noted).toBeGreaterThan(SEEDS * 5);
}, 600_000);

test('all tables that working an attachment out goes by are looked at when they are written', async () => {
	const { BY_FILE, COUNTS_IN_META, FOR_ALL, FOR_AGENTS } = await import('../src/core/attachments');
	const read = new Set<string>();
	const watched = new WeakSet<VaultCore>();
	for (let seed = 1; seed <= 24; seed++)
		compare(seed, 25, (core) => {
			if (watched.has(core)) return;
			watched.add(core);
			const { sql } = core as unknown as { sql: Sql };
			const { attachments } = inside(core);
			const [{ all }, { run }] = [sql, sql];
			let [asked, wrote]: [string[] | null, boolean] = [null, false];
			sql.all = (query, ...params) => (asked?.push(query), all.call(sql, query, ...params)) as never;
			sql.run = (query, ...params) => ((wrote = true), run.call(sql, query, ...params));
			const during = <T>(work: () => T): T => {
				const [outer, had] = [asked, wrote];
				[asked, wrote] = [[], false];
				const done = work();
				// What was found counts only when nothing was written: the rest is worked out the next time too.
				if (!wrote) for (const query of asked) for (const [, table] of query.matchAll(/\b(?:FROM|JOIN)\s+(\w+)/g)) {
					read.add(table);
					// (Whether a file is in its owner's list already changes nobody's access.)
					if (table === 'meta' && !query.includes(`'${LISTED}'`)) expect(query).toContain(`'${COUNTS_IN_META}'`);
				}
				[asked, wrote] = [outer, had || wrote];
				return done;
			};
			const sharing = inside(core);
			const { recompute } = sharing;
			sharing.recompute = (...args) => during(() => recompute.apply(sharing, args));
			for (const [what, make] of [['ofFile', 2], ['ofName', 2], ['ofEmbeds', 2], ['ofAll', 1]] as const) {
				const keep = attachments[what] as (...args: unknown[]) => unknown;
				attachments[what] = ((...args: unknown[]) => keep.apply(attachments, args.map((arg, i) => (i === make ? () => during(arg as () => unknown) : arg)))) as never;
			}
		}, seed > 12);
	expect(read.size).toBeGreaterThan(5);
	expect([...read].filter((table) => ![BY_FILE, FOR_ALL, FOR_AGENTS].some((tables) => tables.has(table)))).toEqual([]);
}, 120_000);

test('what is kept goes when a row it may go by is written, and stays through the bookkeeping beside it', () => {
	const { core, sql } = updatedVault();
	const { attachments } = inside(core);
	const { run } = (core as unknown as { sql: Sql }).sql;
	let made = 0;
	const isKept = () => {
		const before = made;
		attachments.ofAll('what counts for all', () => ++made);
		return made === before;
	};
	isKept();
	const kept = (query: string, ...params: string[]) => (run(query, ...params), isKept());

	const [set, drop] = ['INSERT OR REPLACE INTO meta (key, value) VALUES', 'DELETE FROM meta WHERE key ='];
	expect([kept(`${set} (?, ?)`, 'nudge:agents:a', '1'), kept(`${set} ('gc_at', ?)`, '1'), kept(`${drop} ?`, 'nudge:agents:a'), kept(`${drop} 'gc_at'`)]).toEqual([true, true, true, true]);
	expect([kept(`${set} (?, ?)`, 'embed_access', 'done'), kept(`${set} ('embed_access', ?)`, 'done'), kept(`${drop} ?`, 'embed_access'), kept(`${drop} 'embed_access'`)]).toEqual([false, false, false, false]);
	// (Which row, isn't said.)
	expect([kept("DELETE FROM meta WHERE key LIKE 'gc%'"), kept('UPDATE meta SET value = ?', 'done'), kept('DELETE FROM meta')]).toEqual([false, false, false]);
	expect([kept('UPDATE people SET name = name'), kept('DELETE FROM rules'), kept('DELETE FROM path_settings')]).toEqual([false, false, false]);
	expect(sql.all('SELECT * FROM meta')).toEqual([]);
});

// ── What it costs ──

/** Folders with a note in each, and two pictures: one of a name of its own, one of a name that is in every folder. */
function vaultOf(folders: number): UpdatedVault {
	const v = updatedVault();
	const files = (i: number) => ({ [`${i}/pic ${i}.png`]: `PNG ${i}`, [`${i}/image.png`]: `PNG image ${i}`, [`${i}/Note ${i}.md`]: `![[pic ${i}.png]] ![[${i}/image.png]]\n` });
	v.put(Object.assign({}, ...Array.from({ length: folders }, (_, i) => files(i))));
	return v;
}
const act = (v: UpdatedVault, ops: CommitOp[]) => {
	for (const result of v.core.commit(v.arthur, ops)) expect(result.ok).toBe(true);
};
const fileAt = (v: UpdatedVault, path: string) => v.sql.all<{ fileId: string; version: number }>('SELECT file_id AS fileId, version FROM files WHERE path = ? AND deleted = 0', path)[0];
const setText = (v: UpdatedVault, path: string, text: string) => (v.core as unknown as { setNoteText(p: Principal, id: string, text: string): void }).setNoteText(v.arthur, fileAt(v, path).fileId, text);

const CHANGES: [what: string, prepare: (v: UpdatedVault) => () => void][] = [
	['a new note with an embed', (v) => () => act(v, [{ op: 'note', path: 'New.md', update: noteOf('![[pic 1.png]]\n'), mtime: 1 }])],
	['a note that embeds something else', (v) => {
		act(v, [{ op: 'note', path: 'Own.md', update: noteOf('![[pic 1.png]]\n'), mtime: 1 }]);
		return () => setText(v, 'Own.md', `${PRIVATE}![[pic 2.png]]\n`);
	}],
	['a deleted picture', (v) => (({ fileId, version }) => () => act(v, [{ op: 'delete', fileId, base: version }]))(fileAt(v, '1/pic 1.png'))],
	['a renamed picture', (v) => (({ fileId, version }) => () => act(v, [{ op: 'rename', fileId, base: version, to: '1/other.png' }]))(fileAt(v, '1/pic 1.png'))],
	['a folder of 20 notes marked Private', (v) => {
		act(v, Array.from({ length: 20 }, (_, i) => ({ op: 'note', path: `Shut/${i}.md`, update: noteOf(`![[pic ${i}.png]]\n`), mtime: 1 })));
		return () => v.core.setPathSetting(v.arthur, 'folder', 'Shut', 'hidden');
	}]
];

/** What a change asks the database, its questions and the rows it gets, as `Meter.asked` counts them. `anew`: the server has just started. */
function costs(folders: number, prepare: (typeof CHANGES)[number][1], anew: boolean): number {
	const v = vaultOf(folders);
	const run = prepare(v);
	for (let i = 0; i < 3; i++) v.put({});
	if (anew) v.restart();
	// (A change by which it knows the vault's attachments again.)
	else setText(v, '3/Note 3.md', `Again ![[pic 3.png]] ![[3/image.png]] ![[pic 4.png]]\n`);
	const { meter } = v.core as unknown as { meter: { asked: number } };
	const before = meter.asked;
	run();
	return meter.asked - before;
}

for (const [what, prepare] of CHANGES)
	test(`${what} asks as much more of a vault as that has more files, right after a start, and no more than that`, () => {
		const [small, large] = [costs(15, prepare, true), costs(60, prepare, true)];
		expect(large).toBeLessThan(small * 4.4);
		// For each file there, at the very most.
		expect(large / 180).toBeLessThan(what.includes('folder') ? 45 : 25);
	}, 60_000);

test('what a change goes by is known from the one before it: it asks about as much of a large vault as of a small one', () => {
	const asked = CHANGES.map(([what, prepare]) => ({ what, small: costs(15, prepare, false), large: costs(60, prepare, false) }));
	// (Marks count for every file, so those are all looked at.)
	for (const { what, small, large } of asked) expect([what, large < (what.includes('folder') ? small * 4.4 : small + 150)]).toEqual([what, true]);
}, 60_000);

test('no question of a change that is asked again for each file reads through the whole table of files', () => {
	for (const [what, prepare] of CHANGES) {
		const v = vaultOf(40);
		const run = prepare(v);
		v.restart();
		const { sql } = v;
		const { all } = sql;
		const asked = new Map<string, { times: number; params: unknown[] }>();
		sql.all = ((query: string, ...params: never[]) => {
			asked.set(query, { times: (asked.get(query)?.times ?? 0) + 1, params });
			return all.call(sql, query, ...params);
		}) as typeof all;
		run();
		sql.all = all;
		const often = [...asked].filter(([, { times }]) => times > 4);
		// (A picture gone or renamed is one thing.)
		expect(often.length).toBeGreaterThan(what.endsWith('picture') ? 0 : 5);
		// How SQLite says it goes about each. A SCAN is every row, by way of an index too.
		const plans = often.flatMap(([query, { params }]) => (all.call(sql, `EXPLAIN QUERY PLAN ${query}`, ...(params as never[])) as { detail: string }[]).map(({ detail }) => [what, detail]));
		expect(plans.filter(([, detail]) => /^SCAN (files|f|access|embeds|e|embed_access)\b/.test(detail))).toEqual([]);
	}
}, 60_000);

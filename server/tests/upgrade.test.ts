import { ReadAhead } from '../src/core/read-ahead';
import { expect, test } from 'bun:test';
import { NO_END } from '@oxidian/protocol';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';
import { getFile, toMeta } from '../src/core/rows';

/**
 * A deployed server updated by the "Update Oxidian server" workflow keeps its database: each release's migrations
 * must bring a database made by any earlier release to today's shape.
 */
const columns = (sql: ReturnType<typeof bunSql>) =>
	Object.fromEntries(
		sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((t) => [
			t.name,
			sql.all<{ name: string }>(`PRAGMA table_info(${t.name})`).map((c) => c.name).sort()
		])
	);

/** A database as the given release left it: migration 0 as published, and only the migrations it had. */
function databaseFrom(release: '0.1.0' | '0.1.2') {
	const sql = bunSql();
	new VaultCore(sql, { conns: () => [] });
	sql.run('DELETE FROM _migrations WHERE n > 0');
	// 0.1.0 and 0.1.1 had neither column; 0.1.2 and 0.1.3 had both in migration 0.
	if (release === '0.1.0') {
		sql.db.run('ALTER TABLE files DROP COLUMN handed_from');
		sql.db.run('ALTER TABLE rules DROP COLUMN scope');
	}
	return sql;
}

const fresh = () => {
	const sql = bunSql();
	new VaultCore(sql, { conns: () => [] });
	return sql;
};

for (const release of ['0.1.0', '0.1.2'] as const) {
	test(`a vault made by server ${release} works after updating`, () => {
		const sql = databaseFrom(release);
		const core = new VaultCore(sql, { conns: () => [] });
		expect(columns(sql)).toEqual(columns(fresh()));
		const admin = core.setup('Arthur', 'Laptop', 'AAAA');
		const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
		core.setRules(p, [{ id: 'r', filter: 'file.inFolder("X")', who: 'everyone', level: 'hidden' }]);
		expect(core.rules(p).map((r) => r.id)).toEqual(['r']);
		const basia = core.claim(core.invite(p, 'person'), 'Basia', 'b', 'BBBB');
		core.removePerson(p, basia.personId);
		// Running the migrations again changes nothing.
		new VaultCore(sql, { conns: () => [] });
		expect(columns(sql)).toEqual(columns(fresh()));
	});
}

for (const from of ['before migration 7', 'after migration 7 (0.1.12)'] as const) {
	test(`files emptied or renamed on an earlier server keep the right content after updating, ${from}`, () => {
		const sql = bunSql();
		new VaultCore(sql, { conns: () => [] });
		const chunk = (file: string, version: number, size: number) =>
			sql.run("INSERT INTO file_chunks (file_id, version, ord, hash, size) VALUES (?, ?, 0, ?, ?)", file, version, `${file}-h${version}`, size);
		const file = (id: string, path: string, version: number, size: number) =>
			sql.run("INSERT INTO files (file_id, path, scope, owner, kind, version, hash, size, mtime, path_key) VALUES (?, ?, 'vault', 'p', 'blob', ?, 'h', ?, 0, ?)", id, path, version, size, path.toLowerCase());
		// Emptied: 5000 bytes at version 1, then an empty version 2 (no chunks). Renamed: content at 1, renamed to 2.
		file('emptied', 'Data/log.bin', 2, 0);
		chunk('emptied', 1, 5000);
		file('renamed', 'Pics/b.png', 2, 300);
		chunk('renamed', 1, 300);
		if (from === 'before migration 7') {
			sql.run('UPDATE files SET content_version = NULL');
			sql.run('DELETE FROM _migrations WHERE n >= 7');
		} else {
			// What 0.1.12's migration 7 left: the emptied file pointing at its old content.
			sql.run("UPDATE files SET content_version = 1");
			sql.run('DELETE FROM _migrations WHERE n >= 8');
		}
		new VaultCore(sql, { conns: () => [] });
		const meta = (id: string) => toMeta(new ReadAhead(sql), getFile(sql, id)!, 'edit');
		expect(meta('emptied').chunks).toEqual([]);
		expect(meta('renamed').chunks).toEqual([{ hash: 'renamed-h1', size: 300 }]);
	});
}

test('a vault from server 0.3.0 (before agents) works after updating, and its person can make one', () => {
	const sql = bunSql();
	let now = Date.now();
	const options = { conns: () => [], now: () => now };
	const earlier = new VaultCore(sql, options);
	const admin = earlier.setup('Arthur', 'Laptop', 'AAAA');
	const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const [made] = earlier.commit(p, [{ op: 'note', path: 'Site/a.md', update: 'AAA=', mtime: 1 }]);
	expect(made.ok).toBe(true);
	// As 0.3.0 left it: its last migration was 29, and none of these tables were there.
	for (const table of ['agents', 'agent_machines', 'agent_chats', 'agent_files', 'agent_log', 'agent_chunks', 'agent_waits', 'private_pictures', 'exact_folders', 'claims', 'lanes', 'lane_files', 'lane_texts', 'lane_places', 'lane_copies']) sql.db.run(`DROP TABLE ${table}`);
	sql.run('DELETE FROM _migrations WHERE n >= 30');

	now += 60_000;
	const core = new VaultCore(sql, options);
	expect(columns(sql)).toEqual(columns(fresh()));
	expect(core.snapshot(p).files.map((f) => f.path)).toEqual(['Site/a.md']);
	const agent = core.agentCreate(p, { name: 'Claude', folders: [{ path: 'Site', level: 'read' }], includePrivate: false, hidden: [], hiddenExact: false, days: 1 }, 'hash');
	const machine = core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	expect(core.snapshot({ vault: 'v', person: machine.person, device: machine.device }).files.map((f) => [f.path, f.level])).toEqual([['Site/a.md', 'read']]);
	// Running the migrations again changes nothing.
	new VaultCore(sql, { conns: () => [] });
	expect(columns(sql)).toEqual(columns(fresh()));
});

test('a server that ran every later step before 32 was there gets that one, and nothing else changes', () => {
	const sql = fresh();
	const steps = () => sql.all<{ n: number }>('SELECT n FROM _migrations ORDER BY n').map((r) => r.n);
	const shape = () => sql.all('SELECT name, sql FROM sqlite_master ORDER BY name');
	const [ran, all] = [steps(), shape()];
	for (const table of ['pdf_deleted', 'pdf_sent']) sql.db.run(`DROP TABLE ${table}`);
	sql.run('DELETE FROM _migrations WHERE n = 32');
	new VaultCore(sql, { conns: () => [] });
	expect([steps(), shape()]).toEqual([ran, all]);
	expect(ran).toContain(32);
});

test('a server that ran step 46 before 44 was there gets that too; and one from before both, and up again', () => {
	const sql = bunSql();
	const ran = () => sql.all<{ n: number }>('SELECT n FROM _migrations ORDER BY n').map((r) => r.n);
	const options = { conns: () => [], now: () => 1_800_000_000_000 };
	const core = new VaultCore(sql, options);
	expect(ran().slice(-6)).toEqual([44, 46, 47, 48, 49, 51]);
	// These are other branches': neither run nor written down, so a server that has one runs it then.
	expect(ran()).not.toContain(45);
	expect(ran()).not.toContain(50);

	const admin = core.setup('Anna', 'Laptop', 'AAAA');
	const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
	core.setPathSetting(p, 'folder', 'Diary', 'hidden');
	const note = (path: string) => core.commit(p, [{ op: 'note', path, update: 'AAA=', mtime: 1 }], [], null, false, true)[0];
	const made = note('Diary/a.md');
	expect(made.ok).toBe(true);
	// As a server from before the step leaves it: it knows none of these tables, and what it's not told stays.
	sql.run("INSERT INTO left_closed (file_id, person, device, path, path_key, name_key, hash, size, kept, words, at) VALUES ('x', ?, ?, 'Diary/b.csv', 'diary/b.csv', 'b.csv', 'h', 99, '[\"\"]', '[]', 1)", p.person, p.device);
	sql.run("INSERT INTO files (file_id, path, scope, owner, kind, version, path_key) VALUES ('old', 'Diary/old.md', 'vault', ?, 'note', 1, 'old')", p.person);
	// 0.10.0 to 0.11.1 had 46 alone, and neither ran nor wrote down the one before it.
	const without = () => {
		sql.db.run('DROP INDEX chunks_unused');
		sql.run('DELETE FROM _migrations WHERE n = 44');
	};
	without();
	const again = new VaultCore(sql, options);
	expect(ran().slice(-6)).toEqual([44, 46, 47, 48, 49, 51]);
	expect(columns(sql)).toEqual(columns(fresh()));
	expect(sql.all("SELECT name FROM sqlite_master WHERE name = 'chunks_unused'")).toHaveLength(1);
	expect(sql.all('SELECT file_id FROM left_closed')).toEqual([{ file_id: 'x' }]);
	expect(again.pathSettings(p)).toEqual([{ kind: 'folder', target: 'Diary', level: 'hidden' }]);
	// From before the step: it's made, and the rest is as it was.
	for (const table of ['left_closed', 'came_closed', 'came_from', 'marked_closed']) sql.db.run(`DROP TABLE ${table}`);
	without();
	sql.run('DELETE FROM _migrations WHERE n = 46');
	new VaultCore(sql, options);
	expect(columns(sql)).toEqual(columns(fresh()));
});

test('a vault from before step 47: what is in its files is there, and what was under way is sent once more', () => {
	const sql = bunSql();
	const options = { conns: () => [], now: () => 1_800_000_000_000 };
	const earlier = new VaultCore(sql, options);
	const admin = earlier.setup('Anna', 'Laptop', 'AAAA');
	const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const [stored, underWay] = ['a'.repeat(64), 'b'.repeat(64)];
	const put = (core: VaultCore, path: string, hash: string) => core.commit(p, [{ op: 'put', path, base: null, hash, size: 5, mtime: 1, chunks: [{ hash, size: 5 }] }], [], null, false, true)[0];
	for (const hash of [stored, underWay]) earlier.chunkPresent(p, hash, 5);
	expect(put(earlier, 'a.bin', stored)).toMatchObject({ ok: true });
	sql.db.run('ALTER TABLE chunks DROP COLUMN sent');
	sql.run('DELETE FROM _migrations WHERE n = 47');

	const core = new VaultCore(sql, options);
	expect(columns(sql)).toEqual(columns(fresh()));
	expect(core.missing(p, [stored, underWay])).toEqual([underWay]);
	core.chunkPresent(p, underWay, 5);
	expect(put(core, 'b.bin', underWay)).toMatchObject({ ok: true });
});

test('a vault from server 0.4 keeps its accesses and their ends after updating, and one rolled back to it goes on', () => {
	const sql = bunSql();
	const DAY = 86_400_000;
	let now = Math.floor(Date.now() / DAY) * DAY + 1000;
	const options = { conns: () => [], now: () => now };
	const earlier = new VaultCore(sql, options);
	const admin = earlier.setup('Arthur', 'Laptop', 'AAAA');
	const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
	// As 0.4 left it: its last migration was 30.
	const back = () => {
		for (const table of ['agent_chats', 'lane_places', 'lane_copies']) sql.db.run(`DROP TABLE ${table}`);
		for (const [table, column] of [['agent_machines', 'chats'], ['agent_machines', 'hidden'], ['agents', 'hidden'], ['agents', 'hidden_exact'], ['agent_files', 'by_chats'], ['lanes', 'chats']]) sql.db.run(`ALTER TABLE ${table} DROP COLUMN ${column}`);
		sql.run('DELETE FROM _migrations WHERE n >= 34');
	};
	const [copy] = earlier.commit(p, [{ op: 'note', path: 'Site/Lanes/try x1y2/Été/Plan.md', update: 'AAA=', mtime: 1 }]);
	back();
	/** The statements 0.4 writes with, word for word: they name their columns, so what is added beside them must need no value. */
	const as04 = {
		machine: (id: string) => sql.run('INSERT INTO agent_machines (device_id, agent_id, name, created, last_seen, build, country) VALUES (?, ?, ?, ?, ?, ?, ?)', id, 'agent0000001', id, now, now, null, null),
		change: (file: string) =>
			sql.run(
				`INSERT INTO agent_files (agent_id, file_id, action, path, from_path, first_at, last_at, made) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT (agent_id, file_id) DO UPDATE SET action = excluded.action, path = excluded.path, from_path = excluded.from_path, last_at = excluded.last_at`,
				'agent0000001', file, 'new', `Site/${file}.md`, null, now, now, 1
			),
		calls: (n: number) => sql.run('UPDATE agents SET calls_hour = ?, calls = ?, calls_day = ?, day_calls = ?, day_rows = ? WHERE agent_id = ?', Math.floor(now / 3_600_000), n, Math.floor(now / DAY), n, 49_000, 'agent0000001')
	};
	sql.run(
		`INSERT INTO agents (agent_id, person_id, name, color, folders, include_private, secret_hash, key_made, created, expires, seen_at, made_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		'agent0000001', admin.personId, 'Claude', '#112233', '[{"path":"Site","level":"edit"}]', 0, 'hash', now, now, now + 9 * DAY, now, admin.deviceId
	);
	as04.machine('m1');
	as04.change('f1');
	as04.calls(123);
	// With a lane at work, whose copy is found by its path.
	sql.run("INSERT INTO lanes (lane_id, name, base, folder, person_id, agent_id, created) VALUES ('lane1', 'try', 'Site', 'Site/Lanes/try x1y2', ?, 'agent0000001', ?)", admin.personId, now);
	for (const [path, removed] of [['Été/Plan.md', 0], ['gone.md', 1]] as const)
		sql.run("INSERT INTO lane_files (lane_id, path_key, path, base_file_id, base_version, base_hash, removed) VALUES ('lane1', ?, ?, ?, 1, 'x', ?)", path.toLowerCase(), path, `of ${path}`, removed);

	const core = new VaultCore(sql, options);
	expect(columns(sql)).toEqual(columns(fresh()));
	const [agent] = core.agentList(p);
	expect(sql.all('SELECT * FROM lane_copies')).toEqual([{ file_id: (copy as { fileId: string }).fileId, base_file_id: 'of Été/Plan.md', by_agent: 'agent0000001' }]);
	expect(agent).toMatchObject({ expires: now + 9 * DAY, requestsToday: 123, machines: [{ deviceId: 'm1' }], hidden: [], hiddenExact: false });
	expect(core.agentUse(p, agent.agentId)).toMatchObject({ chats: [], unknown: 1 });
	// What the quotas went by is nothing again: a server rolled back would hold it against the day.
	expect(sql.all('SELECT day_rows FROM agents')).toEqual([{ day_rows: 0 }]);
	expect(core.agentEdit(p, agent.agentId, { days: null }).expires).toBe(NO_END);

	now += 60_000;
	as04.machine('m2');
	as04.change('f1');
	as04.change('f2');
	const again = new VaultCore(sql, options);
	expect(again.agentList(p)[0].machines.map((m) => m.deviceId)).toEqual(['m2', 'm1']);
	expect(again.agentChanges(p, agent.agentId).changes.map((c) => [c.fileId, c.by]).sort()).toEqual([['f1', undefined], ['f2', undefined]]);
	// Its next alarm is one that can be set (in nanoseconds, 64 bits), as 0.4 asks for the earliest end there is.
	const [{ t }] = sql.all<{ t: number }>('SELECT MIN(expires) AS t FROM agents WHERE ended IS NULL');
	expect(BigInt(t) * 1_000_000n < 2n ** 63n).toBe(true);
});

test("server 0.1.2's single hand-over id still scopes the removed person's rules", () => {
	const sql = databaseFrom('0.1.2');
	const core = new VaultCore(sql, { conns: () => [] });
	const admin = core.setup('Arthur', 'Laptop', 'AAAA');
	const p = { vault: 'v', person: admin.personId, device: admin.deviceId };
	const carl = core.claim(core.invite(p, 'person'), 'Carl', 'c', 'CCCC');
	sql.run(
		"INSERT INTO files (file_id, path, scope, owner, kind, version, path_key, facts, handed_from) VALUES ('f1', 'BP/x.md', 'vault', ?, 'note', 1, 'bp/x.md', ?, 'basia')",
		admin.personId,
		JSON.stringify({ properties: {}, tags: [], links: [], embeds: [], hasCode: false })
	);
	sql.run(
		"INSERT INTO rules (rule_id, owner, filter, who, level, ord, scope) VALUES ('b', ?, ?, ?, 'hidden', 0, 'basia')",
		admin.personId,
		JSON.stringify('file.inFolder("BP")'),
		JSON.stringify([carl.personId])
	);
	(core as unknown as { sharing: { recompute(id: string, editor: string | null): void } }).sharing.recompute('f1', admin.personId);
	const level = sql.all<{ level: string; pending: string | null }>('SELECT level, pending FROM access WHERE file_id = ? AND person_id = ?', 'f1', carl.personId)[0];
	expect(level).toEqual({ level: 'hidden', pending: null });
});

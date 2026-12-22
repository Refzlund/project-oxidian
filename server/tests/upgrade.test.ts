import { expect, test } from 'bun:test';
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
		const meta = (id: string) => toMeta(sql, getFile(sql, id)!, 'edit');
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
	for (const table of ['agents', 'agent_machines', 'agent_files', 'agent_log', 'agent_chunks', 'agent_waits', 'private_pictures', 'exact_folders', 'claims', 'lanes', 'lane_files', 'lane_texts']) sql.db.run(`DROP TABLE ${table}`);
	sql.run('DELETE FROM _migrations WHERE n >= 30');

	now += 60_000;
	const core = new VaultCore(sql, options);
	expect(columns(sql)).toEqual(columns(fresh()));
	expect(core.snapshot(p).files.map((f) => f.path)).toEqual(['Site/a.md']);
	const agent = core.agentCreate(p, { name: 'Claude', folders: [{ path: 'Site', level: 'read' }], includePrivate: false, days: 1 }, 'hash');
	const machine = core.agentSignIn(agent.agentId, 'hash', { name: 'cloud' });
	expect(core.snapshot({ vault: 'v', person: machine.person, device: machine.device }).files.map((f) => [f.path, f.level])).toEqual([['Site/a.md', 'read']]);
	// Running the migrations again changes nothing.
	new VaultCore(sql, { conns: () => [] });
	expect(columns(sql)).toEqual(columns(fresh()));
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

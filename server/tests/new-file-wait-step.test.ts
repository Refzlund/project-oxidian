import { expect, test } from 'bun:test';
import { migrate } from '../src/core/schema';
import { VaultCore } from '../src/core/vault';
import { bunSql } from '../src/local/bun-sql';

/** Step 51 on a server where files wait already: they go on waiting, whatever ran before it, and a device's mark looks at none but its own. */

const steps = (sql: ReturnType<typeof bunSql>) => sql.all<{ n: number }>('SELECT n FROM _migrations ORDER BY n').map((r) => r.n);
const shape = (sql: ReturnType<typeof bunSql>) => sql.all('SELECT name, sql FROM sqlite_master ORDER BY name');

/** A server from before the step, with a picture that waits for its device. */
function before() {
	const sql = bunSql();
	const core = new VaultCore(sql, { conns: () => [], now: () => 1_800_000_000_000 });
	const { personId, deviceId } = core.setup('Ada', "Ada's phone", 'A');
	const p = { vault: 'v', person: personId, device: deviceId };
	core.chunkPresent(p, 'boat', 4);
	core.commit(p, [{ op: 'put', path: 'boat.png', base: null, hash: 'boat', size: 4, mtime: 1, chunks: [{ hash: 'boat', size: 4 }] }], [], 1, true, true, 'a-start');
	sql.run('DROP INDEX files_wait_mark');
	sql.db.run('ALTER TABLE files DROP COLUMN wait_run');
	sql.run('CREATE INDEX files_wait_device ON files (wait_device) WHERE wait_device IS NOT NULL');
	sql.run('DELETE FROM _migrations WHERE n = 51');
	return { sql, p };
}
const waiting = (sql: ReturnType<typeof bunSql>) => sql.all('SELECT path, wait_device, wait_mark, wait_run FROM files');

test('what waits goes on waiting, with no start said, and running it again changes nothing', () => {
	const { sql, p } = before();
	const fresh = bunSql();
	migrate(fresh);
	for (let i = 0; i < 2; i++) {
		migrate(sql);
		expect(waiting(sql)).toEqual([{ path: 'boat.png', wait_device: p.device, wait_mark: 1, wait_run: null }]);
		expect([steps(sql), shape(sql)]).toEqual([steps(fresh), shape(fresh)]);
		// Written down as not run (a server that was put back from a copy): it finds everything there.
		sql.run('DELETE FROM _migrations WHERE n = 51');
	}
	migrate(sql);
	expect(steps(sql)).toContain(51);
	// 50 is another branch's: a server that has it runs it then.
	expect(steps(sql)).not.toContain(50);
});

test("a mark finds its device's files by it, and an older server's question does too", () => {
	const { sql } = before();
	migrate(sql);
	const plan = (query: string) => sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`).map((row) => row.detail);
	expect(plan("SELECT * FROM files WHERE wait_device = 'a' AND wait_mark <= 1")).toEqual(['SEARCH files USING INDEX files_wait_mark (wait_device=? AND wait_mark<?)']);
	expect(plan("SELECT 1 FROM files WHERE wait_device = 'a'")).toEqual([expect.stringContaining('files_wait_mark (wait_device=?)')]);
});

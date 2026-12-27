import { expect, test } from 'bun:test';
import { migrate } from '../src/core/schema';
import { bunSql } from '../src/local/bun-sql';

/** Step 49 on a server that already has reports: they stay, saying nothing of any calendar view. */
test("a phone's report from before the server kept calendar views stays, with none said", () => {
	const sql = bunSql();
	migrate(sql);
	// As the server before it left the table.
	sql.run('ALTER TABLE reminder_status DROP COLUMN rule_views');
	sql.run('DELETE FROM _migrations WHERE n = 49');
	sql.run("INSERT INTO reminder_status (device_id, person_id, on_, planned_until, at) VALUES ('phone', 'person', 1, 5, 1)");

	migrate(sql);
	const report = { device_id: 'phone', person_id: 'person', on_: 1, planned_until: 5, at: 1, rule_views: null };
	expect(sql.all('SELECT * FROM reminder_status')).toEqual([report]);

	// Rolled back, an older server's report clears what a newer one kept.
	sql.run("UPDATE reminder_status SET rule_views = '[]'");
	sql.run("INSERT OR REPLACE INTO reminder_status (device_id, person_id, on_, planned_until, at) VALUES ('phone', 'person', 1, 5, 1)");
	expect(sql.all('SELECT * FROM reminder_status')).toEqual([report]);
	migrate(sql);
	expect(sql.all('SELECT * FROM _migrations WHERE n = 49')).toHaveLength(1);
});

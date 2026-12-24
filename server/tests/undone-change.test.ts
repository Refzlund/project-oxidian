import { expect, test } from 'bun:test';
import { updatedVault } from './updated-vault';

/** What the server keeps in memory of rules and marks is read again after a change that was undone. */

/** Has the vault's writes to a table fail after some of them, as a database does that takes no more. */
function failing(sql: ReturnType<typeof updatedVault>['sql'], table: string, after: number, work: () => void): void {
	const { run } = sql;
	let left = after;
	sql.run = (query, ...params) => {
		if (new RegExp(`^\\s*INSERT INTO ${table}\\b`).test(query) && left-- <= 0) throw new Error('no more writes today');
		return run.call(sql, query, ...params);
	};
	try {
		work();
	} finally {
		sql.run = run;
	}
}

test('marks are read again after an undone change', () => {
	const v = updatedVault();
	v.put({ 'Trips/a.png': 'A', 'Trips/b.png': 'B' });
	failing(v.sql, 'access', 1, () => expect(() => v.core.setPathSetting(v.arthur, 'folder', 'Trips', 'hidden')).toThrow('no more writes today'));
	// Nothing of it is stored.
	expect(v.sql.all('SELECT * FROM path_settings')).toEqual([]);
	expect(v.pictures(v.basia!)).toEqual(['Trips/a.png', 'Trips/b.png']);

	expect(v.core.sharingTree(v.arthur).settings).toEqual([]);
	expect(v.core.pathSettings(v.arthur)).toEqual([]);

	// The next try works.
	v.core.setPathSetting(v.arthur, 'folder', 'Trips', 'hidden');
	expect(v.core.pathSettings(v.arthur)).toEqual([{ kind: 'folder', target: 'Trips', level: 'hidden' }]);
	expect(v.pictures(v.basia!)).toEqual([]);
});

test('rules are read again after an undone change', () => {
	const v = updatedVault();
	v.put({ 'Trips/a.png': 'A', 'Trips/b.png': 'B' });
	const rule = { id: 'r', filter: 'file.inFolder("Trips")', who: 'everyone' as const, level: 'hidden' as const };
	failing(v.sql, 'access', 1, () => expect(() => v.core.setRules(v.arthur, [rule])).toThrow('no more writes today'));
	expect(v.sql.all('SELECT * FROM rules')).toEqual([]);
	expect(v.pictures(v.basia!)).toEqual(['Trips/a.png', 'Trips/b.png']);

	expect(v.core.rules(v.arthur)).toEqual([]);
});

import { expect, test } from 'bun:test';
import { NoteHistory } from '../src/core/note-history';
import { migrate } from '../src/core/schema';
import { bunSql } from '../src/local/bun-sql';

/** What an agent replaces is kept when someone else wrote it last (`NoteHistory.keepOthers`), and nothing floods it. */
test('the text before an agent’s write is kept only when a person, or an unknown source, changed it last', () => {
	const sql = bunSql();
	migrate(sql);
	const history = new NoteHistory(sql, () => 1_000_000);
	for (const id of ['machine', 'other-machine']) sql.run('INSERT INTO agent_machines (device_id, agent_id, name, created, last_seen) VALUES (?, ?, ?, 0, 0)', id, 'a', id);
	const kept = (source: string | null) => {
		const file = `note after ${source}`;
		// A version a moment old, after which `due` keeps nothing.
		history.keep(file, 'older', null);
		if (source !== null) history.changedBy(file, source);
		return history.keepOthers(file, 'now', 'machine', 'agent:a') !== null && history.text(file, 2) === 'now';
	};
	expect([null, 'laptop:live', 'laptop:sync', 'widget:phone'].map(kept)).toEqual([true, true, true, true]);
	expect(['machine:sync', 'machine:live', 'widget:machine', 'other-machine:sync', 'widget:other-machine'].map(kept)).toEqual([false, false, false, false, false]);
});

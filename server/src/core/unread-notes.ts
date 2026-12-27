import type { UnreadNote } from '@oxidian/protocol';
import { getFile } from './rows';
import type { Sharing } from './sharing';
import type { Sql } from './sql';

/** `meta`: a person may have such notes, so whether they do is asked when they connect. By their id. */
const KEPT = 'unread-notes:';

/**
 * Notes that are Private because a line in their properties says so, while the properties can't be read as a whole (`@oxidian/metadata`
 * ParseError `saysPrivate`). Nobody but their owner can put that right, so they're told when one was closed to somebody by it.
 */
export class UnreadNotes {
	private readonly news = new Set<string>();

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing
	) {}

	/** A file was closed to somebody: whether by this is looked up here. */
	closed(fileId: string): void {
		const row = getFile(this.sql, fileId);
		if (!row || !isUnreadPrivate(row.facts)) return;
		this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')", KEPT + row.owner);
		this.news.add(row.owner);
	}

	/** Whose notes were closed so since this was last asked. */
	takeNews(): string[] {
		const people = [...this.news];
		this.news.clear();
		return people;
	}

	/** Whether a person may have some: true until `of` finds none. */
	mayHave(person: string): boolean {
		return this.sql.all('SELECT 1 FROM meta WHERE key = ?', KEPT + person).length > 0;
	}

	/** A person's notes of the kind, but for those a mark of theirs covers: these are Private whatever they say. */
	of(person: string): UnreadNote[] {
		if (!this.sharing.people.others(person).length) return [];
		// (Facts that couldn't be read begin with the error: metadata's `storedFacts`.)
		const rows = this.sql
			.all<{ file_id: string }>(`SELECT file_id FROM files WHERE owner = ? AND deleted = 0 AND scope = 'vault' AND facts LIKE '{"error"%' ORDER BY path`, person)
			.map(({ file_id }) => getFile(this.sql, file_id)!)
			.filter((row) => isUnreadPrivate(row.facts));
		if (!rows.length) this.sql.run('DELETE FROM meta WHERE key = ?', KEPT + person);
		return rows.filter((row) => !this.sharing.settingsCovering(row).length).map((row) => ({ fileId: row.file_id, path: row.path }));
	}
}

/** Whether a file's stored facts are those of a note that couldn't be read and says all the same that it's Private. */
export function isUnreadPrivate(facts: string | null): boolean {
	if (!facts?.startsWith('{"error"')) return false;
	return (JSON.parse(facts) as { saysPrivate?: true }).saysPrivate === true;
}

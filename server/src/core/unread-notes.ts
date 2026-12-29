import type { Unreadable, UnreadNote } from '@oxidian/protocol';
import type { FileRow } from './rows';
import { NEWCOMER, type Sharing } from './sharing';
import type { Sql } from './sql';

/** `meta`: whether a person may have such notes (`MAY`), or was found to have none (`NONE`). Without a row it isn't known. By their id. */
const KEPT = 'unread-notes:';
const MAY = '1';
const NONE = '0';

/**
 * Notes that others don't get as they can't be read whole: something in them says Private (`@oxidian/metadata` ParseError `saysPrivate`), or
 * the note stays as it was, and that is closed, or is closed by a rule that only its properties could answer (`accessFor`). Nobody but their
 * owner can put that right, so they're told of each.
 *
 * → KEY: `look` is asked wherever who sees a file is worked out, so `GET held` reads a person's files only when there may be one.
 */
export class UnreadNotes {
	private readonly news = new Set<string>();
	/** The notes that were news since this object started: whose, and why. So one that is edited on isn't news again. */
	private readonly told = new Map<string, string>();

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing
	) {}

	/** Who sees a file was worked out: whether it's one of these is looked up here. */
	look(row: FileRow): void {
		const why = this.sharing.people.others(row.owner).length ? this.listed(row) : null;
		if (!why) return void this.told.delete(row.file_id);
		if (this.told.get(row.file_id) === `${row.owner} ${why}`) return;
		this.told.set(row.file_id, `${row.owner} ${why}`);
		this.keep(row.owner, MAY);
		this.news.add(row.owner);
	}

	/** Who has one that they may not know of, since this was last asked. */
	takeNews(): string[] {
		const people = [...this.news];
		this.news.clear();
		return people;
	}

	/** Whether a person may have some: true until `of` finds none. Where it isn't known yet, their files are read for it. */
	mayHave(person: string): boolean {
		if (!this.sharing.people.others(person).length) return false;
		const kept = this.kept(person);
		return kept === undefined ? this.of(person).length > 0 : kept === MAY;
	}

	/** A person's notes of the kind, but for those a mark of theirs covers: these are Private whatever they say. */
	of(person: string): UnreadNote[] {
		const kept = this.kept(person);
		if (kept === NONE || !this.sharing.people.others(person).length) return [];
		// (Facts that couldn't be read begin with the error: metadata's `storedFacts`.)
		const notes = this.sql
			.all<FileRow>(`SELECT * FROM files WHERE owner = ? AND deleted = 0 AND scope = 'vault' AND facts LIKE '{"error"%' ORDER BY path`, person)
			.flatMap((row) => {
				const why = this.listed(row);
				return why ? [{ fileId: row.file_id, path: row.path, why }] : [];
			});
		const found = notes.length ? MAY : NONE;
		if (found !== kept) this.keep(person, found);
		if (!notes.length) this.told.clear();
		return notes;
	}

	/** What closes a note that can't be read as a whole (`Unreadable`); null for any other file, and for one that nobody lacks by that. */
	why(row: FileRow): Unreadable | null {
		if (!row.facts?.startsWith('{"error"') || row.scope !== 'vault') return null;
		const { error, saysPrivate, offTop } = JSON.parse(row.facts) as { error: string; saysPrivate?: true; offTop?: true };
		// (`unknown`: a link or a tag is too long to read.)
		const isLong = error === 'unknown';
		if (offTop) return 'off-top';
		// Its properties are read all the same, as a rule: then it's Private because they say so, and nothing is wrong with them.
		if (saysPrivate) return isLong ? null : 'says-private';
		const stays = isLong ? 'long-link' : 'as-it-was';
		const others = this.sharing.people.others(row.owner);
		// (Closed by a mark, or a rule that matches it whatever its properties say, it isn't kept from them for this.)
		const mayOpenTo = (person: string) => this.sharing.says(person, row, () => 'edit') !== 'hidden';
		// Whoever is invited next wouldn't get it: that is said while nobody else is here.
		if (!others.length) return mayOpenTo(NEWCOMER) ? stays : null;
		// (What is held until its owner shares it is told of as that.)
		const open = this.sql.all<{ person_id: string }>("SELECT person_id FROM access WHERE file_id = ? AND (level != 'hidden' OR pending IS NOT NULL OR held = 1)", row.file_id).map((a) => a.person_id);
		return others.some((person) => !open.includes(person) && mayOpenTo(person)) ? stays : null;
	}

	private listed(row: FileRow): Unreadable | null {
		const why = this.why(row);
		return why && !this.sharing.settingsCovering(row).length ? why : null;
	}

	private kept(person: string): string | undefined {
		return this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', KEPT + person)[0]?.value;
	}

	private keep(person: string, value: string): void {
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', KEPT + person, value);
	}
}

import { loosens } from '@oxidian/access';
import type { Level } from '@oxidian/protocol';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Files kept closed
	──────────────────────────────
	Only its owner opens a file up. A change by anyone else (one of their agents above all) that would open it leaves it as
	strict as it was, until the owner shares it ("Share now") or it's as strict again by itself. For people who are here,
	`access` holds that, in a row each (`held`, sharing.ts). Here it is for those with no row: anyone invited later, and the
	owner's agents that may not see Private files. Alone in a vault, a person has no other rows at all.

	→ KEY: what a file was is asked before the change and kept with the file: afterwards nothing says it was ever Private.
*/

/** How a file stands by what it says itself: to its owner's agents, and to someone invited now. */
export interface Standing {
	/** `unread`: a note whose frontmatter can't be read, which counts as Private while that lasts. */
	says: 'private' | 'unread' | 'open';
	level: Level;
}

/** What is kept of one file. */
export interface Kept {
	/** By the file's own word someone invited gets no more than this, so nothing until it's shared; null: nothing is held. */
	level: Level | null;
	/**
	 * It goes on counting as this to its owner's agents: `private` for all that may not see Private files, `unread` for
	 * those that never worked on it, as a note that can't be read does (`Agents.touched`).
	 */
	says: 'private' | 'unread' | null;
	/**
	 * What someone invited would have got before someone other than its owner left it unreadable: an agent writes a
	 * frontmatter in pieces, and once it's whole again the note is as open as before. Null: not that.
	 */
	was: Level | null;
}

/**
 * @description What to keep of a file after a change.
 * @param had - what was kept of it
 * @param before - how it stood, what was kept included; null when its owner made the change: they may open it
 * @param now - how it stands by itself
 * @param reread - nobody changed it, a newer reader read it (`REREAD`): a note never read before was no choice of anyone's
 * @returns null when nothing is
 */
export function keepClosed(had: Kept | null, before: Standing | null, now: Standing, reread = false): Kept | null {
	let level = had?.level ?? null;
	let says = had?.says ?? null;
	let was: Level | null = null;

	if (before && !(reread && before.says === 'unread')) {
		if (now.says === 'unread' && before.says === 'open') was = before.level;
		// From Private to unreadable too: an agent that worked on it before may see one of those.
		if (before.says === 'private' && now.says !== 'private') says = 'private';
		if (before.says === 'unread' && now.says === 'open') says = 'unread';
		if (now.says !== 'unread' && loosens(before.level, now.level)) level = before.level;
	}

	// As strict by itself again: from here on it goes by what it says, whoever changes it.
	if (now.says === 'private') says = null;
	if (level !== null && now.says !== 'unread' && !loosens(level, now.level)) level = null;
	return level === null && says === null && was === null ? null : { level, says, was };
}

/** What is kept, by file. In memory too, as an agent's every look at a file asks. */
export class KeptClosed {
	private rows: Map<string, Kept> | null = null;

	constructor(private readonly sql: Sql) {}

	of(fileId: string): Kept | null {
		this.rows ??= new Map(this.sql.all<Kept & { file_id: string }>('SELECT file_id, level, says, was FROM kept_closed').map(({ file_id, level, says, was }) => [file_id, { level, says, was }]));
		return this.rows.get(fileId) ?? null;
	}

	/** Keeps this of a file from now on; null forgets it. Writes nothing when that is what is kept. */
	set(fileId: string, kept: Kept | null): void {
		const had = this.of(fileId);
		if (had?.level === kept?.level && had?.says === kept?.says && had?.was === kept?.was) return;
		if (kept) {
			this.sql.run('INSERT OR REPLACE INTO kept_closed (file_id, level, says, was) VALUES (?, ?, ?, ?)', fileId, kept.level, kept.says, kept.was);
			this.rows!.set(fileId, kept);
		} else {
			this.sql.run('DELETE FROM kept_closed WHERE file_id = ?', fileId);
			this.rows!.delete(fileId);
		}
	}

	/** The rows may have been put back as they were (a transaction undone): read again when asked for. */
	forget(): void {
		this.rows = null;
	}
}

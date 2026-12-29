import { loosens } from '@oxidian/access';
import { stricter, type Level } from '@oxidian/protocol';
import type { Sql } from './sql';

/*
	──────────────────────────────
	   Files kept closed
	──────────────────────────────
	Only its owner opens a file up. A change by anyone else (one of their agents above all) that would open it leaves it as
	strict as it was, until the owner shares it ("Share now") or it's as strict again by itself. For people who are here,
	`access` holds that, in a row each (`held`, sharing.ts). Here it is for those with no row: anyone invited later, and the
	owner's agents that may not see Private files. Alone in a vault, a person has no other rows at all.

	The owner's own opening waits for their agents as it does for people (`until`): cutting the `Private` line to move it, or
	typing above the frontmatter, passes through a note that says nothing of being Private, and what an agent has read once
	can't be taken back.

	→ KEY: what a file was is asked before the change and kept with the file: afterwards nothing says it was ever Private.
*/

/** How a file stands by what it says itself: to its owner's agents, and to someone invited now. */
export interface Standing {
	/** `unread`: a note whose frontmatter can't be read, or a picture its Private note let go of: Private, but not to an agent that worked on it. */
	says: 'private' | 'unread' | 'open';
	level: Level;
	/** `level` without what the notes that embed it leave of it (embed-access.ts); absent: they leave all of it. */
	itself?: Level;
}

/** What is kept of one file. */
export interface Kept {
	/** By the file's own word someone invited gets no more than this, so nothing until it's shared; null: nothing is held. */
	level: Level | null;
	/** Only the notes that embedded it kept it that close: its owner is offered to share it once one that others read surely names it. */
	byNotes?: boolean;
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
	/**
	 * `says` is its owner's own opening of it, which waits until then (`UNTIL_READ`: for an edit that makes it readable). Null:
	 * someone else's change is what is kept closed, which its owner alone ends.
	 */
	until: number | null;
}

/** `Kept.until` of a note that can't be read: no time ends that wait, only the edit that makes it readable starts one. */
export const UNTIL_READ = Number.MAX_SAFE_INTEGER;

const NOTHING: Kept = { level: null, says: null, was: null, until: null };

/** One change to a file, for `keepClosed`. */
export interface Change {
	/** `system`: nobody's (a hand-over), or its owner sharing the file as it is: nothing new is kept because of it. */
	by: 'owner' | 'other' | 'system';
	/** How the file stood by itself before it. */
	stood: Standing;
	/** How it stands by itself now. */
	now: Standing;
	/** When a wait of its owner's own that starts now, or starts again, ends. */
	until: number;
	/** `other`: its owner's own move, which no device saw (`UNSEEN`, sharing.ts). Whoever could read it before gets it as after any move. */
	unseen?: boolean;
}

/**
 * @description What to keep of a file after a change.
 * @param had - what was kept of it
 * @returns null when nothing is
 */
export function keepClosed(had: Kept | null, { by, stood, now, until, unseen }: Change): Kept | null {
	const kept: Kept = { ...(had ?? NOTHING), was: null };
	const waits = kept.until !== null;

	if (by === 'other') {
		const before = standing(had, stood);
		if (now.says === 'unread' && before.says === 'open') kept.was = before.level;
		// From Private to unreadable too: an agent that worked on it before may see one of those.
		if (before.says === 'private' && now.says !== 'private') kept.says = 'private';
		if (before.says === 'unread' && now.says === 'open') kept.says = 'unread';
		if (loosens(before.level, now.level) && !(unseen && before.level !== 'hidden')) Object.assign(kept, { level: before.level, byNotes: !loosens(before.itself ?? before.level, now.itself ?? now.level) || undefined });
		// Their edit during the owner's own wait only makes it longer, unless what the owner left unreadable is open by it.
		if (waits) kept.until = stood.says === 'unread' && now.says === 'open' ? null : until;
	}
	if (by === 'owner' && (waits || (kept.says === null && stood.says === 'private'))) Object.assign(kept, { says: 'private', until });

	// As strict by itself again: from here on it goes by what it says, whoever changes it.
	if (now.says === 'private') Object.assign(kept, { says: null, until: null });
	if (kept.level !== null && now.says !== 'unread' && !loosens(kept.level, now.level)) Object.assign(kept, { level: null, byNotes: undefined });
	return kept.level === null && kept.says === null && kept.was === null ? null : kept;
}

/** How a file stood, what was kept of it included. */
function standing(had: Kept | null, stood: Standing): Standing {
	if (stood.says === 'unread' && had?.was) return { says: 'open', level: had.was };
	return {
		says: stood.says === 'private' ? stood.says : (had?.says ?? stood.says),
		level: stricter(stood.level, had?.level ?? 'edit'),
		itself: stricter(stood.itself ?? stood.level, had?.byNotes ? 'edit' : (had?.level ?? 'edit'))
	};
}

/** A folder whose Private mark its owner took off. */
interface LiftedFolder {
	owner: string;
	/** Its path in lower case, as marks are kept (`path_settings.target_key`). */
	folder: string;
	until: number;
}

/**
 * What is kept, by file; and the folders whose mark was just taken off, whose files wait as one that says Private no more does
 * (a row each would cost a large folder its size in writes). In memory too, as an agent's every look at a file asks.
 */
export class KeptClosed {
	private rows: Map<string, Kept> | null = null;
	private lifted: LiftedFolder[] | null = null;

	constructor(private readonly sql: Sql) {}

	of(fileId: string): Kept | null {
		return this.all().get(fileId) ?? null;
	}

	/** Keeps this of a file from now on; null forgets it. Writes nothing when that is what is kept. */
	set(fileId: string, kept: Kept | null): void {
		const had = this.of(fileId);
		if (had?.level === kept?.level && had?.says === kept?.says && had?.was === kept?.was && had?.until === kept?.until && !had?.byNotes === !kept?.byNotes) return;
		if (kept) {
			this.sql.run('INSERT OR REPLACE INTO kept_closed (file_id, level, says, was, until, by_notes) VALUES (?, ?, ?, ?, ?, ?)', fileId, kept.level, kept.says, kept.was, kept.until, kept.byNotes ? 1 : 0);
			this.all().set(fileId, kept);
		} else {
			this.sql.run('DELETE FROM kept_closed WHERE file_id = ?', fileId);
			this.all().delete(fileId);
		}
	}

	/** The files of which something is kept. */
	files(): string[] {
		return [...this.all().keys()];
	}

	/** The files whose owner's own wait is over. */
	due(now: number): string[] {
		return [...this.all()].filter(([, kept]) => kept.until !== null && kept.until <= now).map(([fileId]) => fileId);
	}

	/** Its owner took a folder's Private mark off: its files wait until then. */
	lift(owner: string, folder: string, until: number): void {
		this.sql.run('INSERT OR REPLACE INTO lifted_marks (owner, folder_key, until) VALUES (?, ?, ?)', owner, folder, until);
		this.lifted = null;
	}

	/** Whether a file is in a folder that is still waiting. */
	inLifted(owner: string, path: string): boolean {
		const key = path.toLowerCase();
		return this.folders().some((mark) => mark.owner === owner && key.startsWith(mark.folder + '/'));
	}

	/** The folders whose wait is over by then. */
	liftedUntil(now: number): readonly LiftedFolder[] {
		return this.folders().filter((mark) => mark.until <= now);
	}

	/** The same, forgotten. */
	settleLifted(now: number): readonly LiftedFolder[] {
		const due = this.liftedUntil(now);
		for (const { owner, folder } of due) this.sql.run('DELETE FROM lifted_marks WHERE owner = ? AND folder_key = ?', owner, folder);
		if (due.length) this.lifted = null;
		return due;
	}

	/** When the next wait ends by itself; null when none does. */
	nextDue(): number | null {
		const times = [...[...this.all().values()].map((kept) => kept.until), ...this.folders().map((mark) => mark.until)].filter((t): t is number => t !== null && t < UNTIL_READ);
		return times.length ? Math.min(...times) : null;
	}

	/** The rows may have been put back as they were (a transaction undone): read again when asked for. */
	forget(): void {
		this.rows = null;
		this.lifted = null;
	}

	private all(): Map<string, Kept> {
		this.rows ??= new Map(this.sql.all<Kept & { file_id: string; by_notes: number }>('SELECT file_id, level, says, was, until, by_notes FROM kept_closed').map(({ file_id, by_notes, ...kept }) => [file_id, by_notes ? { ...kept, byNotes: true } : kept]));
		return this.rows;
	}

	private folders(): LiftedFolder[] {
		this.lifted ??= this.sql.all<LiftedFolder>('SELECT owner, folder_key AS folder, until FROM lifted_marks');
		return this.lifted;
	}
}

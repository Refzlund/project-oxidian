import type { LastStep } from './facts-reread';
import type { Meter } from './meter';
import { olderRuns } from './older-server';
import { getFile } from './rows';
import { REREAD, type Sharing } from './sharing';
import type { Sql } from './sql';

/*
	──────────────────────────────
	  Rules asked once more of notes that can't be read
	──────────────────────────────
	Who sees each of them is worked out once more after an update, by the rules as they stand. Its owner is told where only its properties could
	answer one (unread-notes.ts). An update is that an older server ran on this database before (older-server.ts).

	→ KEY: that follows once every note has been read again (facts-reread.ts), so it goes by what this server's reader finds: in the note, which
	  it may be able to read, and in all others, which may show the same pictures.
	→ NOTE: that doesn't read notes that are kept as whole files (too large to edit live). They're asked about by the facts they have.
	→ KEY: once, and only of notes that couldn't be read at the start (`list`) nor since (`edits`). One that can't be read
	  later, as somebody types in its properties, keeps who has it.
*/

/** In `meta`: what is left of it (`Left`, as JSON). */
const KEY = 'rules_again';
const NOTES_PER_STEP = 20;
/** A step ends once it has asked for this much (`Meter.asked`), as in embed-access.ts: a note may show many pictures. */
const ASKED_PER_STEP = 20_000;

interface Left {
	/** How often an older server had run (`olderRuns`) when they were listed. */
	older: number;
	/** The notes that are still to be asked about, by id. Null once that's over, for the machines of accesses too. */
	notes: string[] | null;
}

/** What `meta` has, as `keep` wrote it; null when it can't be read, or was written in another way. */
function leftIn(value: string): Left | null {
	try {
		const { older, notes } = (JSON.parse(value) ?? {}) as Partial<Left>;
		const isList = notes === null || (Array.isArray(notes) && notes.every((id) => typeof id === 'string'));
		return typeof older === 'number' && isList ? { older, notes } : null;
	} catch (e) {
		// RECOVER: the notes are listed anew, as for one that was never kept.
		if (e instanceof SyntaxError) return null;
		throw e;
	}
}

export class RulesAgain implements LastStep {
	/** As `meta` has it, which only this object writes. Null until it's looked up. */
	private left: Left | null = null;
	/** Looking that up failed: this object tries it no more. */
	private hasFailed = false;

	constructor(
		private readonly sql: Sql,
		private readonly sharing: Sharing
	) {}

	/**
	 * Lists the notes that can't be read now, if that is due. Called before every request, so that nothing was changed since the start, and so
	 * it never throws.
	 */
	list(): void {
		if (this.left || this.hasFailed) return;
		try {
			const older = olderRuns(this.sql);
			const kept = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', KEY)[0];
			const left = kept && leftIn(kept.value);
			if (left?.older === older) this.left = left;
			else this.keep({ older, notes: this.unread() });
		} catch (e) {
			// REPORT: a bug in listing them. Who sees them stays as it is, and `step` has the next start try again.
			console.error("[oxidian-server] listing the notes that can't be read failed", e);
			this.hasFailed = true;
		}
	}

	/** A note is about to be edited: if it can be read by now, it's asked about no more, whatever is typed in it. */
	edits(fileId: string): void {
		const { left } = this;
		if (left?.notes?.includes(fileId) && !this.isUnread(fileId)) this.keep({ ...left, notes: left.notes.filter((id) => id !== fileId) });
	}

	/** Asks about the next of them, one at least. The machines of accesses compare what they have when it's done, as after a rule is saved. */
	step(meter: Pick<Meter, 'asked'>): ReturnType<LastStep['step']> {
		const { left } = this;
		if (!left?.notes) return { changed: 0, more: false, failed: this.hasFailed };
		const until = meter.asked + ASKED_PER_STEP;
		const next = left.notes.slice(0, NOTES_PER_STEP);
		let done = 0;
		const { agentPrivacy } = this.sharing;
		agentPrivacy.withoutAsking(() => {
			while (done < next.length && meter.asked < until) this.ask(next[done++]!);
		});
		const notes = left.notes.slice(done);
		if (!notes.length) agentPrivacy.compareAll();
		this.keep({ ...left, notes: notes.length ? notes : null });
		return { changed: done, more: notes.length > 0, failed: false };
	}

	private ask(fileId: string): void {
		// (One that can be read by now was asked about as it was read, or edited.)
		if (!this.isUnread(fileId)) return;
		try {
			this.sql.tx(() => this.sharing.recompute(fileId, REREAD, false, undefined, false, undefined, true));
		} catch (e) {
			// REPORT: a bug with this one note. It stays as it was, until it's edited or a rule is saved, and the others go on.
			console.error(`[oxidian-server] asking the rules of note ${fileId} again failed`, e);
		}
	}

	/** Every note that can't be read, by id; null for none. (Facts that couldn't be read begin with the error: metadata's `storedFacts`.) */
	private unread(): string[] | null {
		const notes = this.sql.all<{ file_id: string }>(`SELECT file_id FROM files WHERE deleted = 0 AND facts LIKE '{"error"%'`);
		return notes.length ? notes.map((note) => note.file_id) : null;
	}

	private isUnread(fileId: string): boolean {
		return !!getFile(this.sql, fileId)?.facts?.startsWith('{"error"');
	}

	private keep(left: Left): void {
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', KEY, JSON.stringify(left));
		this.left = left;
	}
}

import { FACTS_READER } from '@oxidian/metadata';
import type { Sql } from './sql';

/*
	──────────────────────────────
	  Notes' facts read again
	──────────────────────────────
	When the facts reader changes (@oxidian/metadata FACTS_READER), facts kept from the older one are stale: a note
	whose YAML the older reader refused stays out of every subscription until someone edits it. So every stored
	live note is read again, once, a batch per request or alarm, in `files` order; facts that changed go the way an
	edit's do (the vault's `rereadFacts`): stored, sharing worked out again, subscriptions told. Text is only read.

	→ KEY: where the pass has got to is kept in `meta` (`facts_read`), so a restart carries on where it stopped,
	  and a finished pass costs nothing: not even a database read, once this object knows it's done.
	→ NOTE: a note whose read fails keeps the facts it had and is listed (`failed`), and the pass goes on. The next
	  object to start reads the listed ones once more, as bases that failed to read are (vault.ts `basesToRead`).
	→ NOTE: notes kept as whole files (over `LIMITS.noteLiveMax`, their text in storage, their facts read by the
	  Worker) aren't read again here: they are at their next upload.
	→ GOTCHA: rolled back to a server from before this pass and then forward again, the notes edited meanwhile
	  keep the older reader's facts until they're next edited: the pass for this reader is done by then.
*/

/** Notes read per step: each loads its note's text, which a request's or an alarm's time has to fit. */
const NOTES_PER_STEP = 20;
/** A step stops once it has read this many characters (after at least one note, however long that is). */
const CHARS_PER_STEP = 2_000_000;
/** Most failed notes listed: past it a failure is only reported, as something is wrong with every note. */
const FAILED_MAX = 100;

/** One note read again (the vault's `rereadFacts`): whether its facts changed, and how many characters it read. */
export interface NoteReread {
	/** Its stored facts changed, so sharing and subscriptions were told. */
	changed: boolean;
	/** The length of its text: what reading it cost. */
	chars: number;
}

/** Where the pass has got to, as `meta` keeps it under `facts_read` (JSON). */
interface Progress {
	/** The FACTS_READER this pass reads with: a stored one unlike the current reader's starts a new pass. */
	reader: number;
	/** The `files` rowid of the last note read; null once the pass has read every note. */
	after: number | null;
	/** Notes that failed under an earlier object, being read once more after the pass. */
	retry: string[];
	/** Notes whose read failed, waiting for the next object to read them once more. */
	failed: string[];
}

/**
 * The once-per-reader pass over stored notes (see the banner). The vault calls `step` from `tick`, so every
 * request and alarm moves it on, and asks `pending` for its alarm.
 */
export class FactsReread {
	/** This object read every note there was: no later step reads the database again. */
	private finished = false;
	/** This object already took the failures earlier objects listed (or found none to take). */
	private retried = false;

	/**
	 * @param readNote - reads one live note's facts again, as after an edit; may throw (the note is then listed
	 *   as failed); a note that is gone or no longer live reads as unchanged
	 */
	constructor(
		private readonly sql: Sql,
		private readonly readNote: (fileId: string) => NoteReread
	) {}

	/** Whether a step still has work: the alarm then comes at once. */
	pending(): boolean {
		return !this.finished;
	}

	/**
	 * @description Reads the next batch of notes again: at most NOTES_PER_STEP, stopping early once past
	 *   CHARS_PER_STEP. A note whose read throws is reported and listed, and the rest of the batch goes on. Keeps
	 *   where it got to in `meta`.
	 * @returns how many notes' facts changed (the caller then closes what is now hidden, and tells devices)
	 */
	step(): number {
		if (this.finished) return 0;
		const progress = this.progress();
		const kept = JSON.stringify(progress);
		if (progress.after === null && !this.retried) {
			progress.retry = [...progress.retry, ...progress.failed];
			progress.failed = [];
		}
		this.retried = true;

		const queue = progress.after === null ? progress.retry.slice(0, NOTES_PER_STEP).map((fileId) => ({ fileId, rid: 0 })) : this.notesAfter(progress.after);
		let taken = 0;
		let chars = 0;
		let changed = 0;
		for (const note of queue) {
			if (chars >= CHARS_PER_STEP) break;
			taken++;
			try {
				const read = this.readNote(note.fileId);
				chars += read.chars;
				if (read.changed) changed++;
			} catch (e) {
				// REPORT: a bug with this one note. It keeps the facts it had (its transaction stored nothing) and
				// is listed for the next object to try once more; the others are read meanwhile.
				console.error(`[oxidian-server] reading the facts of note ${note.fileId} again failed`, e);
				if (progress.failed.length < FAILED_MAX && !progress.failed.includes(note.fileId)) progress.failed.push(note.fileId);
			}
		}

		if (progress.after === null) progress.retry = progress.retry.slice(taken);
		else progress.after = taken === queue.length && queue.length < NOTES_PER_STEP ? null : queue[taken - 1]!.rid;
		this.finished = progress.after === null && progress.retry.length === 0;
		const json = JSON.stringify(progress);
		if (json !== kept) this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('facts_read', ?)", json);
		return changed;
	}

	/** The next live notes after `after`, in `files` order. */
	private notesAfter(after: number): { fileId: string; rid: number }[] {
		return this.sql
			.all<{ rid: number; file_id: string }>("SELECT rowid AS rid, file_id FROM files WHERE kind = 'note' AND deleted = 0 AND rowid > ? ORDER BY rowid LIMIT ?", after, NOTES_PER_STEP)
			.map((r) => ({ fileId: r.file_id, rid: r.rid }));
	}

	/** The stored progress; a new pass from the first note when none is kept for this reader. */
	private progress(): Progress {
		const fresh: Progress = { reader: FACTS_READER, after: 0, retry: [], failed: [] };
		const stored = this.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'facts_read'")[0]?.value;
		if (stored === undefined) return fresh;
		let parsed: Progress;
		try {
			parsed = JSON.parse(stored) as Progress;
		} catch (e) {
			// RECOVER: only `step` writes this, with JSON.stringify. Unreadable, the pass starts over, which changes
			// nothing for a note already read with this reader.
			if (e instanceof SyntaxError) return fresh;
			throw e;
		}
		return parsed.reader === FACTS_READER ? parsed : fresh;
	}
}

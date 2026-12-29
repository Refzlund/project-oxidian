import { FACTS_READER } from '@oxidian/metadata';
import type { Meter } from './meter';
import { nothingLeftForOlder, olderRuns } from './older-server';
import type { Sql } from './sql';

/*
	──────────────────────────────
	  Notes' facts read again
	──────────────────────────────
	When the facts reader changes (@oxidian/metadata FACTS_READER), facts kept from the older one are stale: a note
	whose YAML the older reader refused stays out of every subscription until someone edits it. So every stored
	live note is read again, once, a batch per request or alarm, in `files` order; facts that changed go the way an
	edit's do (the vault's `rereadFacts`): stored, sharing worked out again, subscriptions told. Text is only read.
	The same pass runs when the same reader finds more in a note than before (READS): FACTS_READER stays then, as with
	a new one every note's facts would be written, and views would read them as unread until they are.

	→ KEY: nobody made that change, so sharing takes it as sharing.ts REREAD: stricter at once, but looser held
	  until the owner shares the file as it is now. A note that an older reader read as private, say by `tags: private work`,
	  can read as not private now, and only its owner may open it.

	→ KEY: who gets the files that notes show can be said only once every note has been read. So that isn't worked out
	  on the way but after it, in steps of its own (`LastStep`: shown-later.ts, rules-again.ts).
	→ KEY: where the pass has got to is kept in `meta` (`notes_read`), so a restart carries on where it stopped,
	  and a finished pass costs nothing: not even a database read, once this object knows it's done.
	→ KEY: every request and socket message runs a step first, so the pass must never fail them: a note's own
	  failure is caught per note, and any other stops the pass for this object (`step`).
	→ NOTE: a note whose read fails keeps the facts it had and is listed (`failed`), and the pass goes on. The next
	  object to start reads the listed ones once more, as bases that failed to read are (vault.ts `basesToRead`);
	  one that fails again is left as it is (`failedTwice`) until it is edited, or the reader changes again.
	→ GOTCHA: NOTES_PER_STEP and CHARS_PER_STEP bound the READING a step does (plus one note however long), not
	  all its work: a note whose facts changed in what they say also has sharing worked out again, which costs with
	  the people in the vault and the attachments the note embeds. Facts new only in their reader version
	  (`reader`) skip that (the vault's `rereadFacts`); measured, a step of 20 such notes among 200 attachments
	  ran about 100 statements (e2e-facts-reread-cost.test.ts). The place is kept only when a step ends, so a step
	  that stopped the object outright (its memory or time, not a throw) would run again at its next request.
	→ NOTE: notes kept as whole files (their text in storage, their facts read by the Worker) aren't read again
	  here: they are at their next upload.
	→ NOTE: rolled back to an older server and then forward again, the notes edited meanwhile keep that server's facts.
	  The older one leaves a sign that it ran (older-server.ts), and the pass starts over.
	→ NOTE: until the pass reaches a long note, an edit to one of its segments has all of them read (segments.ts
	  `READ_BY`), as the others may be kept in another shape.
*/

/** Notes read per step: each loads its note's text, which a request's or an alarm's time has to fit. */
const NOTES_PER_STEP = 20;
/** A step stops once it has read this many characters (after at least one note, however long that is). */
const CHARS_PER_STEP = 2_000_000;
/** Most notes listed as failed, per list: past it a failure is only reported, as something is wrong with them all. */
const FAILED_MAX = 100;

/** One note read again (the vault's `rereadFacts`): whether its facts changed, and how many characters it read. */
export interface NoteReread {
	/** Its facts changed in what they say, not only in their reader version: sharing was worked out again. */
	changed: boolean;
	/** The length of its text: what reading it cost. */
	chars: number;
}

/** What follows once every note has been read (shown-later.ts, and then rules-again.ts). */
export interface LastStep {
	/**
	 * As much of it as one step takes. It keeps its own place in the database.
	 * @param read - reads a note again
	 * @returns how much was changed; whether there is more to do; and whether something `failed`, for the next object to try once more
	 */
	step(meter: Pick<Meter, 'asked'>, read: (fileId: string) => NoteReread): { changed: number; more: boolean; failed: boolean };
	/** All that follows is done. */
	over?(): void;
}

/** Raised when notes have to be read again though FACTS_READER stays: 1, for the files they show beside their embeds, and `saysPrivate`; 2, for `inText`. */
const READS = 2;
/** What `meta` keeps the pass's place under. (Older servers have theirs elsewhere: older-server.ts.) */
const KEY = 'notes_read';

/** Where the pass has got to, as `meta` keeps it (JSON). */
interface Progress {
	/** The FACTS_READER and READS this pass reads with: stored ones unlike the current start a new pass. */
	reader: number;
	reads: number;
	/** The `files` rowid of the last note read; null once the pass has read every note. */
	after: number | null;
	/** Notes that failed under an earlier object, being read once more after the pass. */
	retry: string[];
	/** Notes whose read failed, waiting for the next object to read them once more. */
	failed: string[];
	/** Notes that failed again when read once more: left with the facts they had until edited. */
	failedTwice: string[];
	/** What follows (`LastStep`) is done as well. */
	done: boolean;
	/** `olderRuns` as the pass began: with another number, notes may have changed without it. */
	older: number;
}

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Whether a stored value is this pass's progress, every field of the shape `step` writes. */
function isProgress(v: unknown): v is Progress {
	if (!v || typeof v !== 'object') return false;
	const p = v as Record<string, unknown>;
	return (
		p.reader === FACTS_READER && p.reads === READS && (p.after === null || typeof p.after === 'number') && isTexts(p.retry) && isTexts(p.failed) && isTexts(p.failedTwice) &&
		typeof p.done === 'boolean' && typeof p.older === 'number'
	);
}


/**
 * The once-per-reader pass over stored notes (see the banner). The vault calls `step` from `tick`, so every
 * request and alarm moves it on, and asks `pending` for its alarm.
 */
export class FactsReread {
	/** The pass is over, or stopped, for this object: no later step reads the database again. Null until that's looked up. */
	private finished: boolean | null = null;
	/** This object already took the failures earlier objects listed (or found none to take). */
	private retried = false;

	/**
	 * @param readNote - reads one live note's facts again, as after an edit; may throw (the note is then listed
	 *   as failed); a note that is gone or no longer live reads as unchanged
	 * @param last - what follows once every note has been read, one after the other
	 */
	constructor(
		private readonly sql: Sql,
		private readonly readNote: (fileId: string) => NoteReread,
		private readonly last: readonly LastStep[] = []
	) {}

	/** Whether a step still has work: the alarm then comes at once. */
	pending(): boolean {
		if (this.finished === null) {
			const { done, failed } = this.progress();
			this.finished = done && !failed.length;
		}
		return !this.finished;
	}

	/**
	 * @description Reads the next batch of notes again (`readBatch`), and once all are read, does what follows. Never throws: it runs before
	 *   every request, which must go on whatever happens here.
	 * @returns how many notes' facts changed, and what followed (the caller then closes what is now hidden, and tells devices)
	 */
	step(meter: Pick<Meter, 'asked'> = { asked: 0 }): number {
		const tally = { changed: 0 };
		try {
			if (!this.pending()) return 0;
			this.next(tally, meter);
		} catch (e) {
			// REPORT: a bug in the pass itself, not in one note (those are caught in `readBatch`). It stops for this
			// object so that requests go on; notes changed before it stopped are counted, and the next object to
			// start carries on from the last place kept.
			console.error("[oxidian-server] reading notes' facts again stopped until the server restarts", e);
			this.finished = true;
		}
		return tally.changed;
	}

	/**
	 * A note is about to be edited: if the pass hasn't come to it, it's read as it is now, so what the edit adds is told apart from what was
	 * there. Never throws, as `step`.
	 * @returns whether its facts changed (see `step`)
	 */
	first(fileId: string): boolean {
		try {
			if (!this.pending()) return false;
			const { after } = this.progress();
			return after !== null && this.sql.all('SELECT 1 FROM files WHERE file_id = ? AND rowid > ?', fileId, after).length > 0 && this.readNote(fileId).changed;
		} catch (e) {
			// REPORT: a bug with this note. It keeps the facts it had, and the pass comes to it and lists it.
			console.error(`[oxidian-server] reading the facts of note ${fileId} before its edit failed`, e);
			return false;
		}
	}

	/** One step. Keeps where it got to in `meta`. */
	private next(tally: { changed: number }, meter: Pick<Meter, 'asked'>): void {
		const progress = this.progress();
		let kept = JSON.stringify(progress);
		const keep = () => {
			const json = JSON.stringify(progress);
			if (json !== kept) this.sql.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('${KEY}', ?)`, json);
			kept = json;
		};
		if (progress.after === null && !this.retried) {
			progress.retry = [...progress.retry, ...progress.failed];
			progress.failed = [];
		}
		this.retried = true;
		const isRead = () => progress.after === null && !progress.retry.length;

		if (!isRead()) {
			progress.done = false;
			this.readBatch(progress, tally);
			keep();
		}
		if (isRead() && !progress.done) {
			const { more, failed } = this.follows(tally, meter);
			this.finished = !more;
			progress.done = !more && !failed;
			if (progress.done) nothingLeftForOlder(this.sql, FACTS_READER);
			keep();
		}
	}

	/** As much of what follows as one step takes. */
	private follows(tally: { changed: number }, meter: Pick<Meter, 'asked'>): { more: boolean; failed: boolean } {
		let failed = false;
		for (const last of this.last) {
			const did = last.step(meter, this.readNote);
			tally.changed += did.changed;
			if (did.more) return { more: true, failed };
			failed ||= did.failed;
		}
		for (const last of this.last) last.over?.();
		return { more: false, failed };
	}

	/**
	 * Reads at most NOTES_PER_STEP notes, stopping early once past CHARS_PER_STEP; a note whose read throws is
	 * reported and listed, and the rest go on. Counts changed notes in `tally`.
	 */
	private readBatch(progress: Progress, tally: { changed: number }): void {
		const retrying = progress.after === null;
		const queue = progress.after === null ? progress.retry.slice(0, NOTES_PER_STEP).map((fileId) => ({ fileId, rid: 0 })) : this.notesAfter(progress.after);
		let taken = 0;
		let chars = 0;
		for (const note of queue) {
			if (chars >= CHARS_PER_STEP) break;
			taken++;
			try {
				const read = this.readNote(note.fileId);
				chars += read.chars;
				if (read.changed) tally.changed++;
			} catch (e) {
				// REPORT: a bug with this one note. It keeps the facts it had (its transaction stored nothing) and is
				// listed, for the next object to try once more when this was the first failure; the others go on.
				console.error(`[oxidian-server] reading the facts of note ${note.fileId} again failed${retrying ? ' a second time; left as it is' : ''}`, e);
				const list = retrying ? progress.failedTwice : progress.failed;
				if (list.length < FAILED_MAX && !list.includes(note.fileId)) list.push(note.fileId);
			}
		}

		if (progress.after === null) progress.retry = progress.retry.slice(taken);
		else progress.after = taken === queue.length && queue.length < NOTES_PER_STEP ? null : queue[taken - 1]!.rid;
	}

	/** The next live notes after `after`, in `files` order. */
	private notesAfter(after: number): { fileId: string; rid: number }[] {
		return this.sql
			.all<{ rid: number; file_id: string }>("SELECT rowid AS rid, file_id FROM files WHERE kind = 'note' AND deleted = 0 AND rowid > ? ORDER BY rowid LIMIT ?", after, NOTES_PER_STEP)
			.map((r) => ({ fileId: r.file_id, rid: r.rid }));
	}

	/** The stored progress; a new pass from the first note when none is kept for this reader in the shape written, or an older server ran since. */
	private progress(): Progress {
		const fresh: Progress = { reader: FACTS_READER, reads: READS, after: 0, retry: [], failed: [], failedTwice: [], done: false, older: olderRuns(this.sql) };
		const stored = this.sql.all<{ value: string }>(`SELECT value FROM meta WHERE key = '${KEY}'`)[0]?.value;
		if (stored === undefined) return fresh;
		let parsed: unknown;
		try {
			parsed = JSON.parse(stored);
		} catch (e) {
			// RECOVER: only `step` writes this, with JSON.stringify. Unreadable, the pass starts over, which changes
			// nothing for a note already read with this reader.
			if (e instanceof SyntaxError) return fresh;
			throw e;
		}
		return isProgress(parsed) && parsed.older === fresh.older ? parsed : fresh;
	}
}

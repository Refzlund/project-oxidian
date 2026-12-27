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

	→ KEY: nobody made that change, so sharing takes it as sharing.ts REREAD: stricter at once, but looser held
	  until the owner shares the file as it is now. A note the older reader read as private (`--- ` opening its
	  frontmatter, `...` closing it, `tags: private work`) can read as not private now, and only its owner may
	  open it.

	→ KEY: where the pass has got to is kept in `meta` (`facts_read`), so a restart carries on where it stopped,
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
	→ GOTCHA: rolled back to a server from before this pass and then forward again, the notes edited meanwhile
	  keep that server's facts, without a reader version, until they're next edited: the pass for this reader is
	  done by then. Views read such facts as unread (filter-vault.ts); sharing reads them as that server did.
	→ NOTE: until the pass reaches a long note, an edit to one of its later segments reads only from that segment
	  on (segments.ts `readFrom`): the note's facts are stamped with this reader while its first segment's, and so
	  its properties, are still the older reader's, until the pass reads every segment.
	→ NOTE: a second pass (UNREAD_NOTES) goes over the notes that couldn't be read alone, once: what is kept of one says since whether it's
	  Private all the same (`saysPrivate`), and nothing else reads differently. A new FACTS_READER for that would have every note's facts
	  written again, and views would read them as unread until then. A block that never closes was no error, so a note with one says it only
	  once it's edited.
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

/** Which notes a pass reads again (see the banner). */
interface Pass {
	/** What `meta` keeps its place under. */
	key: string;
	/** Raised when they have to be read once more. */
	version: number;
	/** SQL: which of the live notes. */
	where: string;
}

/** Every note, once for each reader. */
const ALL_NOTES: Pass = { key: 'facts_read', version: FACTS_READER, where: '1' };
/** Those whose facts couldn't be read: kept, these begin with the error (metadata's `storedFacts`). */
export const UNREAD_NOTES: Pass = { key: 'facts_read_unread', version: 1, where: `facts LIKE '{"error"%'` };

/** Where a pass has got to, as `meta` keeps it (JSON). */
interface Progress {
	/** The version this pass reads with (`Pass`): a stored one unlike the current one starts a new pass. */
	reader: number;
	/** The `files` rowid of the last note read; null once the pass has read every note. */
	after: number | null;
	/** Notes that failed under an earlier object, being read once more after the pass. */
	retry: string[];
	/** Notes whose read failed, waiting for the next object to read them once more. */
	failed: string[];
	/** Notes that failed again when read once more: left with the facts they had until edited. */
	failedTwice: string[];
}

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Whether a stored value is this version's progress, every field of the shape `step` writes. */
function isProgress(v: unknown, version: number): v is Progress {
	if (!v || typeof v !== 'object') return false;
	const p = v as Record<string, unknown>;
	return p.reader === version && (p.after === null || typeof p.after === 'number') && isTexts(p.retry) && isTexts(p.failed) && isTexts(p.failedTwice);
}

/**
 * A once-per-version pass over stored notes (see the banner). The vault calls `step` from `tick`, so every
 * request and alarm moves it on, and asks `pending` for its alarm.
 */
export class FactsReread {
	/** This object read every note there was (or stopped the pass): no later step reads the database again. */
	private finished = false;
	/** This object already took the failures earlier objects listed (or found none to take). */
	private retried = false;

	/**
	 * @param readNote - reads one live note's facts again, as after an edit; may throw (the note is then listed
	 *   as failed); a note that is gone or no longer live reads as unchanged
	 * @param pass - which notes, and where its place is kept
	 */
	constructor(
		private readonly sql: Sql,
		private readonly readNote: (fileId: string) => NoteReread,
		private readonly pass = ALL_NOTES
	) {}

	/** Whether a step still has work: the alarm then comes at once. */
	pending(): boolean {
		return !this.finished;
	}

	/**
	 * @description Reads the next batch of notes again (`readBatch`). Never throws: it runs before every request,
	 *   which must go on whatever happens here.
	 * @returns how many notes' facts changed (the caller then closes what is now hidden, and tells devices)
	 */
	step(): number {
		if (this.finished) return 0;
		const tally = { changed: 0 };
		try {
			this.readBatch(tally);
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
	 * Reads at most NOTES_PER_STEP notes, stopping early once past CHARS_PER_STEP; a note whose read throws is
	 * reported and listed, and the rest go on. Keeps where it got to in `meta`. Counts changed notes in `tally`.
	 */
	private readBatch(tally: { changed: number }): void {
		const progress = this.progress();
		const kept = JSON.stringify(progress);
		if (progress.after === null && !this.retried) {
			progress.retry = [...progress.retry, ...progress.failed];
			progress.failed = [];
		}
		this.retried = true;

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
		this.finished = progress.after === null && progress.retry.length === 0;
		const json = JSON.stringify(progress);
		if (json !== kept) this.sql.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('${this.pass.key}', ?)`, json);
	}

	/** The next live notes after `after`, in `files` order. */
	private notesAfter(after: number): { fileId: string; rid: number }[] {
		return this.sql
			.all<{ rid: number; file_id: string }>(`SELECT rowid AS rid, file_id FROM files WHERE kind = 'note' AND deleted = 0 AND rowid > ? AND ${this.pass.where} ORDER BY rowid LIMIT ?`, after, NOTES_PER_STEP)
			.map((r) => ({ fileId: r.file_id, rid: r.rid }));
	}

	/** The stored progress; a new pass from the first note when none is kept for this reader in the shape written. */
	private progress(): Progress {
		const fresh: Progress = { reader: this.pass.version, after: 0, retry: [], failed: [], failedTwice: [] };
		const stored = this.sql.all<{ value: string }>(`SELECT value FROM meta WHERE key = '${this.pass.key}'`)[0]?.value;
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
		return isProgress(parsed, this.pass.version) ? parsed : fresh;
	}
}

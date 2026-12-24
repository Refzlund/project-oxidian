/*
	──────────────────────────────
	   The log's repeats
	──────────────────────────────
	A line of the log names a file, and whoever reads it is given that file as it is at that moment (`Files.changes`), never as it was
	when the line was written. So of a file that was changed a thousand times, a thousand lines all say the same, and only the newest is
	kept: a device that joins reads one line per file, not one per change.

	→ KEY: only `put` lines go, and only where a later `put` of the same file reaches everybody the line reaches, with nothing else
	  about that file between the two. A move, a delete and "you may no longer see this" always stay, in their places: a device that
	  was away learns of each, and of a new file only after the one that had its name before has left it.
	→ GOTCHA: that is a file MADE under the old name. Of one that was moved there, the first line about it already says where it is now,
	  so a device may hear of that before it hears that the other has left. It always could, by which of the two was changed first.
	→ KEY: nobody misses a change by it. The later line has a higher number, so whoever hadn't read the one that went still has this
	  one ahead, also in the middle of reading. Numbers are never used twice (`AUTOINCREMENT`), and the log's newest line stays.
	→ NOTE: a plugin's code files keep every line. They come as one commit and are put in place together as they are read
	  (`applyEntries` in the sync client), so each must stay beside the others of its update.
*/
import { pluginCodeDir } from '@oxidian/paths';
import type { Meter } from './meter';
import type { Sql } from './sql';

/** Lines of one file looked at as another is written: a file with a long past loses it over its next changes, never in one request. */
const LINES_PER_CHANGE = 20;
/** The same in one step through an older log. */
const LINES_PER_READ = 500;
/** A step through an older log ends once it has asked for this many rows (`Meter.asked`): some ten milliseconds. */
const ASKED_PER_STEP = 2_000;
/** Between two steps, so that requests go on meanwhile. On a free plan they wait for what the day has left (`Meter.spare`). */
const STEP_GAP_MS = 1_000;
/** The lines that aren't `put` and are about one file. */
const OTHERS = "('rename', 'delete', 'hidden', 'note')";

/** Where the steps are: at the lines of `file` up to number `before` (null: all of them), files being gone through by their ids. */
interface Reached {
	file: string;
	before: number | null;
}

/** The `meta` row the steps go by (`Reached`): written by migration 43 for a vault that has a log already, and gone once they are done. */
const REACHED = 'log_repeats';

/** For migration 43: a log written before repeats were dropped is gone through in steps. */
export function markLogRepeats(sql: Sql): void {
	const start: Reached = { file: '', before: null };
	sql.run('INSERT OR REPLACE INTO meta (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM log)', REACHED, JSON.stringify(start));
}

export class LogRepeats {
	/** Whether an older log is still being gone through: null until it's asked. */
	private pending: boolean | null = null;
	private nextStep = 0;

	constructor(
		private readonly sql: Sql,
		private readonly configDir: string,
		private readonly now: () => number,
		private readonly meter: Meter
	) {}

	/** A `put` line of this file was just written: what it says again goes. */
	written(fileId: string): void {
		this.drop(fileId, null, LINES_PER_CHANGE);
	}

	/** When `step` next has work, for the alarm; null once an older log is done. */
	nextDue(): number | null {
		this.pending ??= this.reached() !== null;
		return this.pending ? Math.max(this.nextStep, this.meter.spareFrom()) : null;
	}

	/**
	 * @description Goes on through a log that was written before repeats were dropped. Where it got to is kept with what it dropped, so a
	 *   restart goes on from there. Never throws: it is work of the alarm's, which has other things to do.
	 * @param enough - once the vault was asked for this much, the rest is for the next step
	 */
	step(enough = ASKED_PER_STEP): void {
		const due = this.nextDue();
		if (due === null || due > this.now()) return;
		this.nextStep = this.now() + STEP_GAP_MS;
		try {
			this.sql.tx(() => this.goOn(this.meter.asked + enough));
			this.meter.flush();
		} catch (e) {
			// REPORT: a bug here must not end the alarm. The lines it would have dropped do no harm.
			console.error('[oxidian-server] dropping what the log says twice stopped until the server restarts', e);
			this.pending = false;
		}
	}

	private goOn(until: number): void {
		let at = this.reached();
		while (at && this.meter.asked < until) {
			if (at.before === null) {
				const next = this.sql.all<{ file_id: string }>('SELECT file_id FROM log WHERE file_id > ? ORDER BY file_id LIMIT 1', at.file)[0]?.file_id;
				if (next === undefined) {
					at = null;
					break;
				}
				at = { file: next, before: this.drop(next, null, LINES_PER_READ) };
			} else at = { file: at.file, before: this.drop(at.file, at.before, LINES_PER_READ) };
		}
		if (at) this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', REACHED, JSON.stringify(at));
		else this.sql.run('DELETE FROM meta WHERE key = ?', REACHED);
		this.pending = at !== null;
	}

	private reached(): Reached | null {
		const kept = this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', REACHED)[0]?.value;
		return kept === undefined ? null : (JSON.parse(kept) as Reached);
	}

	/**
	 * Drops what a file's newest `put` lines say again, of at most `most` of them.
	 * @param before - from this line on back (null: from its newest)
	 * @returns the line to go on from, or null when these were the file's last
	 */
	private drop(fileId: string, before: number | null, most: number): number | null {
		const lines = this.sql.all<{ seq: number; person: string | null; path: string }>(
			"SELECT seq, person, path FROM log WHERE file_id = ? AND action = 'put' AND seq <= ? ORDER BY seq DESC LIMIT ?",
			fileId,
			before ?? Number.MAX_SAFE_INTEGER,
			most
		);
		const done = lines.length < most;
		if (lines.length < 2 || pluginCodeDir(lines[0].path, this.configDir)) return done ? null : lines[lines.length - 1].seq;
		const others = this.sql.all<{ seq: number }>(
			`SELECT seq FROM log WHERE file_id = ? AND action IN ${OTHERS} AND seq > ? AND seq < ? ORDER BY seq DESC`,
			fileId,
			lines[lines.length - 1].seq,
			lines[0].seq
		);

		const repeats: number[] = [];
		/** Whom the lines kept since the last one of another kind reach (null: everybody). */
		const told = new Set<string | null>();
		let kept = lines[0].seq;
		for (const line of lines) {
			while (others.length && others[0].seq > line.seq) {
				others.shift();
				told.clear();
			}
			if (told.has(null) || told.has(line.person)) repeats.push(line.seq);
			else {
				told.add(line.person);
				kept = line.seq;
			}
		}
		for (let i = 0; i < repeats.length; i += 90) {
			const batch = repeats.slice(i, i + 90);
			this.sql.run(`DELETE FROM log WHERE seq IN (${batch.map(() => '?').join(',')})`, ...batch);
		}
		return done ? null : kept;
	}
}

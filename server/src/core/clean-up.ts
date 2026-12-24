/*
	──────────────────────────────
	   The clean-up
	──────────────────────────────
	Once a day: versions replaced longer ago than they are kept are dropped, and content that no version uses any more is deleted from
	storage a day after that. It goes in rounds, each small, one a moment after the other until nothing is due: a vault where files
	are rewritten all day has tens of thousands of versions to let go of in a day. The day's first round goes in any case. The others
	only write what the vault can spare that day (`Meter.spare`), which on a free plan is little, and late in the day. A vault that
	writes most of what a free day holds, every day, never has any to spare, whatever its plan is: there the first round is the only one.
	So it lets go of every version that is due, for up to 60% of the rows of the vault's busiest day (`dueRows`). Texts of notes and what is
	known of deleted files (left-closed.ts), which go before it, count among those rows (`room`).

	What a round hands out for deletion is written down first (`gc_pending`) and forgotten once storage has confirmed it.

	→ KEY: no content in use can go. A chunk is picked in one step with looking whether any version has it, and from that step on it counts
	  as missing, so no commit can name it (`Files.missing`); and it's only picked a day after somebody last asked for it or sent it.
	→ KEY: nor can what is sent again while it is being deleted. Until storage has confirmed, nobody may put it there (`Files.missing`,
	  `toStore`): a deletion under way could reach storage after that, and take what the vault was then told is there.
*/
import { FREE_DAY, type Meter } from './meter';
import { indexUnused } from './schema';
import type { Sql } from './sql';

/** How long a replaced version of a file is kept; chunks unused for a day (and not asked for or sent) are deleted. */
export const VERSION_KEEP_MS = 30 * 86_400_000;
/** That day. What somebody sent counts as sent by them for as long (`Files.missing`), so it's there whenever they are told so. */
export const CHUNK_GRACE_MS = 86_400_000;
/** Most versions dropped in one round (and chunks of theirs let go of), and most chunks deleted: what storage takes in one request. */
const PER_ROUND = 1_000;
/** Rows that one version and one deleted chunk cost together at most, in every table and its indexes. */
const ROWS_FOR_EACH = 20;
/** Chunks looked at in one round for whether anything uses them. */
const LOOKED_AT_PER_ROUND = 5_000;
/** Between two rounds, so that requests go on meanwhile. */
const ROUND_GAP_MS = 2_000;

/** The `meta` row of a clean-up that goes on: the last chunk looked at. Every chunk is, once a day, as some were sent and never used. */
const REACHED = 'gc_reached';

export class CleanUp {
	/** Whether a clean-up goes on: null until it's asked. */
	private goesOn: boolean | null = null;
	private nextRound = 0;
	/** Rows the day had when its clean-up began. */
	private before = 0;

	constructor(
		private readonly sql: Sql,
		private readonly now: () => number,
		private readonly meter: Meter,
		/** Shorter only in tests. */
		private readonly keep = { versionMs: VERSION_KEEP_MS, chunkMs: CHUNK_GRACE_MS }
	) {}

	/** The day's clean-up is due. One that still goes on from the day before does so, but looks at every chunk again once it has. */
	begin(): void {
		const reached = this.reached();
		if (reached === undefined || reached === ALL) this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '')", REACHED);
		this.goesOn = true;
		this.before = this.meter.today().written;
		indexUnused(this.sql, this.meter.spare() === Infinity);
	}

	/** Rows that the day's first round, and what is cleared along with it, may still write. What doesn't fit goes on another day. */
	room(): number {
		return this.meter.spare() === Infinity ? Infinity : Math.max(0, this.dueRows() - (this.meter.today().written - this.before));
	}

	/** Whether there are rounds left. */
	underWay(): boolean {
		return (this.goesOn ??= this.reached() !== undefined);
	}

	/** When the next round is due; null when none is. Worked out from what is stored, so a sleep doesn't make it due sooner. */
	nextDue(): number | null {
		return this.underWay() ? Math.max(this.nextRound, this.meter.spareFrom()) : null;
	}

	/** Whether chunks were handed out whose deletion isn't confirmed yet. */
	unconfirmed(): boolean {
		return this.sql.all('SELECT 1 FROM gc_pending LIMIT 1').length > 0;
	}

	/**
	 * One round.
	 * @param first - the day's first, which doesn't ask what the vault can spare
	 * @returns the chunks to delete from storage now, those of an earlier round that were never confirmed among them: `deleted` is told
	 *   once they are
	 */
	round(first: boolean): string[] {
		const now = this.now();
		const spare = this.meter.spare();
		const room = this.room();
		const most = first ? PER_ROUND : Math.min(PER_ROUND, Math.floor(spare / ROWS_FOR_EACH));
		const rows = first && room < Infinity ? room : 0;
		const due = this.sql.tx(() => {
			// (With nothing to spare it's only here for what was never confirmed.)
			if (most > 0 && this.underWay()) {
				const more = [this.dropOld(now, most, rows), this.lookForUnused(now, most), this.pick(now, most)].includes(true);
				if (!more) this.sql.run('DELETE FROM meta WHERE key = ?', REACHED);
				this.goesOn = more;
			}
			return this.sql.all<{ hash: string }>('SELECT hash FROM gc_pending LIMIT ?', PER_ROUND).map((r) => r.hash);
		});
		this.nextRound = now + ROUND_GAP_MS;
		this.meter.flush();
		return due;
	}

	/**
	 * @description Rows the day's first round may write for the versions that are due, in a vault where the others may not get to go:
	 *   60% of what its busiest day had, and half of a free day at least. To let go of a version of n chunks takes 3n + 5 rows, to save
	 *   one 5n + 17, so that is enough for all that a day's saves leave, however many and however large.
	 * → KEY: not without end. Thirty days after somebody deleted a large folder, all of it is due at once, and on a free plan that would
	 *   use up the day for every vault of the account. There no day has much over 100,000 rows, so this stays at about 60,000.
	 * → GOTCHA: a whole number: SQLite takes no other as a limit.
	 */
	private dueRows(): number {
		return Math.ceil(Math.max(FREE_DAY / 2, 0.6 * this.meter.today().most));
	}

	/** Storage no longer has these. */
	deleted(hashes: string[]): void {
		this.sql.tx(() => {
			for (const h of hashes) {
				this.sql.run('DELETE FROM chunks WHERE hash = ?', h);
				this.sql.run('DELETE FROM gc_pending WHERE hash = ?', h);
			}
		});
		this.meter.flush();
	}

	/** Lets go of one version of a file. What only it had is unused from now on. Returns how many chunks it had. */
	private dropVersion(fileId: string, version: number): number {
		const had = this.sql.all<{ hash: string }>('SELECT DISTINCT hash FROM file_chunks WHERE file_id = ? AND version = ?', fileId, version);
		this.sql.run('DELETE FROM file_chunks WHERE file_id = ? AND version = ?', fileId, version);
		this.sql.run('DELETE FROM blob_versions WHERE file_id = ? AND version = ?', fileId, version);
		for (const { hash } of had) this.sql.run(`UPDATE chunks SET unused_since = ? WHERE hash = ? AND NOT ${USED}`, this.now(), hash);
		return had.length;
	}

	/** Versions replaced too long ago, each whole, until they had `most` chunks and took this many rows. Returns whether there may be more. */
	private dropOld(now: number, most: number, rows: number): boolean {
		const limit = Math.max(most, rows);
		const old = this.sql.all<{ file_id: string; version: number }>(
			'SELECT file_id, version FROM blob_versions WHERE replaced IS NOT NULL AND replaced < ? ORDER BY replaced LIMIT ?',
			now - this.keep.versionMs,
			limit
		);
		const before = this.meter.today().written;
		let chunks = 0;
		for (const v of old) {
			if (chunks >= most && this.meter.today().written - before >= rows) return true;
			chunks += this.dropVersion(v.file_id, v.version);
		}
		return old.length === limit;
	}

	/**
	 * Goes on through all chunks, until `most` of them needed it: one that nothing uses starts counting, one that is used again no
	 * longer does. Returns whether there are more.
	 */
	private lookForUnused(now: number, most: number): boolean {
		const reached = this.reached();
		if (reached === undefined || reached === ALL) return false;
		const chunks = this.sql.all<{ hash: string; unused: number; used: number }>(
			`SELECT hash, unused_since IS NOT NULL AS unused, ${USED} AS used FROM chunks WHERE hash > ? ORDER BY hash LIMIT ?`,
			reached,
			LOOKED_AT_PER_ROUND
		);
		let changed = 0;
		let last = -1;
		while (last + 1 < chunks.length && changed < most) {
			const { hash, unused, used } = chunks[++last];
			if (!!unused !== !!used) continue;
			this.sql.run('UPDATE chunks SET unused_since = ? WHERE hash = ?', used ? null : now, hash);
			changed++;
		}
		const more = last + 1 < chunks.length || chunks.length === LOOKED_AT_PER_ROUND;
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', REACHED, more ? chunks[last].hash : ALL);
		return more;
	}

	/**
	 * Picks chunks that have been unused for long enough, and writes them down as handed out: no more than storage takes at once, with
	 * those of an earlier round that were never confirmed. Returns whether there may be more.
	 * → KEY: in no order. Without the index (`indexUnused`) that would be a look at every chunk, in each round.
	 */
	private pick(now: number, most: number): boolean {
		const since = now - this.keep.chunkMs;
		const room = Math.min(most, PER_ROUND - this.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM gc_pending')[0].n);
		if (room <= 0) return true;
		const unused = this.sql.all<{ hash: string; used: number }>(
			`SELECT hash, ${USED} AS used FROM chunks WHERE unused_since IS NOT NULL AND unused_since < ? AND COALESCE(offered, created) < ?
			 AND hash NOT IN (SELECT hash FROM gc_pending) LIMIT ?`,
			since,
			since,
			room
		);
		for (const { hash, used } of unused) {
			if (used) this.sql.run('UPDATE chunks SET unused_since = NULL WHERE hash = ?', hash);
			else this.sql.run('INSERT OR IGNORE INTO gc_pending (hash) VALUES (?)', hash);
		}
		return unused.length === room;
	}

	private reached(): string | undefined {
		return this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', REACHED)[0]?.value;
	}
}

/** `gc_reached` once every chunk was looked at. */
const ALL = 'all';
/** SQL: whether any version has the chunk of a row of `chunks`. */
const USED = '(EXISTS (SELECT 1 FROM file_chunks fc WHERE fc.hash = chunks.hash))';

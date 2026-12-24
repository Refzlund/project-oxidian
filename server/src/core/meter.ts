import type { Sql, SqlValue } from './sql';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/**
 * Rows Cloudflare's free plan lets all vaults of an account write in a day. Past them none of the account's vaults can be used until
 * midnight (UTC).
 */
export const FREE_DAY = 100_000;
/** A vault that wrote more than this in a day is surely on a larger plan. Cloudflare stops a little late, so a little over `FREE_DAY` says nothing. */
const SURELY_LARGER = 2 * FREE_DAY;
/** On any other, tidying waits for the last two hours of the day, when what the vault itself needs of it is known, and never takes it past this. */
const TIDY_FROM = 22 * HOUR;
const TIDY_UP_TO = 0.7 * FREE_DAY;
/** The least it begins with: no step of the log's tidying writes more (log-repeats.ts). */
const TIDY_LEAST = 5_000;
/** How often the counts are written: each write is itself a row, so not on every request. */
const FLUSH_MS = 60_000;
/** The `meta` row of the rows an update of the database took, with their day (`Meter.updated`). */
const STEPS = 'steps_rows';
/** Hours kept, for the diagnostics. */
const KEEP_HOURS = 24 * 14;

export interface MeterHour {
	/** The hour's start (ms). */
	hour: number;
	/** HTTP calls into the vault, each one Durable Object request. */
	requests: number;
	/** WebSocket messages from devices; Cloudflare bills 20 of these as one request. */
	messages: number;
	/** Rows written, as Cloudflare bills them (deletes included), plus one per alarm set. */
	writes: number;
	/** What Cloudflare bills as requests: `requests + messages / 20`. */
	billable: number;
}

/**
 * Requests and writes per hour, for the request budget and the diagnostics (Cloudflare's free plan: 100,000
 * Durable Object requests and 100,000 rows written a day). Counted in memory and written about once a minute, so
 * metering adds about 60 rows an hour, and one each time the vault comes to rest after something was written (`VaultCore.saveCounts`).
 * A count not yet written when the Durable Object is evicted is lost, which only makes the numbers a little low.
 */
export class Meter {
	private hour = -1;
	private counts = { requests: 0, messages: 0, writes: 0 };
	private flushedAt = 0;
	/**
	 * What the vault's services have asked for since the object started: a question counts as one, and each row it got as another. For
	 * work that is done bit by bit: a Durable Object's clock stands still while it works, so it can't go by time.
	 */
	asked = 0;
	/** Rows written on a day, as far as they are written down, and on the busiest of the days before it that are kept; `steps`: see `updated`. */
	private known: { day: number; written: number; most: number; steps: number } | null = null;

	constructor(
		private readonly sql: Sql,
		private readonly now: () => number
	) {}

	request(): void {
		this.roll();
		this.counts.requests++;
		this.maybeFlush();
	}

	message(): void {
		this.roll();
		this.counts.messages++;
		this.maybeFlush();
	}

	write(rows = 1): void {
		this.counts.writes += rows;
	}

	/**
	 * @description The database was brought up to date just now, which took so many rows. They count for what this day has left to `spare`.
	 * → KEY: apart from all others, and for this day alone. They say nothing of what a vault writes in a day: as many as an update may
	 *   take in one go would make a server on the free plan look like one on a larger, without any limit.
	 */
	updated(rows: number): void {
		const day = Math.floor(this.now() / DAY);
		this.sql.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', STEPS, `${day} ${this.steps(day) + rows + 1}`);
		this.known = null;
	}

	/** Rows that updates of the database took on a day (`updated`). */
	private steps(day: number): number {
		const [of, rows] = (this.sql.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', STEPS)[0]?.value ?? '').split(' ').map(Number);
		return of === day ? rows : 0;
	}

	/** The `Sql` the vault's services use: its writes are counted, and what it's asked for. */
	counted(sql: Sql): Sql {
		return {
			all: <T>(q: string, ...p: SqlValue[]) => {
				const rows = sql.all<T>(q, ...p);
				this.asked += 1 + rows.length;
				return rows;
			},
			run: (q: string, ...p: SqlValue[]) => {
				const rows = sql.run(q, ...p);
				// A platform that doesn't say: one row per statement.
				this.write(typeof rows === 'number' ? rows : 1);
				return rows;
			},
			tx: (fn) => sql.tx(fn)
		};
	}

	/** The last `hours` hours, newest first, the current one included (with what's not written yet). */
	report(hours = 48): MeterHour[] {
		this.roll();
		const since = Math.floor(this.now() / HOUR) * HOUR - (hours - 1) * HOUR;
		const rows = this.sql.all<{ hour: number; requests: number; messages: number; writes: number }>(
			'SELECT hour, requests, messages, writes FROM meter WHERE hour >= ? ORDER BY hour DESC',
			since
		);
		const byHour = new Map(rows.map((r) => [r.hour, { ...r }]));
		const cur = byHour.get(this.hour) ?? { hour: this.hour, requests: 0, messages: 0, writes: 0 };
		cur.requests += this.counts.requests;
		cur.messages += this.counts.messages;
		cur.writes += this.counts.writes;
		byHour.set(this.hour, cur);
		return [...byHour.values()]
			.sort((a, b) => b.hour - a.hour)
			.map((r) => ({ ...r, billable: Math.ceil(r.requests + r.messages / 20) }));
	}

	/**
	 * @description How many rows the vault may write now for its own tidying, beyond what people and agents make it write. On a free
	 *   plan that is what the end of the day has left, and nothing until then; else there is no limit. Which plan it is can't be asked,
	 *   only seen: a vault that wrote `SURELY_LARGER` today, or on a day kept here, isn't on the free one.
	 * → KEY: whoever tidies writes the counts down right after (`flush`). A sleep forgets the others, and the same rows would be spared twice.
	 */
	spare(): number {
		const { written, most, steps } = this.today();
		if (Math.max(written, most) > SURELY_LARGER) return Infinity;
		const left = TIDY_UP_TO - written - steps;
		return this.now() % DAY < TIDY_FROM || left < TIDY_LEAST ? 0 : left;
	}

	/** When there will be something to `spare`, as far as is known now. */
	spareFrom(): number {
		if (this.spare() > 0) return this.now();
		const evening = Math.floor(this.now() / DAY) * DAY + TIDY_FROM;
		return this.now() < evening ? evening : evening + DAY;
	}

	/** Rows written today, and on the busiest of the days before that are kept; and today by an update of the database (`steps`), in neither. */
	today(): { written: number; most: number; steps: number } {
		this.roll();
		const day = Math.floor(this.now() / DAY);
		if (this.known?.day !== day) {
			const days = new Map<number, number>();
			for (const { hour, writes } of this.sql.all<{ hour: number; writes: number }>('SELECT hour, writes FROM meter')) {
				const of = Math.floor(hour / DAY);
				days.set(of, (days.get(of) ?? 0) + writes);
			}
			const written = days.get(day) ?? 0;
			days.delete(day);
			this.known = { day, written, most: Math.max(0, ...days.values()), steps: this.steps(day) };
		}
		return { ...this.known, written: this.known.written + this.counts.writes };
	}

	/** Whether rows were counted that a sleep would forget (`flush`). */
	unsaved(): boolean {
		return this.counts.writes > 0;
	}

	/** Writes the counts so far (also on a new hour). */
	flush(): void {
		const { requests, messages, writes } = this.counts;
		if (this.hour < 0 || (!requests && !messages && !writes)) return;
		this.counts = { requests: 0, messages: 0, writes: 0 };
		this.flushedAt = this.now();
		this.sql.run(
			`INSERT INTO meter (hour, requests, messages, writes) VALUES (?, ?, ?, ?)
			 ON CONFLICT (hour) DO UPDATE SET requests = requests + excluded.requests, messages = messages + excluded.messages,
			 writes = writes + excluded.writes`,
			this.hour,
			requests,
			messages,
			writes + 1
		);
		if (this.known?.day === Math.floor(this.hour / DAY)) this.known.written += writes + 1;
	}

	private roll(): void {
		const hour = Math.floor(this.now() / HOUR) * HOUR;
		if (hour === this.hour) return;
		this.flush();
		if (this.hour >= 0) this.sql.run('DELETE FROM meter WHERE hour < ?', hour - KEEP_HOURS * HOUR);
		this.hour = hour;
	}

	private maybeFlush(): void {
		if (this.now() - this.flushedAt >= FLUSH_MS) this.flush();
	}
}

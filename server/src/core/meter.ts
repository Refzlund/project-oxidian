import type { Sql, SqlValue } from './sql';

const HOUR = 3600_000;
/** How often the counts are written: each write is itself a row, so not on every request. */
const FLUSH_MS = 60_000;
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
 * metering adds about 60 rows an hour; a count not yet written when the Durable Object is evicted is lost, which
 * only makes the numbers a little low.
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

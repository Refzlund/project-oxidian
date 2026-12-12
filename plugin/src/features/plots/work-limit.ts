/*
	──────────────────────────────
	      A plot's time to draw
	──────────────────────────────
	How long one drawing of a plot may spend working out its curves and marks. A curve is usually quick
	(a few hundred nanoseconds a point), but one that reads spreadsheet cells recalculates them for every
	point (`$x in A2`), and a long chain of formulas can make that a millisecond or more. Past the limit a
	plot is drawn coarser, or without some marks, and says so (`PlotLayout.notice`), instead of freezing
	the note.

	→ NOTE: the clock is injected, so tests can make time pass per evaluation and get the same layout
	  every run.
*/

/** One drawing's time: a deadline the sampling loops look at, and whether any of them stopped early. */
export class WorkLimit {
	/** Whether something was drawn coarser because time ran out. */
	coarser = false
	/** Whether some marks were left out because time ran out. */
	marksLeftOut = false
	readonly #ends: number

	/**
	 * @param ms - how long the drawing may take, from now
	 * @param now - the clock, in ms (default `performance.now`)
	 */
	constructor(
		ms: number,
		readonly now: () => number = () => performance.now()
	) {
		this.#ends = now() + ms
	}

	/** Milliseconds left; 0 once time is up. */
	left(): number {
		return Math.max(0, this.#ends - this.now())
	}

	/** Whether time is up. */
	spent(): boolean {
		return this.now() >= this.#ends
	}
}

/** What a plot says when time ran out (null when it didn't). */
export function limitNotice(limit: WorkLimit | undefined): string | null {
	if (!limit) return null
	if (limit.coarser && limit.marksLeftOut) return 'Slow to work out: drawn coarser, some marks left out.'
	if (limit.coarser) return 'Slow to work out: drawn coarser.'
	if (limit.marksLeftOut) return 'Slow to work out: some marks left out.'
	return null
}

/**
 * How many of `wanted` evaluations the time left allows this piece of work (`share` of it): all of them,
 * or fewer, with `limit.coarser` set. One evaluation's cost is measured on the first few (`probe(k)` runs
 * number `k`), after two untimed ones, and measuring stops at a tenth of the time left, so a slow function
 * costs little to measure.
 * @param share - the part of the time left this work may use (1 / the pieces still to do)
 * @returns at least 2
 */
export function affordableCount(probe: (k: number) => void, wanted: number, limit: WorkLimit, share: number): number {
	const measuring = limit.left() / 10
	probe(0)
	probe(1)
	const started = limit.now()
	let count = 0
	while (count < 16 && 2 + count < wanted && limit.now() - started < measuring) probe(2 + count++)
	const each = count ? (limit.now() - started) / count : 0
	const affordable = each > 0 ? Math.floor((limit.left() * share) / each) : Infinity
	if (wanted <= affordable) return wanted
	limit.coarser = true
	return Math.max(2, affordable)
}

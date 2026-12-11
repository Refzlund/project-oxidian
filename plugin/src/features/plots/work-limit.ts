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

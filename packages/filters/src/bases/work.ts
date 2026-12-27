import { unsure } from './dates';

/*
	──────────────────────────────
	   The work a filter may do
	──────────────────────────────
	A lenient filter comes from whoever subscribes, and the server works it out for every file in the vault, inside
	one request. So every step it takes is charged (`charge`): a node evaluated, an item visited or built, a link
	followed (a few), characters built (16 to a unit) or only read (256 to a unit), a regular expression's worst
	case. Past its budget the leaf is unsure, so no filter costs more than its budget however its lists and texts
	multiply.

	→ KEY (security): charge BEFORE the work, from what it will cost, so nothing large is built and then refused.
	  A text or list longer than MAX_SIZE is refused whatever is left (`building`).
	→ NOTE: a unit is about one step of the evaluator, under a microsecond; a character built is charged for
	  the memory it takes more than for its time. The budgets: index.ts's FILE_WORK (one file's match) and the
	  caller's (a batch of them, EvalContext's `work`).
*/

/** The longest text or list the server builds before giving up (unsure): a filter must not exhaust memory. */
export const MAX_SIZE = 1_000_000;

/** Somewhere work is charged: `spend` throws (unsure) once the budget behind it is gone. */
export interface Meter {
	spend(units: number): void;
	/** As `spend`, but nothing is thrown: for what was done already. */
	take(units: number): void;
	/** Whether it's gone, here or in what stands behind it: whatever is spent next throws. */
	readonly spent: boolean;
}

/**
 * A budget of work, in units (see the section above). Spending past it is unsure; a budget with a `parent`
 * spends that one too, so one file's evaluation can be bounded on its own and as part of a batch.
 */
export class WorkBudget implements Meter {
	constructor(
		/** Units left; below zero once spent past the budget. */
		public left: number,
		private readonly parent: Meter | null = null
	) {}

	/**
	 * @param units - a cost; nothing that isn't above zero (NaN from a nonsense size included) gives work back
	 * @throws FilterEvalError once this budget or its parent's is spent
	 */
	spend(units: number): void {
		if (!(units > 0)) return;
		this.left -= units;
		if (this.left < 0) unsure('a filter that needs more work than the server allows');
		this.parent?.spend(units);
	}

	take(units: number): void {
		this.left -= units;
		this.parent?.take(units);
	}

	get spent(): boolean {
		return this.left < 0 || (this.parent?.spent ?? false);
	}
}

/** The meter of the evaluation under way: evaluations are synchronous, so one runs at a time, start to end. */
let meter: Meter | null = null;

/**
 * Runs `fn` with every step of work it does charged to `m`; the meter before is put back after.
 * @returns what `fn` returns
 */
export function metered<T>(m: Meter, fn: () => T): T {
	const previous = meter;
	meter = m;
	try {
		return fn();
	} finally {
		meter = previous;
	}
}

/**
 * Charges work to the evaluation under way (outside `metered`, nothing is charged).
 * @param units - its cost (see the section above); fractions count
 * @throws FilterEvalError once the budget is spent
 */
export function charge(units: number): void {
	meter?.spend(units);
}

/**
 * Charges building or copying `length` characters (16 to a unit: for the memory they take).
 * @throws FilterEvalError once the budget is spent
 */
export function chars(length: number): void {
	charge(length / 16);
}

/**
 * Charges reading `length` characters without building anything (256 to a unit).
 * @throws FilterEvalError once the budget is spent
 */
export function reading(length: number): void {
	charge(length / 256);
}

/**
 * Charges building a text or list of `length` characters or items, before it's built.
 * @throws FilterEvalError past MAX_SIZE, or once the budget is spent
 */
export function building(length: number): void {
	if (length > MAX_SIZE) unsure('a text or list too long to build');
	chars(length);
}

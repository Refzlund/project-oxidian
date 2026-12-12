/*
	──────────────────────────────
	      How a value is written
	──────────────────────────────
	One kind's text function serves every place a value is written (a note answer, the text inserted
	into a note, a cell, the exact text that is saved), because the places differ only in the few
	choices below. `value-text.ts` builds one style per place.
*/

import type { Scalar } from './value'

/** The choices a place makes when writing a value. */
export interface TextStyle {
	/** How a plain number is written: 12 significant digits in a note, a cell's number format, every digit when saved. */
	number(value: number): string
	/** How an element of a list, an interval's end or an expression's constant is written. */
	scalar(value: Scalar): string
	/** How an unknown is written, from its name without `$`: `$x`, or `\$x` where a note would read `$` as maths. */
	symbol(name: string): string
	/** Whether ∞ is written quoted, `"∞"`, as a formula reads it (a cell); `∞` otherwise, as note maths reads it. */
	quotesInfinity?: boolean
	/** Spaces around a complex number's sign (`5 + 1i`, as notes show it) or none (`5+1i`, Sheets' text form). */
	spaced: boolean
}

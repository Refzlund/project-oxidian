/*
	──────────────────────────────
	         Saved values
	──────────────────────────────
	A note saves each variable in two properties (Math question 6). `variables` holds what Bases and
	plain readers use: a number wherever there is one (1/3 as 0.333333333333, `5 km` as 5).
	`variables exact` holds the full form (`1/3`, `5 km`), but only for a variable whose `variables`
	entry would read back as a different value, so a note of plain numbers never gets one.

	→ KEY: an exact entry is trusted only while its plain form equals the `variables` entry beside it,
	  so a hand edit of `variables`, or an older plugin version that rewrote `variables` alone, wins
	  whenever it changed the plain value.
	→ GOTCHA: a plain value can stand for more than one exact value. An older version saving
	  `**$d = 5**` over `5 km` leaves `$d: 5` beside the stale `5 km`, which still matches and is read
	  until a device with a newer version gets the change: it saves a note again a few seconds after
	  the note changes (`sync.ts`), which replaces the stale entry.
	→ NOTE: a float is compared after `variables`' 12-digit rounding (`storedValue`): 0.1 + 0.2 saved
	  as 0.3 needs no entry, as it never did. Inside a value that has an entry, floats keep every digit.
	→ NOTE: a bare list that is neither a list of solutions nor a matrix has no exact form; it keeps
	  its plain one.
*/

import { sameValue } from '../math/compare'
import { splitTopLevel } from '../math/read-list'
import { isRich, type Scalar } from '../math/value'
import { readExact, savedText } from '../math/value-text'
import { isCellError } from '../sheets/model'
import { storedValue } from './expression'

/** The property a note's variables are saved to, for other notes and Bases (also exported from `service.ts`). */
export const variablesProperty = 'variables'

/** The property holding the full form of the variables `variables` can't hold (hidden in the Properties panel). */
export const exactVariablesProperty = 'variables exact'

/**
 * Whether a property name is one of the two saving writes, in any case. A note never reads its own: they are
 * only what saving wrote for other notes, so reading them would feed one save into the next.
 */
export function isSavedVariablesProperty(name: string): boolean {
	const lower = name.trim().toLowerCase()
	return lower === variablesProperty || lower === exactVariablesProperty
}

/**
 * A variable's `variables exact` entry.
 * @param value - the variable's value at the end of the note
 * @returns the entry's text, or undefined when the `variables` entry (`storedValue`) already reads back as
 *   the same value (plain values, a list of plain solutions, a matrix of plain numbers)
 * @example exactEntry(exact(1n, 3n)) // '1/3'
 * @example exactEntry(0.1 + 0.2) // undefined: `variables` keeps 0.3, as it always has
 */
export function exactEntry(value: unknown): string | undefined {
	if (sameValue(storedValue(value), readsBackAs(value))) return undefined
	if (isRich(value)) return savedText(value)
	if (isMatrix(value)) return matrixText(value)
	return undefined
}

/**
 * The value another note reads for a saved variable.
 * @param plain - its `variables` entry
 * @param exact - its `variables exact` entry, if any; anything but text (a hand edit) is ignored
 * @returns the exact entry's value when it reads and its plain form is `plain`; otherwise `plain`, which is
 *   all there was before `variables exact` existed
 */
export function savedVariable(plain: unknown, exact: unknown): unknown {
	if (typeof exact !== 'string') return plain
	const read = isMatrix(plain) ? readMatrix(exact) : readExact(exact)
	return read !== undefined && sameValue(storedValue(read), plain) ? read : plain
}

/**
 * What reading the `variables` entry back must give for a value to need no exact entry: a plain value as
 * `variables` keeps it (floats rounded, errors as their text), a list of solutions as its list, any other
 * rich value as itself (no plain entry ever reads back as one).
 */
function readsBackAs(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(readsBackAs)
	if (!isRich(value)) return storedValue(value)
	return value.kind === 'solutions' ? value.items.map(readsBackAs) : value
}

/** Whether a value is a matrix: a non-empty list of rows (Sheets' `Scalar[][]`, or its YAML list of lists). */
function isMatrix(value: unknown): value is unknown[][] {
	return Array.isArray(value) && value.length > 0 && value.every(Array.isArray)
}

/** A matrix as array-literal text, rows apart by `;`: `{1/3, 2.0; 3.0, 4.0}`. An error is saved as its text, as in `variables`. */
function matrixText(rows: unknown[][]): string {
	const cells = rows.map((row) => row.map((cell) => savedText(isCellError(cell) ? cell.error : (cell as Scalar))).join(', '))
	return `{${cells.join('; ')}}`
}

/** `matrixText`'s text back as a matrix; undefined when it isn't one (an unreadable element, rows of different lengths). */
function readMatrix(text: string): Scalar[][] | undefined {
	const trimmed = text.trim()
	if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined
	const rows = splitTopLevel(trimmed.slice(1, -1), ';')
	const matrix: Scalar[][] = []
	for (const row of rows ?? []) {
		const cells = splitTopLevel(row)
		if (!cells) return undefined
		const values = cells.map((cell) => (cell === '' ? null : readExact(cell)))
		if (values.some((value) => value === undefined)) return undefined
		matrix.push(values as Scalar[])
	}
	const width = matrix[0]?.length
	return width && matrix.every((row) => row.length === width) ? matrix : undefined
}

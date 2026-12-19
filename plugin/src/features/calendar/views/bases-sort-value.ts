/*
	──────────────────────────────
	   A Bases value, for the Sort
	──────────────────────────────
	The shared Sort (@oxidian/calendar view-sort.ts) compares plain values: numbers by size, true/false,
	texts with numbers in them by size. Bases hands the view `Value` objects; this turns one into the plain
	value of its kind, so a formula's 2.25 sorts before 2.5 here as it does in Obsidian (its text would not).

	→ KEY: kinds are told apart by `Value.type`, the public name each kind's class carries ("Number",
	  "Boolean", "Date", "Duration", "Null"), not `instanceof`: the classes exist only inside Obsidian, so
	  the tests' stand-in for the module has none, and a type-only import keeps this file runnable there.
	→ A date becomes its own text, which Obsidian writes as local ISO (`2026-12-03`, `2026-12-03T09:00:00`):
	  in that form the text order is the date order, and it is the form the phone's server sends a date in.
*/

import type { DurationValue, Value } from 'obsidian'

/**
 * @description A Bases value as the shared Sort compares it: a number as a number, a true/false as one, a duration as
 * its length in milliseconds (as Obsidian sorts durations), none as null, and anything else (a date, a text, a link, a
 * list) as its text.
 * @param value - what `BasesEntry.getValue` gave; null or undefined for none
 * @example basesSortValue(numberValue(2.25)) === 2.25
 */
export function basesSortValue(value: Value | null | undefined): unknown {
	if (!value) return null
	switch ((value.constructor as { type?: string }).type) {
		case 'Null':
			return null
		case 'Number':
			// Obsidian's text of a number is `String(number)`, which reads back exactly.
			return Number(value.toString())
		case 'Boolean':
			return value.isTruthy()
		case 'Duration':
			return (value as DurationValue).getMilliseconds()
		default:
			return value.toString()
	}
}

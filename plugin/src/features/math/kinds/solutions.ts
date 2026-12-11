/*
	──────────────────────────────
	       Lists of solutions
	──────────────────────────────
	What SOLVE gives: every answer of an equation, in order. A note shows `-7, 7`; the exact (saved)
	form is the array literal `{-7, 7}`, which the restricted reader reads back.

	→ NOTE: no solution is written `{}` everywhere, so an empty answer still reads as an answer.
	→ NOTE: where one number is wanted, a single solution stands for itself and more than one is
	  `#VALUE!` (`math/coerce.ts`); arithmetic on a list of solutions waits for the solving tasks.
*/

import { splitTopLevel } from '../read-list'
import type { TextStyle } from '../text-style'
import { solutions, type Scalar, type Solutions } from '../value'

/** The shown text of a list of solutions: `-7, 7`, or `{}` for none. */
export function solutionsText(value: Solutions, style: TextStyle): string {
	return value.items.length === 0 ? '{}' : value.items.map((item) => style.scalar(item)).join(', ')
}

/** The exact text of a list of solutions: `{-7, 7}`. */
export function solutionsExactText(value: Solutions, style: TextStyle): string {
	return `{${value.items.map((item) => style.scalar(item)).join(', ')}}`
}

/**
 * `{-7, 7}` back as a list of solutions; null for anything else, a matrix (`{1; 2}`) included.
 * @param readItem - reads one item's exact text, null when it can't
 */
export function readSolutions(text: string, readItem: (item: string) => Scalar | undefined): Solutions | null {
	const trimmed = text.trim()
	if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
	const inside = trimmed.slice(1, -1)
	if (inside.trim() === '') return solutions([])
	const parts = splitTopLevel(inside)
	if (!parts || parts.some((part) => part === '' || part.includes(';'))) return null
	const items: Scalar[] = []
	for (const part of parts) {
		const item = readItem(part)
		if (item === undefined) return null
		items.push(item)
	}
	return solutions(items)
}

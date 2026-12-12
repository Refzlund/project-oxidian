import { ratesNote } from '../math/units/currency'
import { isUnitProblem, parseUnit } from '../math/units/unit'
import { childNodes, type Node } from '../sheets/engine/parse'
import { parseStrict } from './expression'

/*
	──────────────────────────────
	   What hovering an answer says about units
	──────────────────────────────
	A calculation with units says on hover how its names were read where that isn't obvious ("gal is
	the US gallon; write gal_UK for the UK one", "KB was read as kB"), and a currency conversion the date
	of its rates and who published them ([[Unit conversions]]).
*/

/** A day as `YYYY-MM-DD` in the device's own time zone, as the person reading the hover counts days. */
function localDay(at: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** The units an expression writes: each unit after a number, and each unit converted to. */
function unitsIn(node: Node, into: string[] = []): string[] {
	if (node.type === 'unit' || node.type === 'convert') into.push(node.unit)
	for (const child of childNodes(node)) unitsIn(child, into)
	return into
}

/**
 * What hovering the answer of a calculation says about its units: the notes of the names it read, and for
 * money the rates' date. Null when there is nothing to say (no units, or only plain ones).
 * @param expression - the calculation's text, as `findQuery` found it
 * @param today - today as `YYYY-MM-DD`, for how old the rates are
 */
export function unitHover(expression: string, today = localDay(new Date())): string | null {
	const node = parseStrict(expression)
	return node ? unitHoverOf(node, today) : null
}

/**
 * `unitHover` for a calculation already read into its tree: a LaTeX formula's (`latex/read.ts`), which
 * note maths' parser can't read from its text.
 * @param today - today as `YYYY-MM-DD`, for how old the rates are
 */
export function unitHoverOf(node: Node, today = localDay(new Date())): string | null {
	const notes: string[] = []
	let money = false
	for (const text of unitsIn(node)) {
		const unit = parseUnit(text)
		if (!unit || isUnitProblem(unit)) continue
		notes.push(...unit.notes)
		money ||= unit.parts.some((part) => part.named.unit.currency)
	}
	const rates = money ? ratesNote(today) : null
	if (rates) notes.push(rates)
	const unique = [...new Set(notes)]
	return unique.length > 0 ? unique.join('\n') : null
}

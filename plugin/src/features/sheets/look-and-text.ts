/*
	──────────────────────────────
	  A look and a text, changed at the same moment
	──────────────────────────────
	Two versions of a spreadsheet, made from the same one: in one a cell was only made bold (or italic, struck through,
	highlighted, or that taken off), in the other only something else was typed in it. Both are in the cell's `input`, as
	emphasis is written there as Markdown (`emphasis.ts`), so merged as one field, one of the two was lost. Here the typed
	text goes into the other's emphasis. A style, a number format and comments are fields of their own: the merge
	(`merge.ts`) has always kept those.

	→ KEY: "only" holds on both sides. One that retyped the cell and made it bold as well is no such pair: written into
	  the other's look, its own would be lost.
	→ KEY: the same whichever version is this device's, so two devices that merge end with one cell.
	→ GOTCHA: an address is no record. Where one side inserted, deleted, moved or sorted rows or columns, the cell at an
	  address there may be another record, and reads as retyped or restyled. Put together, one record's text would stand in
	  another's look, or be written over, and nobody told. `Changes.mayBeAnother` is asked first; where it says so, the
	  merge does what it does with any cell changed twice.
	→ GOTCHA: not for a live note's own way of joining changes (`own-changes.ts`): there a third person's change of rows
	  can still arrive after the two were written together, and carry them to another record.
*/

import { parseCell } from './address'
import { typedChanged } from './arrived-cells'
import { emphasisOf, withContent } from './emphasis'
import { unwrapEmphasis } from './engine/input'
import type { CellData } from './model'
import { sameCell } from './op-replay'

/** What was typed in an input: what is inside its emphasis. */
function typedIn(input: string): string {
	const { start, end } = unwrapEmphasis(input)
	return input.slice(start, end)
}

/** Whether two inputs show the same emphasis. */
function sameEmphasis(a: string, b: string): boolean {
	const [one, other] = [Object.keys(emphasisOf(a)), Object.keys(emphasisOf(b))]
	return one.length === other.length && one.every((mark) => other.includes(mark))
}

/**
 * @description Two inputs of one cell, each changed from `from`, put together where one side changed only how the cell
 *   looks and the other only what was typed in it.
 * @param from - the cell both were made from; it, `a` and `b` must each hold an input
 * @returns the typed text of the one in the emphasis of the other; null when they are no such pair, or the text can't
 *   stand in that emphasis and still read as itself
 */
export function lookAndText(from: CellData, a: CellData, b: CellData): string | null {
	const restyled = (cell: CellData) => !typedChanged(from.input, cell.input)
	// (Whole cells: one that was given a style or a number format with its new text didn't only change the text.)
	const retyped = (cell: CellData) => sameCell({ ...from, input: withContent(from.input!, typedIn(cell.input!)) }, cell)
	const [look, text] = restyled(a) && retyped(b) ? [a, b] : retyped(a) && restyled(b) ? [b, a] : []
	if (!look || !text) return null

	const typed = typedIn(text.input!)
	const both = withContent(look.input!, typed)
	// (A bare `=` typed in bold is a text; with the bold taken off it would be a formula with nothing in it.)
	if (both === '=') return null
	return typedIn(both) === typed && sameEmphasis(both, look.input!) ? both : null
}

/** An input as it still reads after rows or columns were moved: a formula's references go with them, so they are left out. */
function shapeOf(input: string): string {
	if (!typedIn(input).startsWith('=')) return input
	return input.replace(/\$?\b[a-z]{1,3}\$?\d+\b|\$?\b[a-z]{1,3}:\$?[a-z]{1,3}\b|\$?\b\d+:\$?\d+\b/gi, '#')
}

/** Whether an input is a text that holds something. (Another program may have written a number there.) */
const isTyped = (input: unknown): input is string => typeof input === 'string' && input !== ''

/** A cell's key: its sheet and address, as the merge pairs cells. */
const keyOf = (cell: CellData) => `${cell.sheet}!${cell.cell}`

/** Cells by their key: the first of each, as the merge reads them. */
function byKey(cells: readonly CellData[]): Map<string, CellData> {
	const map = new Map<string, CellData>()
	for (const cell of cells) if (!map.has(keyOf(cell))) map.set(keyOf(cell), cell)
	return map
}

/**
 * Whether a side changed a cell. Most cells of a spreadsheet are as they were, and writing both out as their lines
 * (`sameCell`) for each would take most of a merge's time: asked only where their fields don't settle it.
 */
function changedOn(was: CellData | undefined, now: CellData | undefined): boolean {
	if (!was || !now) return !sameCell(was, now)
	if (was.input && now.input && was.input !== now.input) return true
	const fields = new Set([...Object.keys(was), ...Object.keys(now)]) as Set<keyof CellData>
	return ![...fields].every((field) => was[field] === now[field]) && !sameCell(was, now)
}

/** Which cells one side changed, counted by row, by column and by what they held before (so asking of a cell looks at no other). */
class Changes {
	readonly #counts = new Map<string, number>()

	constructor(base: ReadonlyMap<string, CellData>, side: ReadonlyMap<string, CellData>) {
		for (const key of new Set([...base.keys(), ...side.keys()])) {
			const [was, now] = [base.get(key), side.get(key)]
			if (!changedOn(was, now)) continue
			for (const of of this.#told(was ?? now!, was?.input)) this.#counts.set(of, (this.#counts.get(of) ?? 0) + 1)
		}
	}

	/** What a changed cell counts under: its row, its column, and the input it held (none: not that). */
	#told(at: CellData, held: string | undefined): string[] {
		const place = parseCell(at.cell)
		return [...(place ? [`row ${place.row} ${at.sheet}`, `col ${place.col} ${at.sheet}`] : []), ...(isTyped(held) ? [`held ${at.sheet} ${shapeOf(held)}`] : [])]
	}

	/**
	 * @description Whether the cell at `was`'s address may be another record on this side, brought there by a change of
	 *   rows or columns: another cell of its row or column changed as well, or another cell that changed held before what
	 *   stands here now.
	 *
	 *   Why that is enough: follow where the content here came from. If the cell it came from still says the same, something
	 *   equal came into that one, and so on. That ends at a cell that changed and held this content (told here), or at an
	 *   inserted line, which holds nothing, or comes round to this cell, which then didn't change. A formula is compared
	 *   without its references, which a change of lines rewrites.
	 *   → NOTE: the limit: a record brought here from neither this row nor this column, and typed over on the same side, isn't
	 *     seen. One brought from the same row or column is, typed over or not.
	 *   → NOTE: it errs towards yes: a whole row or column made bold counts as moved, and the cell is merged as before.
	 * @param was - the cell in the version both sides were made from
	 * @param now - what is at its address on this side, its input changed
	 */
	mayBeAnother(was: CellData, now: CellData): boolean {
		const place = parseCell(was.cell)
		if (!place) return true
		const count = (of: string) => this.#counts.get(of) ?? 0
		// (Its own change is counted too: one more than that is another cell's.)
		if (count(`row ${place.row} ${was.sheet}`) > 1 || count(`col ${place.col} ${was.sheet}`) > 1) return true
		const here = shapeOf(now.input!)
		return count(`held ${was.sheet} ${here}`) > (shapeOf(was.input!) === here ? 1 : 0)
	}
}

/**
 * @description The two sides' cells as the merge is to read them: where one side only changed a cell's emphasis and the
 *   other only its text (`lookAndText`), both have the input that keeps the two, so the merge finds them agreed.
 * @param base - the cells both sides were made from
 * @returns both sides' cells; the same lists when there is no such cell
 */
export function withLookAndText(base: readonly CellData[], ours: readonly CellData[], theirs: readonly CellData[]): { ours: readonly CellData[]; theirs: readonly CellData[] } {
	const [was, own, other] = [byKey(base), byKey(ours), byKey(theirs)]
	let changes: Changes[] | null = null
	const inputs = new Map<string, string>()
	for (const [key, mine] of own) {
		const from = was.get(key)
		const them = other.get(key)
		if (!isTyped(from?.input) || !isTyped(mine.input) || !isTyped(them?.input)) continue
		// (Only where both changed the input, and differently.)
		if (mine.input === them.input || mine.input === from.input || them.input === from.input) continue
		// (Asked first: where a whole column was changed, no text of it needs to be read.)
		changes ??= [new Changes(was, own), new Changes(was, other)]
		if (changes[0].mayBeAnother(from, mine) || changes[1].mayBeAnother(from, them)) continue
		const both = lookAndText(from, mine, them)
		if (both !== null) inputs.set(key, both)
	}
	if (!inputs.size) return { ours, theirs }

	const aligned = (cells: readonly CellData[]) => cells.map((cell) => (inputs.has(keyOf(cell)) ? { ...cell, input: inputs.get(keyOf(cell)) } : cell))
	return { ours: aligned(ours), theirs: aligned(theirs) }
}

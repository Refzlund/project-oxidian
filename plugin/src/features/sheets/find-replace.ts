/*
	──────────────────────────────
	       Find and replace
	──────────────────────────────
	Sheets' and Excel's Find and replace over this sheet or all sheets, with match case, whole cell,
	"also search within formulas" and regular expressions. Pure: the dialog asks, this decides.

	→ KEY: what a cell is searched by: a typed value by what was typed, inside its Markdown emphasis
	  (`**Oslo**` is searched as `Oslo`, and a replace keeps the bold) and past a leading `'` (`'007` is
	  searched as `007`, and keeps its `'`); a formula by what it shows, unless
	  "also search within formulas" is on, when it is searched (and replaced) by the formula as written.
	→ NOTE: a formula found by what it shows is never replaced, as in Sheets: there is nothing typed to
	  change. "Replace all" says how many cells changed, which then may be fewer than were found.
	→ NOTE: cells are visited tab by tab in the tabs' order, then row by row, as Sheets searches.
*/

import { parseCell, type CellPosition } from './address'
import { setInputs } from './edit'
import { splitInput, unwrapEmphasis } from './engine/input'
import { nestedTooDeep } from './engine/pattern-depth'
import { withContent } from './emphasis'
import type { Spreadsheet } from './model'

/** What the dialog asks for. */
export interface FindOptions {
	/** What to find; nothing is found while it is empty. */
	query: string
	matchCase: boolean
	/** The whole searched text must match, not a part of it. */
	wholeCell: boolean
	/** Formulas are searched as written (and can be replaced), not by what they show. */
	inFormulas: boolean
	/** `query` is a regular expression; a replacement may then use `$1` for its groups. */
	regex: boolean
}

/**
 * The pattern for some options, or why there is none: an empty query, or a regular expression that
 * doesn't read.
 */
export function findPattern(options: FindOptions): RegExp | { error: string } {
	if (!options.query) return { error: '' }
	if (options.regex && nestedTooDeep(options.query)) return { error: "That regular expression doesn't read: its groups are nested too deep" }
	const source = options.regex ? options.query : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	try {
		return new RegExp(options.wholeCell ? `^(?:${source})$` : source, options.matchCase ? 'g' : 'gi')
	} catch (error) {
		return { error: `That regular expression doesn't read: ${(error as Error).message}` }
	}
}

/** A cell as find and replace sees it. */
export interface FoundCell {
	sheetId: string
	row: number
	col: number
}

/** How a cell is searched: its text, and whether a replace can change it. */
interface Searched {
	text: string
	/** A replacement goes into what was typed (inside its emphasis, or the whole formula). */
	replaceable: boolean
	kind: 'literal' | 'formula'
	/** The `'` keeping a typed value text (`'007`): not searched, and kept in front of a replacement. */
	quote?: true
}

/** The text a cell is searched by (see the section note), or null for a cell with nothing typed. */
function searched(input: string | undefined, shown: () => string, inFormulas: boolean): Searched | null {
	if (!input) return null
	if (splitInput(input).kind !== 'literal') return inFormulas ? { text: input, replaceable: true, kind: 'formula' } : { text: shown(), replaceable: false, kind: 'formula' }
	const { start, end } = unwrapEmphasis(input)
	const content = input.slice(start, end)
	return content.startsWith("'") ? { text: content.slice(1), replaceable: true, kind: 'literal', quote: true } : { text: content, replaceable: true, kind: 'literal' }
}

/** Whether a pattern matches a text (the pattern's `lastIndex` put back, as it is global). */
function matches(pattern: RegExp, text: string): boolean {
	pattern.lastIndex = 0
	const found = pattern.test(text)
	pattern.lastIndex = 0
	return found
}

/**
 * The cells that match, in search order (see the section note).
 *
 * @param sheetIds - The sheets searched, in the tabs' order.
 * @param shownAt - What a cell shows, asked only for formulas searched by what they show.
 */
export function findAll(spreadsheet: Spreadsheet, sheetIds: readonly string[], pattern: RegExp, inFormulas: boolean, shownAt: (sheetId: string, row: number, col: number) => string): FoundCell[] {
	const order = new Map(sheetIds.map((id, i) => [id, i]))
	const found: (FoundCell & { order: number })[] = []
	for (const cell of spreadsheet.cells) {
		const sheet = order.get(cell.sheet)
		if (sheet === undefined) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		const target = searched(cell.input, () => shownAt(cell.sheet, at.row, at.col), inFormulas)
		if (target && matches(pattern, target.text)) found.push({ sheetId: cell.sheet, row: at.row, col: at.col, order: sheet })
	}
	found.sort((a, b) => a.order - b.order || a.row - b.row || a.col - b.col)
	return found.map(({ sheetId, row, col }) => ({ sheetId, row, col }))
}

/**
 * The match after a place, wrapping round to the first: where "Find next" goes.
 *
 * @param found - The matches, in search order (`findAll`).
 * @param sheetIds - The sheets searched, in the tabs' order (to place `from` among them).
 * @param from - The place to look after (the active cell); a match there is skipped unless `inclusive`.
 */
export function nextMatch(found: readonly FoundCell[], sheetIds: readonly string[], from: FoundCell, inclusive = false): FoundCell | null {
	if (!found.length) return null
	const order = (id: string) => sheetIds.indexOf(id)
	const compare = (a: FoundCell, b: FoundCell) => order(a.sheetId) - order(b.sheetId) || a.row - b.row || a.col - b.col
	return found.find((cell) => (inclusive ? compare(cell, from) >= 0 : compare(cell, from) > 0)) ?? found[0]
}

/**
 * A cell's input with every match replaced, or null when it doesn't match or can't be replaced (a
 * formula searched by what it shows). Emphasis round a typed value is kept; a typed value that the
 * replacement would turn into a formula (`=x`) is kept as text with a leading `'`.
 *
 * @param replacement - What replaces each match: as written, or with `$1`… for a regular expression's groups.
 */
export function replacedInput(input: string | undefined, pattern: RegExp, replacement: string, options: Pick<FindOptions, 'inFormulas' | 'regex'>, shown: () => string = () => ''): string | null {
	const target = searched(input, shown, options.inFormulas)
	if (!target?.replaceable || !matches(pattern, target.text)) return null
	pattern.lastIndex = 0
	// Without regular expressions, `$` in the replacement is just a dollar.
	const text = options.regex ? target.text.replace(pattern, replacement) : target.text.replace(pattern, () => replacement)
	pattern.lastIndex = 0
	if (target.kind === 'formula') return text
	const typed = text && (target.quote || splitInput(text).kind !== 'literal') ? `'${text}` : text
	return typed ? withContent(input!, typed) : ''
}

/** What "Replace all" did. */
export interface ReplaceOutcome {
	spreadsheet: Spreadsheet
	/** How many cells changed. */
	changed: number
}

/**
 * Replaces every match in some sheets, as one change.
 *
 * @param shownAt - What a cell shows (for formulas searched by it, which are never replaced but must not match by their input).
 */
export function replaceAll(spreadsheet: Spreadsheet, sheetIds: readonly string[], pattern: RegExp, replacement: string, options: Pick<FindOptions, 'inFormulas' | 'regex'>, shownAt: (sheetId: string, row: number, col: number) => string): ReplaceOutcome {
	const bySheet = new Map<string, { row: number; col: number; input: string | undefined }[]>()
	for (const cell of spreadsheet.cells) {
		if (!sheetIds.includes(cell.sheet)) continue
		const at = parseCell(cell.cell)
		if (!at) continue
		const next = replacedInput(cell.input, pattern, replacement, options, () => shownAt(cell.sheet, at.row, at.col))
		if (next === null || next === cell.input) continue
		const entries = bySheet.get(cell.sheet) ?? []
		entries.push({ row: at.row, col: at.col, input: next || undefined })
		bySheet.set(cell.sheet, entries)
	}
	let out = spreadsheet
	let changed = 0
	for (const [sheetId, entries] of bySheet) {
		out = setInputs(out, sheetId, entries)
		changed += entries.length
	}
	return { spreadsheet: out, changed }
}

/** "3 of 12", "No matches", or the pattern's problem: the dialog's status line. */
export function findStatus(found: readonly FoundCell[], at: CellPosition & { sheetId: string }, problem?: string): string {
	if (problem) return problem
	if (!found.length) return 'No matches.'
	const index = found.findIndex((cell) => cell.sheetId === at.sheetId && cell.row === at.row && cell.col === at.col)
	const total = `${found.length} match${found.length === 1 ? '' : 'es'}`
	return index === -1 ? `${total}.` : `${index + 1} of ${total}.`
}

/*
	──────────────────────────────
	   Someone typing: the draft
	──────────────────────────────
	What a spreadsheet's typing draft says (`DRAFT_FIELD`, sent and played back by `shared/live-presence.ts`): the
	cell, the text so far, and which grid the cell's row and column are counted in (`gridHash`). Never written into the
	spreadsheet, its undo history or the note: the text reaches those only when it is committed, as it always has.

	→ KEY: rows have no ids in format v1, so a row number alone may name another record by the time it is read. The
	  hash says which grid it was counted in: a reader trusts the number only there, and follows the cell from there
	  (`typing-place.ts`).
	→ KEY: the text is shown as plain text: never evaluated, never rendered as Markdown, so a draft loads nothing.
*/

import { maxCols, maxRows } from './address'
import type { CellData, Spreadsheet } from './model'

/** A typing draft (`Draft.body` of kind `sheet`). */
export interface TypingDraft {
	g: 'text'
	/** The tab, and the cell's 0-based row and column on it. */
	sheet: string
	row: number
	col: number
	/** The grid those are counted in: `gridHash` of the tab as the typist has it. */
	on: string
	/** What is typed so far, as it is (empty when `long`). */
	text: string
	/** The text is past `maxDraftText`: only that someone is typing is sent. */
	long?: true
}

/**
 * Most characters of a typed text a draft carries. The text goes with every packet, so a longer one would cost its
 * size ten times a second for as long as it is typed.
 */
export const maxDraftText = 3000
/** Most characters of a tab's id or a grid's hash. */
const maxId = 200

/** What is being typed, as `SheetSession.editing` has it. */
export interface TypedEdit {
	sheetId: string
	row: number
	col: number
	text: string
}

/** @description The draft of `edit`, on `spreadsheet` as the typist has it now (its text left out past `maxDraftText`). */
export function typingDraft(spreadsheet: Spreadsheet, edit: TypedEdit): TypingDraft {
	const long = edit.text.length > maxDraftText
	const draft: TypingDraft = { g: 'text', sheet: edit.sheetId, row: edit.row, col: edit.col, on: gridHash(spreadsheet, edit.sheetId), text: long ? '' : edit.text }
	if (long) draft.long = true
	return draft
}

/** Whether a received value is a whole number from 0 up to `limit`. */
const index = (value: unknown, limit: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < limit
/** Whether a received value is a short text with something in it. */
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= maxId

/** Bodies already checked, by identity: one is looked at on every frame while it plays. */
const checked = new WeakMap<object, TypingDraft | null>()

/**
 * @description Another person's draft body as received, checked in full before anything reads it.
 * @returns it with only the fields it may have, or null for anything else (nothing is shown)
 */
export function typingDraftOf(body: unknown): TypingDraft | null {
	if (!body || typeof body !== 'object') return null
	const known = checked.get(body)
	if (known !== undefined) return known
	const result = check(body as Record<string, unknown>)
	checked.set(body, result)
	return result
}

/** `typingDraftOf`, not remembered. */
function check(b: Record<string, unknown>): TypingDraft | null {
	if (b.g !== 'text' || !id(b.sheet) || !id(b.on) || !index(b.row, maxRows) || !index(b.col, maxCols)) return null
	if (typeof b.text !== 'string' || b.text.length > maxDraftText || (b.long !== undefined && b.long !== true)) return null
	const draft: TypingDraft = { g: 'text', sheet: b.sheet, row: b.row, col: b.col, on: b.on, text: b.long ? '' : b.text }
	if (b.long) draft.long = true
	return draft
}

/** Hashes worked out, per version of the spreadsheet (its objects never change) and tab. */
const hashes = new WeakMap<Spreadsheet, Map<string, string>>()

/**
 * @description Which grid a tab is: one short text for the address and input of every cell on it that holds an input,
 *   whatever their order. Worked out once per version of the spreadsheet, however often it is asked for.
 *
 *   It covers inputs and nothing else: not styles, formats, sizes, merges, hidden lines, comments, charts or names. That
 *   is what decides where a typist's own editor goes when a change arrives (`line-shift.ts` reads inputs only), so two
 *   grids alike in inputs put the edit in the same cell whatever else differs.
 * @returns the hash; the same for a tab with no inputs and one that isn't there
 */
export function gridHash(spreadsheet: Spreadsheet, sheetId: string): string {
	let ofVersion = hashes.get(spreadsheet)
	if (!ofVersion) hashes.set(spreadsheet, (ofVersion = new Map()))
	const known = ofVersion.get(sheetId)
	if (known !== undefined) return known
	const hash = hashOf(spreadsheet.cells, sheetId)
	ofVersion.set(sheetId, hash)
	return hash
}

/**
 * The sum of a well-mixed 64-bit hash (two lanes, as cyrb53 mixes them) of each cell's address and input: a sum, so
 * the order of the cells, which differs from device to device, means nothing.
 */
function hashOf(cells: readonly CellData[], sheetId: string): string {
	let sum1 = 0
	let sum2 = 0
	for (const { sheet, cell, input } of cells) {
		if (sheet !== sheetId || !input) continue
		let h1 = 0xdeadbeef
		let h2 = 0x41c6ce57
		for (let i = 0; i < cell.length; i++) {
			const code = cell.charCodeAt(i)
			h1 = Math.imul(h1 ^ code, 2654435761)
			h2 = Math.imul(h2 ^ code, 1597334677)
		}
		// (Between the two, so that A1 holding "1" and A11 holding nothing never read alike.)
		h1 = Math.imul(h1 ^ 1, 2654435761)
		h2 = Math.imul(h2 ^ 1, 1597334677)
		for (let i = 0; i < input.length; i++) {
			const code = input.charCodeAt(i)
			h1 = Math.imul(h1 ^ code, 2654435761)
			h2 = Math.imul(h2 ^ code, 1597334677)
		}
		h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
		h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
		sum1 = (sum1 + h1) | 0
		sum2 = (sum2 + h2) | 0
	}
	return `${(sum1 >>> 0).toString(36)}.${(sum2 >>> 0).toString(36)}`
}

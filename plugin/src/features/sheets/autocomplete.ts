/*
	──────────────────────────────
	   AutoComplete from the column
	──────────────────────────────
	Typing the start of a text that already sits in the same column finishes it, as Excel's
	AutoComplete does: the rest is drawn selected after the caret, Tab or Enter keeps it, typing on
	replaces it and Backspace removes it (`editor-assist.svelte.ts` holds it while typing). Pure.

	→ KEY: only TEXT entries complete, never numbers, dates or formulas, and only from the column's
	  contiguous block (a blank cell ends it), as in Excel.
	→ KEY: when the typing fits more than one different entry, nothing completes (Excel's rule for
	  ambiguous candidates). Entries differing only in case are one entry; the copy nearest the cell
	  gives the case kept on accepting.
*/

import type { CellPosition } from './address'

/** A cell holding typed text: the text it shows, and its input as stored (`'0045`, `**Apple**`). */
export interface TextCell {
	text: string
	input: string
}

/**
 * What a cell holds, for AutoComplete: its text and input when it holds typed text, null when it holds
 * anything else (a number, a date, a formula's result), undefined when it is blank (the block ends there).
 */
export type EntryReader = (row: number, col: number) => TextCell | null | undefined

/** A text entry of the column and how many rows it is from the cell being typed in. */
export interface ColumnEntry {
	/** The text the cell shows, which typing is matched against and the editor shows. */
	text: string
	/**
	 * The cell's input as stored, which accepting the entry saves: `'0045` stays text, where its text
	 * `0045` would save as the number 45 (and `'{{x}}` as a live template).
	 */
	input: string
	/** Rows between it and the cell being typed in (1 for the neighbour). */
	distance: number
	/** It is below the cell (above wins a tie in distance). */
	below: boolean
}

/** How far the block is followed each way: a column of 100,000 rows mustn't stall a keystroke. */
const reach = 5000

/**
 * The text entries of the contiguous block of `at`'s column around it: up and down from the cell until
 * a blank cell, the cell itself left out.
 *
 * @param rows - The grid's row count, where the walk down stops at the latest.
 */
export function columnEntries(read: EntryReader, at: CellPosition, rows: number): ColumnEntry[] {
	const entries: ColumnEntry[] = []
	const walk = (step: 1 | -1) => {
		for (let distance = 1; distance <= reach; distance++) {
			const row = at.row + step * distance
			if (row < 0 || row >= rows) return
			const cell = read(row, at.col)
			if (cell === undefined) return
			if (cell !== null) entries.push({ text: cell.text, input: cell.input, distance, below: step === 1 })
		}
	}
	walk(-1)
	walk(1)
	return entries
}

/**
 * The entry that typing `typed` completes to (the nearest copy, for its case and input), or null: when
 * nothing fits, when more than one different entry fits, when the typing already is the whole entry,
 * or when the typing is a formula, forced text (`'`) or several lines.
 *
 * @example autoCompletion('ap', [{ text: 'Apple', input: 'Apple', distance: 2, below: false }])?.text // 'Apple'
 */
export function autoCompletion(typed: string, entries: readonly ColumnEntry[]): ColumnEntry | null {
	if (!typed.trim() || typed.startsWith('=') || typed.startsWith("'") || typed.includes('\n')) return null
	const lower = typed.toLowerCase()
	let nearest: ColumnEntry | null = null
	let key: string | null = null
	for (const entry of entries) {
		const folded = entry.text.toLowerCase()
		if (!folded.startsWith(lower)) continue
		if (key !== null && folded !== key) return null
		key = folded
		if (!nearest || entry.distance < nearest.distance || (entry.distance === nearest.distance && nearest.below && !entry.below)) nearest = entry
	}
	if (!nearest || nearest.text.length <= typed.length) return null
	return nearest
}

/*
	──────────────────────────────
	  One cell never stops the rest
	──────────────────────────────
	What a cell shows is worked out cell by cell while the whole sheet is drawn, exported, or written into its note. An
	error in one of them ended all of it: nothing was saved or sent any more, however much was typed (0.9.6, a date too
	large to be one). So each is worked out by itself: one that throws shows its plain value, or its input.

	→ KEY: the error isn't hidden: it is reported by its kind and place, once each, never with what stands in the cell.
*/

import { kindAndPlace } from '@oxidian/protocol'
import { isCellError, type CellValue } from './model'

/** Errors reported already, by kind and place: a cell is drawn again and again. */
const reported = new Set<string>()

/**
 * @param what - what was being worked out, for the report: no text of the note
 * @param show - works out what one cell shows
 * @param plain - what it shows if that throws
 */
export function oneCell<T>(what: string, show: () => T, plain: () => T): T {
	try {
		return show()
	} catch (error) {
		const kind = kindAndPlace(error)
		if (!reported.has(kind)) {
			reported.add(kind)
			console.error(`[Oxidian] Spreadsheet: ${what} could not be worked out, so the plain value is shown and written. ${kind}`)
		}
		return plain()
	}
}

/** A cell's value without any format, as it can always be written; its input where the value isn't a plain one, or isn't known. */
export function plainText(value: CellValue | undefined, input?: string): string {
	if (typeof value === 'number' || typeof value === 'string') return String(value)
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
	if (value && isCellError(value)) return value.error
	return typeof input === 'string' ? input : ''
}

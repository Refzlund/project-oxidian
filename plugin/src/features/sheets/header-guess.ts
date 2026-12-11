import type { CellValue } from './model'

/**
 * Whether a range's first row reads as a header, as Sheets guesses it for "Sort range": the range has
 * more than one row and its first row holds no numbers, booleans or errors (only text and blanks). The
 * sort dialog, "Remove duplicates" and "Column stats" ask the same, so they pre-tick alike.
 *
 * @param firstRow - The values of the range's first row.
 * @param rows - How many rows the range has.
 */
export function looksLikeHeader(firstRow: readonly CellValue[], rows: number): boolean {
	return rows > 1 && firstRow.every((value) => value === null || typeof value === 'string')
}

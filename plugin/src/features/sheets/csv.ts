/*
	──────────────────────────────
	      Delimited text (CSV)
	──────────────────────────────
	RFC 4180 reading and writing, shared by CSV files (import and export) and tab-separated text on
	the clipboard (`clipboard.ts`), so both quote and unquote the same way.

	→ NOTE: reading is lenient where RFC 4180 is strict, because the input is often not CSV at all
	  (plain text pasted from anywhere): a quote that opens a field but never closes is read as a
	  literal quote, and text after a closing quote is kept rather than dropped.
*/

/** The delimiters `parseCsv` can detect, in the order of preference when several fit. */
export const detectableDelimiters = ['\t', ';', ','] as const

/** How many records `detectDelimiter` reads to decide. */
const detectRows = 10

/** How much text `detectDelimiter` reads to decide, so a big file isn't parsed three times. */
const detectChars = 65_536

/**
 * Reads a CSV file into rows of cell texts.
 *
 * @param text - The file's text. A leading byte-order mark is skipped; line ends may be CRLF, LF or CR.
 * @param delimiter - The field separator. Absent: detected from the first rows (see `detectDelimiter`).
 * @returns One array per record. A trailing line end doesn't add an empty record; an empty text gives `[]`.
 * @example parseCsv('a;"b\n2"\r\n1;2') // [['a', 'b\n2'], ['1', '2']]
 */
export function parseCsv(text: string, delimiter?: string): string[][] {
	const body = text.startsWith('\uFEFF') ? text.slice(1) : text
	return parseDelimited(body, delimiter ?? detectDelimiter(body))
}

/**
 * Writes rows as CSV, quoting only the cells that need it (those holding the delimiter, a quote or a
 * line break), with RFC 4180's CRLF line ends.
 *
 * @param rows - Cell texts, one array per record. Rows may differ in length; nothing is padded.
 * @param delimiter - The field separator, `,` by default (`;` suits locales with a decimal comma).
 */
export function toCsv(rows: readonly (readonly string[])[], delimiter = ','): string {
	return toDelimited(rows, delimiter, '\r\n')
}

/**
 * Guesses the delimiter of a CSV text from its first records.
 *
 * A delimiter fits when every sampled record splits into the same number of fields, at least two. Among
 * those that fit, tab beats `;` beats `,`: a decimal-comma file (`1,5;2,5`) splits evenly on both `;`
 * and `,`, and a stray comma inside data is far more common than a stray `;` or tab. When none fits, the
 * one giving the first record the most fields wins; with no delimiter in sight it is `,`.
 */
export function detectDelimiter(text: string): string {
	const sample = text.length > detectChars ? text.slice(0, detectChars) : text
	const truncated = sample.length < text.length
	let best = ','
	let bestFields = 1
	for (const candidate of detectableDelimiters) {
		let rows = parseDelimited(sample, candidate)
		// The last record of a cut sample may be cut too.
		if (truncated && rows.length > 1) rows = rows.slice(0, -1)
		rows = rows.slice(0, detectRows)
		const fields = rows[0]?.length ?? 0
		if (fields >= 2 && rows.every((row) => row.length === fields)) return candidate
		if (fields > bestFields || (fields === bestFields && fields >= 2 && candidate === ',')) {
			best = candidate
			bestFields = fields
		}
	}
	return best
}

/**
 * Splits delimited text into records and fields, unquoting RFC 4180 quoted fields (`""` is a quote,
 * line breaks inside quotes stay in the field).
 *
 * @param text - The text, without a byte-order mark.
 * @param delimiter - One character separating fields.
 */
export function parseDelimited(text: string, delimiter: string): string[][] {
	const rows: string[][] = []
	if (text === '') return rows
	let row: string[] = []
	let at = 0
	for (;;) {
		const field = readField(text, at, delimiter)
		row.push(field.value)
		at = field.next

		if (at >= text.length) {
			rows.push(row)
			return rows
		}
		if (text[at] === delimiter) {
			at++
			// A delimiter right at the end leaves one more, empty, field.
			if (at >= text.length) {
				row.push('')
				rows.push(row)
				return rows
			}
			continue
		}

		at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1
		rows.push(row)
		row = []
		if (at >= text.length) return rows
	}
}

/**
 * Writes rows as delimited text, quoting a cell when it holds the delimiter, a quote, or a line break.
 *
 * @param lineEnd - What ends each record but the last (`\r\n` for CSV files, `\n` for the clipboard).
 */
export function toDelimited(rows: readonly (readonly string[])[], delimiter: string, lineEnd: string): string {
	const quote = (cell: string) =>
		cell.includes(delimiter) || /["\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell
	return rows.map((row) => row.map(quote).join(delimiter)).join(lineEnd)
}

/** One field read from delimited text, and where reading goes on. */
interface FieldRead {
	/** The field's text, unquoted. */
	value: string
	/** Index of the delimiter or line break after the field, or the text's length. */
	next: number
}

/**
 * Reads the field starting at `start`. A quoted field runs to its closing quote; a quote that never
 * closes is taken literally, so one stray `"` can't swallow the rest of the text.
 */
function readField(text: string, start: number, delimiter: string): FieldRead {
	if (text[start] !== '"') return readPlain(text, start, delimiter)

	let value = ''
	let from = start + 1
	for (;;) {
		const quote = text.indexOf('"', from)
		if (quote === -1) return readPlain(text, start, delimiter)
		value += text.slice(from, quote)
		if (text[quote + 1] === '"') {
			value += '"'
			from = quote + 2
			continue
		}
		// Anything between the closing quote and the delimiter is kept as it is (`"ab"c` → `abc`).
		const rest = readPlain(text, quote + 1, delimiter)
		return { value: value + rest.value, next: rest.next }
	}
}

/** Reads unquoted text up to the next delimiter or line break. */
function readPlain(text: string, start: number, delimiter: string): FieldRead {
	let end = start
	while (end < text.length && text[end] !== delimiter && text[end] !== '\n' && text[end] !== '\r') end++
	return { value: text.slice(start, end), next: end }
}

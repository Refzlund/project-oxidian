/*
	──────────────────────────────
	   Imported values as typed input
	──────────────────────────────
	A cell coming in from a file has a value (and maybe a number format, and maybe a formula); a cell
	here stores what was typed. This module writes the input that gives the same value, and decides
	whether an Excel formula can come along as a formula.

	→ KEY: a value is written the way someone would type it when that reads back exactly: a date as
	  `2026-12-10`, a percent as `12%`, dollars as `$1,234.50`. The format the typing implies then
	  needn't be stored, and editing the cell shows a date rather than its serial. When no typed form
	  reads back exactly, the input is the plain number and the format is stored.
	→ NOTE: a custom format is always stored (typing implies no code), but a date or time in one is
	  still typed as a date or time, so editing it shows `2026-12-10`, not 46366.
	→ KEY: text that would read as anything else (`12`, `TRUE`, `=x`, `'quoted`, `**bold**`) gets a leading `'`,
	  so it stays the text it was.
*/

import { dateParts, timeParts } from './engine/dates'
import { splitInput } from './engine/input'
import { parseLiteral } from './engine/literal'
import { parseFormula } from './engine/parse'
import { formatReference } from './engine/reference-text'
import { tokenize, type Token } from './engine/tokens'
import { readTypedInput } from './engine/typed-maths'
import { functionDefinitions } from './engine/functions/registry'
import { oneLanguageFormula } from './excel-formula'
import { formatCodeShows } from './format-code'
import { isRich } from '../math/value'
import { exactText } from '../math/value-text'
import { isCellError, type CellValue, type NumberFormat } from './model'

/** What a cell's input and stored format become for an imported value. */
export interface TypedInput {
	/** The input to store; '' for an empty cell. */
	input: string
	/** The format to store, when the input doesn't imply it. */
	format?: NumberFormat
}

/** How far apart two serials may be and still be the same moment (about 0.1 ms): Excel and we add a time to a date differently. */
const serialTolerance = 1e-9

/**
 * The input that reads back as `value`, and the format still to store with it.
 *
 * @param format - The format the cell is shown with in the file, if any.
 * @example typedInput(46366, { kind: 'date' }) // { input: '2026-12-10' }
 * @example typedInput('12', undefined) // { input: "'12" }
 * @example typedInput({ error: '#N/A' }, undefined) // { input: '=#N/A' }
 */
export function typedInput(value: CellValue, format: NumberFormat | undefined): TypedInput {
	if (value === null) return { input: '', format }
	// An error as a formula (`=#N/A`), so it stays an error that ISNA and IFERROR see; a code formulas can't write stays text.
	if (isCellError(value)) return { input: parseFormula(`=${value.error}`).ok ? `=${value.error}` : textInput(value.error), format }
	if (typeof value === 'boolean') return { input: value ? 'TRUE' : 'FALSE', format }
	if (typeof value === 'string') return { input: textInput(value), format }
	// (No file brings a rich value in, and typing one makes none: it goes in as its exact text.)
	if (isRich(value)) return { input: textInput(exactText(value)), format }

	const custom = format?.kind === 'custom'
	const typing = custom ? customTyping(format, value) : format
	for (const candidate of typedForms(value, typing)) {
		const read = parseLiteral(candidate)
		const close = typing && ['date', 'time', 'datetime', 'duration'].includes(typing.kind) ? serialTolerance : 0
		if (typeof read.value !== 'number' || Math.abs(read.value - value) > close) continue
		if (custom) return { input: candidate, format }
		if (sameFormat(read.format, format)) return { input: candidate }
	}
	return { input: plainNumber(value), format }
}

/** The kind a custom format's value is typed as: a date (and time), a time or a duration by what its code shows; else none. */
function customTyping(format: NumberFormat, value: number): NumberFormat | undefined {
	switch (formatCodeShows(String(format.code))) {
		case 'date':
			return { kind: Number.isInteger(value) ? 'date' : 'datetime' }
		case 'time':
			return { kind: 'time' }
		case 'elapsed':
			return { kind: 'duration' }
		default:
			return undefined
	}
}

/** Text as an input that reads back as exactly that text: with a leading `'` when it would read as anything else. */
export function textInput(text: string): string {
	if (text === '') return ''
	const plain = !text.startsWith("'") && splitInput(text).kind === 'literal' && readTypedInput(text).value === text
	return plain ? text : `'${text}`
}

/** Whether two number formats say the same (absent fields equal absent fields). */
export function sameFormat(a: NumberFormat | undefined, b: NumberFormat | undefined): boolean {
	if (!a || !b) return !a && !b
	const keys = new Set([...Object.keys(a), ...Object.keys(b)])
	for (const key of keys) if (a[key] !== b[key]) return false
	return true
}

/** A number written in full, `.` decimal, no grouping (`-0` as `0`). */
function plainNumber(value: number): string {
	return value === 0 ? '0' : String(value)
}

/** The ways a number with this format could have been typed, most natural first. */
function typedForms(value: number, format: NumberFormat | undefined): string[] {
	if (!format) return []
	const sign = value < 0 ? '-' : ''
	const size = Math.abs(value)
	switch (format.kind) {
		case 'percent':
			return [`${sign}${(size * 100).toFixed(clamp(format.decimals ?? 0))}%`]
		case 'currency': {
			const symbol = { USD: '$', EUR: '€', GBP: '£' }[String(format.currency)]
			return symbol ? [`${sign}${symbol}${grouped(size.toFixed(clamp(format.decimals ?? 2)))}`, `${sign}${symbol}${grouped(String(size))}`] : []
		}
		case 'number':
			return format.grouping === false ? [] : [`${sign}${grouped(size.toFixed(clamp(format.decimals ?? 0)))}`]
		case 'date':
			return [isoDate(value)]
		case 'datetime': {
			const time = timeParts(value)
			return [`${isoDate(value)} ${two(time.hour)}:${two(time.minute)}:${two(time.second)}`]
		}
		case 'time':
		case 'duration': {
			const seconds = Math.round(size * 86_400)
			return [`${sign}${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`]
		}
		default:
			return []
	}
}

/** A serial's calendar date as `yyyy-mm-dd`. */
function isoDate(serial: number): string {
	const { year, month, day } = dateParts(serial)
	return `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`
}

/** Two digits. */
const two = (n: number) => String(n).padStart(2, '0')

/** Decimals as `toFixed` takes them. */
const clamp = (decimals: number) => Math.min(20, Math.max(0, Math.round(decimals)))

/** A plain written number (`1234.5`) with its whole part grouped (`1,234.5`). Exponent forms are left alone. */
function grouped(text: string): string {
	if (/e/i.test(text)) return text
	const [whole, fraction] = text.split('.')
	const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
	return fraction === undefined ? withCommas : `${withCommas}.${fraction}`
}

// ─── Formulas ─────────────────────────────────────────────────────────────────────────────

/** Function names Excel writes with a prefix (`_xlfn.XLOOKUP`, `_xlfn._xlws.SORT`), as written. */
const prefixPattern = /^(?:_XLFN\.)?(?:_XLWS\.)?/

/**
 * An Excel formula (as stored, without `=`) as a formula input here, written in the one maths language so it
 * keeps its Excel value (`-2^2` becomes `=(-2)^2`: `excel-formula.ts`). Null when the engine can't calculate
 * it: it doesn't parse (structured table references, `A1#`, `@`), calls a function the engine doesn't have, or
 * names a range that didn't come along.
 *
 * @param names - The named ranges the spreadsheet has, lower case.
 * @example importFormula('_xlfn.XLOOKUP(A1,B:B,C:C)', new Set()) // '=XLOOKUP(A1,B:B,C:C)'
 * @example importFormula('-2^2', new Set()) // '=(-2)^2'
 */
export function importFormula(text: string, names: ReadonlySet<string>): string | null {
	const input = `=${withoutPrefixes(text)}`
	for (const token of tokenize(input, 1)) {
		if (token.kind === 'invalid' || token.kind === 'variable' || token.kind === 'external') return null
		if (token.kind === 'function' && !functionDefinitions.has(token.name)) return null
		if (token.kind === 'name' && !names.has(token.name.toLowerCase())) return null
	}
	const translated = oneLanguageFormula(input)
	// (A formula the one language still can't read comes in as its value rather than as a broken formula.)
	return translated !== null && parseFormula(translated).ok ? translated : null
}

/** Excel's function prefixes removed from formula text, strings left alone. */
function withoutPrefixes(text: string): string {
	return rewriteFunctions(`=${text}`, (name) => name.replace(prefixPattern, '')).slice(1)
}

/**
 * Formula text with function names rewritten (strings and everything else exactly as written).
 *
 * @param input - A formula input, with its `=`.
 * @param rename - The new name for an upper-case function name, or the same name to keep it.
 */
export function rewriteFunctions(input: string, rename: (name: string) => string): string {
	let out = ''
	let at = 0
	for (const token of tokenize(input, 1) as Token[]) {
		if (token.kind !== 'function') continue
		const next = rename(token.name)
		if (next === token.name) continue
		out += input.slice(at, token.start) + next
		at = token.end
	}
	return out + input.slice(at)
}

/**
 * A formula with several sheets renamed at once (names compare without case). One pass, so a rename
 * whose new name is another sheet's old name (`A/B` → `A-B` while `A-B` → `A-B 2`) isn't
 * renamed twice, as applying the renames one after another would.
 *
 * @param input - A formula input, with its `=`.
 * @param changes - Old name → new name.
 */
export function renameSheets(input: string, changes: ReadonlyMap<string, string>): string {
	if (!changes.size || !input.startsWith('=')) return input
	const byLower = new Map([...changes].map(([from, to]) => [from.toLowerCase(), to]))
	let out = ''
	let at = 0
	for (const token of tokenize(input, 1)) {
		if (token.kind !== 'reference' || token.ref.sheet === undefined) continue
		const next = byLower.get(token.ref.sheet.toLowerCase())
		if (next === undefined) continue
		out += input.slice(at, token.start) + formatReference({ ...token.ref, sheet: next })
		at = token.end
	}
	return out + input.slice(at)
}

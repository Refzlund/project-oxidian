/*
	──────────────────────────────
	     Flash Fill: programs
	──────────────────────────────
	The little language Flash Fill learns, in the spirit of Gulwani's FlashFill (POPL 2011): a
	program is a list of atoms whose outputs are joined, each atom a constant or a piece of one
	source cell. Running a program on a row either writes every atom or gives null: a row it can't
	read stays empty, never gets a guess.

	→ KEY: an atom gives null, never '', when its piece is missing or empty, so "can't read this
	  row" has one spelling all the way up to `flashFill`.
*/

import { readDates, readNumber, renderDate, renderNumber, type DateOrder, type DatePart, type NumberFormat } from './flash-fill-formats'
import { changeCase, evalPosition, initialOf, nth, Scan, type CaseChange, type Position, type TokenClass } from './flash-fill-text'

/** Literal text, the same on every row (`", "`, `@example.com`). */
export interface ConstAtom {
	kind: 'const'
	/** The text written. */
	text: string
}

/** The text of a source cell between two positions ("from after the 1st `(` to before the 1st `)`"). */
export interface SliceAtom {
	kind: 'slice'
	/** The source column, 0 being the first of `sources`' cells. */
	col: number
	/** Where the piece starts. */
	from: Position
	/** Where it ends; a row where this falls at or before `from` gives null. */
	to: Position
	/** The case change applied to the piece. */
	case: CaseChange
}

/** The first or last few characters of a token ("the first letter of the 2nd word", "the last 2 digits of the year"). */
export interface PartAtom {
	kind: 'part'
	/** The source column. */
	col: number
	/** The kind of token. */
	cls: TokenClass
	/** Which token, 1 = the first, -1 = the last. */
	k: number
	/** Whether the characters are taken from the token's start or its end. */
	side: 'start' | 'end'
	/** How many code units; a shorter token gives null. */
	length: number
	/** The case change applied to the piece. */
	case: CaseChange
}

/** Every token of a class, whole or as its initial, each followed by `after` and joined by `sep` (`P. O.`, `a-b-c`). */
export interface EachAtom {
	kind: 'each'
	/** The source column. */
	col: number
	/** The kind of token. */
	cls: TokenClass
	/** The whole token, or its initial (`initialOf`). */
	take: 'whole' | 'initial'
	/** Written after every item (`.` in `P.O.`). */
	after: string
	/** Written between items (` ` in `P. O.`). */
	sep: string
	/** The case change applied to each item. */
	case: CaseChange
}

/** Only the digits, letters, or letters and digits of a source cell, in order (`+45 12 34` → `451234`). */
export interface KeepAtom {
	kind: 'keep'
	/** The source column. */
	col: number
	/** Which characters stay. */
	cls: 'digits' | 'letters' | 'alnum'
	/** The case change applied to the result. */
	case: CaseChange
}

/** A date found in a source cell, written in another format (`3/7/1982` → `1982-07-03`). */
export interface DateAtom {
	kind: 'date'
	/** The source column. */
	col: number
	/** Which date in the cell, 1 = the first, -1 = the last. */
	k: number
	/** How a date like `3/7/1982` is read. */
	order: DateOrder
	/** How the date is written. */
	format: DatePart[]
}

/** A number found in a source cell, written in another format (`7` → `007`, `1234.5` → `1.234,50`). */
export interface NumberAtom {
	kind: 'number'
	/** The source column. */
	col: number
	/** Which `number` token in the cell, 1 = the first, -1 = the last. */
	k: number
	/** How the number is written. */
	format: NumberFormat
}

/** One piece of a program's output. */
export type Atom = ConstAtom | SliceAtom | PartAtom | EachAtom | KeepAtom | DateAtom | NumberAtom

/** An atom that reads a source cell (every kind but `const`). */
export type SourceAtom = Exclude<Atom, ConstAtom>

/** A learnt Flash Fill program: its atoms' outputs joined in order. */
export interface Program {
	/** At least one atom, and at least one of them reads a source cell (the constants rule in `flash-fill-learn.ts`). */
	atoms: Atom[]
}

/** A row's source cells, scanned on first use (a program usually reads one or two of them). */
export class RowScans {
	/** The row's cell texts; a missing cell reads as ''. */
	readonly #cells: readonly string[]
	/** Scans made so far, by column. */
	readonly #scans: (Scan | undefined)[] = []

	/** @param cells - The row's source cell texts, in column order. */
	constructor(cells: readonly string[]) {
		this.#cells = cells
	}

	/** The scan of one source cell. */
	cell(col: number): Scan {
		let scan = this.#scans[col]
		if (!scan) {
			scan = new Scan(this.#cells[col] ?? '')
			this.#scans[col] = scan
		}
		return scan
	}
}

/** Which characters a `keep` atom keeps. */
const keepPatterns: Record<KeepAtom['cls'], RegExp> = {
	digits: /\p{Nd}/gu,
	letters: /[\p{L}\p{M}]/gu,
	alnum: /[\p{L}\p{M}\p{N}]/gu
}

/**
 * What one atom writes for a row.
 * @returns The text, or null when the row hasn't the token, mark, date or number the atom reads, or
 *   the piece would be empty.
 */
export function runAtom(atom: Atom, row: RowScans): string | null {
	if (atom.kind === 'const') return atom.text
	const scan = row.cell(atom.col)
	const text = scan.text
	let out: string | null = null

	switch (atom.kind) {
		case 'slice': {
			const from = evalPosition(atom.from, scan)
			const to = evalPosition(atom.to, scan)
			if (from !== null && to !== null && from < to) out = changeCase(text.slice(from, to), atom.case)
			break
		}
		case 'part': {
			const token = nth(scan.tokens(atom.cls), atom.k)
			if (token && token.end - token.start >= atom.length) {
				const piece = atom.side === 'start' ? text.slice(token.start, token.start + atom.length) : text.slice(token.end - atom.length, token.end)
				out = changeCase(piece, atom.case)
			}
			break
		}
		case 'each': {
			const tokens = scan.tokens(atom.cls)
			if (tokens.length > 0) {
				const items = tokens.map((token) => {
					const whole = text.slice(token.start, token.end)
					return changeCase(atom.take === 'whole' ? whole : initialOf(whole), atom.case) + atom.after
				})
				out = items.join(atom.sep)
			}
			break
		}
		case 'keep':
			out = changeCase((text.match(keepPatterns[atom.cls]) ?? []).join(''), atom.case)
			break
		case 'date': {
			const date = nth(readDates(text, atom.order), atom.k)
			if (date) out = renderDate(atom.format, date)
			break
		}
		case 'number': {
			const token = nth(scan.tokens('number'), atom.k)
			const value = token ? readNumber(text.slice(token.start, token.end)) : null
			if (value !== null) out = renderNumber(value, atom.format)
			break
		}
	}
	return out ? out : null
}

/**
 * What a program writes for a row: its atoms' outputs joined, or null when any atom can't read the row.
 * @param cells - The row's source cell texts, in the column order the program was learnt with.
 */
export function runProgram(program: Program, cells: readonly string[]): string | null {
	const row = new RowScans(cells)
	let out = ''
	for (const atom of program.atoms) {
		const piece = runAtom(atom, row)
		if (piece === null) return null
		out += piece
	}
	return out
}

/*
	──────────────────────────────
	         Describing
	──────────────────────────────
	A program in words, for a tooltip or a status line: `the 1st word of column 1 + ", " + …`.
*/

/** Token classes in words. */
const classNames: Record<TokenClass, string> = {
	word: 'word',
	letters: 'run of letters',
	digits: 'run of digits',
	number: 'number',
	alnum: 'run of letters and digits'
}

/** Case changes in words, as a suffix; '' for none. */
const caseNames: Record<CaseChange, string> = {
	none: '',
	lower: ', in lower case',
	upper: ', in capitals',
	title: ', with capital initials'
}

/** Kept characters in words. */
const keepNames: Record<KeepAtom['cls'], string> = {
	digits: 'the digits',
	letters: 'the letters',
	alnum: 'the letters and digits'
}

/** Date parts as the familiar format codes (`YYYY-MM-DD`). */
function dateFormatCode(format: readonly DatePart[]): string {
	return format
		.map((part) => {
			switch (part.kind) {
				case 'year':
					return part.digits === 4 ? 'YYYY' : 'YY'
				case 'month':
					return part.pad ? 'MM' : 'M'
				case 'day':
					return part.pad ? 'DD' : 'D'
				case 'monthName':
					return part.names.endsWith('short') ? 'MMM' : 'MMMM'
				case 'text':
					return part.text
			}
		})
		.join('')
}

/** A number format as a picture (`#,##0.00`, `000`). */
function numberFormatCode(format: NumberFormat): string {
	const integer = format.minInt > 1 ? '0'.repeat(format.minInt) : '0'
	const grouped = format.group ? `#${format.group}##${integer}` : integer
	if (format.decimals === null) return `${grouped} (decimals as read)`
	return format.decimals > 0 ? `${grouped}${format.mark}${'0'.repeat(format.decimals)}` : grouped
}

/** 1 → `1st`, -1 → `last`, -2 → `2nd last`. */
export function ordinal(k: number): string {
	const n = Math.abs(k)
	const tens = n % 100
	const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
	if (k === -1) return 'last'
	return k < 0 ? `${n}${suffix} last` : `${n}${suffix}`
}

/** A mark in words: white space by name, anything else quoted. */
function markName(mark: string): string {
	if (mark === ' ') return 'space'
	if (mark === '\t') return 'tab'
	return JSON.stringify(mark)
}

/** A position in words ("the end of the 2nd word", "after the 1st space"). */
function positionName(position: Position): string {
	switch (position.kind) {
		case 'start':
			return 'the start'
		case 'end':
			return 'the end'
		case 'tokenStart':
		case 'tokenEnd':
			return `the ${position.kind === 'tokenStart' ? 'start' : 'end'} of the ${ordinal(position.k)} ${classNames[position.cls]}`
		case 'before':
		case 'after':
			return `${position.kind} the ${ordinal(position.k)} ${markName(position.mark)}`
		case 'index':
			return position.k >= 0 ? `character ${position.k + 1}` : `${-position.k} characters before the end`
	}
}

/** Whether a slice is exactly one token (from its start to its end), which reads and ranks as that token. */
export function wholeToken(atom: Pick<SliceAtom, 'from' | 'to'>): { cls: TokenClass; k: number } | null {
	const { from, to } = atom
	if (from.kind === 'tokenStart' && to.kind === 'tokenEnd' && from.cls === to.cls && from.k === to.k) return { cls: from.cls, k: from.k }
	return null
}

/** One atom in words. */
function atomName(atom: Atom, column: (col: number) => string): string {
	if (atom.kind === 'const') return JSON.stringify(atom.text)
	const of = column(atom.col)
	switch (atom.kind) {
		case 'slice': {
			const token = wholeToken(atom)
			let piece: string
			if (token) piece = `the ${ordinal(token.k)} ${classNames[token.cls]} of ${of}`
			else if (atom.from.kind === 'start' && atom.to.kind === 'end') piece = of
			else piece = `${of} from ${positionName(atom.from)} to ${positionName(atom.to)}`
			return piece + caseNames[atom.case]
		}
		case 'part': {
			const count = atom.length === 1 ? (atom.side === 'start' ? 'the first character' : 'the last character') : `the ${atom.side === 'start' ? 'first' : 'last'} ${atom.length} characters`
			return `${count} of the ${ordinal(atom.k)} ${classNames[atom.cls]} of ${of}${caseNames[atom.case]}`
		}
		case 'each': {
			const item = atom.take === 'initial' ? 'the initial of each' : 'each'
			const after = atom.after ? `, each followed by ${JSON.stringify(atom.after)}` : ''
			return `${item} ${classNames[atom.cls]} of ${of}${after}, joined by ${JSON.stringify(atom.sep)}${caseNames[atom.case]}`
		}
		case 'keep':
			return `${keepNames[atom.cls]} of ${of}${caseNames[atom.case]}`
		case 'date':
			return `the ${ordinal(atom.k)} date in ${of} (read ${atom.order === 'dmy' ? 'day' : 'month'} first) as ${dateFormatCode(atom.format)}`
		case 'number':
			return `the ${ordinal(atom.k)} number of ${of} as ${numberFormatCode(atom.format)}`
	}
}

/**
 * A program in words, its atoms joined by ` + `.
 * @param columnNames - What to call each source column (`A`, `Name`); "column 1", "column 2", … when absent.
 * @example describeProgram(program) // 'the last run of letters of column 1 + ", " + the 1st word of column 1'
 */
export function describeProgram(program: Program, columnNames?: readonly string[]): string {
	const column = (col: number) => {
		const name = columnNames?.[col]
		return name ? `column ${name}` : `column ${col + 1}`
	}
	return program.atoms.map((atom) => atomName(atom, column)).join(' + ')
}


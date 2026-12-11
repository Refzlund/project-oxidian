/*
	──────────────────────────────
	 Flash Fill: dates and numbers
	──────────────────────────────
	Reading a date or a number inside a cell's text, and writing it in the shape an example shows:
	`3/7/1982` → `1982-07-03`, `3. juli 1982`, `July 3, 1982`; `7` → `007`, `1234.5` → `1.234,50`.

	Dates read from text: `3/7/1982`, `3-7-82`, `3.7.1982` (day or month first, see `DateOrder`),
	`1982-07-03` (year first), `3 July 1982`, `3. juli 1982`, `July 3, 1982`. Month names are
	English or Danish, in full or three letters (`Sept` too). Two-digit years 00–29 are 2000–2029
	and 30–99 are 1930–1999, as `engine/dates.ts` reads them.

	→ NOTE: a format is learnt from what the example shows, so it is only as exact as the example:
	  `10/12/1978` → `1978-12-10` can't tell `07` from `7`. Such a tie goes to the zero-padded form
	  (`flash-fill-rank.ts`); a second example with a one-digit month settles it. Likewise `7` → `007`
	  keeps a row's decimals as they are (`3.5` → `003.5`) rather than rounding them away.
	→ NOTE: a number token is digits with at most one `.` or `,` part, read as the decimal mark, so
	  `1,234` in the source is 1.234; grouped source numbers aren't read as one number.
*/

import { daysInMonth, monthNames } from './engine/dates'

/** Which way a date like `3/7/1982` is read: day first (3 July) or month first (7 March). */
export type DateOrder = 'dmy' | 'mdy'

/** A calendar date; month 1 is January. */
export interface CalendarDate {
	/** The full year, e.g. 1982. */
	year: number
	/** 1–12. */
	month: number
	/** 1–31, valid for the month. */
	day: number
}

/** A date found in a text, with where it was written. */
export interface FoundDate extends CalendarDate {
	/** Its first code unit in the text. */
	start: number
	/** One past its last code unit. */
	end: number
}

/** Which set of month names a date part writes: English or Danish, in full or the three-letter short form. */
export type MonthNames = 'en' | 'en-short' | 'da' | 'da-short'

/** How a written month name is cased, copied from the example. */
export type NameCase = 'lower' | 'upper' | 'title'

/**
 * One piece of a date format:
 * - `year`: the year in 4 digits, or its last 2;
 * - `month`, `day`: the number, zero-padded to 2 digits when `pad`;
 * - `monthName`: the month's name;
 * - `text`: a literal (`-`, `/`, `. `).
 */
export type DatePart =
	| { kind: 'year'; digits: 2 | 4 }
	| { kind: 'month' | 'day'; pad: boolean }
	| { kind: 'monthName'; names: MonthNames; case: NameCase }
	| { kind: 'text'; text: string }

/** How a number is written. */
export interface NumberFormat {
	/** Digits after the decimal mark (rounded or zero-filled), or null for as many as the number has. */
	decimals: number | null
	/** The decimal mark. */
	mark: '.' | ','
	/** The thousands separator, `''` for none. */
	group: string
	/** The integer part's minimum digit count, filled with leading zeros (`7` at 3 is `007`). */
	minInt: number
}

/** Month names in lower case, January first, per set. */
const monthNameLists: Record<MonthNames, string[]> = {
	en: monthNames.map((name) => name.toLowerCase()),
	'en-short': monthNames.map((name) => name.slice(0, 3).toLowerCase()),
	da: ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'],
	'da-short': ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec']
}

/** Every month name and short form, lower case, to its month (1 = January), for reading. */
const monthByName = new Map<string, number>([['sept', 9]])
for (const list of Object.values(monthNameLists)) list.forEach((name, index) => monthByName.set(name, index + 1))

/** `3/7/1982`, `1982-07-03`, `3.7.82`: three numbers and one repeated separator. */
const numericDate = /(?<![0-9])([0-9]{1,4})([./-])([0-9]{1,2})\2([0-9]{1,4})(?![0-9])/g

/** `3 July 1982`, `3. juli 1982`, `3-Jul-82`. */
const dayNameYear = /(?<![0-9])([0-9]{1,2})\.?[ \t-]+(\p{L}{3,9})\.?,?[ \t-]+([0-9]{4}|[0-9]{2})(?![0-9])/gu

/** `July 3, 1982`, `Jul 3rd 1982`. */
const nameDayYear = /(?<![\p{L}\p{M}])(\p{L}{3,9})\.?[ \t]+([0-9]{1,2})(?:st|nd|rd|th)?,?[ \t]+([0-9]{4})(?![0-9])/gu

/** A numeric date whose first two numbers could be day and month either way, for `dateOrderOf`. */
const ambiguousDate = /(?<![0-9])([0-9]{1,2})([./-])([0-9]{1,2})\2([0-9]{2}|[0-9]{4})(?![0-9])/g

/** An output piece split into digit runs, letter runs and single other characters. */
const formatRuns = /[0-9]+|\p{L}+|[^0-9\p{L}]/gu

/** Formats tried per example piece at most, so a run of look-alike numbers can't explode the product. */
const maxDateFormats = 32

/**
 * The dates written in a text, first to last; overlapping readings keep the earlier one.
 * @param order - How to read `3/7/1982`; year-first dates and month names read the same either way.
 */
export function readDates(text: string, order: DateOrder): FoundDate[] {
	const found: FoundDate[] = []

	for (const match of text.matchAll(numericDate)) {
		const [, a, , b, c] = match
		let date: CalendarDate | null = null
		if (a.length === 4 && c.length <= 2) date = validDate(Number(a), Number(b), Number(c))
		else if (a.length <= 2 && (c.length === 2 || c.length === 4)) {
			const year = fullYear(c)
			date = order === 'dmy' ? validDate(year, Number(b), Number(a)) : validDate(year, Number(a), Number(b))
		}
		if (date) found.push({ ...date, start: match.index, end: match.index + match[0].length })
	}

	for (const match of text.matchAll(dayNameYear)) {
		const month = monthByName.get(match[2].toLowerCase())
		const date = month === undefined ? null : validDate(fullYear(match[3]), month, Number(match[1]))
		if (date) found.push({ ...date, start: match.index, end: match.index + match[0].length })
	}

	for (const match of text.matchAll(nameDayYear)) {
		const month = monthByName.get(match[1].toLowerCase())
		const date = month === undefined ? null : validDate(Number(match[3]), month, Number(match[2]))
		if (date) found.push({ ...date, start: match.index, end: match.index + match[0].length })
	}

	found.sort((x, y) => x.start - y.start)
	const kept: FoundDate[] = []
	for (const date of found) if (kept.length === 0 || date.start >= kept[kept.length - 1].end) kept.push(date)
	return kept
}

/**
 * How a column's dates are written, from the dates that can only be read one way: `25/12/2020`
 * (day first) or `12/25/2020` (month first). Day first when nothing tells, or when it's a tie.
 * @param texts - The column's cell texts.
 */
export function dateOrderOf(texts: Iterable<string>): DateOrder {
	let dayFirst = 0
	let monthFirst = 0
	for (const text of texts) {
		for (const match of text.matchAll(ambiguousDate)) {
			const first = Number(match[1])
			const second = Number(match[3])
			if (first > 12 && second <= 12) dayFirst++
			else if (second > 12 && first <= 12) monthFirst++
		}
	}
	return monthFirst > dayFirst ? 'mdy' : 'dmy'
}

/** Writes a date in a format. */
export function renderDate(format: readonly DatePart[], date: CalendarDate): string {
	let out = ''
	for (const part of format) {
		switch (part.kind) {
			case 'year':
				out += part.digits === 4 ? String(date.year).padStart(4, '0') : String(date.year % 100).padStart(2, '0')
				break
			case 'month':
			case 'day': {
				const value = part.kind === 'month' ? date.month : date.day
				out += part.pad ? String(value).padStart(2, '0') : String(value)
				break
			}
			case 'monthName':
				out += nameInCase(monthNameLists[part.names][date.month - 1], part.case)
				break
			case 'text':
				out += part.text
		}
	}
	return out
}

/**
 * Every format that writes `date` as exactly `piece`, for learning from an example. A format must
 * name the month and the day or the year; a piece holding other words (`3rd`, `of`) has none.
 * @returns At most `maxDateFormats` formats, in no order of preference (that is `flash-fill-rank.ts`'s).
 */
export function inferDateFormats(piece: string, date: CalendarDate): DatePart[][] {
	const options = (piece.match(formatRuns) ?? []).map((run) => runOptions(run, date))
	if (options.some((list) => list.length === 0)) return []

	const formats: DatePart[][] = []
	const chosen: DatePart[] = []
	const walk = (index: number, used: Set<string>): void => {
		if (formats.length >= maxDateFormats) return
		if (index === options.length) {
			if (used.has('month') && (used.has('day') || used.has('year'))) formats.push(mergeText(chosen))
			return
		}
		for (const part of options[index]) {
			const component = part.kind === 'monthName' ? 'month' : part.kind
			if (component !== 'text' && used.has(component)) continue
			chosen.push(part)
			walk(index + 1, component === 'text' ? used : new Set([...used, component]))
			chosen.pop()
		}
	}
	walk(0, new Set())
	return formats
}

/** The date parts one run of an example piece could be: a number as year, month or day, a month name, or a literal. */
function runOptions(run: string, date: CalendarDate): DatePart[] {
	if (/^[0-9]/.test(run)) {
		const options: DatePart[] = []
		const value = Number(run)
		if (run.length === 4 && value === date.year) options.push({ kind: 'year', digits: 4 })
		if (run.length === 2 && value === date.year % 100) options.push({ kind: 'year', digits: 2 })
		for (const kind of ['month', 'day'] as const) {
			const component = date[kind]
			if (run === String(component)) options.push({ kind, pad: false })
			if (run === String(component).padStart(2, '0')) options.push({ kind, pad: true })
		}
		return options
	}
	if (/^\p{L}/u.test(run)) {
		const style = nameCaseOf(run)
		if (!style) return []
		const lower = run.toLowerCase()
		return (Object.keys(monthNameLists) as MonthNames[])
			.filter((names) => monthNameLists[names][date.month - 1] === lower)
			.map((names) => ({ kind: 'monthName', names, case: style }))
	}
	return [{ kind: 'text', text: run }]
}

/** Joins neighbouring literal parts, so a format reads `YYYY` `-` `MM` rather than one literal per character. */
function mergeText(parts: readonly DatePart[]): DatePart[] {
	const merged: DatePart[] = []
	for (const part of parts) {
		const last = merged[merged.length - 1]
		if (part.kind === 'text' && last?.kind === 'text') merged[merged.length - 1] = { kind: 'text', text: last.text + part.text }
		else merged.push(part)
	}
	return merged
}

/** How a written name is cased, or null for mixed case (`jUly`). */
function nameCaseOf(word: string): NameCase | null {
	if (word === word.toLowerCase()) return 'lower'
	if (word === word.toUpperCase()) return 'upper'
	if (word === nameInCase(word, 'title')) return 'title'
	return null
}

/** A lower-case name in a case. */
function nameInCase(name: string, style: NameCase): string {
	if (style === 'upper') return name.toUpperCase()
	if (style === 'lower') return name.toLowerCase()
	return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase()
}

/** A real calendar date, or null for month 13 or 30 February. */
function validDate(year: number, month: number, day: number): CalendarDate | null {
	if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
	return { year, month, day }
}

/** A written year: two digits 00–29 are 2000–2029 and 30–99 are 1930–1999, as `engine/dates.ts` reads them. */
function fullYear(text: string): number {
	const year = Number(text)
	if (text.length > 2) return year
	return year < 30 ? 2000 + year : 1900 + year
}

/*
	──────────────────────────────
	           Numbers
	──────────────────────────────
*/

/** Plain number pieces: `-12`, `3.50`, `3,5`. */
const plainNumber = /^-?([0-9]+)(?:([.,])([0-9]+))?$/

/** Grouped number pieces: `1,234`, `1.234,50`, `1 234 567`. */
const groupedNumber = /^-?([0-9]{1,3}(?:([,. '\u00a0\u202f])[0-9]{3})+)(?:([.,])([0-9]+))?$/

/** The value of a `number` token (see `tokenClasses`), its `.` or `,` read as the decimal mark; null for non-ASCII digits. */
export function readNumber(token: string): number | null {
	const value = Number(token.replace(',', '.'))
	return Number.isFinite(value) ? value : null
}

/** Writes a number in a format; null when the number is too big or small to write without an exponent. */
export function renderNumber(value: number, format: NumberFormat): string | null {
	const magnitude = Math.abs(value)
	const digits = format.decimals === null ? String(magnitude) : magnitude.toFixed(format.decimals)
	if (/e/i.test(digits)) return null

	const [whole, fraction = ''] = digits.split('.')
	let integer = whole.padStart(format.minInt, '0')
	if (format.group) integer = integer.replace(/\B(?=([0-9]{3})+(?![0-9]))/g, format.group)
	// Rounding can leave nothing but zeros (-0.001 at 2 decimals), which isn't written with a minus.
	const negative = value < 0 && /[1-9]/.test(digits)
	return (negative ? '-' : '') + integer + (fraction ? format.mark + fraction : '')
}

/** Every format that writes `value` as exactly `piece`, for learning from an example. */
export function inferNumberFormats(piece: string, value: number): NumberFormat[] {
	const shapes: { integer: string; group: string; mark: string | undefined; decimals: number }[] = []
	const plain = plainNumber.exec(piece)
	if (plain) shapes.push({ integer: plain[1], group: '', mark: plain[2], decimals: plain[3]?.length ?? 0 })
	const grouped = groupedNumber.exec(piece)
	if (grouped && grouped[3] !== grouped[2]) {
		shapes.push({ integer: grouped[1].replaceAll(grouped[2], ''), group: grouped[2], mark: grouped[3], decimals: grouped[4]?.length ?? 0 })
	}

	const formats: NumberFormat[] = []
	for (const shape of shapes) {
		// With no decimals shown, the mark is unseen: both stay, and other examples or the ranking choose.
		const marks = shape.mark ? [shape.mark as '.' | ','] : (['.', ','] as const).filter((mark) => mark !== shape.group)
		const padded = shape.integer.length > 1 && shape.integer.startsWith('0')
		const minInts = padded ? [shape.integer.length] : [...new Set([1, shape.integer.length])]
		for (const mark of marks) {
			for (const decimals of [shape.decimals, null]) {
				for (const minInt of minInts) {
					const format: NumberFormat = { decimals, mark, group: shape.group, minInt }
					if (renderNumber(value, format) === piece) formats.push(format)
				}
			}
		}
	}
	return formats
}

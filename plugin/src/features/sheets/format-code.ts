/*
	──────────────────────────────
	       Excel format codes
	──────────────────────────────
	Parses and applies Excel's number format codes: a cell's custom format (`{ kind: 'custom', code }`)
	and TEXT's second argument. Pure: the marks a locale writes (decimal mark, grouping, month and day
	names, what General looks like) come in as `FormatMarks` (`number-format.ts` builds them).

	Supported, as Excel reads them: up to four sections `positive;negative;zero;text`; conditions
	(`[>100]`, `[<=0]`); colours (`[Red]` … and `[Color1]`–`[Color56]`); literals (`"text"`, `\x`, and the
	characters Excel shows unquoted: `$ - + / ( ) : ! ^ & ' ~ { } < > =`, space, digits 1–9, any symbol);
	`_x` (a space as wide as x) and `*x` (fill, shown as nothing); digit placeholders `0 # ?`, `.`, `,`
	for grouping and as a trailing ×1000 scale, `%`, `E+`/`E-`, fractions (`# ?/?`, `# ?/8`); dates and
	times (`y m d h s`, `AM/PM`, `A/P`, `ss.00`, elapsed `[h] [mm] [ss]`); `@` and `General`; currency
	tags `[$€-407]` (the symbol shows; the language part is read by `format-code-locale.ts`, where it sets
	the marks and names the code shows).

	→ KEY: the code's `.` and `,` mean decimal point and grouping, as in Excel's own (English) codes, but
	  what is SHOWN is the locale's marks (`FormatMarks`), like every other number format here, so one
	  file reads `1.234,50` in Danish and `1,234.50` in English. Month and day names are the locale's too.
	→ NOTE: unknown letters are an error (Excel refuses `0 kg`; write `0 "kg"`), except in TEXT's lenient
	  mode, where they show as typed. A code that doesn't parse is never applied: callers fall back to
	  automatic (cells) or #VALUE! (TEXT).
	→ NOTE: deliberate differences from Excel: a negative number that rounds to zero shows no minus sign
	  (Excel writes `-0`); `*x` fills nothing; a date before day 0 or after 9999 shows `#####`; a
	  fraction whose part is zero shows just the whole number (Excel pads with spaces).
	→ NOTE: applying never throws for any number: what a code can't show (NaN or ±Infinity, which only
	  TEXT can be handed; a calendar part past 9999, `[h] mmm` included; a percent that overflows;
	  elapsed time past 2^53 of its units) shows `#####`, as Excel shows what doesn't fit.
	→ GOTCHA: `m`/`mm` is minutes right after an hour or right before seconds (`h:mm`, `mm:ss`), else a
	  month. Excel's rule, applied across literals.
*/

import { dateParts, weekdayIndex } from './engine/dates'
import type { ColorName } from './model'

/** What a locale writes where a code has marks or names. */
export interface FormatMarks {
	/** Shown for the code's `.` (`,` in Danish). */
	decimal: string
	/** Shown between groups of three digits for the code's `,` (`.` in Danish, a space in French). */
	group: string
	/** Month names, January first, as `mmmm` shows them (`mmm` is the first three letters). */
	months: readonly string[]
	/** Day names, Sunday first, as `dddd` shows them (`ddd` is the first three letters). */
	days: readonly string[]
	/** A non-negative number as `General` shows it. */
	general(value: number): string
	/**
	 * `plain`: `_x` and `?` padding are ordinary spaces (TEXT, whose result is data). `typographic`:
	 * spaces as wide as what they stand for (a figure space for a digit), so columns line up in a cell.
	 */
	spaces: 'plain' | 'typographic'
}

/** What a code made of a value: the text, and the colour a `[Red]`-style tag asked for (a theme name or `#rrggbb`). */
export interface FormattedText {
	text: string
	color?: ColorName
}

/** A section's `[>100]`-style condition. */
interface Condition {
	op: '<' | '<=' | '>' | '>=' | '=' | '<>'
	value: number
}

/** One piece of a section, where it sits in the code (`from`, `to`: offsets into the whole code). */
type Token = { from: number; to: number } & (
	| { t: 'literal'; text: string }
	/** `_x`: a space as wide as `char`. */
	| { t: 'skip'; char: string }
	/** `*x`: repeat `char` to fill the cell (shown as nothing). */
	| { t: 'fill'; char: string }
	| { t: 'digit'; char: '0' | '#' | '?' }
	| { t: 'point' }
	| { t: 'comma' }
	| { t: 'percent' }
	/** `E+`/`E-`; `letter` keeps the case it was typed in. */
	| { t: 'exponent'; letter: string; sign: '+' | '-' }
	| { t: 'slash' }
	/** `@`: the text itself. */
	| { t: 'text' }
	| { t: 'general' }
	/** A date or time code, lower case (`yyyy`, `mm`, `[h]`, `.00`, `am/pm`), with `typed` for AM/PM's case. */
	| { t: 'date'; code: string; typed: string; minute?: boolean }
)

/** What a section shows. `literal`: only fixed text (`"zero"`, `-`). */
type SectionKind = 'number' | 'scientific' | 'fraction' | 'date' | 'text' | 'general' | 'literal'

/** One `;`-separated section, read. */
interface Section {
	kind: SectionKind
	tokens: Token[]
	color?: ColorName
	condition?: Condition
}

/** A parsed format code: one to four sections. */
export interface FormatCode {
	sections: Section[]
}

/** A parse: the code, or why it isn't one (a sentence to show under the field). */
export type ParsedFormatCode = { ok: true; code: FormatCode } | { ok: false; error: string }

// ─── Colours ──────────────────────────────────────────────────────────────────────────────

/**
 * Excel's 56-colour palette, `[Color1]` first (the legacy indexed colours 8–63; `xlsx-styles.ts` builds
 * its indexed palette from it).
 */
export const excelColorPalette: readonly string[] = (
	'000000 ffffff ff0000 00ff00 0000ff ffff00 ff00ff 00ffff 800000 008000 000080 808000 800080 008080 c0c0c0 808080 ' +
	'9999ff 993366 ffffcc ccffff 660066 ff8080 0066cc ccccff 000080 ff00ff ffff00 00ffff 800080 800000 008080 0000ff ' +
	'00ccff ccffff ccffcc ffff99 99ccff ff99cc cc99ff ffcc99 3366ff 33cccc 99cc00 ffcc00 ff9900 ff6600 666699 969696 ' +
	'003366 339966 003300 333300 993300 993366 333399 333333'
)
	.split(' ')
	.map((hex) => `#${hex}`)

/**
 * Excel's eight colour names as theme colours, so they read in light and dark themes: black is the
 * theme's text colour (black text vanishes on a dark background), magenta the theme's pink. White stays
 * white: it is used to hide values, and no theme colour means that.
 */
const namedColors: Record<string, ColorName> = {
	black: 'default',
	white: '#ffffff',
	red: 'red',
	green: 'green',
	blue: 'blue',
	yellow: 'yellow',
	magenta: 'pink',
	cyan: 'cyan'
}

/** The same theme colours for the palette's pure colours (`[Color3]` is `[Red]`); the rest stay hex. */
const pureColors: Record<string, ColorName> = {
	'#000000': 'default',
	'#ff0000': 'red',
	'#00ff00': 'green',
	'#0000ff': 'blue',
	'#ffff00': 'yellow',
	'#ff00ff': 'pink',
	'#00ffff': 'cyan'
}

/** The colour a bracket names (`Red`, `color 10`), or undefined when it names none. */
function bracketColor(content: string): ColorName | undefined {
	const named = namedColors[content.toLowerCase()]
	if (named) return named
	const numbered = /^color\s*(\d+)$/i.exec(content)
	if (!numbered) return undefined
	const hex = excelColorPalette[Number(numbered[1]) - 1]
	return hex ? (pureColors[hex] ?? hex) : undefined
}

// ─── Parsing ──────────────────────────────────────────────────────────────────────────────

const parsed = new Map<string, ParsedFormatCode>()

/**
 * Reads a format code, cached (the grid asks once per cell drawn).
 *
 * @param lenient - TEXT's reading: letters that aren't codes show as typed, and an empty code is an
 *   empty result. Strict (cells) refuses both, saying why.
 * @example parseFormatCode('#,##0.00;[Red]-#,##0.00').ok // true
 * @example parseFormatCode('0 kg') // { ok: false, error: 'Put text in quotes: "kg"' }
 */
export function parseFormatCode(code: string, lenient = false): ParsedFormatCode {
	const key = `${lenient ? 'l' : 's'}${code}`
	let result = parsed.get(key)
	if (result) return result
	result = parseUncached(code, lenient)
	// (A bounded cache: TEXT can be fed a new code per row.)
	if (parsed.size > 2000) parsed.clear()
	parsed.set(key, result)
	return result
}

/** Thrown inside the parser to stop at the first problem; never leaves this module. */
class CodeError extends Error {}

/** `parseFormatCode` without the cache. */
function parseUncached(code: string, lenient: boolean): ParsedFormatCode {
	if (code.trim() === '' && !lenient) return { ok: false, error: 'Type a format code, such as #,##0.00.' }
	try {
		const pieces = splitSections(code)
		if (pieces.length > 4) throw new CodeError('A code has at most four sections: positive;negative;zero;text.')
		const sections = pieces.map((piece) => readSection(piece.text, piece.from, lenient))
		if (sections.length === 4 && !['text', 'literal'].includes(sections[3].kind)) throw new CodeError('The fourth section is for text: use @ where the text goes.')
		return { ok: true, code: { sections } }
	} catch (error) {
		if (error instanceof CodeError) return { ok: false, error: error.message }
		throw error
	}
}

/** The code's `;`-separated sections with their offsets (a `;` in quotes, brackets or after `\` doesn't split). */
function splitSections(code: string): { text: string; from: number }[] {
	const out: { text: string; from: number }[] = []
	let start = 0
	for (let i = 0; i < code.length; i++) {
		const ch = code[i]
		if (ch === '"') {
			const close = code.indexOf('"', i + 1)
			if (close === -1) throw new CodeError('A quoted text has no closing ".')
			i = close
		} else if (ch === '[') {
			const close = code.indexOf(']', i + 1)
			if (close === -1) throw new CodeError('A [ has no closing ].')
			i = close
		} else if (ch === '\\' || ch === '_' || ch === '*') i++
		else if (ch === ';') {
			out.push({ text: code.slice(start, i), from: start })
			start = i + 1
		}
	}
	out.push({ text: code.slice(start), from: start })
	return out
}

/** Reads one section: its tokens, colour and condition, and what kind of value it shows. */
function readSection(src: string, offset: number, lenient: boolean): Section {
	const tokens: Token[] = []
	let color: ColorName | undefined
	let condition: Condition | undefined
	let i = 0
	const push = (token: Token) => tokens.push(token)
	while (i < src.length) {
		const from = offset + i
		const ch = src[i]
		const rest = src.slice(i).toLowerCase()
		if (ch === '"') {
			const close = src.indexOf('"', i + 1)
			push({ t: 'literal', text: src.slice(i + 1, close), from, to: offset + close + 1 })
			i = close + 1
		} else if (ch === '\\' || ch === '_' || ch === '*') {
			const next = String.fromCodePoint(src.codePointAt(i + 1) ?? 0)
			if (i + 1 >= src.length) throw new CodeError(`${ch} at the end has nothing after it.`)
			const to = from + 1 + next.length
			if (ch === '\\') push({ t: 'literal', text: next, from, to })
			else push(ch === '_' ? { t: 'skip', char: next, from, to } : { t: 'fill', char: next, from, to })
			i += 1 + next.length
		} else if (ch === '[') {
			const close = src.indexOf(']', i + 1)
			const content = src.slice(i + 1, close).trim()
			const to = offset + close + 1
			const elapsed = /^(h+|m+|s+)$/i.test(content)
			const currency = /^\$([^-]*)(?:-[0-9a-f]+)?$/i.exec(content)
			const test = /^(<=|>=|<>|<|>|=)\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(content)
			const tagColor = bracketColor(content)
			if (elapsed) push({ t: 'date', code: `[${content.toLowerCase()}]`, typed: content, from, to })
			else if (currency) push({ t: 'literal', text: currency[1], from, to })
			else if (test) condition = { op: test[1] as Condition['op'], value: Number(test[2]) }
			else if (tagColor) color = tagColor
			else if (!/^(dbnum|natnum)\d+$/i.test(content)) throw new CodeError(`[${content}] isn't a colour, condition or elapsed time.`)
			i = close + 1
		} else if (ch === '0' || ch === '#' || ch === '?') {
			push({ t: 'digit', char: ch, from, to: from + 1 })
			i++
		} else if (ch === '.' || ch === ',' || ch === '%' || ch === '/' || ch === '@') {
			const t = ({ '.': 'point', ',': 'comma', '%': 'percent', '/': 'slash', '@': 'text' } as const)[ch]
			push({ t, from, to: from + 1 })
			i++
		} else if ((ch === 'E' || ch === 'e') && (src[i + 1] === '+' || src[i + 1] === '-')) {
			push({ t: 'exponent', letter: ch, sign: src[i + 1] as '+' | '-', from, to: from + 2 })
			i += 2
		} else if (rest.startsWith('general')) {
			push({ t: 'general', from, to: from + 7 })
			i += 7
		} else if (rest.startsWith('am/pm') || rest.startsWith('a/p')) {
			const length = rest.startsWith('am/pm') ? 5 : 3
			push({ t: 'date', code: rest.slice(0, length), typed: src.slice(i, i + length), from, to: from + length })
			i += length
		} else if (/[ymdhs]/i.test(ch)) {
			let end = i + 1
			while (end < src.length && src[end].toLowerCase() === ch.toLowerCase()) end++
			push({ t: 'date', code: src.slice(i, end).toLowerCase(), typed: src.slice(i, end), from, to: offset + end })
			i = end
		} else if (/\p{L}/u.test(ch)) {
			if (!lenient) throw new CodeError(`Put text in quotes: "${wordAround(src, i)}".`)
			push({ t: 'literal', text: ch, from, to: from + 1 })
			i++
		} else {
			const char = String.fromCodePoint(src.codePointAt(i) ?? 0)
			push({ t: 'literal', text: char, from, to: from + char.length })
			i += char.length
		}
	}
	// Only a colour or condition (`[Red]`, `[Red][<=100];[Blue][>100]`) shows the number as General in
	// that colour; a section with nothing at all (`;;;`) hides it.
	if (!tokens.length && (color || condition)) tokens.push({ t: 'general', from: offset + src.length, to: offset + src.length })
	return { kind: classify(tokens), tokens, color, condition }
}

/** The whole word of letters round `at` (for the error naming it: `days`, not the `ays` after a `d` code). */
function wordAround(src: string, at: number): string {
	let start = at
	let end = at + 1
	while (start > 0 && /\p{L}/u.test(src[start - 1])) start--
	while (end < src.length && /\p{L}/u.test(src[end])) end++
	return src.slice(start, end)
}

/** The characters structural tokens stand for when a section uses them as plain text. */
const asText: Partial<Record<Token['t'], string>> = { point: '.', comma: ',', percent: '%', slash: '/' }

/**
 * What a section shows, from its tokens, turning marks the kind doesn't use into literal text (a `,`
 * in a date is a comma) and settling `m` (month or minutes) and `.00` (fractions of a second). Throws
 * for a section mixing kinds (`0 yyyy`, `0 @`).
 */
function classify(tokens: Token[]): SectionKind {
	const has = (t: Token['t']) => tokens.some((token) => token.t === t)
	const literalize = (keep: (token: Token) => boolean) => {
		tokens.forEach((token, i) => {
			const text = asText[token.t]
			if (text !== undefined && !keep(token)) tokens[i] = { t: 'literal', text, from: token.from, to: token.to }
		})
	}

	if (has('date')) {
		subseconds(tokens)
		if (tokens.some((t) => t.t === 'digit' || t.t === 'text' || t.t === 'general' || t.t === 'exponent')) {
			throw new CodeError('A section can show a date or time, or a number, but not both.')
		}
		literalize(() => false)
		markMinutes(tokens)
		return 'date'
	}
	if (has('text') || has('general')) {
		if (has('digit') || has('exponent') || (has('text') && has('general'))) throw new CodeError('@ and General take a section of their own.')
		literalize(() => false)
		return has('text') ? 'text' : 'general'
	}
	if (!has('digit')) {
		if (has('exponent')) throw new CodeError('E+ needs digits (0.00E+00).')
		literalize(() => false)
		return 'literal'
	}
	if (has('exponent')) {
		const at = tokens.findIndex((t) => t.t === 'exponent')
		if (!tokens.slice(at).some((t) => t.t === 'digit')) throw new CodeError('E+ needs digits after it (0.00E+00).')
		literalize((t) => t.t === 'point' || t.t === 'comma' || t.t === 'percent')
		return 'scientific'
	}
	if (isFraction(tokens)) {
		literalize((t) => t.t === 'slash' || t.t === 'percent')
		return 'fraction'
	}
	literalize((t) => t.t !== 'slash')
	return 'number'
}

/** Whether a number section is a fraction: a `/` with digit placeholders right before it and a denominator after. */
function isFraction(tokens: readonly Token[]): boolean {
	const slash = tokens.findIndex((t) => t.t === 'slash')
	if (slash <= 0 || tokens[slash - 1].t !== 'digit') return false
	const next = tokens[slash + 1]
	return next !== undefined && (next.t === 'digit' || (next.t === 'literal' && /^[1-9]$/.test(next.text)))
}

/** In a date section, a `.` followed by `0`s right after seconds is fractions of a second (`ss.00`). */
function subseconds(tokens: Token[]) {
	for (let i = 0; i < tokens.length; i++) {
		if (tokens[i].t !== 'point' || tokens[i + 1]?.t !== 'digit') continue
		let end = i + 1
		while (tokens[end]?.t === 'digit' && (tokens[end] as { char: string }).char === '0') end++
		const zeros = end - i - 1
		if (zeros === 0) continue
		const code = `.${'0'.repeat(Math.min(3, zeros))}`
		tokens.splice(i, end - i, { t: 'date', code, typed: code, from: tokens[i].from, to: tokens[end - 1].to })
	}
}

/** Marks each `m`/`mm` that means minutes: after an hour code or before a seconds code (literals between don't count). */
function markMinutes(tokens: Token[]) {
	const codes = tokens.filter((t): t is Extract<Token, { t: 'date' }> => t.t === 'date')
	codes.forEach((token, i) => {
		if (!/^m{1,2}$/.test(token.code)) return
		const before = codes[i - 1]?.code ?? ''
		const after = codes[i + 1]?.code ?? ''
		if (/^(h+|\[h+\])$/.test(before) || /^(s+|\[s+\])$/.test(after)) token.minute = true
	})
}

// ─── Choosing a section ───────────────────────────────────────────────────────────────────

/** Whether a number meets a condition. */
function meets(value: number, condition: Condition | undefined): boolean {
	if (!condition) return false
	const c = condition.value
	switch (condition.op) {
		case '<':
			return value < c
		case '<=':
			return value <= c
		case '>':
			return value > c
		case '>=':
			return value >= c
		case '=':
			return value === c
		case '<>':
			return value !== c
	}
}

/**
 * The section a number is shown with, and whether it is shown with its minus sign.
 *
 * Without conditions (Excel's rules): one section for all; two: positive and zero, then negative; three
 * or four: positive, negative, zero. A text section (the fourth, or a last one holding `@`) is never
 * picked for a number. With conditions: the first section whose condition holds, else the next
 * unconditioned one (the third when the first two both have conditions). The negative section (the
 * second, picked because the number is negative or by a condition like `[<0]`) shows the number without
 * its sign, as the section writes its own; any other section keeps the sign.
 */
function sectionForNumber(code: FormatCode, value: number): { section: Section | null; signed: boolean } {
	const all = code.sections
	const last = all[all.length - 1]
	const textSection = all.length === 4 || (all.length > 1 && last.kind === 'text')
	const numeric = textSection ? all.slice(0, -1) : all
	if (numeric.length === 1 && numeric[0].kind === 'text') return { section: null, signed: true }

	const [first, second, third] = numeric
	if (first.condition || second?.condition) {
		if (meets(value, first.condition)) return { section: first, signed: true }
		if (second && meets(value, second.condition)) return { section: second, signed: !negativeTest(second.condition) }
		const fallback = first.condition && second?.condition ? third : second
		return { section: fallback ?? null, signed: true }
	}
	if (numeric.length === 1) return { section: first, signed: true }
	if (value < 0) return { section: second, signed: false }
	if (value === 0 && third) return { section: third, signed: true }
	return { section: first, signed: true }
}

/** Whether a condition only admits numbers below or at zero (`[<0]`, `[<=-1]`): its section writes its own sign. */
const negativeTest = (condition: Condition | undefined) => !!condition && (condition.op === '<' || condition.op === '<=') && condition.value <= 0

// ─── Applying ─────────────────────────────────────────────────────────────────────────────

/**
 * A value shown with a parsed code: numbers by their section, text by the text section (text with no
 * text section shows as it is, without colour). `null` asks for General (a text-only code given a number).
 *
 * @example applyFormatCode(code('#,##0.00;[Red](#,##0.00)'), -1234.5, englishMarks) // { text: '(1,234.50)', color: 'red' }
 */
export function applyFormatCode(code: FormatCode, value: number | string, marks: FormatMarks): FormattedText {
	if (typeof value === 'string') {
		const sections = code.sections
		const last = sections[sections.length - 1]
		const section = sections.length === 4 ? sections[3] : last.kind === 'text' ? last : null
		if (!section) return { text: value }
		return colored(render(section, 0, value, marks).text, section.color)
	}
	// NaN and ±Infinity have no digits to show (a cell holds #NUM! instead; TEXT can still be handed one).
	if (!Number.isFinite(value)) return { text: tooWide }
	const { section, signed } = sectionForNumber(code, value)
	if (!section) return { text: (value < 0 ? '-' : '') + marks.general(Math.abs(value)) }
	const size = Math.abs(value)
	const shown = section.kind === 'date' && signed && value < 0 ? { text: negativeDate(section, size, marks), zero: false } : render(section, size, '', marks)
	const minus = signed && value < 0 && section.kind !== 'date' && !shown.zero
	return colored(minus ? `-${shown.text}` : shown.text, section.color)
}

/** What a number Excel can't show in a format shows instead (a date past 9999, a number too large for its maths). */
const tooWide = '#####'

/** A text with its colour, leaving `color` out when there is none. */
const colored = (text: string, color: ColorName | undefined): FormattedText => (color ? { text, color } : { text })

/** A negative number in a date section: elapsed times keep a minus sign, a date before day 0 can't be shown. */
function negativeDate(section: Section, size: number, marks: FormatMarks): string {
	const elapsed = section.tokens.some((t) => t.t === 'date' && t.code.startsWith('['))
	const text = elapsed ? dateText(section.tokens, size, marks) : tooWide
	return text === tooWide ? tooWide : `-${text}`
}

/**
 * A section's text for a non-negative number, and whether every digit it shows is zero (`zero`), so a
 * minus sign before it would read as `-0`. Literal text doesn't count: `0.0 "m2"` shows -0.01 as `0.0 m2`.
 */
interface Rendered {
	text: string
	zero: boolean
}

/** One section's text for a non-negative number (or, in a text section, for `text`). */
function render(section: Section, value: number, text: string, marks: FormatMarks): Rendered {
	switch (section.kind) {
		case 'number':
			return numberText(section.tokens, value, marks)
		case 'scientific':
			return scientificText(section.tokens, value, marks)
		case 'fraction':
			return fractionText(section.tokens, value, marks)
		case 'date':
			return { text: dateText(section.tokens, value, marks), zero: false }
		default:
			return { text: section.tokens.map((t) => (t.t === 'text' ? text : t.t === 'general' ? marks.general(value) : plainText(t, marks))).join(''), zero: false }
	}
}

/** What a token that isn't a placeholder shows: literal text, spaces for `_x`, nothing for `*x`. */
function plainText(token: Token, marks: FormatMarks): string {
	if (token.t === 'literal') return token.text
	if (token.t === 'skip') return spaceFor(token.char, marks)
	return ''
}

/** A space as wide as a character: a figure space for a digit, a punctuation space for `( ) . ,`, else a plain one. */
function spaceFor(char: string, marks: FormatMarks): string {
	if (marks.spaces === 'plain') return ' '
	if (/\d/.test(char)) return '\u2007'
	if (/[().,:;'-]/.test(char)) return '\u2008'
	return ' '
}

/*
	──────────────────────────────
	   Digits into placeholders
	──────────────────────────────
	Numbers are rounded as decimal text from their 15 significant digits (Excel's precision), so 2.675
	rounds to 2.68 and 1e20 prints its zeros, and the digits are then dealt into the `0 # ?` slots.
*/

/**
 * A non-negative number as decimal digits rounded half up to `places` decimals, from its 15 significant
 * digits: `{ int: '1234', frac: '50' }` (`int` is `'0'` below one).
 */
function roundDecimal(value: number, places: number): { int: string; frac: string } {
	if (value === 0) return { int: '0', frac: '0'.repeat(places) }
	const [mantissa, exponent] = value.toExponential(14).split('e')
	return roundDigits(mantissa.replace('.', ''), Number(exponent) + 1, places)
}

/**
 * Digits with the decimal point after `point` of them (may be ≤ 0 or past the end), rounded half up to
 * `places` decimals.
 */
function roundDigits(digits: string, point: number, places: number): { int: string; frac: string } {
	const keep = point + places
	if (keep < 0) return { int: '0', frac: '0'.repeat(places) }
	let kept = digits.slice(0, keep).padEnd(keep, '0')
	if ((digits[keep] ?? '0') >= '5') kept = increment(kept)
	// `kept` is the number × 10^places, as an integer's digits.
	const whole = kept.padStart(places + 1, '0')
	const int = whole.slice(0, whole.length - places).replace(/^0+(?=\d)/, '')
	return { int, frac: whole.slice(whole.length - places) }
}

/** A string of decimal digits plus one (`'199'` → `'200'`, `'99'` → `'100'`, `''` → `'1'`). */
function increment(digits: string): string {
	const chars = digits.split('')
	for (let i = chars.length - 1; i >= 0; i--) {
		if (chars[i] !== '9') {
			chars[i] = String(Number(chars[i]) + 1)
			return chars.join('')
		}
		chars[i] = '0'
	}
	return `1${chars.join('')}`
}

/**
 * Integer digits dealt into the digit slots among `tokens` (by index), right to left: each slot takes
 * one digit, the leftmost all that are left. A slot with no digit shows `0` for `0`, a space for `?` and
 * nothing for `#`. With `grouping`, the group mark goes between every three digits shown.
 *
 * @param digits - The integer's digits, `''` for zero (so `#` shows nothing).
 * @param out - Each token's text, filled in at the slots.
 */
function dealInteger(tokens: readonly Token[], slots: readonly number[], digits: string, grouping: boolean, marks: FormatMarks, out: string[]) {
	let left = digits.length
	let position = 0
	for (let s = slots.length - 1; s >= 0; s--) {
		const slot = tokens[slots[s]] as Extract<Token, { t: 'digit' }>
		let piece = ''
		do {
			let ch: string
			if (left > 0) ch = digits[--left]
			else if (piece === '') ch = slot.char === '0' ? '0' : slot.char === '?' ? digitSpace(marks) : ''
			else break
			const mark = grouping && /\d/.test(ch) && position > 0 && position % 3 === 0 ? marks.group : ''
			piece = ch + mark + piece
			position++
		} while (s === 0 && left > 0)
		out[slots[s]] = piece
	}
}

/**
 * Decimal digits dealt into slots left to right; trailing zeros are dropped for `#` and become spaces
 * for `?` (a `0` slot keeps its zero and all before it).
 */
function dealDecimals(tokens: readonly Token[], slots: readonly number[], digits: string, marks: FormatMarks, out: string[]) {
	const shown = slots.map((_, i) => digits[i] ?? '0')
	for (let i = slots.length - 1; i >= 0 && shown[i] === '0'; i--) {
		const char = (tokens[slots[i]] as Extract<Token, { t: 'digit' }>).char
		if (char === '0') break
		shown[i] = char === '?' ? digitSpace(marks) : ''
	}
	slots.forEach((slot, i) => (out[slot] = shown[i]))
}

/** What a `?` with no digit shows: a space as wide as a digit. */
const digitSpace = (marks: FormatMarks) => (marks.spaces === 'plain' ? ' ' : '\u2007')

/** Digit slot indexes among tokens, from `from` up to (not including) `to`. */
function slotsIn(tokens: readonly Token[], from: number, to: number): number[] {
	const slots: number[] = []
	for (let i = from; i < to; i++) if (tokens[i].t === 'digit') slots.push(i)
	return slots
}

/**
 * How a number section's commas act: grouping (between integer digit slots), a ÷1000 scale each (after
 * the last digit slot of the integer or decimal part, nothing but commas until a `.` or the end), or
 * text. Returns the scale count and whether to group, and sets each comma's shown text in `out`.
 */
function readCommas(tokens: readonly Token[], end: number, out: string[]): { grouping: boolean; scale: number } {
	let grouping = false
	let scale = 0
	const point = tokens.findIndex((t) => t.t === 'point')
	const intEnd = point === -1 ? end : point
	for (let i = 0; i < end; i++) {
		if (tokens[i].t !== 'comma') continue
		const digitBefore = tokens.slice(0, i).some((t) => t.t === 'digit')
		const partEnd = i < intEnd ? intEnd : end
		const digitAfter = tokens.slice(i + 1, partEnd).some((t) => t.t === 'digit')
		if (digitBefore && digitAfter && i < intEnd) {
			grouping = true
			out[i] = ''
		} else if (digitBefore && !digitAfter) {
			scale++
			out[i] = ''
		} else out[i] = ','
	}
	return { grouping, scale }
}

/** A number section's text for a non-negative number. */
function numberText(tokens: readonly Token[], value: number, marks: FormatMarks): Rendered {
	const out = tokens.map((t) => plainText(t, marks))
	const { grouping, scale } = readCommas(tokens, tokens.length, out)
	const percents = tokens.filter((t) => t.t === 'percent').length
	tokens.forEach((t, i) => t.t === 'percent' && (out[i] = '%'))
	const point = tokens.findIndex((t) => t.t === 'point')
	const intSlots = slotsIn(tokens, 0, point === -1 ? tokens.length : point)
	const fracSlots = point === -1 ? [] : slotsIn(tokens, point + 1, tokens.length)

	const scaled = (value * 100 ** percents) / 1000 ** scale
	// (A percent of 1e307 overflows to Infinity.)
	if (!Number.isFinite(scaled)) return { text: tooWide, zero: false }
	const { int, frac } = roundDecimal(scaled, fracSlots.length)
	const digits = int === '0' ? '' : int
	if (intSlots.length) dealInteger(tokens, intSlots, digits, grouping, marks, out)
	if (point !== -1) {
		// No integer slots (`.00`): the integer's digits, if any, go just before the point.
		out[point] = (intSlots.length ? '' : groupDigits(digits, grouping, marks)) + marks.decimal
		dealDecimals(tokens, fracSlots, frac, marks, out)
	}
	return { text: out.join(''), zero: !/[1-9]/.test(int + frac) }
}

/** Digits with the group mark between every three when `grouping`. */
const groupDigits = (digits: string, grouping: boolean, marks: FormatMarks) => (grouping ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, marks.group) : digits)

/**
 * A scientific section's text: the mantissa dealt into the slots before `E`, the exponent padded to the
 * slots after it. Integer slots holding `#` (`##0.0E+0`) make the exponent a multiple of their count
 * (engineering notation), as in Excel.
 */
function scientificText(tokens: readonly Token[], value: number, marks: FormatMarks): Rendered {
	const out = tokens.map((t) => plainText(t, marks))
	const at = tokens.findIndex((t) => t.t === 'exponent')
	const { scale } = readCommas(tokens, at, out)
	const percents = tokens.filter((t) => t.t === 'percent').length
	tokens.forEach((t, i) => t.t === 'percent' && (out[i] = '%'))
	value = (value * 100 ** percents) / 1000 ** scale
	if (!Number.isFinite(value)) return { text: tooWide, zero: false }
	const point = tokens.slice(0, at).findIndex((t) => t.t === 'point')
	const intSlots = slotsIn(tokens, 0, point === -1 ? at : point)
	const fracSlots = point === -1 ? [] : slotsIn(tokens, point + 1, at)
	const expSlots = slotsIn(tokens, at + 1, tokens.length)
	const width = Math.max(1, intSlots.length)
	const engineering = width > 1 && intSlots.some((i) => (tokens[i] as { char: string }).char === '#')

	let digits = '0'
	let magnitude = 0
	if (value !== 0) {
		const [mantissa, e] = value.toExponential(14).split('e')
		digits = mantissa.replace('.', '')
		magnitude = Number(e)
	}
	const exponentFor = (mag: number) => (engineering ? Math.floor(mag / width) * width : mag - (width - 1))
	let exponent = value === 0 ? 0 : exponentFor(magnitude)
	let rounded = roundDigits(digits, magnitude + 1 - exponent, fracSlots.length)
	if (value !== 0 && rounded.int.length > width) {
		// Rounding carried into a new digit (9.99 → 10.0): one more power of ten.
		exponent = exponentFor(magnitude + 1)
		rounded = roundDigits(digits, magnitude + 1 - exponent, fracSlots.length)
	}
	dealInteger(tokens, intSlots, rounded.int === '0' && intSlots.every((i) => (tokens[i] as { char: string }).char === '#') ? '' : rounded.int, false, marks, out)
	if (point !== -1) {
		out[point] = marks.decimal
		dealDecimals(tokens, fracSlots, rounded.frac, marks, out)
	}
	const sign = tokens[at] as Extract<Token, { t: 'exponent' }>
	const shownSign = exponent < 0 ? '-' : sign.sign === '+' ? '+' : ''
	const zeros = expSlots.filter((i) => (tokens[i] as { char: string }).char === '0').length
	out[at] = sign.letter + shownSign + String(Math.abs(exponent)).padStart(Math.max(1, zeros), '0')
	for (const slot of expSlots) out[slot] = ''
	return { text: out.join(''), zero: !/[1-9]/.test(rounded.int + rounded.frac) }
}

/**
 * A fraction section's text: `# ?/?` writes 1.5 as `1 1/2`; without a whole-number part (`?/?`), 1.5 is
 * `3/2`. The denominator is the closest with as many digits as its slots, or the fixed one (`# ?/8`).
 * A whole number shows alone (`2`), and a zero whole part under `#` disappears with the space after it.
 */
function fractionText(tokens: readonly Token[], value: number, marks: FormatMarks): Rendered {
	const out = tokens.map((t) => plainText(t, marks))
	const slash = tokens.findIndex((t) => t.t === 'slash')
	let numStart = slash
	while (numStart > 0 && tokens[numStart - 1].t === 'digit') numStart--
	const numSlots = slotsIn(tokens, numStart, slash)
	const intSlots = slotsIn(tokens, 0, numStart)
	const intEnd = intSlots.length ? intSlots[intSlots.length - 1] + 1 : 0

	// The denominator: slots, or a fixed number written as digits (its zeros read as `0` slots).
	let denEnd = slash + 1
	let fixed = ''
	const first = tokens[denEnd]
	if (first?.t === 'literal' && /^[1-9]$/.test(first.text)) {
		while (tokens[denEnd] && ((tokens[denEnd].t === 'literal' && /^\d$/.test((tokens[denEnd] as { text: string }).text)) || (tokens[denEnd].t === 'digit' && (tokens[denEnd] as { char: string }).char === '0'))) {
			fixed += tokens[denEnd].t === 'digit' ? '0' : (tokens[denEnd] as { text: string }).text
			out[denEnd] = ''
			denEnd++
		}
	} else while (tokens[denEnd]?.t === 'digit') denEnd++
	const denSlots = fixed ? [] : slotsIn(tokens, slash + 1, denEnd)

	let whole = intSlots.length ? Math.floor(value) : 0
	const rest = value - whole
	let numerator: number
	let denominator: number
	if (fixed) {
		denominator = Number(fixed)
		numerator = Math.round(rest * denominator)
	} else ({ numerator, denominator } = closestFraction(rest, 10 ** Math.min(5, denSlots.length) - 1))
	if (intSlots.length && numerator === denominator) {
		whole++
		numerator = 0
	}

	// (Decimal digits, not `String`, which writes 1e21 and up as `1e+21`.)
	const wholeDigits = roundDecimal(whole, 0).int
	if (intSlots.length && numerator === 0) {
		// A whole number: just its digits, with the text before and after the fraction.
		const before = tokens.slice(0, intSlots[0]).map((t) => plainText(t, marks)).join('')
		const after = out.slice(denEnd).join('')
		return { text: before + wholeDigits + after, zero: whole === 0 }
	}
	dealInteger(tokens, intSlots, whole === 0 ? '' : wholeDigits, false, marks, out)
	if (intSlots.length && out.slice(intSlots[0], intEnd).join('').trim() === '') {
		// A zero whole part under `#`: the space between it and the fraction goes too.
		for (let i = intSlots[0]; i < numStart; i++) out[i] = ''
	}
	dealInteger(tokens, numSlots, roundDecimal(numerator, 0).int, false, marks, out)
	out[slash] = '/'
	if (fixed) out[slash + 1] = fixed
	else {
		const text = String(denominator)
		denSlots.forEach((slot, i) => {
			const char = (tokens[slot] as { char: string }).char
			out[slot] = i === 0 ? text : i < text.length ? '' : char === '?' ? digitSpace(marks) : char === '0' ? '0' : ''
		})
	}
	return { text: out.join(''), zero: whole === 0 && numerator === 0 }
}

/**
 * The fraction closest to `value` (0 ≤ value) with a denominator up to `limit`; ties (within 1e-12) go to
 * the smaller denominator.
 *
 * The closest fraction under a bound is the last continued-fraction convergent within it or the best
 * semiconvergent between that and the next (the Stern–Brocot path), so this walks a few dozen terms
 * where trying every denominator took 99,999 steps per cell for `# ?????/?????`.
 */
function closestFraction(value: number, limit: number): { numerator: number; denominator: number } {
	// Convergents p/q: the latest (p1/q1) and the one before (p0/q0), seeded as 1/0 and 0/1.
	let [p0, q0, p1, q1] = [0, 1, 1, 0]
	let rest = value
	for (let step = 0; step < 64; step++) {
		const term = Math.floor(rest)
		const [p2, q2] = [term * p1 + p0, term * q1 + q0]
		if (q2 > limit) {
			// The best semiconvergent: as many of this term as the bound allows, against the last convergent.
			const k = Math.floor((limit - q0) / q1)
			const semi = { numerator: k * p1 + p0, denominator: k * q1 + q0 }
			const last = { numerator: p1, denominator: q1 }
			const semiDistance = Math.abs(value - semi.numerator / semi.denominator)
			const lastDistance = Math.abs(value - last.numerator / last.denominator)
			if (k >= 1 && semiDistance < lastDistance - 1e-12) return semi
			return semi.denominator < last.denominator && semiDistance <= lastDistance + 1e-12 ? semi : last
		}
		;[p0, q0, p1, q1] = [p1, q1, p2, q2]
		const fraction = rest - term
		if (Math.abs(value - p1 / q1) <= 1e-12 || fraction === 0) break
		rest = 1 / fraction
	}
	return { numerator: p1, denominator: q1 }
}

/*
	──────────────────────────────
	        Dates and times
	──────────────────────────────
*/

/** The largest serial a date section can show: 9999-12-31. */
const lastSerial = 2958465

/** A date section's text for a serial (days since 1899-12-30, the fraction the time of day). */
function dateText(tokens: readonly Token[], serial: number, marks: FormatMarks): string {
	const codes = tokens.filter((t): t is Extract<Token, { t: 'date' }> => t.t === 'date')
	const elapsed = codes.some((t) => t.code.startsWith('['))
	// A calendar part (`[h] mmm` has one) can't go past 9999-12-31, elapsed time or not.
	const calendar = codes.some((t) => /^[yd]/.test(t.code) || (t.code[0] === 'm' && !t.minute))
	if ((!elapsed || calendar) && serial >= lastSerial + 1) return tooWide
	const twelveHour = codes.some((t) => t.code === 'am/pm' || t.code === 'a/p')
	const fractionDigits = Math.max(0, ...codes.map((t) => (t.code.startsWith('.') ? t.code.length - 1 : 0)))
	// Whole units of the smallest step shown, so rounding up to the next second (or day) carries over.
	const perSecond = 10 ** fractionDigits
	const perDay = 86_400 * perSecond
	const units = Math.round(serial * perDay)
	// Elapsed time past 2^53 of its units (1e11 days in seconds) has no exact digits left to show.
	if (!Number.isSafeInteger(units)) return tooWide
	const day = Math.floor(units / perDay)
	const ofDay = units - day * perDay
	const seconds = Math.floor(ofDay / perSecond)
	const totalSeconds = Math.floor(units / perSecond)
	const { year, month, day: dayOfMonth } = dateParts(day)
	const hour = Math.floor(seconds / 3600)
	const minute = Math.floor((seconds % 3600) / 60)
	const second = seconds % 60

	return tokens
		.map((token) => {
			if (token.t !== 'date') return plainText(token, marks)
			const code = token.code
			const n = code.length
			if (code.startsWith('[')) {
				const total = code[1] === 'h' ? Math.floor(totalSeconds / 3600) : code[1] === 'm' ? Math.floor(totalSeconds / 60) : totalSeconds
				return String(total).padStart(n - 2, '0')
			}
			if (code.startsWith('.')) return marks.decimal + String(ofDay % perSecond).padStart(fractionDigits, '0').slice(0, n - 1)
			switch (code[0]) {
				case 'y':
					return n <= 2 ? pad(year % 100) : String(year)
				case 'm':
					if (token.minute) return n === 2 ? pad(minute) : String(minute)
					return monthText(month, n, marks)
				case 'd':
					if (n <= 2) return n === 2 ? pad(dayOfMonth) : String(dayOfMonth)
					return n === 3 ? marks.days[weekdayIndex(day)].slice(0, 3) : marks.days[weekdayIndex(day)]
				case 'h': {
					const shown = twelveHour ? hour % 12 || 12 : hour
					return n >= 2 ? pad(shown) : String(shown)
				}
				case 's':
					return n >= 2 ? pad(second) : String(second)
				default: {
					// AM/PM or A/P, in the case typed.
					const text = code === 'am/pm' ? (hour < 12 ? 'AM' : 'PM') : hour < 12 ? 'A' : 'P'
					return token.typed[0] === token.typed[0].toLowerCase() ? text.toLowerCase() : text
				}
			}
		})
		.join('')
}

/** A month as `m` (1), `mm` (01), `mmm` (Jan), `mmmm` (January) or `mmmmm` (J). */
function monthText(month: number, length: number, marks: FormatMarks): string {
	if (length === 1) return String(month)
	if (length === 2) return pad(month)
	const name = marks.months[month - 1]
	if (length === 3) return name.slice(0, 3)
	if (length === 5) return name[0]
	return name
}

/** Two digits. */
const pad = (n: number) => String(n).padStart(2, '0')

// ─── What a code shows, and its decimals ──────────────────────────────────────────────────

/**
 * What a valid code's first section shows: a calendar `date` (any of y, month, d), a clock `time`, an
 * `elapsed` time (`[h]`), a `number` (fractions and scientific included), `text`, `general` or
 * `literal` text. Null for a code that doesn't parse. Used to pick sample values and to read a file's
 * 1904 dates.
 */
export function formatCodeShows(code: string): 'date' | 'time' | 'elapsed' | 'number' | 'text' | 'general' | 'literal' | null {
	const result = parseFormatCode(code)
	if (!result.ok) return null
	const first = result.code.sections[0]
	if (first.kind !== 'date') return ['number', 'scientific', 'fraction'].includes(first.kind) ? 'number' : (first.kind as 'text' | 'general' | 'literal')
	const codes = first.tokens.filter((t): t is Extract<Token, { t: 'date' }> => t.t === 'date')
	if (codes.some((t) => /^[yd]/.test(t.code) || (t.code[0] === 'm' && !t.minute))) return 'date'
	return codes.some((t) => t.code.startsWith('[')) ? 'elapsed' : 'time'
}

/** The decimals a code's first number section shows (`#,##0.00` → 2), or undefined when it shows no plain number. */
export function formatCodeDecimals(code: string): number | undefined {
	const result = parseFormatCode(code)
	if (!result.ok) return undefined
	const section = result.code.sections.find((s) => s.kind === 'number' || s.kind === 'scientific')
	if (!section) return undefined
	const end = section.kind === 'scientific' ? section.tokens.findIndex((t) => t.t === 'exponent') : section.tokens.length
	const point = section.tokens.slice(0, end).findIndex((t) => t.t === 'point')
	return point === -1 ? 0 : slotsIn(section.tokens, point + 1, end).length
}

/**
 * The code with `decimals` decimals in every number section (what the decimals buttons do to a custom
 * format, as Excel's do): `#,##0.00;[Red]-#,##0.00` with 1 → `#,##0.0;[Red]-#,##0.0`. Dates, text and
 * fractions are left as they are; a code that doesn't parse comes back unchanged.
 */
export function withFormatCodeDecimals(code: string, decimals: number): string {
	const result = parseFormatCode(code)
	if (!result.ok) return code
	const zeros = decimals > 0 ? `.${'0'.repeat(decimals)}` : ''
	// Edits as [from, to, text], applied from the end so earlier offsets stay right.
	const edits: [number, number, string][] = []
	for (const section of result.code.sections) {
		if (section.kind !== 'number' && section.kind !== 'scientific') continue
		const tokens = section.tokens
		const end = section.kind === 'scientific' ? tokens.findIndex((t) => t.t === 'exponent') : tokens.length
		const point = tokens.slice(0, end).findIndex((t) => t.t === 'point')
		if (point !== -1) {
			const slots = slotsIn(tokens, point + 1, end)
			const to = slots.length ? tokens[slots[slots.length - 1]].to : tokens[point].to
			edits.push([tokens[point].from, to, zeros])
		} else if (zeros) {
			const slots = slotsIn(tokens, 0, end)
			const after = tokens[slots[slots.length - 1]].to
			edits.push([after, after, zeros])
		}
	}
	let out = code
	for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + text + out.slice(to)
	return out
}

/**
 * The code a person used to decimal commas probably meant, when `code` looks written with their marks
 * (`,` for decimals, `.` between thousands) instead of a code's (`.` for decimals, `,` between
 * thousands): `#.##0,00` → `#,##0.00`, `0,00` → `0.00`, `#.##0` → `#,##0`. Null when it doesn't look so.
 *
 * Only a number section's digits and marks count, and only these shapes: dot groups of three before a
 * comma (`#.##0,00`), a comma before other than three digits (`0,00`), and `#.##0` alone. Each is a
 * code nobody writes on purpose in Excel's own marks, where it shows `1234,500,00` or `1,235`.
 * → NOTE: a suggestion, never applied by itself: a stored code means the same on every device.
 */
export function decimalCommaCodeFix(code: string): string | null {
	const result = parseFormatCode(code)
	if (!result.ok) return null
	// Offsets of the marks to swap.
	const swaps: number[] = []
	for (const section of result.code.sections) {
		if (section.kind !== 'number' && section.kind !== 'scientific') continue
		const end = section.kind === 'scientific' ? section.tokens.findIndex((t) => t.t === 'exponent') : section.tokens.length
		const run = section.tokens.slice(0, end)
		const first = run.findIndex((t) => t.t === 'digit')
		const last = run.findLastIndex((t) => t.t === 'digit')
		const digits = run.slice(first, last + 1)
		if (digits.some((t) => t.t !== 'digit' && t.t !== 'point' && t.t !== 'comma')) continue
		const shape = digits.map((t) => (t.t === 'digit' ? t.char : t.t === 'point' ? '.' : ',')).join('')
		const looksLocal = /^[0#?]+(\.[0#?]{3})+,[0#?]+$/.test(shape) || /^[0#?]+,(?![0#?]{3}$)[0#?]+$/.test(shape) || /^#{1,3}(\.#{3})*\.##0$/.test(shape)
		if (looksLocal) for (const t of digits) if (t.t !== 'digit') swaps.push(t.from)
	}
	if (!swaps.length) return null
	// (Token offsets count UTF-16 code units, as `split('')` does.)
	const out = code.split('')
	for (const at of swaps) out[at] = out[at] === '.' ? ',' : '.'
	return out.join('')
}

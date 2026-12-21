/*
	──────────────────────────────
	   Formulas between Excel and the one maths language
	──────────────────────────────
	Excel reads a formula with Google Sheets' precedence; Oxidian reads every formula in the one maths
	language (Tasks/One maths language), which follows maths where Sheets contradicts it. So a formula is
	translated on its way in and on its way out, to keep the meaning it had where it came from.

	In (`oneLanguageFormula`): brackets go in where the one language would group differently, and nothing
	else changes, byte for byte:
	  -2^2       → (-2)^2         a sign before a power (rule 1)
	  2^3^2      → (2^3)^2        powers in a row (rule 2)
	  A1+20%     → A1+(20%)       a trailing percentage (rule 4)
	  2026-12-24 → 2026 - 12 - 24 a subtraction shaped like a date (rule 9)

	Out (`excelExpression`): a one-language tree printed as Excel text. A part Sheets would read as the same
	tree is copied from the source as written; the rest is rebuilt, with brackets where Excel would group
	differently (`-(2^2)`, `2^(3^2)`), the paper notation Excel has spelled its way (`×` → `*`, `π` → `PI()`,
	`5!` → `FACT(5)`, a set fraction `½` → `(1/2)`…), a trailing percentage as a factor (`150*(1+20%)`), a date as `DATE(2026,12,24)`, and
	`&` for a `+` that joins text (rule 6). Anything Excel has no formula for (units, roots, `±`, constants…)
	makes the whole formula null: it goes out as its value.

	→ KEY: "Sheets reads the same tree" is checked by parsing the source with Sheets' own parser
	  (`parseSheetsExpression`) and comparing, never by looking at the characters, so a precedence the one
	  language reads differently is caught however it was written.
	→ GOTCHA: a `+` reads the same tree in both and still means something else when it joins text (Sheets
	  gives #VALUE!). Only some of those are knowable without the values: a text literal that reads as no
	  number beside the `+`, or the formula's own value being text when the `+` is its top. A `+` between two
	  references that both hold text goes out as `+`.
*/

import { formatDate, formatParts, formatProblem } from '../../shared/date-format'
import { readDate } from '../math/kinds/date'
import { writtenFraction, type WrittenFraction } from '../variables/note-syntax/fractions'
import { dateParts } from './engine/dates'
import { childNodes, type BinaryOperator, type Node } from './engine/parse'
import { parseSheetsExpression, parseSheetsFormula } from './engine/sheets-formula'
import { tokenize, type Token } from './engine/tokens'
import { textToNumber } from './engine/values'

// ─── In: Excel → the one language ─────────────────────────────────────────────────────────

/** One edit to the source: text inserted before `at`, or the character at `at` replaced. */
interface Edit {
	/** The offset in the source the edit sits at. */
	at: number
	/** The text written there. */
	text: string
	/** Whether the character at `at` is replaced by `text` (else `text` goes in before it). */
	replaces: boolean
}

/**
 * An Excel formula (with its `=`) written in the one language so it keeps the value it has in Excel: brackets
 * where the one language would group differently, spaces round a date-shaped subtraction. Everything else
 * stays as written. Null when Sheets' grammar can't read it.
 *
 * @example oneLanguageFormula('=-2^2') // '=(-2)^2'
 * @example oneLanguageFormula('=A1+20%') // '=A1+(20%)'
 */
export function oneLanguageFormula(formula: string): string | null {
	const parsed = parseSheetsFormula(formula)
	if (!parsed.ok) return null
	const edits = [...bracketEdits(parsed.node, formula), ...dateEdits(formula)]
	return applyEdits(formula, edits)
}

/** The brackets a Sheets tree needs so the one language groups it the same way. */
function bracketEdits(root: Node, text: string): Edit[] {
	const bracketed: Node[] = []
	const visit = (node: Node) => {
		if (node.type === 'binary' && node.op === '^' && readsLooserBeforePower(node.left, text)) bracketed.push(node.left)
		if (node.type === 'binary' && (node.op === '+' || node.op === '-') && endsAsTrailingPercentage(node.right, root, text)) bracketed.push(node.right)
		for (const child of childNodes(node)) visit(child)
	}
	visit(root)
	return bracketed.flatMap((node) => [
		{ at: node.start, text: '(', replaces: false },
		{ at: node.end, text: ')', replaces: false }
	])
}

/**
 * Whether a power's left operand, as Sheets grouped it, would be split up by the one language: a sign (Sheets
 * binds it tightest, the one language looser than `^`), a power before it (Sheets left to right, the one
 * language right to left), or a percentage of a sign (`-50%^2`). A percentage of anything else binds tighter
 * than `^` in both.
 */
function readsLooserBeforePower(left: Node, text: string): boolean {
	if (isBracketed(left, text)) return false
	if (left.type === 'unary' || left.type === 'binary') return true
	return left.type === 'percent' && readsLooserBeforePower(left.operand, text)
}

/**
 * Whether a `+` or `-`'s right side is a percentage that ends the whole formula: the one language reads
 * `A1+20%` as A1 × 1.2, Sheets as A1 + 0.2.
 * → NOTE: every unbracketed percentage there is bracketed, not only the lone number or reference the one language
 *   names: a bracket never changes Sheets' meaning, so reading a few more (`A1+-20%`) costs only the brackets.
 */
function endsAsTrailingPercentage(right: Node, root: Node, text: string): boolean {
	return right.type === 'percent' && right.end === root.end && !isBracketed(right, text)
}

/**
 * The `-`s of a subtraction written like an ISO date (`2026-12-24`, a real day), replaced with ` - `: the one
 * language reads that text as the date.
 */
function dateEdits(formula: string): Edit[] {
	const tokens = tokenize(formula, 1)
	const edits: Edit[] = []
	for (let i = 0; i + 4 < tokens.length; i++) {
		const run = tokens.slice(i, i + 5)
		if (!isDateShaped(run, formula)) continue
		edits.push({ at: run[1].start, text: ' - ', replaces: true }, { at: run[3].start, text: ' - ', replaces: true })
		i += 4
	}
	return edits
}

/** Whether five tokens are `dddd-dd-dd` written together, a real day. */
function isDateShaped(run: Token[], formula: string): boolean {
	const [year, dash, month, dash2, day] = run
	const digits = (token: Token, count: number) => token.kind === 'number' && new RegExp(`^\\d{${count}}$`).test(token.text)
	const minus = (token: Token) => token.kind === 'operator' && token.op === '-'
	const together = run.every((token, i) => i === 0 || run[i - 1].end === token.start)
	return together && digits(year, 4) && minus(dash) && digits(month, 2) && minus(dash2) && digits(day, 2) && readDate(formula.slice(year.start, day.end)) !== null
}

/**
 * The source with its edits made, in one pass.
 * → NOTE: the brackets inserted at one offset need no order: nested nodes sharing an edge (`((-2)^-2)^2`) get the
 *   same character, and in a Sheets tree no node ends where another starts (an operator stands between them).
 */
function applyEdits(text: string, edits: readonly Edit[]): string {
	const byOffset = new Map<number, Edit[]>()
	for (const edit of edits) byOffset.set(edit.at, [...(byOffset.get(edit.at) ?? []), edit])

	let out = ''
	for (let i = 0; i <= text.length; i++) {
		const here = byOffset.get(i) ?? []
		const inserted = here.filter((edit) => !edit.replaces).map((edit) => edit.text)
		const replacement = here.find((edit) => edit.replaces)
		out += inserted.join('')
		if (i < text.length) out += replacement ? replacement.text : text[i]
	}
	return out
}

// ─── Out: the one language → Excel ────────────────────────────────────────────────────────

/** How tightly a piece of Excel text holds together: the loosest operator at its top, by Sheets' precedence. */
const level = {
	comparison: 1,
	join: 2,
	add: 3,
	multiply: 4,
	power: 5,
	percent: 6,
	sign: 7,
	range: 8,
	primary: 9
} as const

/** A part of the formula printed as Excel text, with how tightly it holds together. */
interface Printed {
	/** The Excel text. */
	text: string
	/** The loosest operator at its top (`level`); a bracketed or single-token part is `primary`. */
	level: number
}

/** What a formula's printing may know beyond its tree. */
export interface ExcelPrintOptions {
	/** The formula's value is text: a `+` at its top joined text, so it goes out as `&` (rule 6). */
	valueIsText?: boolean
	/**
	 * Whether the workbook has a named range of this name. A bare `e` is that range where it has one, and the
	 * constant otherwise (rule 8), which Excel has no name for: it goes out as `EXP(1)`.
	 */
	hasNamedRange?: (name: string) => boolean
}

/** Thrown inside the printer when a part has no Excel formula, to unwind to `excelExpression`. */
class NoExcelFormula {}

/**
 * Each written spelling of an operator the one language reads, by operator, as Excel writes it. A spelling not
 * here (`±`, a word) has no Excel formula. An empty spelling is an implicit × (`2π`) or a superscript power (`3²`).
 */
const excelSpellings: Partial<Record<BinaryOperator, readonly string[]>> = {
	'*': ['*', '×', '·', '⋅', ''],
	'/': ['/', '÷'],
	'+': ['+'],
	'-': ['-', '−'],
	'^': ['^', ''],
	'&': ['&'],
	'=': ['='],
	'<>': ['<>', '≠'],
	'<': ['<'],
	'>': ['>'],
	'<=': ['<=', '≤'],
	'>=': ['>=', '≥']
}

/**
 * The questions in words Excel can write, by their operator: each divides by a number (`half of 900` → `900/2`).
 * → NOTE: a copy of the fractions in `variables/note-syntax/words.ts`; a fraction added there goes out as its
 *   value until it is added here.
 */
const fractionWords: ReadonlyMap<string, number> = new Map([
	['words: half of', 2],
	['words: a half of', 2],
	['words: a third of', 3],
	['words: one third of', 3],
	['words: a quarter of', 4],
	['words: one quarter of', 4],
	['words: a fifth of', 5]
])

/**
 * A one-language expression as Excel formula text (without `=`), or null when Excel has no formula for some
 * part of it, so the formula goes out as its value.
 *
 * @param node - the expression's tree, as the one language reads it
 * @param text - the text the tree was parsed from (its positions index it)
 * @example excelExpression(tree('-2^2'), '-2^2') // '-(2^2)'
 * @example excelExpression(tree('150 + 20%'), '150 + 20%') // '150*(1+20%)'
 */
export function excelExpression(node: Node, text: string, options: ExcelPrintOptions = {}): string | null {
	const printer = new ExcelPrinter(text, node, options)
	try {
		return printer.print(node).text
	} catch (failure) {
		if (failure instanceof NoExcelFormula) return null
		throw failure
	}
}

/** Prints one tree as Excel text (see `excelExpression`). */
class ExcelPrinter {
	constructor(
		private readonly text: string,
		private readonly root: Node,
		private readonly options: ExcelPrintOptions
	) {}

	/** A node as Excel text: as written when Sheets reads it the same, else rebuilt. */
	print(node: Node): Printed {
		// Sheets reads a bare `e` as a name, but with no range of that name it is the constant (`evaluate.ts` `namedConstant`).
		if (node.type === 'name' && node.name === 'e' && !this.options.hasNamedRange?.('e')) return { text: 'EXP(1)', level: level.primary }
		// (So is a bare `pi`, in any case, as `PI()`.)
		if (node.type === 'name' && node.name.toLowerCase() === 'pi' && !this.options.hasNamedRange?.(node.name)) return { text: 'PI()', level: level.primary }
		const written = this.text.slice(node.start, node.end)
		if (!holdsFormattedClock(node) && this.readsTheSame(node, written)) return { text: written, level: isWrapped(written) ? level.primary : nodeLevel(node) }
		return this.rebuild(node)
	}

	/** Whether Sheets reads `written` as the node's own tree, meaning the same (no `+` in it joins text). */
	private readsTheSame(node: Node, written: string): boolean {
		const parsed = parseSheetsExpression(written)
		return parsed.ok && sameTree(node, parsed.node) && !this.holdsJoin(node)
	}

	/** Whether a `+` in the tree joins text, so it must go out as `&`. */
	private holdsJoin(node: Node): boolean {
		return this.joins(node) || childNodes(node).some((child) => this.holdsJoin(child))
	}

	/**
	 * Whether a `+` joins text (rule 6), as far as that is knowable: beside a text literal that reads as no
	 * number (`"a" + 1`; `"2" + 1` is 3 in both), or at the top of a formula whose value is text.
	 */
	private joins(node: Node): boolean {
		if (node.type !== 'binary' || node.op !== '+') return false
		if (node === this.root && this.options.valueIsText) return true
		return [node.left, node.right].some((side) => side.type === 'string' && textToNumber(side.value) === null)
	}

	/** A node written in Excel's terms, its parts printed in turn. */
	private rebuild(node: Node): Printed {
		switch (node.type) {
			case 'number':
				return numberText(node.value)
			case 'string':
				return { text: textLiteral(node.value), level: level.primary }
			case 'boolean':
				return { text: node.value ? 'TRUE' : 'FALSE', level: level.primary }
			case 'error':
				return { text: node.code, level: level.primary }
			case 'empty':
				return { text: '', level: level.primary }
			case 'call':
				return this.call(node)
			case 'array':
				return { text: `{${node.rows.map((row) => row.map((element) => this.print(element).text).join(',')).join(';')}}`, level: level.primary }
			case 'unary':
				return { text: node.op + this.fit(node.operand, level.sign), level: level.sign }
			case 'percent':
				return { text: `${this.fit(node.operand, level.percent)}%`, level: level.percent }
			case 'range':
				return { text: `${this.fit(node.left, level.primary)}:${this.fit(node.right, level.primary)}`, level: level.range }
			case 'binary':
				return this.binary(node)
			case 'postfix':
				return this.postfix(node)
			case 'prefix':
				return this.prefix(node)
			case 'value':
				return dateText(node.value)
			default:
				// A reference, name, variable or `{{…}}` Sheets reads differently, a unit, a conversion, an equation.
				throw new NoExcelFormula()
		}
	}

	/** A call, by its name; `π` as `PI()` and `e` as `EXP(1)`. Any other call not written as its name has no Excel formula (`c₀`). */
	private call(node: Extract<Node, { type: 'call' }>): Printed {
		if (isFormattedClock(node)) return this.formattedClock(node)
		// A named range called as the constant is written (`pi`, `e`) wins over it (rule 8, `evaluate.ts`), and Excel reads the name.
		if (node.symbol !== undefined && this.options.hasNamedRange?.(node.symbol)) return { text: node.symbol, level: level.primary }
		const written = this.text.slice(node.start, node.end).replace(/^[\s(]+/, '')
		if (written.slice(0, node.name.length).toUpperCase() === node.name) {
			return { text: `${node.name}(${node.args.map((arg) => this.print(arg).text).join(',')})`, level: level.primary }
		}
		if (node.name === 'PI' && node.args.length === 0) return { text: 'PI()', level: level.primary }
		const [arg] = node.args
		if (node.name === 'EXP' && node.args.length === 1 && arg.type === 'number' && arg.value === 1) return { text: 'EXP(1)', level: level.primary }
		throw new NoExcelFormula()
	}

	/**
	 * `TODAY("DD-MM-YYYY")` in functions Excel has, its parts joined: `TEXT(DAY(TODAY()),"00")&"-"&…`.
	 * → NOTE: not `TEXT(TODAY(),"dd-mm-yyyy")`: Excel reads those letters in its own language, so a Danish Excel
	 *   (`dd-mm-åååå`) would show `21-12-yyyy`. Names are listed for the same reason: they stay in the language they had here.
	 * A format that isn't written there (a cell's, a value worked out) has no Excel formula.
	 */
	private formattedClock(node: Extract<Node, { type: 'call' }>): Printed {
		const [format] = node.args
		if (format.type !== 'string' || formatProblem(format.value) !== null) throw new NoExcelFormula()
		if (!format.value.trim()) return { text: `${node.name}()`, level: level.primary }
		const parts = formatParts(format.value).map((part) => {
			if ('text' in part) return textLiteral(part.text)
			const excel = excelDateParts[part.token]
			if (!excel) throw new NoExcelFormula()
			return excel()
		})
		// (One part alone may be a number, `DAY(TODAY())`: joined with nothing it's the text it is here.)
		return { text: (parts.length > 1 ? parts : ['""', ...parts]).join('&'), level: level.join }
	}

	/** An operation between two operands, its operator in Excel's spelling and brackets where Excel would group differently. */
	private binary(node: Extract<Node, { type: 'binary' }>): Printed {
		// A set fraction (`½`, `1½`, `3⁄4`) is one number in the one language: it goes out bracketed, `(1/2)`.
		const fraction = writtenFraction(this.text.slice(node.start, node.end))
		if (fraction) return { text: fractionText(fraction), level: level.primary }
		const joins = this.joins(node)
		const operator = joins ? '&' : this.operatorText(node)
		const at = binaryLevel(joins ? '&' : node.op)
		// Sheets reads every operator left to right, so only the right side needs a tighter level.
		return { text: this.fit(node.left, at) + operator + this.fit(node.right, at + 1), level: at }
	}

	/**
	 * The operator between a binary node's operands, in Excel's spelling, with the spaces written round it. A
	 * product built from words (`20% of 150`, `150 + 20%`) is a plain `*`.
	 */
	private operatorText(node: Extract<Node, { type: 'binary' }>): string {
		const fromWords = (side: Node) => side.type === 'postfix' && ['of', '+%', '-%'].includes(side.op)
		if (node.op === '*' && (fromWords(node.left) || fromWords(node.right))) return '*'

		const between = node.left.end <= node.right.start ? this.text.slice(node.left.end, node.right.start) : ''
		const symbol = between.trim()
		if (!(excelSpellings[node.op] ?? []).includes(symbol)) throw new NoExcelFormula()
		if (symbol === '') return node.op
		return between.replace(symbol, node.op)
	}

	/**
	 * An operator written after its operand: `5!` as `FACT(5)`; the `of` in `20% of 150` as nothing; a trailing
	 * percentage as the factor it multiplies by (`+ 20%` → `(1+20%)`).
	 */
	private postfix(node: Extract<Node, { type: 'postfix' }>): Printed {
		switch (node.op) {
			case 'of':
				return this.print(node.operand)
			case '+%':
			case '-%':
				return { text: `(1${node.op[0]}${this.fit(node.operand, level.percent)}%)`, level: level.primary }
			case '%':
				// (The LaTeX reader writes `20\%` so; the grammar's own `%` is a `percent` node.)
				return { text: `${this.fit(node.operand, level.percent)}%`, level: level.percent }
			case '!':
				return { text: `FACT(${this.print(node.operand).text})`, level: level.primary }
			default:
				throw new NoExcelFormula()
		}
	}

	/** An operator written before its operand: a fraction in words as a division (`half of 900` → `900/2`). Roots have none. */
	private prefix(node: Extract<Node, { type: 'prefix' }>): Printed {
		const by = fractionWords.get(node.op)
		if (by === undefined) throw new NoExcelFormula()
		return { text: `${this.fit(node.operand, level.multiply)}/${by}`, level: level.multiply }
	}

	/** A part's Excel text, bracketed when it holds together less tightly than `atLeast`. */
	private fit(node: Node, atLeast: number): string {
		const printed = this.print(node)
		return printed.level >= atLeast ? printed.text : `(${printed.text})`
	}
}

/** Whether a node is TODAY or NOW with a format, which Excel's don't take. */
const isFormattedClock = (node: Node): boolean => node.type === 'call' && (node.name === 'TODAY' || node.name === 'NOW') && node.args.length > 0

/** Whether a tree holds one, so it can't go out as written though Sheets' grammar reads it. */
const holdsFormattedClock = (node: Node): boolean => isFormattedClock(node) || childNodes(node).some(holdsFormattedClock)

/** Text as a formula writes it: in quotes, a quote in it doubled. */
const textLiteral = (text: string) => `"${text.replace(/"/g, '""')}"`

/** A name picked by its number: the names of `count` days from `first` (a Sunday, or the months' firsts), in a format's token. */
const chosenName = (number: string, count: number, day: (i: number) => Date, token: string) =>
	`CHOOSE(${number},${Array.from({ length: count }, (_, i) => textLiteral(formatDate(day(i), token))).join(',')})`
const monthName = (token: string) => chosenName('MONTH(TODAY())', 12, (i) => new Date(2026, i, 1), token)
// (4 January 2026 is a Sunday, WEEKDAY's 1.)
const weekdayName = (token: string) => chosenName('WEEKDAY(TODAY())', 7, (i) => new Date(2026, 0, 4 + i), token)
const twoDigits = (number: string) => `TEXT(${number},"00")`
const hour12 = 'MOD(HOUR(NOW())+11,12)+1'

/** What each token of a date's format (`shared/date-format.ts`) is in Excel's functions, for the moment it's calculated. */
const excelDateParts: Readonly<Record<string, () => string>> = {
	YYYY: () => 'YEAR(TODAY())',
	YY: () => 'RIGHT(YEAR(TODAY()),2)',
	MMMM: () => monthName('MMMM'),
	MMM: () => monthName('MMM'),
	MM: () => twoDigits('MONTH(TODAY())'),
	M: () => 'MONTH(TODAY())',
	DD: () => twoDigits('DAY(TODAY())'),
	D: () => 'DAY(TODAY())',
	dddd: () => weekdayName('dddd'),
	ddd: () => weekdayName('ddd'),
	HH: () => twoDigits('HOUR(NOW())'),
	H: () => 'HOUR(NOW())',
	hh: () => twoDigits(hour12),
	h: () => `(${hour12})`,
	mm: () => twoDigits('MINUTE(NOW())'),
	m: () => 'MINUTE(NOW())',
	ss: () => twoDigits('SECOND(NOW())'),
	s: () => 'SECOND(NOW())',
	A: () => 'IF(HOUR(NOW())<12,"AM","PM")',
	a: () => 'IF(HOUR(NOW())<12,"am","pm")'
}

/** A set fraction as Excel text: `(1/2)`, and `(1+1/2)` when mixed. */
function fractionText({ whole, num, den }: WrittenFraction): string {
	return `(${whole ? `${whole.value}+` : ''}${num.value}/${den.value})`
}

/** A number as Excel writes it; a negative one is a sign. A number Excel can't write (∞) has no formula. */
function numberText(value: number): Printed {
	if (!Number.isFinite(value)) throw new NoExcelFormula()
	return { text: String(value).toUpperCase(), level: value < 0 ? level.sign : level.primary }
}

/** A date as `DATE(2026,12,24)`; any other rich value (a time, a complex number, ∞…) has no formula. */
function dateText(value: unknown): Printed {
	const date = value as { kind?: string; part?: string; serial?: number }
	if (date?.kind !== 'date' || date.part !== 'date' || !Number.isInteger(date.serial)) throw new NoExcelFormula()
	const { year, month, day } = dateParts(date.serial as number)
	return { text: `DATE(${year},${month},${day})`, level: level.primary }
}

/** The level of a binary operator's Excel text. */
function binaryLevel(op: BinaryOperator): number {
	switch (op) {
		case '&':
			return level.join
		case '+':
		case '-':
			return level.add
		case '*':
		case '/':
			return level.multiply
		case '^':
			return level.power
		default:
			return level.comparison
	}
}

/** The level of a node's text when written as Sheets reads it (unbracketed). */
function nodeLevel(node: Node): number {
	switch (node.type) {
		case 'binary':
			return binaryLevel(node.op)
		case 'percent':
			return level.percent
		case 'unary':
			return level.sign
		case 'range':
			return level.range
		default:
			return level.primary
	}
}

// ─── Shared ───────────────────────────────────────────────────────────────────────────────

/** Whether a node's span is a bracketed whole, `(…)`: its brackets already keep it together. */
function isBracketed(node: Node, text: string): boolean {
	return isWrapped(text.slice(node.start, node.end))
}

/**
 * Whether formula text is one bracketed whole: its first `(` closes at its last character (`(1+2)`, not
 * `(1)+(2)`). Brackets inside text in quotes and quoted sheet names don't count.
 */
function isWrapped(text: string): boolean {
	if (!text.startsWith('(') || !text.endsWith(')')) return false
	let depth = 0
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (ch === '"' || ch === "'") {
			// Skip to the closing quote; a doubled quote is one quote inside.
			for (i++; i < text.length; i++) {
				if (text[i] !== ch) continue
				if (text[i + 1] === ch) i++
				else break
			}
			continue
		}
		if (ch === '(') depth++
		else if (ch === ')' && --depth === 0) return i === text.length - 1
	}
	return false
}

/**
 * Whether two trees are the same maths, positions aside. A sign of a percentage and a percentage of a sign are
 * the same (`-50%`: the one language groups it one way, Sheets the other, and both are -0.5). The node types
 * only the one language makes (a unit, a word, a date…) are never the same as anything Sheets reads.
 */
export function sameTree(a: Node, b: Node): boolean {
	if (a.type === 'unary' && a.operand.type === 'percent' && b.type === 'percent' && b.operand.type === 'unary') {
		return a.op === b.operand.op && sameTree(a.operand.operand, b.operand.operand)
	}
	switch (a.type) {
		case 'number':
		case 'string':
		case 'boolean':
			return b.type === a.type && b.value === a.value
		case 'error':
			return b.type === 'error' && b.code === a.code
		case 'reference':
			return b.type === 'reference' && JSON.stringify(b.ref) === JSON.stringify(a.ref)
		case 'name':
		case 'variable':
			return b.type === a.type && b.name === a.name
		case 'external':
			return b.type === 'external' && b.raw === a.raw
		case 'call':
			return b.type === 'call' && b.name === a.name && sameList(a.args, b.args)
		case 'array':
			return b.type === 'array' && b.rows.length === a.rows.length && a.rows.every((row, i) => sameList(row, b.rows[i]))
		case 'unary':
			return b.type === 'unary' && b.op === a.op && sameTree(a.operand, b.operand)
		case 'percent':
			return b.type === 'percent' && sameTree(a.operand, b.operand)
		case 'range':
		case 'equation':
			return b.type === a.type && sameTree(a.left, b.left) && sameTree(a.right, b.right)
		case 'binary':
			return b.type === 'binary' && b.op === a.op && sameTree(a.left, b.left) && sameTree(a.right, b.right)
		case 'empty':
			return b.type === 'empty'
		default:
			return false
	}
}

/** Whether two lists of trees are the same, element by element. */
function sameList(a: readonly Node[], b: readonly Node[]): boolean {
	return a.length === b.length && a.every((node, i) => sameTree(node, b[i]))
}

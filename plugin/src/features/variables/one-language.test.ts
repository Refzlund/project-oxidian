import { describe, expect, test } from 'bun:test'
import { isRich } from '../math/value'
import { type CellInputs, resultOf, workbookWith } from '../sheets/engine/workbook-fixture'
import { isCellError } from '../sheets/model'
import { evaluateNote, type NoteContext } from './evaluate'
import type { Result } from './expression'
import { scan } from './scan'

/*
	──────────────────────────────
	     One maths language: the oracle
	──────────────────────────────
	Every example of the census in `Tasks/One maths language.md` (rules 1–27 and "What already agrees"),
	run through the real engine in the forms it lists, each form asserting the ONE answer the rule states.
	Written from the census, not from the code that carries it out: that independence is the point.

	Which forms a row runs in (`formsOf`): the ones it lists, by default the note forms and the cell forms
	(`noteForms`, `cellForms`); `plain` and `cell typed` only where it lists them; and LaTeX (`latex`) where it
	lists it or gives its LaTeX spelling (`Row.latex`, as every rule 3 and rule 4 row does: LaTeX spells `%` `\%`).

	A test is named `rule N · form · text`. A name ending in `· unchanged` is a form whose answer the census
	says is already the rule's today, so it passes before the change as well as after; every other test of
	a rule the change alters fails until the change lands.

	→ KEY: representations live in ONE place each. A value is compared through `normalise`, an error through
	  `expectError`, rule 3's message through `expectErrorNaming`, and rule 16's reason through
	  `expectRefusedWithReason`. Adapt those, never a row, when a representation changes.
	→ GOTCHA: `{{$v = …}}` is not run for a text with a `$` right after a non-space (`IF($a = 3, …)`): Obsidian
	  reads `$v = IF($` as inline LaTeX, so that brace is never one, in any language.
	→ NOTE: `==` equations (What already agrees) are left out: SOLVE and the like answer through the maths
	  jobs, which a synchronous `evaluateNote` does not run.
*/

// ─── Forms ────────────────────────────────────────────────────────────────────

/**
 * Every way a text is written. `calculation`: the text then ` =` on its own line; `formula`: `=` then the
 * text; `bold`: `**$v = TEXT**`; `bold =`: `**$v = =TEXT**`; `plain`: `$v = TEXT` filling a line; `{{=}}`
 * and `{{$v =}}`: the braces; `cell =X`, `cell X =`, `cell $v =X`: a spreadsheet cell so typed; `cell typed`:
 * the text typed into a cell as it is; `latex`: `$TEXT$ =`.
 */
const forms = ['calculation', 'formula', 'bold', 'bold =', 'plain', '{{=}}', '{{$v =}}', 'cell =X', 'cell X =', 'cell $v =X', 'cell typed', 'latex'] as const

/** One way a text is written (see `forms`). */
type Form = (typeof forms)[number]

/** The note forms run by default: every note form the census measured but `plain` and `latex`. */
const noteForms: Form[] = ['calculation', 'formula', 'bold', 'bold =', '{{=}}', '{{$v =}}']

/** The cell forms run by default (the census's `=X`, `X =` and named cell). */
const cellForms: Form[] = ['cell =X', 'cell X =', 'cell $v =X']

/** Every form that reads maths: the note forms, a plain assignment, the cell forms and LaTeX. */
const everyForm: Form[] = [...noteForms, 'plain', ...cellForms, 'latex']

/** The census's "calculation" side: note maths, whose answers today are the calculation's. */
const calculationSide: Form[] = ['calculation', 'bold', 'plain']

/**
 * The census's "formula" side: Sheets' rules, whose answers today are the formula's. Without `cell X =`:
 * a cell finds `X =` by the note's rules (rule 26), so today it is a formula only where a calculation
 * reads the text, and it is never counted unchanged by default.
 */
const formulaSide: Form[] = ['formula', 'bold =', '{{=}}', '{{$v =}}', 'cell =X', 'cell $v =X']

/** The note's variables every row may use, assigned above the text. */
const noteSetup = ['**$list = {1, 2, 3}**', '**$a = 3**']

/** The same variables as named cells, far from A1 so a spill from A1 never meets them. */
const cellSetup: CellInputs = { Z50: '$list ={1, 2, 3}', Z60: '$a =3' }

/** The context of a note with nothing outside it: every reference elsewhere is missing. */
const context: NoteContext = { external: () => ({ error: 'No such' }), isThisNote: () => false }

// ─── Outcomes and expectations ────────────────────────────────────────────────

/** What one form of a text gave: no answer asked for, a value, or an error with its reason and code. */
type Outcome = { kind: 'none' } | { kind: 'value'; value: unknown } | { kind: 'error'; message: string; code?: string }

/** A Sheets error code, as the census's rule 23 names them. */
type Code = '#DIV/0!' | '#VALUE!' | '#NUM!' | '#NAME?' | '#N/A' | '#REF!' | '#ERROR!'

/**
 * What a row expects of a form: a value (compared through `normalise`), no answer at all, an error (of a
 * code where the rule fixes one), an error whose reason names a text (rule 3), or no number and a reason
 * (rule 16).
 */
type Expect =
	| { value: unknown }
	| { none: true }
	| { error: Code | null }
	| { errorNaming: string }
	| { refusedWithReason: string }

/** One census example. */
interface Row {
	/** The census rule, or `agrees` for "What already agrees". */
	rule: string
	/** The text, written in each form. */
	text: string
	/** The one answer every form must give, unless `byForm` says otherwise for that form. */
	expect: Expect
	/** The forms it runs in; `noteForms` and `cellForms` by default. */
	forms?: Form[]
	/** A form-specific answer, where the census states an exception. */
	byForm?: Partial<Record<Form, Expect>>
	/** The forms whose answer the census says is already the rule's today. */
	unchanged?: Form[]
	/** More lines above the text in a note (after `noteSetup`). */
	note?: string[]
	/** More cells beside the tested one (with `cellSetup`). */
	cells?: CellInputs
	/** Where the expected answer or form is my reading rather than the census's words. */
	inferred?: string
	/**
	 * The text as LaTeX writes it, where that differs (`150 + 20\%`: LaTeX spells `%` as `\%`). Given, the row runs
	 * in the `latex` form too, with this text, expecting the same answer (`byForm` aside).
	 */
	latex?: string
}

/** A value expectation. */
const is = (value: unknown): Expect => ({ value })
/** No answer: the text asks for none (rule 24), or isn't maths there (rule 15). */
const none: Expect = { none: true }
/** An error, of `code` when the rule fixes it. */
const error = (code: Code | null = null): Expect => ({ error: code })

/** A date as `normalise` writes one: its serial number (days since 1899-12-30). */
const date = (serial: number) => ({ date: serial })
/** A complex number as `normalise` writes one. */
const complex = (re: number, im: number) => ({ complex: { re, im } })
/** A quantity as `normalise` writes one. */
const quantity = (amount: number, unit: string) => ({ quantity: amount, unit })
/** An error value inside an array (or a cell), as `normalise` writes one. */
const cellError = (code: Code) => ({ error: code })

/**
 * @description One comparable shape for a value from a note (JS values, rich values) or a cell (`CellValue`),
 * so a representation is adjusted here, once. Numbers keep 12 significant digits (and a tiny one is 0);
 * an exact number becomes its float; a date is its serial; a 1-D list is one row.
 * @param value - a note's answer value, a cell's value or spill, or an expectation (left as it is when
 * already normal)
 */
function normalise(value: unknown): unknown {
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) return value > 0 ? '∞' : '-∞'
		return Math.abs(value) < 1e-12 ? 0 : Number(value.toPrecision(12))
	}
	if (typeof value === 'bigint') return Number(value)
	if (Array.isArray(value)) {
		const rows = value.every(Array.isArray) ? value : [value]
		return rows.map((row: unknown[]) => row.map(normalise))
	}
	if (isCellError(value)) return { error: value.error }
	if (isRich(value)) {
		switch (value.kind) {
			case 'exact':
				return normalise(Number(value.num) / Number(value.den))
			case 'complex':
				return { complex: { re: normalise(value.re), im: normalise(value.im) } }
			case 'quantity':
				return { quantity: normalise(value.value), unit: value.unit }
			case 'date':
				return { date: normalise(value.serial) }
			case 'interval':
				return { interval: { lo: normalise(value.lo), hi: normalise(value.hi), loOpen: value.loOpen, hiOpen: value.hiOpen } }
			case 'solutions':
				return { solutions: value.items.map(normalise) }
			case 'expression':
				return { expression: true }
		}
	}
	if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, normalise(inner)]))
	return value
}

/**
 * @description Asserts `outcome` is the value `expected`. In a cell a date may also be its serial number,
 * since the census's rule 20 lets a cell show a date by its date format rather than hold a date value.
 * @param form - which form gave the outcome
 */
function expectValue(outcome: Outcome, expected: unknown, form: Form): void {
	const wanted = normalise(expected)
	if (outcome.kind !== 'value') throw new Error(`Expected the value ${JSON.stringify(wanted)}, got ${inWords(outcome)}`)
	const got = normalise(outcome.value)
	const dateInCell = form.startsWith('cell') && typeof got === 'number' && wanted !== null && typeof wanted === 'object' && 'date' in wanted
	expect(dateInCell ? { date: got } : got).toEqual(wanted)
}

/**
 * @description Asserts `outcome` is an error, of `code` when given. A note's error carries its code as
 * `code` (rule 23); a cell's error is the code itself.
 */
function expectError(outcome: Outcome, code: Code | null): void {
	if (outcome.kind !== 'error') throw new Error(`Expected an error${code ? ` ${code}` : ''}, got ${inWords(outcome)}`)
	if (code) expect(outcome.code).toBe(code)
}

/**
 * @description Rule 3: `10 % 3` is no maths, with an error whose reason names the function to write
 * instead. Adapt this one helper if the reason is worded differently.
 * @param named - the text the reason must hold, as `MOD(10, 3)`
 */
function expectErrorNaming(outcome: Outcome, named: string): void {
	expectError(outcome, null)
	if (outcome.kind === 'error') expect(outcome.message).toContain(named)
}

/**
 * @description Rule 16: a calculation never starts straight after `1,` or `1.`, so the line gets no
 * number, and it "shows why". The census doesn't fix how the reason surfaces; this reads it as an error
 * answer whose reason holds `hint` (`1.5`, `1000`). Adapt this one helper to where the reason appears.
 */
function expectRefusedWithReason(outcome: Outcome, hint: string): void {
	expect(outcome.kind).toBe('error')
	if (outcome.kind === 'error') expect(outcome.message).toContain(hint)
}

/** An outcome in words, for a failure's message. */
function inWords(outcome: Outcome): string {
	if (outcome.kind === 'none') return 'no answer'
	if (outcome.kind === 'error') return `the error ${outcome.code ?? '(no code)'} "${outcome.message}"`
	return `the value ${JSON.stringify(normalise(outcome.value))}`
}

/**
 * @description Asserts `outcome` meets `expected`.
 * @param form - which form gave the outcome (a cell may hold a date as its serial)
 */
function check(outcome: Outcome, expected: Expect, form: Form): void {
	if ('value' in expected) return expectValue(outcome, expected.value, form)
	if ('none' in expected) return void expect(inWords(outcome)).toBe('no answer')
	if ('error' in expected) return expectError(outcome, expected.error)
	if ('errorNaming' in expected) return expectErrorNaming(outcome, expected.errorNaming)
	const isNumber = outcome.kind === 'value' && typeof normalise(outcome.value) === 'number'
	expect(isNumber ? inWords(outcome) : 'no number').toBe('no number')
	expectRefusedWithReason(outcome, expected.refusedWithReason)
}

// ─── Running a form ───────────────────────────────────────────────────────────

/** A note's Result as an outcome. */
function fromResult(result: Result): Outcome {
	if ('value' in result) return { kind: 'value', value: result.value }
	const code = (result as { code?: string }).code
	return code === undefined ? { kind: 'error', message: result.error } : { kind: 'error', message: result.error, code }
}

/** A cell's value or spill as an outcome. */
function fromCell(value: unknown): Outcome {
	if (isCellError(value)) return { kind: 'error', message: value.message ?? '', code: value.error }
	return { kind: 'value', value }
}

/** The line a note form writes for `text`. */
function noteLine(form: Form, text: string): string {
	switch (form) {
		case 'calculation':
			return `${text} =`
		case 'formula':
			return `=${text}`
		case 'bold':
			return `**$v = ${text}**`
		case 'bold =':
			return `**$v = =${text}**`
		case 'plain':
			return `$v = ${text}`
		case '{{=}}':
			return `{{=${text}}}`
		case '{{$v =}}':
			return `{{$v = ${text}}}`
		case 'latex':
			return `$${text}$ =`
		default:
			throw new Error(`Not a note form: ${form}`)
	}
}

/** What a cell form types into the tested cell for `text`. */
function cellInput(form: Form, text: string): string {
	switch (form) {
		case 'cell =X':
			return `=${text}`
		case 'cell X =':
			return `${text} =`
		case 'cell $v =X':
			return `$v =${text}`
		case 'cell typed':
			return text
		default:
			throw new Error(`Not a cell form: ${form}`)
	}
}

/**
 * @description What a note gives for `text` written in `form` on its last line, below the variables:
 * the answer asked for on that line (calculation, formula, LaTeX), the value assigned to `$v` there
 * (assignments), or the brace's value there. Several on the line: the last.
 */
function inNote(form: Form, row: Row): Outcome {
	const line = noteLine(form, form === 'latex' ? (row.latex ?? row.text) : row.text)
	const note = [...noteSetup, ...(row.note ?? []), line].join('\n')
	const lineStart = note.length - line.length
	const found = scan(note)
	const evaluation = evaluateNote(found, context)

	if (form === 'calculation' || form === 'formula' || form === 'latex') {
		const answer = evaluation.answers.filter(({ query }) => query.start >= lineStart).at(-1)
		return answer ? fromResult(answer.result) : { kind: 'none' }
	}
	if (form === '{{=}}' || form === '{{$v =}}') {
		const brace = found.references.filter(({ start }) => start >= lineStart).at(-1)
		return brace ? fromResult(evaluation.resolve(brace.target, brace.end)) : { kind: 'none' }
	}
	const assignment = evaluation.assignments.filter(({ name, start }) => name === 'v' && start >= lineStart).at(-1)
	return assignment ? fromResult(assignment.result) : { kind: 'none' }
}

/** What cell A1 holds when `text` is typed into it in `form`, beside the variables' named cells. */
function inCell(form: Form, row: Row): Outcome {
	const book = workbookWith({ ...cellSetup, ...row.cells, A1: cellInput(form, row.text) }, { sheets: ['Sheet 2'] })
	return fromCell(resultOf(book, 'A1'))
}

/** The forms a row runs in: its own, or every default form `{{$v = …}}` can take (see the banner). */
function formsOf(row: Row): Form[] {
	const listed = row.forms ?? [...noteForms, ...cellForms]
	const chosen = row.latex !== undefined && !listed.includes('latex') ? [...listed, 'latex' as const] : listed
	const opensLatex = /\S\$/.test(row.text)
	return opensLatex ? chosen.filter((form) => form !== '{{$v =}}') : chosen
}

// ─── The census ───────────────────────────────────────────────────────────────

/** Only the forms that ask for an answer in a note. */
const asking: Form[] = ['calculation', 'formula']

const rows: Row[] = [
	// 1. A minus before a power: -4 everywhere; a sign binds looser than ^, tighter than * and /.
	{ rule: '1', text: '-2^2', expect: is(-4), unchanged: calculationSide },
	{ rule: '1', text: '-2^-2', expect: is(-0.25), unchanged: calculationSide },
	{ rule: '1', text: '-8^(1/3)', expect: is(-2), unchanged: calculationSide },
	{ rule: '1', text: '2^-1', expect: is(0.5), unchanged: [...calculationSide, ...formulaSide] },
	{ rule: '1', text: '2 * -2^2', expect: is(-8), inferred: 'the sign binds looser than ^: 2 * -(2^2)' },

	// 2. Powers in a row: right to left.
	{ rule: '2', text: '2^3^2', expect: is(512), unchanged: calculationSide },

	// 3. % is percent everywhere, binding tighter than ^; the remainder is MOD.
	{ rule: '3', text: '50%', latex: '50\\%', expect: is(0.5), forms: [...noteForms.filter((form) => !asking.includes(form)), ...cellForms], unchanged: ['bold =', '{{=}}', '{{$v =}}', 'cell =X', 'cell $v =X'] },
	{ rule: '3', text: '10 % 3', latex: '10\\%3', expect: { errorNaming: 'MOD(10, 3)' } },
	{ rule: '3', text: '10% + 1', latex: '10\\% + 1', expect: is(1.1), unchanged: formulaSide },
	{ rule: '3', text: '(1+2)%', latex: '(1+2)\\%', expect: is(0.03), unchanged: formulaSide },
	{ rule: '3', text: '$a%3', latex: '\\$a\\%3', expect: error(), inferred: 'like 10 % 3, a % between two values is no maths: an error, not 0' },
	{ rule: '3', text: '50%^2', latex: '50\\%^2', expect: is(0.25), inferred: '% binds tighter than ^: (50%)^2' },
	{ rule: '3', text: '20% of 150', latex: '20\\% \\text{ of } 150', expect: is(30), unchanged: calculationSide },

	// 4. A trailing lone percentage after + or - takes that share; anywhere else % only divides by 100.
	{ rule: '4', text: '150 + 20%', latex: '150 + 20\\%', expect: is(180), unchanged: calculationSide },
	{ rule: '4', text: '150 - 20%', latex: '150 - 20\\%', expect: is(120), unchanged: calculationSide },
	{ rule: '4', text: '150 + 20% + 5', latex: '150 + 20\\% + 5', expect: is(155.2), unchanged: formulaSide },
	{ rule: '4', text: '(150 + 20%)', latex: '(150 + 20\\%)', expect: is(150.2), unchanged: formulaSide },
	{ rule: '4', text: '150 + (20%)', latex: '150 + (20\\%)', expect: is(150.2), unchanged: formulaSide },
	{ rule: '4', text: 'SUM(150 + 20%)', latex: '\\operatorname{SUM}(150 + 20\\%)', expect: is(150.2), unchanged: formulaSide },
	{ rule: '4', text: '$a + 50%', latex: '\\$a + 50\\%', expect: is(4.5), inferred: 'a variable before the trailing percentage: 3 and half of it' },

	// 5. & joins everywhere, looser than + and -, tighter than the comparisons.
	{ rule: '5', text: '"a" & "b"', expect: is('ab'), unchanged: formulaSide },
	{ rule: '5', text: '1 + 2 & 3', expect: is('33'), unchanged: formulaSide },
	{ rule: '5', text: '1 & 2 + 3', expect: is('15'), unchanged: formulaSide },
	{ rule: '5', text: '"a" & "b" <> "ab"', expect: is(false), unchanged: formulaSide, inferred: '& binds tighter than <>' },

	// 6. + joins text only where Sheets gives an error; text Sheets reads as a number is added.
	{ rule: '6', text: '"a" + "b"', expect: is('ab'), unchanged: calculationSide },
	{ rule: '6', text: '"" + 1', expect: is(1), unchanged: formulaSide },
	{ rule: '6', text: '"2026-12-24" + 1', expect: is(46381), unchanged: formulaSide },
	{ rule: '6', text: '"1,000" + 1', expect: is(1001), unchanged: formulaSide },
	{ rule: '6', text: '"$5" + 1', expect: is(6), unchanged: formulaSide },
	{ rule: '6', text: '"50%" * 2', expect: is(1), unchanged: formulaSide },
	{ rule: '6', text: '1/3 + "x"', expect: is('0.333333333333333x'), inferred: 'the census writes this as 1/3 + "" (see the report): a number joined by + is written with 15 digits, as & writes it' },
	{ rule: '6', text: '"x" + $list', expect: is([['x1', 'x2', 'x3']]) },

	// 7. = compares inside brackets everywhere, and at the top level only after a leading =.
	{ rule: '7', text: 'IF($a = 3, "yes", "no")', expect: is('yes'), unchanged: formulaSide },
	{ rule: '7', text: '($a = 3)', expect: is(true), unchanged: formulaSide },
	{ rule: '7', text: '$a=3', expect: is(true), forms: ['formula', 'bold =', '{{=}}', 'cell =X'], unchanged: ['formula', 'bold =', '{{=}}', 'cell =X'] },

	// 8. Maths written as on paper, read everywhere.
	{ rule: '8', text: '3 ≠ 4', expect: is(true), unchanged: calculationSide },
	{ rule: '8', text: '3 ≥ 4', expect: is(false), unchanged: calculationSide },
	{ rule: '8', text: '3 ≤ 4', expect: is(true), unchanged: calculationSide },
	{ rule: '8', text: '2 × 3', expect: is(6), unchanged: calculationSide },
	{ rule: '8', text: '2 · 3', expect: is(6), unchanged: calculationSide },
	{ rule: '8', text: '6 ÷ 3', expect: is(2), unchanged: calculationSide },
	{ rule: '8', text: '5 − 2', expect: is(3), unchanged: calculationSide },
	{ rule: '8', text: '√16', expect: is(4), unchanged: calculationSide },
	{ rule: '8', text: '∛27', expect: is(3), unchanged: calculationSide },
	{ rule: '8', text: '∜16', expect: is(2), unchanged: calculationSide },
	{ rule: '8', text: 'π * 2', expect: is(2 * Math.PI), unchanged: calculationSide },
	{ rule: '8', text: '2 * e', expect: is(2 * Math.E), unchanged: calculationSide },
	{ rule: '8', text: '5!', expect: is(120), unchanged: calculationSide },
	{ rule: '8', text: '3²', expect: is(9), unchanged: calculationSide },
	{ rule: '8', text: '1 ± 1', expect: is([[2, 0]]), unchanged: calculationSide, inferred: 'the answer a calculation gives today, a row of the two values' },
	{ rule: '8', text: '2 $a', expect: is(6), unchanged: calculationSide },
	{ rule: '8', text: '3($a + 1)', expect: is(12), unchanged: calculationSide },
	{ rule: '8', text: '2π', expect: is(2 * Math.PI), unchanged: calculationSide },
	{ rule: '8', text: 'half of 900', expect: is(450), unchanged: calculationSide },
	{ rule: '8', text: 'c₀ * 2', expect: is(quantity(599584916, 'm/s')), unchanged: calculationSide, inferred: 'c₀ is the speed of light as a quantity in m/s, as a calculation reads it today' },
	// Set fractions (Arthur, 2026-12-13: "It IS just a set fraction"), read as a bracketed `(1/2)` in every form.
	{ rule: '8', text: '½ * 6', expect: is(3), forms: everyForm },
	{ rule: '8', text: '2^½', expect: is(Math.SQRT2), forms: everyForm },
	{ rule: '8', text: '½ + ⅓', expect: is(5 / 6), forms: everyForm },
	{ rule: '8', text: 'EXACTLY(½ + ⅓)', expect: is(5 / 6), forms: everyForm },
	{ rule: '8', text: '1½ * 2', expect: is(3), forms: everyForm },
	{ rule: '8', text: '-1½', expect: is(-1.5), forms: everyForm },
	{ rule: '8', text: '3 ½ * 2', expect: is(7), forms: everyForm, inferred: 'a whole number, spaces, then a one-character fraction is the mixed number, as recipes write it (fractions.ts)' },
	{ rule: '8', text: '3⁄4 * 4', expect: is(3), forms: everyForm },
	{ rule: '8', text: '¹⁄₂ * 4', expect: is(2), forms: everyForm },
	{ rule: '8', text: '↉ + 1', expect: is(1), forms: everyForm },
	{ rule: '8', text: '½²', expect: is(0.25), forms: [...noteForms, 'plain', ...cellForms] },
	{ rule: '8', text: '2¾ cups in mL', expect: is(quantity(650.617650375, 'mL')), forms: [...noteForms, 'plain', ...cellForms] },
	{ rule: '8', text: '1\\frac{1}{2} \\cdot 2', expect: is(3), forms: ['latex'], inferred: 'a whole number straight before a fraction of whole numbers is a mixed number, as 1½ is' },
	{ rule: '8', text: '1\\tfrac12', expect: is(1.5), forms: ['latex'] },
	{ rule: '8', text: '1 \\cdot \\frac12', expect: is(0.5), forms: ['latex'], unchanged: ['latex'] },
	{ rule: '8', text: '½', expect: is('½'), forms: ['cell typed'], unchanged: ['cell typed'], inferred: 'typed into a cell without =, a value as Sheets reads it: text' },

	// 9. Units, dates, times, money, complex numbers and ∞, read everywhere.
	{ rule: '9', text: '5 km in mi', expect: is(quantity(3.10685596118667, 'mi')), unchanged: calculationSide },
	{ rule: '9', text: '2026-12-24 + 1', expect: is(date(46381)), unchanged: calculationSide },
	{ rule: '9', text: '2026-12-24 - DATE(2026, 12, 12)', expect: is(12), unchanged: calculationSide, inferred: 'the census measured 2026-12-24 - TODAY() as 12 on 2026-12-12; written here with the DATE of that day, as TODAY() moves' },
	{ rule: '9', text: '15:00 CET in PST', expect: is({ date: 0.25 }), unchanged: calculationSide, inferred: 'a time of day as its serial fraction; its zone (PST) is not compared' },
	{ rule: '9', text: '$5 * 2', expect: is(quantity(10, 'USD')), unchanged: calculationSide, inferred: 'money as a quantity in USD, as a calculation reads it today' },
	{ rule: '9', text: '3i + 1', expect: is(complex(1, 3)), unchanged: calculationSide },
	{ rule: '9', text: '∞ > 5', expect: is(true), unchanged: calculationSide },
	{ rule: '9', text: '5 km', expect: is('5 km'), forms: ['cell typed'], unchanged: ['cell typed'] },

	// 10. Sheets' "…" everywhere ("" is a quote, \ is ordinary); '…' is text too unless ! follows.
	{ rule: '10', text: 'LEN("a""b")', expect: is(3), unchanged: formulaSide },
	{ rule: '10', text: 'LEN("C:\\")', expect: is(3), unchanged: formulaSide },
	// (A cell typed starting with `'` keeps its input as text, as in Sheets: that is typing, not the language.)
	{ rule: '10', text: "'a' & 'b'", expect: is('ab'), byForm: { 'cell X =': is("a' & 'b' =") } },
	{ rule: '10', text: "LEN('it''s')", expect: is(4) },

	// 11. Error values written out, read everywhere.
	{ rule: '11', text: '1 + #N/A', expect: error('#N/A'), unchanged: ['cell =X', 'cell $v =X'] },
	{ rule: '11', text: 'ISNA(#N/A)', expect: is(true), unchanged: formulaSide },

	// 12. Empty arguments are blank.
	{ rule: '12', text: 'IF(FALSE,,2)', expect: is(2), unchanged: formulaSide },
	{ rule: '12', text: 'ROUND(2.5,)', expect: is(3), unchanged: formulaSide },

	// 13. A number ending in a point.
	// A line starting `5. ` is a numbered list item in Markdown (and a cell finds `X =` by the note's rule), so the
	// calculation there is `+ 1` alone; `1 + 5.` shows `5.` read as 5 in every form.
	{ rule: '13', text: '5. + 1', expect: is(6), unchanged: formulaSide, byForm: { calculation: none, 'cell X =': is('5. + 1 =') } },
	{ rule: '13', text: '1 + 5.', expect: is(6), unchanged: formulaSide },

	// 14. A name shaped like a cell: the variable in a note, the cell in a sheet.
	{
		rule: '14',
		text: '$Q1 + 1',
		expect: is(5),
		byForm: { 'cell =X': is(11), 'cell X =': is(11), 'cell $v =X': is(11) },
		note: ['**$Q1 = 4**'],
		cells: { Q1: '10' },
		unchanged: [...calculationSide, ...cellForms]
	},
	{
		rule: '14',
		text: '$x1 + $x2',
		expect: is(3),
		byForm: { 'cell =X': is(30), 'cell X =': is(30), 'cell $v =X': is(30) },
		note: ['**$x1 = 1**', '**$x2 = 2**'],
		cells: { X1: '10', X2: '20' },
		unchanged: [...calculationSide, ...cellForms]
	},

	// 15. Cells, ranges and sheets: Sheets' meaning in a cell; in a note a bare A1 or word makes the text prose.
	{ rule: '15', text: 'A1 + 1', expect: none, forms: asking, unchanged: asking },
	{ rule: '15', text: 'B2', expect: none, forms: asking, unchanged: asking },
	{ rule: '15', text: 'foo + 1', expect: none, forms: asking, unchanged: asking },
	{ rule: '15', text: 'SUM(Z1:Z3)', expect: is(6), forms: cellForms, cells: { Z1: '1', Z2: '2', Z3: '3' }, unchanged: ['cell =X', 'cell $v =X'] },
	{ rule: '15', text: "'Sheet 2'!A1 + 1", expect: is(8), forms: cellForms, cells: { 'Sheet 2!A1': '7' }, unchanged: ['cell =X', 'cell $v =X'], byForm: { 'cell X =': is("Sheet 2'!A1 + 1 =") } },
	{ rule: '15', text: "1 + 'Sheet 2'!A1", expect: is(8), forms: cellForms, cells: { 'Sheet 2!A1': '7' }, unchanged: ['cell =X', 'cell $v =X'] },

	// 16. No separators inside maths: a calculation never starts straight after `1,` or `1.`.
	{ rule: '16', text: '1,5 + 1', expect: { refusedWithReason: '1.5' }, forms: ['calculation', '{{=}}', ...cellForms] },
	{ rule: '16', text: '1,000 + 1', expect: { refusedWithReason: '1000' }, forms: ['calculation', '{{=}}', ...cellForms] },
	{ rule: '16', text: '1,000', expect: is(1000), forms: ['cell typed'], unchanged: ['cell typed'] },

	// 17. LaTeX: a power on a power is an error that says how to write it.
	{ rule: '17', text: '2^3^2', expect: { errorNaming: '2^{3^2}' }, forms: ['latex'] },
	{ rule: '17', text: '2^{3^2}', expect: is(512), forms: ['latex'], unchanged: ['latex'] },
	{ rule: '17', text: '-2^2', expect: is(-4), forms: ['latex'], unchanged: ['latex'] },
	{ rule: '17', text: '150 + 20\\%', expect: is(180), forms: ['latex'], unchanged: ['latex'] },

	// 18. Text and a number compare as in Sheets.
	{ rule: '18', text: '"5" <> 5', expect: is(true), unchanged: formulaSide },
	{ rule: '18', text: '"5" < 6', expect: is(false), unchanged: formulaSide },

	// 19. A list compares element by element.
	{ rule: '19', text: '$list < 5', expect: is([[true, true, true]]), unchanged: formulaSide },

	// 20. Functions that give a date give a date everywhere.
	{ rule: '20', text: 'DATE(2026, 12, 24) + 1', expect: is(date(46381)), unchanged: [...calculationSide, ...cellForms] },
	{ rule: '20', text: 'DATE(2026, 12, 25) - DATE(2026, 12, 24)', expect: is(1), unchanged: [...calculationSide, ...formulaSide], inferred: 'a date minus a date is days, a plain number' },

	// 21. Functions that give a complex number give one everywhere; text is still read as an argument.
	{ rule: '21', text: 'IMSUM("1+2i", "3+i")', expect: is(complex(4, 3)), unchanged: calculationSide },
	{ rule: '21', text: 'IMSQRT("-4")', expect: is(complex(0, 2)), unchanged: calculationSide },
	{ rule: '21', text: 'IMREAL("3+4i")', expect: is(3), unchanged: [...calculationSide, ...formulaSide] },

	// 22. Functions that give ∞ give ∞ everywhere; the texts "inf" and "∞" are still read as arguments.
	{ rule: '22', text: 'INTERVAL(2, "inf", FALSE, TRUE)', expect: is({ interval: { lo: 2, hi: Infinity, loOpen: false, hiOpen: true } }), unchanged: [...calculationSide, ...cellForms], inferred: 'INTERVAL is the function whose open end the census says shows quoted in a cell' },

	// 23. Every error is one of Sheets' codes and keeps it through functions.
	{ rule: '23', text: 'ERROR.TYPE(2^1024)', expect: is(6), unchanged: formulaSide },
	{ rule: '23', text: 'ERROR.TYPE(SQRT(-1))', expect: is(6), unchanged: formulaSide },
	{ rule: '23', text: 'ERROR.TYPE($nope)', expect: is(5), unchanged: formulaSide },
	// Decision 6 (`+` also joins text, where Sheets errs) makes `1 + "x"` the text 1x, no error, so ERROR.TYPE has
	// none to type: #N/A, as for any value. The census's rule 23 lists it among the errors a calculation loses;
	// rule 6 is the later, more specific one.
	{ rule: '23', text: 'ERROR.TYPE(1 + "x")', expect: error('#N/A'), inferred: 'rule 6 over rule 23' },
	{ rule: '23', text: '1/0', expect: error('#DIV/0!'), unchanged: cellForms, inferred: 'the code a division by zero has in Sheets' },
	{ rule: '23', text: '$nope + 1', expect: error('#NAME?'), unchanged: cellForms, inferred: 'the code ERROR.TYPE($nope) = 5 names' },
	{ rule: '23', text: 'SQRT(-1)', expect: error('#NUM!'), unchanged: cellForms, inferred: 'the code ERROR.TYPE(SQRT(-1)) = 6 names' },

	// 24. A lone value asks nothing; anything with an operator, variable, reference or function asks. A cell's formula always has its value.
	{ rule: '24', text: 'TRUE', expect: none, forms: [...asking, 'cell =X', 'cell $v =X'], byForm: { 'cell =X': is(true), 'cell $v =X': is(true) }, unchanged: ['calculation', 'cell =X', 'cell $v =X'] },
	{ rule: '24', text: '4', expect: none, forms: [...asking, 'cell =X', 'cell $v =X'], byForm: { 'cell =X': is(4), 'cell $v =X': is(4) }, unchanged: [...asking, 'cell =X', 'cell $v =X'] },
	{ rule: '24', text: '{1, 2}', expect: none, forms: [...asking, 'cell =X'], byForm: { 'cell =X': is([[1, 2]]) }, unchanged: ['calculation', 'cell =X'] },
	{ rule: '24', text: '"abc"', expect: none, forms: asking, inferred: 'lone text asks nothing in either form' },
	{ rule: '24', text: '2026-12-24', expect: none, forms: asking, unchanged: ['calculation'], inferred: 'a lone date asks nothing; =2026-12-24 is no longer 1990' },
	{ rule: '24', text: '-3', expect: is(-3), forms: asking, unchanged: asking },
	{ rule: '24', text: '50%', expect: is(0.5), forms: asking, unchanged: ['formula'] },

	// 26. Every place reads the one language; typed cell values don't change.
	{ rule: '26', text: '-2^2', expect: is(-4), forms: ['cell X ='] },
	{ rule: '26', text: '50%', expect: is(0.5), forms: ['cell typed'], unchanged: ['cell typed'] },
	{ rule: '26', text: '2026-12-24', expect: is(date(46380)), forms: ['cell typed'], unchanged: ['cell typed'] },

	// 27. A saved value reads by the one language, with or without the =; quote it to keep it text.
	{ rule: '27', text: '50%', expect: is(0.5), forms: ['bold', 'plain', 'bold ='], unchanged: ['bold ='] },
	{ rule: '27', text: '2 & 3', expect: is('23'), forms: ['bold', 'plain', 'bold ='], unchanged: ['bold ='] },
	{ rule: '27', text: '#N/A', expect: error(), forms: ['bold', 'plain', 'bold ='], unchanged: ['bold ='] },
	{ rule: '27', text: '5.', expect: is(5), forms: ['bold', 'plain', 'bold ='], unchanged: ['bold ='] },
	{ rule: '27', text: '"50%"', expect: is('50%'), forms: ['bold', 'plain', 'bold ='], unchanged: ['bold', 'plain', 'bold ='] },

	// What already agrees: every form, unchanged.
	...[
		{ text: 'round(2.5)', expect: is(3) },
		{ text: 'NORM.DIST(0, 0, 1, TRUE)', expect: is(0.5) },
		{ text: 'SUM(1, 2)', expect: is(3) },
		{ text: 'SUM(1; 2)', expect: is(3) },
		{ text: '{1, 2; 3, 4} * 2', expect: is([[2, 4], [6, 8]]) },
		{ text: 'NOT(true)', expect: is(false) },
		{ text: 'IF(False, 1, 2)', expect: is(2) },
		{ text: '1 < 2', expect: is(true) },
		{ text: '2 <= 2', expect: is(true) },
		{ text: '3 > 2', expect: is(true) },
		{ text: '3 >= 4', expect: is(false) },
		{ text: '1 <> 2', expect: is(true) },
		{ text: '1e3 + 1', expect: is(1001) },
		{ text: '$a + 1', expect: is(4) },
		{ text: 'SQRT(16) + 1', expect: is(5) },
		{ text: 'MAX(1, 5, 3)', expect: is(5) }
	].map((agreed): Row => ({ rule: 'agrees', ...agreed, unchanged: [...noteForms, ...cellForms] })),
	{ rule: 'agrees', text: '{{$a}} + 1', expect: is(4), forms: ['calculation', 'formula', 'bold', 'bold ='], unchanged: ['calculation', 'formula', 'bold', 'bold ='] }
]

// ─── The tests ────────────────────────────────────────────────────────────────

/** The census rules in order, "What already agrees" last. */
const ruleOrder = [...new Set(rows.map(({ rule }) => rule))]

for (const rule of ruleOrder) {
	describe(rule === 'agrees' ? 'What already agrees' : `rule ${rule}`, () => {
		for (const row of rows.filter((each) => each.rule === rule)) {
			for (const form of formsOf(row)) {
				const expected = row.byForm?.[form] ?? row.expect
				const unchanged = row.unchanged?.includes(form) ? ' · unchanged' : ''
				const run = () => (form.startsWith('cell') ? inCell(form, row) : inNote(form, row))
				test(`rule ${row.rule} · ${form} · ${row.text}${unchanged}`, () => check(run(), expected, form))
			}
		}
	})
}

describe('the oracle itself', () => {
	test('every row names a census rule, and every form it runs in exists', () => {
		for (const row of rows) {
			expect(/^(\d+|agrees)$/.test(row.rule)).toBe(true)
			for (const form of [...formsOf(row), ...(row.unchanged ?? [])]) expect(forms).toContain(form)
		}
	})

	// A guard against a harness that reads nothing: a row's form that finds no line at all would pass every
	// `none` expectation, so the forms that must find something are shown to find it on a plain sum.
	test('each form finds its line: 1 + 1 is 2 in every form', () => {
		for (const form of forms) {
			const row: Row = { rule: 'agrees', text: '1 + 1', expect: is(2) }
			const outcome = form.startsWith('cell') ? inCell(form, row) : inNote(form, row)
			if (form === 'cell typed') expect(outcome).toEqual({ kind: 'value', value: '1 + 1' })
			else expect(normalise(outcome.kind === 'value' ? outcome.value : inWords(outcome))).toBe(2)
		}
	})
})

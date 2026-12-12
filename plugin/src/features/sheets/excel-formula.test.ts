import { describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { evaluate as noteEvaluate, type Resolver } from '../variables/expression'
import { dateValue } from '../math/value'
import { parseNoteMaths } from '../variables/note-syntax/notations'
import { evaluate, type EvalContext } from './engine/evaluate'
import type { Node } from './engine/parse'
import { emptySpreadsheet } from './model'
import { parseSheetsFormula } from './engine/sheets-formula'
import { err, rangeNumber, type Value } from './engine/values'
import { excelExpression, oneLanguageFormula } from './excel-formula'
import { importFormula } from './xlsx-input'
import { readXlsx } from './xlsx-read'
import { excelFormula, writeXlsx, type CalculatedValues } from './xlsx-write'

/** Cells for the formulas below: A1 is 100, B1 is 3. */
const cells: Record<string, number> = { A1: 100, B1: 3 }

/** A formula's value as Excel (Google Sheets' precedence) works it out, with the cells above. */
function excelValue(formula: string): unknown {
	const parsed = parseSheetsFormula(formula)
	if (!parsed.ok) return parsed.error
	const cellAt = (row: number, col: number) => cells[`${String.fromCharCode(65 + col)}${row + 1}`] ?? null
	const range: EvalContext['range'] = (sheetId, area) => ({
		kind: 'range',
		sheetId,
		range: area,
		values: [[cellAt(area.start.row ?? 0, area.start.col ?? 0)]]
	})
	const context: EvalContext = {
		sheetId: 's1',
		row: 9,
		col: 9,
		sheet: () => 's1',
		range,
		dynamicRange: range,
		isFormula: () => false,
		namedRange: () => undefined,
		variable: (name) => err('#NAME?', name),
		reference: (raw) => err('#NAME?', raw),
		now: () => new Date(),
		random: Math.random
	}
	return plain(evaluate(parsed.node, context))
}

/** A resolver for note maths without variables. */
const noVariables: Resolver = { variable: () => ({ error: 'none' }), reference: () => ({ error: 'none' }) }

/**
 * Text's value as note maths reads it today: the stand-in for the one language until it lands, as it already
 * reads signs, powers, dates and the notation the one language takes from it.
 */
function noteValue(text: string): unknown {
	const result = noteEvaluate(noteTree(text), noVariables)
	return 'value' in result ? plain(result.value as Value) : result
}

/** A value with a range unwrapped and a rich value as its number (a date as its serial), so values compare. */
function plain(value: Value): Value {
	const single = value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'range' ? value.values[0][0] : value
	const number = rangeNumber(single as never)
	return typeof number === 'number' ? Number(number.toPrecision(12)) : single
}

/** The note maths tree of `text`, which must read. */
function noteTree(text: string): Node {
	const tree = parseNoteMaths(text)
	if (!tree) throw new Error(`no note maths: ${text}`)
	return tree
}

/** `text` read as note maths and printed as Excel. */
const toExcel = (text: string) => excelExpression(noteTree(text), text)

describe('an Excel formula coming in keeps its Excel meaning in the one language', () => {
	const translations: [excel: string, oneLanguage: string][] = [
		// A sign before a power: Excel squares the -2 (rule 1).
		['=-2^2', '=(-2)^2'],
		['=-A1^2*3', '=(-A1)^2*3'],
		['=--2^2', '=(--2)^2'],
		['=-50%^2', '=(-50%)^2'],
		// Powers in a row: Excel works left to right (rule 2).
		['=2^3^2', '=(2^3)^2'],
		['=2^3^2^2', '=((2^3)^2)^2'],
		// Both at once: the brackets nest, outer opening first, inner closing first.
		['=-2^-2^2', '=((-2)^-2)^2'],
		['=-2^2^2', '=((-2)^2)^2'],
		// A trailing percentage: the one language would read A1 × 1.2 (rule 4).
		['=A1+20%', '=A1+(20%)'],
		['=A1-20%', '=A1-(20%)'],
		['=A1*2+B1%', '=A1*2+(B1%)'],
		// A subtraction shaped like a date: the one language would read the date (rule 9).
		['=2026-12-24', '=2026 - 12 - 24'],
		['=2026-12-24-A1', '=2026 - 12 - 24-A1'],
		['=SUM(2026-12-24,1)', '=SUM(2026 - 12 - 24,1)']
	]

	test.each(translations)('%s becomes %s', (excel, oneLanguage) => {
		expect(oneLanguageFormula(excel)).toBe(oneLanguage)
	})

	test('the brackets and spaces never change what Excel itself reads', () => {
		for (const [excel, oneLanguage] of translations) expect([excel, excelValue(oneLanguage)]).toEqual([excel, excelValue(excel)])
	})

	test('note maths, the one language’s reading of signs, powers and dates, gives Excel’s value for the result', () => {
		for (const excel of ['=-2^2', '=--2^2', '=2^3^2', '=2^3^2^2', '=-2^-2^2', '=-2^2^2', '=2026-12-24']) {
			const oneLanguage = oneLanguageFormula(excel) as string
			expect([excel, noteValue(oneLanguage.slice(1))]).toEqual([excel, excelValue(excel)])
		}
		// The check has teeth: read without the translation, note maths disagrees with Excel on each.
		for (const excel of ['=-2^2', '=2^3^2', '=2026-12-24']) expect(noteValue(excel.slice(1))).not.toEqual(excelValue(excel))
	})

	test('a formula both read the same way stays byte for byte', () => {
		const same = [
			'=(-2)^2',
			'=2^-1',
			'=2*-3',
			'=-2*3',
			'=50%^2',
			'=2^(3^2)',
			'=A1+20%*2',
			'=A1+20%+5',
			'=(A1+20%)',
			'=SUM(A1+20%)',
			'=2026 - 12 - 24',
			'=2026-13-45',
			'=20261-12-24',
			"='Sheet 2'!A1^2",
			'="-2^2"&"2026-12-24"',
			'=IF(A1>=B1, "yes", "no")'
		]
		for (const formula of same) expect(oneLanguageFormula(formula)).toBe(formula)
	})

	test('importing a workbook’s formula translates it after dropping Excel’s prefixes', () => {
		expect(importFormula('-2^2', new Set())).toBe('=(-2)^2')
		expect(importFormula('_xlfn.SEQUENCE(2^3^2)', new Set())).toBe('=SEQUENCE((2^3)^2)')
		expect(importFormula('A1+20%', new Set())).toBe('=A1+(20%)')
		expect(importFormula('SUM(', new Set())).toBeNull()
	})
})

describe('a one-language formula going out is written so Excel reads the same', () => {
	const translations: [oneLanguage: string, excel: string][] = [
		// Brackets where Excel would group differently (rules 1 and 2).
		['-2^2', '-(2^2)'],
		['2 × -2^2', '2 * -(2^2)'],
		['2^3^2', '2^(3^2)'],
		['2^-2^2', '2^-(2^2)'],
		// A trailing percentage as the factor it is (rule 4).
		['150 + 20%', '150*(1+20%)'],
		['150 - 20%', '150*(1-20%)'],
		['100 + 50 + 20%', '(100 + 50)*(1+20%)'],
		// Paper notation Excel has (rule 8).
		['2 × 3', '2 * 3'],
		['2·3', '2*3'],
		['2 ⋅ 3', '2 * 3'],
		['6 ÷ 2', '6 / 2'],
		['1 − 2', '1 - 2'],
		['−2 * 3', '-2 * 3'],
		['3 ≥ 2', '3 >= 2'],
		['3 ≤ 2', '3 <= 2'],
		['3 ≠ 2', '3 <> 2'],
		['π', 'PI()'],
		['2π', '2*PI()'],
		['e^2', 'EXP(1)^2'],
		['5!', 'FACT(5)'],
		['(2 + 1)!', 'FACT((2 + 1))'],
		['3²', '3^2'],
		['3⁻¹', '3^-1'],
		['2(3 + 1)', '2*(3 + 1)'],
		['20% of 150', '20%*150'],
		['half of 900', '900/2'],
		['half of 10 + 2', '(10 + 2)/2'],
		['a third of 9', '9/3'],
		// A date (rule 9) and text in single quotes (rule 10).
		['2026-12-24 + 1', 'DATE(2026,12,24) + 1'],
		[`'say "hi"' + 1`, `"say ""hi"""&1`],
		// A `+` beside text that reads as no number joins it (rule 6); `"2"` reads as 2 in both.
		['"a" + "b"', '"a"&"b"'],
		['"a" + 1 * 2', '"a"&1 * 2'],
		['"2" + 1', '"2" + 1']
	]

	test.each(translations)('%s goes out as %s', (oneLanguage, excel) => {
		expect(toExcel(oneLanguage)).toBe(excel)
	})

	test('Excel reads each the way note maths, the one language’s stand-in, works it out', () => {
		// (Today's note maths reads no `&`, and has `"a" + 1` join as the one language will.)
		const comparable = translations.filter(([text]) => !text.includes('&'))
		for (const [oneLanguage, excel] of comparable) expect([oneLanguage, excelValue(`=${excel}`)]).toEqual([oneLanguage, noteValue(oneLanguage)])
	})

	test('a formula Excel reads the same goes out byte for byte', () => {
		for (const text of ['SUM(1, 2) * 3', '2^(3^2)', '(1 + 2) * 3', '-2 * 3', 'ROUND(2.5, 0) + 1', '(-2)^2', '2^-1']) expect(toExcel(text)).toBe(text)
	})

	test('a + at the top of a formula whose value is text joins, whatever its operands', () => {
		expect(excelExpression(noteTree('$a + $b'), '$a + $b', { valueIsText: true })).toBe('$a&$b')
		expect(excelExpression(noteTree('$a + $b'), '$a + $b')).toBe('$a + $b')
		// Only the top: an inner + whose operands aren't text literals can't be told apart.
		expect(excelExpression(noteTree('($a + $b) * 2'), '($a + $b) * 2', { valueIsText: true })).toBe('($a + $b) * 2')
	})

	test('note-only maths has no Excel formula, so the formula goes out as its value', () => {
		for (const text of ['5 km', '$5', '5 km to mi', '√16', '1 ± 2', '1±2', '3i', '∞ > 1', 'c₀', '1 % 3', 'what is 2 km in m', 'half of 2 km']) {
			expect([text, toExcel(text)]).toEqual([text, null])
		}
	})

	test('the shapes the one language makes: a percent node in “20% of”, a date of a function', () => {
		// `20% of 150` as the one language will build it: a `percent`, not today's postfix `%`.
		const text = '20% of 150'
		const twenty: Node = { type: 'number', value: 20, start: 0, end: 2 }
		const tree: Node = {
			type: 'binary',
			op: '*',
			left: { type: 'percent', operand: twenty, start: 0, end: 3 },
			right: { type: 'postfix', op: 'of', operand: { type: 'number', value: 150, start: 7, end: 10 }, start: 7, end: 10 },
			start: 0,
			end: 10
		}
		expect(excelExpression(tree, text)).toBe('20%*150')
	})

	test('only a calendar date is a DATE: a time or a moment goes out as its value, even on a whole day', () => {
		const valueNode = (value: Node & { type: 'value' }) => value
		expect(excelExpression(valueNode({ type: 'value', value: dateValue(46380, 'date'), start: 0, end: 10 }), '2026-12-24')).toBe('DATE(2026,12,24)')
		expect(excelExpression(valueNode({ type: 'value', value: dateValue(0, 'time'), start: 0, end: 5 }), '00:00')).toBeNull()
		expect(excelExpression(valueNode({ type: 'value', value: dateValue(46380, 'datetime'), start: 0, end: 16 }), '2026-12-24 00:00')).toBeNull()
	})
})

describe('a cell’s formula on its way to an xlsx file', () => {
	test('a + that joins text goes out as &, whether a literal or the value says so', () => {
		expect(excelFormula('="a"+1', 1, new Map())).toBe('"a"&1')
		expect(excelFormula('=A1+B1', 1, new Map(), 'ab')).toBe('A1&B1')
		expect(excelFormula('=A1+B1', 1, new Map(), 3)).toBe('A1+B1')
	})

	test('prefixes and renamed sheets still follow a rebuilt formula', () => {
		expect(excelFormula(`="a"+'Old'!A1+SEQUENCE(2)`, 1, new Map([['Old', 'New']]))).toBe('("a"&New!A1)+_xlfn.SEQUENCE(2)')
	})

	test('∞ in a cell (a LIMIT’s answer, rule 22) goes out as the text "∞", never as a number Excel can’t hold', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '1' },
			{ sheet: 's1', cell: 'A2', input: '2' }
		]
		const infinities: CalculatedValues = { value: (_, row) => (row === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY), spillSource: () => null }
		const { bytes } = writeXlsx(spreadsheet, infinities)
		const files = unzipSync(bytes)
		expect(strFromU8(files['xl/worksheets/sheet1.xml'])).not.toContain('Infinity')
		const back = readXlsx(bytes).spreadsheet.cells.map((cell) => cell.input)
		expect(back).toEqual(['∞', '-∞'])
	})

	test('a formula that doesn’t parse goes out as its value', () => {
		expect(excelFormula('=SUM(', 1, new Map())).toBeNull()
	})
})

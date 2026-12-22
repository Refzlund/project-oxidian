import { describe, expect, test } from 'bun:test'
import { strFromU8, unzipSync } from 'fflate'
import { dateValue } from '../math/value'
import { evaluate, type EvalContext } from './engine/evaluate'
import { parseFormula, type Node } from './engine/parse'
import { Workbook } from './engine/workbook'
import { calc } from './engine/workbook-fixture'
import { sheetToCsv } from './import-export-files'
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

/** The same cells as typed input, for the one language's workbook. */
const cellInputs = Object.fromEntries(Object.entries(cells).map(([address, value]) => [address, String(value)]))

/** A formula's value as Oxidian works it out, in the one language, with the cells above. */
function oneValue(formula: string): unknown {
	const result = calc(formula, cellInputs)
	return Array.isArray(result) ? result : plain(result as Value)
}

/** A value with a range unwrapped and a rich value as its number (a date as its serial), so values compare. */
function plain(value: Value): Value {
	const single = value !== null && typeof value === 'object' && 'kind' in value && value.kind === 'range' ? value.values[0][0] : value
	const number = rangeNumber(single as never)
	return typeof number === 'number' ? Number(number.toPrecision(12)) : single
}

/** The one language's tree of `text` read as a cell's formula; positions index `=` + `text`. */
function oneTree(text: string): Node {
	const parsed = parseFormula(`=${text}`)
	if (!parsed.ok) throw new Error(`no maths: ${text}`)
	return parsed.node
}

/** `text` read as a cell's formula in the one language and printed as Excel. */
const toExcel = (text: string) => excelExpression(oneTree(text), `=${text}`)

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

	test('the one language works each translation out to Excel’s value', () => {
		for (const [excel, oneLanguage] of translations) expect([excel, oneValue(oneLanguage)]).toEqual([excel, excelValue(excel)])
		// The check has teeth: read without the translation, the one language disagrees with Excel on each rule.
		for (const excel of ['=-2^2', '=2^3^2', '=A1+20%', '=2026-12-24']) expect([excel, oneValue(excel)]).not.toEqual([excel, excelValue(excel)])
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
		['e', 'EXP(1)'],
		['(e)', 'EXP(1)'],
		['5!', 'FACT(5)'],
		['(2 + 1)!', 'FACT((2 + 1))'],
		['3²', '3^2'],
		['3⁻¹', '3^-1'],
		['2(3 + 1)', '2*(3 + 1)'],
		['20% of 150', '20%*150'],
		['half of 900', '900/2'],
		['half of 10 + 2', '(10 + 2)/2'],
		['a third of 9', '9/3'],
		// A set fraction is one number, so it goes out bracketed.
		['½ * 6', '(1/2) * 6'],
		['2^½', '2^(1/2)'],
		['6 / ¾', '6 / (3/4)'],
		['(½)', '(1/2)'],
		['½²', '(1/2)^2'],
		['1½ + 1', '(1+1/2) + 1'],
		['-1½', '-(1+1/2)'],
		['3 ½', '(3+1/2)'],
		['3⁄4 * 4', '(3/4) * 4'],
		['¹⁄₂ * 4', '(1/2) * 4'],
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

	test('Excel works each out to the one language’s value', () => {
		for (const [oneLanguage, excel] of translations) expect([oneLanguage, excelValue(`=${excel}`)]).toEqual([oneLanguage, oneValue(`=${oneLanguage}`)])
	})

	test('a formula Excel reads the same goes out byte for byte', () => {
		for (const text of ['SUM(1, 2) * 3', '2^(3^2)', '(1 + 2) * 3', '-2 * 3', 'ROUND(2.5, 0) + 1', '(-2)^2', '2^-1']) expect(toExcel(text)).toBe(text)
	})

	test('a + at the top of a formula whose value is text joins, whatever its operands', () => {
		expect(excelExpression(oneTree('$a + $b'), '=$a + $b', { valueIsText: true })).toBe('$a&$b')
		expect(excelExpression(oneTree('$a + $b'), '=$a + $b')).toBe('$a + $b')
		// Only the top: an inner + whose operands aren't text literals can't be told apart.
		expect(excelExpression(oneTree('($a + $b) * 2'), '=($a + $b) * 2', { valueIsText: true })).toBe('($a + $b) * 2')
	})

	test('note-only maths has no Excel formula, so the formula goes out as its value', () => {
		for (const text of ['5 km', '$5', '5 km to mi', '√16', '1 ± 2', '1±2', '3i', '∞ > 1', 'c₀', 'what is 2 km in m', 'half of 2 km', '½ of 150']) {
			expect([text, toExcel(text)]).toEqual([text, null])
		}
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
		expect(excelFormula('=A1+B1', 1, new Map(), { value: 'ab' })).toBe('A1&B1')
		expect(excelFormula('=A1+B1', 1, new Map(), { value: 3 })).toBe('A1+B1')
		// A bare `e` is the constant unless the workbook has a range of that name, which it then is (rule 8).
		expect(excelFormula('=e', 1, new Map())).toBe('EXP(1)')
		expect(excelFormula('=e', 1, new Map(), { hasNamedRange: (name) => name === 'e' })).toBe('e')
		// So is `e` or `pi` beside an operator (rule 8): the range's name goes out, which Excel reads as the range.
		expect(excelFormula('=2*pi', 1, new Map())).toBe('2*PI()')
		expect(excelFormula('=2*pi', 1, new Map(), { hasNamedRange: (name) => name === 'pi' })).toBe('2*pi')
		expect(excelFormula('=2*e', 1, new Map(), { hasNamedRange: (name) => name === 'e' })).toBe('2*e')
		expect(excelFormula('=pi', 1, new Map())).toBe('PI()')
		expect(excelFormula('=pi', 1, new Map(), { hasNamedRange: (name) => name === 'pi' })).toBe('pi')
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

	test('a formula the one language refuses goes out as its value', () => {
		expect(excelFormula('=SUM(', 1, new Map())).toBeNull()
		expect(excelFormula('=10 % 3', 1, new Map())).toBeNull()
	})

	test('a top-level = compares after a formula’s own =, and not in a cell asking as a note does', () => {
		expect(excelFormula('=A1=B1', 1, new Map())).toBe('A1=B1')
		expect(excelFormula('A1 + 1', 0, new Map(), { comparesAtTop: false })).toBe('A1 + 1')
		// `{{$ok = A1 = 3}}` is no maths here (#ERROR!), so it goes out as that value, not as Excel's comparison.
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '3' },
			{ sheet: 's1', cell: 'A2', input: '{{$ok = A1 = 3}}' },
			{ sheet: 's1', cell: 'A3', input: '=A1 = 3' }
		]
		const sheet = strFromU8(unzipSync(writeXlsx(spreadsheet, new Workbook(spreadsheet)).bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).not.toMatch(/<c r="A2"[^>]*><f>/)
		expect(sheet).toContain('<f>A1 = 3</f>')
	})
})

/*
	──────────────────────────────
	   Round trips, rule by rule
	──────────────────────────────
	Each translated rule of Tasks/One maths language, both ways. In: an Excel formula imported keeps Excel's value
	in Oxidian, and exported again Excel still reads that value. Out: a cell exported keeps Oxidian's value in
	Excel, and imported again Oxidian still reads that value.
*/

/** The rules whose "Excel:" line translates a formula, with formulas written each side. */
const rules: { rule: string; excel: string[]; oneLanguage: string[] }[] = [
	{ rule: '1, a sign before a power', excel: ['-2^2', '-A1^2*3', '--2^2', '-50%^2'], oneLanguage: ['-2^2', '2 * -A1^2', '--2^2', '-B1^2 + 1'] },
	{ rule: '2, powers in a row', excel: ['2^3^2', '2^3^2^2', '-2^-2^2'], oneLanguage: ['2^3^2', '2^-2^2', 'B1^2^-1'] },
	{ rule: '4, a trailing percentage', excel: ['A1+20%', 'A1-20%', 'A1*2+B1%'], oneLanguage: ['150 + 20%', 'A1 - 20%', 'A1 + B1 + 20%'] },
	{ rule: '6, + joins text', excel: ['"a"&"b"', '"2"+1'], oneLanguage: ['"a" + "b"', '"a" + 1 * 2', '"2" + 1'] },
	{
		rule: '8, maths written as on paper',
		excel: [],
		oneLanguage: ['2 × 3', '2·B1', '6 ÷ 2', '1 − 2', '3 ≥ 2', '3 ≤ 2', '3 ≠ 2', '2π', 'e^2', '5!', '3²', '2(A1 + 1)', '20% of 150', 'half of 900']
	},
	{ rule: '9, dates', excel: ['2026-12-24', '2026-12-24-A1'], oneLanguage: ['2026-12-24 + 1', '2026-12-24 - 2026-12-01'] },
	{ rule: '10, text in quotes', excel: ['"say ""hi"""&1'], oneLanguage: [`'say "hi"' & "!"`] }
]

/** A cell's formula exported as Excel text, told the cell's value as the export is. */
function exported(formula: string): string {
	const value = calc(formula, cellInputs)
	const excel = excelFormula(formula, 1, new Map(), { value: Array.isArray(value) ? null : value })
	if (excel === null) throw new Error(`no Excel formula: ${formula}`)
	return `=${excel}`
}

/** An Excel formula (with `=`) imported, as a cell's input. */
function imported(excel: string): string {
	const input = importFormula(excel.slice(1), new Set())
	if (input === null) throw new Error(`not imported: ${excel}`)
	return input
}

describe.each(rules)('rule $rule round trips', ({ excel, oneLanguage }) => {
	test.each(excel)('Excel’s =%s comes in with Excel’s value, and goes out again with it', (formula) => {
		const inExcel = excelValue(`=${formula}`)
		expect(oneValue(imported(`=${formula}`))).toEqual(inExcel)
		expect(excelValue(exported(imported(`=${formula}`)))).toEqual(inExcel)
	})

	test.each(oneLanguage)('Oxidian’s =%s goes out with its value, and comes in again with it', (formula) => {
		const inOxidian = oneValue(`=${formula}`)
		expect(excelValue(exported(`=${formula}`))).toEqual(inOxidian)
		expect(oneValue(imported(exported(`=${formula}`)))).toEqual(inOxidian)
	})
})

describe('values functions answer richly (rules 20 to 22) go out as Excel holds them', () => {
	test('a date from a function is its serial in a date format, a complex number Sheets’ text', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '=DATE(2026,12,24)' },
			{ sheet: 's1', cell: 'A2', input: '=IMSUM("1+2i","3+i")' }
		]
		const { bytes } = writeXlsx(spreadsheet, new Workbook(spreadsheet))
		const sheet = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml'])
		expect(sheet).toContain('<f>DATE(2026,12,24)</f><v>46380</v>')
		expect(sheet).toContain('<v>4+3i</v>')
		const back = new Workbook(readXlsx(bytes).spreadsheet)
		expect(plain(back.value('s1', 0, 0) as Value)).toBe(46380)
		expect(back.value('s1', 1, 0)).toEqual(new Workbook(spreadsheet).value('s1', 1, 0))
	})

	test('∞ in a CSV is the text "∞", formatted or raw, never #NUM!', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [
			{ sheet: 's1', cell: 'A1', input: '1' },
			{ sheet: 's1', cell: 'A2', input: '2' }
		]
		const infinities = {
			value: (_: string, row: number) => (row === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY),
			spillSource: () => null,
			usedRange: () => ({ start: { row: 0, col: 0 }, end: { row: 1, col: 0 } })
		}
		for (const raw of [false, true]) {
			const csv = sheetToCsv(spreadsheet, 's1', infinities, { locale: 'en-US', raw })
			expect(csv).not.toContain('#NUM!')
			expect(csv).toContain('∞')
		}
	})
})

describe('TODAY and NOW with a format, which Excel’s don’t take', () => {
	test('go out as functions Excel has, in any language of Excel', () => {
		expect(toExcel('TODAY("DD-MM-YYYY")')).toBe('TEXT(DAY(TODAY()),"00")&"-"&TEXT(MONTH(TODAY()),"00")&"-"&YEAR(TODAY())')
		expect(toExcel('LEN(TODAY("D"))')).toBe('LEN(""&DAY(TODAY()))')
		expect(toExcel('TODAY()')).toBe('TODAY()')
		expect(toExcel('TODAY("")')).toBe('TODAY()')
	})

	test('Excel works out the text shown here', () => {
		for (const format of ['DD-MM-YYYY', 'D/M/YY', 'dddd [den] D. MMMM YYYY', 'ddd D MMM', 'hh [o\'clock] A', 'h a', 'YYYY-MM-DDTHH:mm', 'D']) {
			const formula = `NOW("${format}")`
			// (Twice round a turning minute, a day even: either may be the one Excel's side read.)
			const before = oneValue(`=${formula}`)
			const excel = excelValue(`=${toExcel(formula)}`)
			expect([before, oneValue(`=${formula}`)]).toContain(excel)
		}
	})

	test('a format that isn’t written in the formula, or can’t be read, goes out as its value', () => {
		expect(toExcel('TODAY(A1)')).toBeNull()
		expect(toExcel('TODAY("dd-mm-yyyy")')).toBeNull()
	})
})

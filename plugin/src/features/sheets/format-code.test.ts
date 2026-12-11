/*
	Excel format codes, against Excel's documented outputs. Unless a row says otherwise, the expected
	text is from Microsoft's "Review guidelines for customizing a number format" and "Number format
	codes" support pages (the examples they give for each placeholder), checked by the rules they state.
	Marks are English with plain spaces, so `?` padding reads as ' '.
*/

import { describe, expect, test } from 'bun:test'
import { dayNames, monthNames } from './engine/dates'
import { Workbook } from './engine/workbook'
import { applyFormatCode, decimalCommaCodeFix, formatCodeDecimals, formatCodeShows, parseFormatCode, withFormatCodeDecimals, type FormatMarks } from './format-code'
import { emptySpreadsheet } from './model'
import { formatCellDisplay } from './number-format'

/** English marks, plain spaces, General as plain digits. */
const english: FormatMarks = { decimal: '.', group: ',', months: monthNames, days: dayNames, general: (n) => String(n), spaces: 'plain' }

/** A value shown with a code (which must parse), as text and colour. */
function show(code: string, value: number | string) {
	const parsed = parseFormatCode(code)
	if (!parsed.ok) throw new Error(`${code}: ${parsed.error}`)
	return applyFormatCode(parsed.code, value, english)
}

/** Rows of [code, value, expected text]. */
function table(name: string, rows: [string, number | string, string][]) {
	describe(name, () => {
		for (const [code, value, expected] of rows) test(`${code} with ${JSON.stringify(value)} → ${JSON.stringify(expected)}`, () => expect(show(code, value).text).toBe(expected))
	})
}

/** A date serial (days since 1899-12-30) for a UTC wall-clock time. */
const serial = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => (Date.UTC(y, mo - 1, d, h, mi, Math.floor(s), Math.round((s % 1) * 1000)) - Date.UTC(1899, 11, 30)) / 86_400_000

table('digit placeholders', [
	['####.#', 1234.59, '1234.6'],
	['#.000', 8.9, '8.900'],
	['0.#', 0.631, '0.6'],
	['#.0#', 12, '12.0'],
	['#.0#', 1234.568, '1234.57'],
	// `?` keeps a digit's room, so decimal points line up.
	['???.???', 44.398, ' 44.398'],
	['???.???', 102.65, '102.65 '],
	['???.???', 2.8, '  2.8  '],
	['00000', 123, '00123'],
	// Digits run through literal text between them (zip codes, phone numbers).
	['000-00-0000', 123456789, '123-45-6789'],
	['(###) ###-####', 5555551234, '(555) 555-1234'],
	// More digits than placeholders all go to the leftmost one.
	['0', 123456, '123456'],
	// `#` shows nothing for zero; the point always shows (Excel writes `5.` for `#.##`).
	['#', 0, ''],
	['#.##', 5, '5.'],
	// Rounding is half up on the decimal value, not the binary one (2.675 is 2.67499… in binary).
	['0.00', 2.675, '2.68'],
	// Excel's 15 significant digits: the rest print as zeros.
	['0', 1e20, '100000000000000000000'],
	['.00', 0.5, '.50'],
	['.00', 1.5, '1.50']
])

table('grouping and scaling', [
	['#,###', 12000, '12,000'],
	['#,', 12000, '12'],
	['0.0,,', 12200000, '12.2'],
	['#,##0,"K"', 1500000, '1,500K'],
	['#,##0.00', 1234567.891, '1,234,567.89'],
	['0,000', 5, '0,005']
])

table('percent and scientific', [
	['0%', 0.08, '8%'],
	['0.0%', 0.256, '25.6%'],
	['0.00E+00', 12200000, '1.22E+07'],
	['0.00E+00', 0.00012, '1.20E-04'],
	['0.00E-00', 12200000, '1.22E07'],
	['0.00E+00', 0, '0.00E+00'],
	['0.00E+00', 9.995, '1.00E+01'],
	// `#` before the point: the exponent is a multiple of their count (engineering notation; built-in format 48).
	['##0.0E+0', 12345, '12.3E+3'],
	['##0.0E+0', 0.00012, '120.0E-6']
])

table('fractions', [
	['# ?/?', 1.5, '1 1/2'],
	['# ?/?', 1 / 3, '1/3'],
	['?/?', 1.5, '3/2'],
	['# ?/8', 1.375, '1 3/8'],
	['# ?/100', 0.37, '37/100'],
	// Room for three digits each side: the numerator right-aligned, the denominator left-aligned.
	['# ???/???', 5.25, '5   1/4  '],
	['# ???/???', 5.3, '5   3/10 '],
	['# ?/?', 2, '2'],
	['# ?/?', 0, '0'],
	['# ?/?', -1.5, '-1 1/2']
])

table('literal text, spaces and fill', [
	['"Sales "0.00', 12.5, 'Sales 12.50'],
	['0.00" kg"', 3, '3.00 kg'],
	['\\£0', 5, '£5'],
	['$#,##0', 1234, '$1,234'],
	['0_);(0)', 5, '5 '],
	['0_);(0)', -5, '(5)'],
	// `*x` fills the cell in Excel; here it shows nothing.
	['$* 0', 5, '$5'],
	['[$€-407] #,##0.00', 1234.5, '€ 1,234.50'],
	['[$-409]0.0', 2, '2.0'],
	['"zero"', 0, 'zero']
])

describe('sections and conditions', () => {
	test('positive;negative;zero;text, each with its own sign', () => {
		const code = '#,##0.00;(#,##0.00);"–";"Note: "@'
		expect(show(code, 1234.5).text).toBe('1,234.50')
		expect(show(code, -1234.5).text).toBe('(1,234.50)')
		expect(show(code, 0).text).toBe('–')
		expect(show(code, 'see A1').text).toBe('Note: see A1')
	})

	test('two sections: positive and zero, then negative; one section keeps the minus sign', () => {
		expect(show('0.0;0.0', -2).text).toBe('2.0')
		expect(show('0.0;0.0', 0).text).toBe('0.0')
		expect(show('0.0', -2).text).toBe('-2.0')
		expect(show('"$"0', -5).text).toBe('-$5')
	})

	test('a negative number that rounds to zero shows no minus sign (a deliberate difference: Excel writes -0)', () => {
		expect(show('0', -0.2).text).toBe('0')
		expect(show('0.0', -0.04).text).toBe('0.0')
	})

	test('empty sections hide values (;;; hides everything)', () => {
		expect(show(';;;', 5).text).toBe('')
		expect(show(';;;', -5).text).toBe('')
		expect(show(';;;', 'x').text).toBe('')
	})

	test('conditions pick the first section that holds, then the rest', () => {
		// Microsoft's example: red up to 100, blue above.
		const code = '[Red][<=100];[Blue][>100]'
		expect(show(code, 50)).toEqual({ text: '50', color: 'red' })
		expect(show(code, 150)).toEqual({ text: '150', color: 'blue' })
		expect(show(code, -5)).toEqual({ text: '-5', color: 'red' })
		const thousands = '[>=1000000]0.0,,"M";[>=1000]0.0,"K";0'
		expect(show(thousands, 2500000).text).toBe('2.5M')
		expect(show(thousands, 2500).text).toBe('2.5K')
		expect(show(thousands, 250).text).toBe('250')
		// A second section that tests for negatives writes its own sign.
		expect(show('[>=0]0;[<0](0)', -3).text).toBe('(3)')
	})

	test('text: the text section, or as it is without one; a text-only code shows numbers as General', () => {
		expect(show('@" units"', 'ten').text).toBe('ten units')
		expect(show('"Ref: "@', 'A-12').text).toBe('Ref: A-12')
		expect(show('0.00', 'hello')).toEqual({ text: 'hello' })
		expect(show('@" units"', 12.5).text).toBe('12.5')
		expect(show('0;-0;0;[Blue]@', 'x')).toEqual({ text: 'x', color: 'blue' })
	})

	test('General shows the number as automatic, with text round it', () => {
		expect(show('General', 1234.5).text).toBe('1234.5')
		expect(show('General" kg"', 2).text).toBe('2 kg')
		expect(show('General;(General)', -2).text).toBe('(2)')
	})
})

describe('colours', () => {
	test("Excel's names are the theme's colours; black is the text colour", () => {
		expect(show('[Red]0', 1).color).toBe('red')
		expect(show('[Green]0', 1).color).toBe('green')
		expect(show('[BLUE]0', 1).color).toBe('blue')
		expect(show('[Magenta]0', 1).color).toBe('pink')
		expect(show('[Black]0', 1).color).toBe('default')
		expect(show('[White]0', 1).color).toBe('#ffffff')
		expect(show('0', 1).color).toBeUndefined()
		// A colour alone shows the number as General in it.
		expect(show('[Red]', 5)).toEqual({ text: '5', color: 'red' })
	})

	test('[ColorN] is the 56-colour palette: pure ones as theme colours, others as hex', () => {
		expect(show('[Color3]0', 1).color).toBe('red')
		expect(show('[Color10]0', 1).color).toBe('#008000')
		expect(show('[Color 46]0', 1).color).toBe('#ff6600')
	})

	test('only the section shown gives its colour', () => {
		const code = '0.00;[Red]-0.00'
		expect(show(code, 5).color).toBeUndefined()
		expect(show(code, -5)).toEqual({ text: '-5.00', color: 'red' })
	})
})

describe('dates and times', () => {
	const when = serial(2026, 12, 6, 16, 36, 3.75)
	table('calendar and clock codes', [
		['yyyy-mm-dd', when, '2026-12-06'],
		['m/d/yy', when, '12/6/26'],
		['mmm', when, 'Dec'],
		['mmmm', when, 'December'],
		['mmmmm', when, 'D'],
		['ddd', when, 'Sun'],
		['dddd d mmmm yyyy', when, 'Sunday 6 December 2026'],
		['h:mm AM/PM', when, '4:36 PM'],
		['h:mm:ss a/p', when, '4:36:04 p'],
		['hh:mm', when, '16:36'],
		['h:mm:ss.00', when, '16:36:03.75'],
		// `m` after an hour or before seconds is minutes, even with text between.
		['h "h" m "min"', when, '16 h 36 min'],
		['mm:ss', when, '36:04'],
		['d-mmm-yy', serial(2026, 1, 5), '5-Jan-26'],
		['dd.mm.yyyy', serial(2026, 3, 9), '09.03.2026']
	])
	table('elapsed time', [
		['[h]:mm', 1 + 1 / 24 + 2 / 1440, '25:02'],
		['[mm]:ss', (63 * 60 + 46) / 86_400, '63:46'],
		['[ss]', 3735 / 86_400, '3735'],
		['[h]:mm:ss', 1.5, '36:00:00']
	])

	test('rounding to the shown second carries into the minute', () => {
		expect(show('h:mm:ss', serial(2026, 1, 1, 14, 59, 59.9997)).text).toBe('15:00:00')
	})

	test('negative: elapsed times keep the sign, a date can’t be shown', () => {
		expect(show('[h]:mm', -0.5).text).toBe('-12:00')
		expect(show('yyyy-mm-dd', -5).text).toBe('#####')
		expect(show('yyyy-mm-dd', 3_000_000).text).toBe('#####')
	})
})

describe('codes that are not codes', () => {
	const rows: [string, RegExp][] = [
		['0 kg', /quotes: "kg"/],
		['0 days', /quotes: "days"/],
		['"open', /closing "/],
		['[Purple]0', /\[Purple\]/],
		['[Red0', /closing \]/],
		['0;0;0;0;0', /four sections/],
		['0 yyyy', /date or time, or a number/],
		['0 @', /own/],
		['0;0;0;0.00', /fourth section is for text/],
		['0\\', /nothing after/],
		['', /Type a format code/]
	]
	for (const [code, message] of rows) {
		test(`${JSON.stringify(code)} says what's wrong`, () => {
			const result = parseFormatCode(code)
			expect(result.ok).toBe(false)
			if (!result.ok) expect(result.error).toMatch(message)
		})
	}

	test('a cell whose code is invalid shows its value as automatic (never throws)', () => {
		expect(formatCellDisplay(1234.5, { kind: 'custom', code: '0 kg' }, 'en-US')).toEqual({ text: '1234.5' })
		expect(formatCellDisplay(1234.5, { kind: 'custom' }, 'en-US')).toEqual({ text: '1234.5' })
		expect(formatCellDisplay('x', { kind: 'custom', code: '[Bad]@' }, 'en-US')).toEqual({ text: 'x' })
	})
})

describe('in a cell, the locale writes the marks and names', () => {
	const display = (code: string, value: number | string, locale: string) => {
		const shown = formatCellDisplay(value, { kind: 'custom', code }, locale)
		return { ...shown, text: shown.text.replace(/[  ]/g, ' ') }
	}

	test("Danish: the code's . and , show as , and .; month and day names are Danish", () => {
		expect(display('#,##0.00', 1234.5, 'da-DK').text).toBe('1.234,50')
		expect(display('"kr "#,##0', 1234567, 'da-DK').text).toBe('kr 1.234.567')
		expect(display('dddd d. mmmm yyyy', serial(2026, 12, 10), 'da-DK').text).toBe('torsdag 10. december 2026')
		expect(display('#,##0.00;[Red]-#,##0.00', -5, 'da-DK')).toEqual({ text: '-5,00', color: 'red' })
	})

	test('English as in Excel', () => {
		expect(display('#,##0.00', 1234.5, 'en-US').text).toBe('1,234.50')
		expect(display('mmm d', serial(2026, 1, 5), 'en-US').text).toBe('Jan 5')
	})

	test('? padding and _x are as wide as a digit or the character, so columns line up', () => {
		expect(display('0.0??', 1.5, 'en-US').text).toBe('1.5  ')
		expect(display('0_)', 5, 'en-US').text).toBe('5 ')
	})
})

describe('what a code shows, and its decimals', () => {
	test('the first section decides: date, time, elapsed, number, text', () => {
		expect(formatCodeShows('yyyy-mm-dd')).toBe('date')
		expect(formatCodeShows('dddd')).toBe('date')
		expect(formatCodeShows('h:mm')).toBe('time')
		expect(formatCodeShows('mm:ss')).toBe('time')
		expect(formatCodeShows('[h]:mm')).toBe('elapsed')
		expect(formatCodeShows('# ?/?')).toBe('number')
		expect(formatCodeShows('@" kg"')).toBe('text')
		expect(formatCodeShows('0 kg')).toBeNull()
	})

	test('decimals are read from, and written into, every number section', () => {
		expect(formatCodeDecimals('#,##0.00;[Red]-#,##0.00')).toBe(2)
		expect(formatCodeDecimals('0%')).toBe(0)
		expect(formatCodeDecimals('yyyy')).toBeUndefined()
		expect(withFormatCodeDecimals('#,##0.00;[Red]-#,##0.00', 1)).toBe('#,##0.0;[Red]-#,##0.0')
		expect(withFormatCodeDecimals('"kr "#,##0', 2)).toBe('"kr "#,##0.00')
		expect(withFormatCodeDecimals('0.0%', 0)).toBe('0%')
		expect(withFormatCodeDecimals('#,##0,"K"', 1)).toBe('#,##0.0,"K"')
		expect(withFormatCodeDecimals('0.00E+00', 3)).toBe('0.000E+00')
		expect(withFormatCodeDecimals('yyyy-mm-dd', 2)).toBe('yyyy-mm-dd')
		expect(withFormatCodeDecimals('0 kg', 2)).toBe('0 kg')
	})
})

describe('numbers a code cannot show', () => {
	test('a calendar part past 9999 shows #####, also beside an elapsed time ([h] mmm)', () => {
		expect(show('[h] mmm', 1e12).text).toBe('#####')
		expect(show('[h] mmm', -1e12).text).toBe('#####')
		// Past JavaScript's last date (1e8 days) but with exact seconds: the calendar cap is what stops it.
		expect(show('[h] mmm', 1e9).text).toBe('#####')
		expect(show('[h]:mm dddd', 3_000_000).text).toBe('#####')
		expect(show('[h] mmm', 1.5).text).toBe('36 Dec')
		// Elapsed time alone has no calendar to run out of.
		expect(show('[h]', 3_000_000).text).toBe('72000000')
	})

	test('TEXT of a huge date is ##### and the workbook still loads', () => {
		const spreadsheet = emptySpreadsheet()
		spreadsheet.cells = [{ sheet: 's1', cell: 'A1', input: '=TEXT(1E+12,"[h] mmm")' }]
		expect(new Workbook(spreadsheet).value('s1', 0, 0)).toBe('#####')
	})

	test('a cell formatted [h] mmm shows ##### for a huge number', () => {
		expect(formatCellDisplay(1e12, { kind: 'custom', code: '[h] mmm' }, 'en-US').text).toBe('#####')
	})

	test('no code throws for any number, and every result is text', () => {
		const codes = [
			'0', '#,##0.00', '0.0%', '0%%%', '#,##0,,"M"', '0.00E+00', '##0.0E+0', '# ?/?', '?/?', '# ?????/?????', '# ?/8', '??/??',
			'yyyy-mm-dd', 'dddd d mmmm', 'h:mm AM/PM', 'mm:ss.000', '[h]:mm:ss', '[mm]', '[ss].00', '[h] mmm', 'General', '"x"',
			'0;-0;"zero";@', '[>100]0;[<=-1]0.0;0.00', '[Red]', '0.0 "m2"', '@', 'yyyy;0'
		]
		const values = [0, -0, 1, -1, 0.5, -0.01, 1e-300, 5e-324, 1e15, 1e21, 1e100, 1e300, 1e308, -1e308, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, 2958465, 2958466, -2958466, NaN, Infinity, -Infinity]
		for (const code of codes) {
			for (const value of values) {
				const text = show(code, value).text
				expect([code, value, typeof text, /undefined|NaN|Infinity/.test(text)]).toEqual([code, value, 'string', false])
			}
		}
	})

	test('a whole part past 1e21 shows its digits, not 1e+21', () => {
		expect(show('# ?/?', 1e21).text).toBe('1000000000000000000000')
		expect(show('?/?', 1e21).text).toBe('1000000000000000000000/1')
	})
})

describe('fractions find the closest denominator', () => {
	/** Trying every denominator: the old way, kept as the oracle. */
	function bruteForce(value: number, limit: number) {
		let best = { numerator: Math.round(value), denominator: 1 }
		let distance = Math.abs(value - best.numerator)
		for (let q = 2; q <= limit && distance > 1e-12; q++) {
			const p = Math.round(value * q)
			const d = Math.abs(value - p / q)
			if (d < distance - 1e-12) {
				best = { numerator: p, denominator: q }
				distance = d
			}
		}
		return `${best.numerator}/${best.denominator}`
	}

	test('the same fraction as trying every denominator, for ?/?, ??/?? and ???/???', () => {
		// A fixed, varied set: random, near-halves, thirds, sevenths, and values just off simple fractions.
		let seed = 7
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
		const values = [0, 1e-9, 0.5, 1 / 3, 2 / 3, 1 / 7, 0.1 + 0.2, Math.PI - 3, Math.E - 2, 0.999999, 0.0049, 0.05, 0.95, 0.4999999999999]
		for (let i = 0; i < 1500; i++) values.push(random())
		for (const [code, limit] of [['?/?', 9], ['??/??', 99], ['???/???', 999]] as const) {
			for (const value of values) expect([code, value, show(code, value).text.replace(/ /g, '')]).toEqual([code, value, bruteForce(value, limit)])
		}
	})

	test('# ?????/????? over 2000 cells is quick', () => {
		const started = performance.now()
		for (let i = 0; i < 2000; i++) show('# ?????/?????', 1 + i / 2001.37)
		expect(performance.now() - started).toBeLessThan(150)
	})
})

describe('no minus sign before a zero', () => {
	test('digits inside literal text are not the number’s digits', () => {
		expect(show('0.0 "m2"', -0.01).text).toBe('0.0 m2')
		expect(show('0.0 "m2"', -0.1).text).toBe('-0.1 m2')
		expect(show('"№1 "0', -0.2).text).toBe('№1 0')
		expect(show('0.0', -0.01).text).toBe('0.0')
	})
})

describe('codes written with decimal-comma marks', () => {
	test('dot groups and comma decimals, comma decimals alone, and #.##0 are offered in Excel’s marks', () => {
		expect(decimalCommaCodeFix('#.##0,00')).toBe('#,##0.00')
		expect(decimalCommaCodeFix('0,00')).toBe('0.00')
		expect(decimalCommaCodeFix('#.##0')).toBe('#,##0')
		expect(decimalCommaCodeFix('#.##0,00;[Red]-#.##0,00')).toBe('#,##0.00;[Red]-#,##0.00')
		expect(decimalCommaCodeFix('"kr "#.##0,00')).toBe('"kr "#,##0.00')
	})

	test('codes in Excel’s own marks, and dates, are left alone', () => {
		for (const code of ['#,##0.00', '0.00', '#,##0', '0.000', '#.###', '#,##0,"K"', '0,000', 'dd.mm.yyyy', '000-00-0000', '0 kg']) expect([code, decimalCommaCodeFix(code)]).toEqual([code, null])
	})
})

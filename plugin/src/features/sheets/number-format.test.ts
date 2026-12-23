import { describe, expect, test } from 'bun:test'
import type { CellValue, NumberFormat } from './model'
import { dateToSerial, editText, formatCellValue, isNumericLike, serialToDate, showsDateOrTime, writesDecimalComma } from './number-format'

/** The formatted text with ICU's no-break and narrow no-break spaces read as plain spaces. */
const show = (value: CellValue, format?: NumberFormat, locale = 'en-US') =>
	formatCellValue(value, format, locale).replace(/[\u00a0\u202f]/g, ' ')

describe('values that are not numbers', () => {
	test('empty, booleans, errors and text', () => {
		expect(show(null)).toBe('')
		expect(show(true)).toBe('TRUE')
		expect(show(false, { kind: 'number' })).toBe('FALSE')
		expect(show({ error: '#DIV/0!', message: 'Divided by zero' })).toBe('#DIV/0!')
		expect(show('hello', { kind: 'percent' })).toBe('hello')
		expect(show('')).toBe('')
	})

	test('∞ shows as ∞ whatever the format (rule 22); a number that is no number shows #NUM!', () => {
		expect(show(Number.POSITIVE_INFINITY)).toBe('∞')
		expect(show(Number.NEGATIVE_INFINITY, { kind: 'percent' })).toBe('-∞')
		expect(show(Number.NaN, { kind: 'number' })).toBe('#NUM!')
	})
})

describe('automatic', () => {
	test('up to 10 significant digits, without float noise', () => {
		expect(show(0.1 + 0.2)).toBe('0.3')
		expect(show(1 / 3)).toBe('0.3333333333')
		expect(show(123456789.123)).toBe('123456789.1')
		expect(show(-2.5)).toBe('-2.5')
	})

	test('whole numbers in full and ungrouped, -0 as 0', () => {
		expect(show(12345678901)).toBe('12345678901')
		expect(show(-0)).toBe('0')
		expect(show(1000000)).toBe('1000000')
	})

	test('very large and very small numbers in scientific notation', () => {
		expect(show(1e15)).toBe('1E+15')
		expect(show(-1.25e20)).toBe('-1.25E+20')
		expect(show(1.5e-10)).toBe('1.5E-10')
	})

	test('the decimal mark follows the locale', () => {
		expect(show(1 / 3, undefined, 'da-DK')).toBe('0,3333333333')
		expect(show(2.5, { kind: 'automatic' }, 'da-DK')).toBe('2,5')
	})

	test('a number in a text-formatted cell shows as automatic', () => {
		expect(show(2.5, { kind: 'text' })).toBe('2.5')
	})

	test('an invalid locale falls back to en-US', () => {
		expect(show(2.5, undefined, 'xx_YY')).toBe('2.5')
	})
})

describe('number formats', () => {
	test('number: 2 decimals and grouping by default', () => {
		expect(show(1234.5, { kind: 'number' })).toBe('1,234.50')
		expect(show(1234.5, { kind: 'number' }, 'da-DK')).toBe('1.234,50')
		expect(show(1234.5, { kind: 'number', decimals: 0, grouping: false })).toBe('1235')
		expect(show(0.125, { kind: 'number', decimals: 3 }, 'da-DK')).toBe('0,125')
	})

	test('percent', () => {
		expect(show(0.1234, { kind: 'percent' })).toBe('12.34%')
		expect(show(0.1234, { kind: 'percent' }, 'da-DK')).toBe('12,34 %')
		expect(show(0.5, { kind: 'percent', decimals: 0 })).toBe('50%')
	})

	test('currency by ISO code', () => {
		expect(show(1234.5, { kind: 'currency', currency: 'DKK' }, 'da-DK')).toBe('1.234,50 kr.')
		expect(show(1234.5, { kind: 'currency', currency: 'EUR' })).toBe('€1,234.50')
		expect(show(1234.5, { kind: 'currency', currency: 'usd', decimals: 0 })).toBe('$1,235')
		expect(show(1234.5, { kind: 'currency' })).toBe('$1,234.50')
	})

	test('a currency code that is not one is written after the number', () => {
		expect(show(1234.5, { kind: 'currency', currency: 'kroner' }, 'da-DK')).toBe('1.234,50 KRONER')
	})

	test('scientific', () => {
		expect(show(12345, { kind: 'scientific' })).toBe('1.23E+04')
		expect(show(12345, { kind: 'scientific' }, 'da-DK')).toBe('1,23E+04')
		expect(show(0.000123, { kind: 'scientific', decimals: 1 })).toBe('1.2E-04')
	})

	test('dates, times and both, from Sheets serials, in the locale', () => {
		expect(show(46366, { kind: 'date' })).toBe('12/10/2026')
		expect(show(46366, { kind: 'date' }, 'da-DK')).toBe('10.12.2026')
		expect(show(0.6354166667, { kind: 'time' })).toBe('3:15:00 PM')
		expect(show(0.6354166667, { kind: 'time' }, 'da-DK')).toBe('15.15.00')
		expect(show(46366.6354166667, { kind: 'datetime' })).toBe('12/10/2026, 3:15:00 PM')
	})

	test('a time a hair before the minute shows the minute, not a second too early', () => {
		expect(show(0.625 - 0.4 / 86_400, { kind: 'time' }, 'da-DK')).toBe('15.00.00')
	})

	test('durations count hours past 24', () => {
		expect(show(1.09375, { kind: 'duration' })).toBe('26:15:00')
		expect(show(0.5 / 24, { kind: 'duration' })).toBe('0:30:00')
		expect(show(-1 / 24, { kind: 'duration' })).toBe('-1:00:00')
	})

	test('a number beyond what a date, a time or a duration can be shows as the plain number', () => {
		// The last day a Date can hold, and the first: 100 million days from 1970.
		const [last, first] = [100_025_569, -99_974_431]
		for (const kind of ['date', 'time', 'datetime'] as const) {
			for (const within of [last, first]) expect(show(within, { kind })).not.toBe(show(within))
			for (const beyond of [last + 1, first - 1, 4_512_345_678, -4_512_345_678, 1e21, 1e300, -Number.MAX_VALUE]) expect(show(beyond, { kind })).toBe(show(beyond))
		}
		expect(show(200_000_000.5, { kind: 'date' }, 'da-DK')).toBe('200000000,5')
		expect(show(1e11, { kind: 'duration' })).toBe('2400000000000:00:00')
		for (const beyond of [1.1e11, -1.1e11, 1e300, Number.MAX_VALUE]) expect(show(beyond, { kind: 'duration' })).toBe(show(beyond))
	})

	test('settings of a format that are of another type (written by hand, or by another program) count as none', () => {
		const odd = (format: object) => show(1234.5, format as NumberFormat)
		expect(odd({ kind: 'number', grouping: 'yes' })).toBe('1,234.50')
		expect(odd({ kind: 'percent', grouping: 2 })).toBe('123,450.00%')
		expect(odd({ kind: 'currency', currency: 5, grouping: 'yes' })).toBe('$1,234.50')
		expect(odd({ kind: 'currency', currency: { a: 1 }, decimals: 1 })).toBe('$1,234.5')
		expect(odd({ kind: 'number', grouping: false })).toBe('1234.50')
	})
})

describe('serials', () => {
	test('day 0 is 1899-12-30, and the fraction is the time of day', () => {
		expect(serialToDate(0).toISOString()).toBe('1899-12-30T00:00:00.000Z')
		expect(serialToDate(46366.5).toISOString()).toBe('2026-12-10T12:00:00.000Z')
		expect(serialToDate(-1).toISOString()).toBe('1899-12-29T00:00:00.000Z')
	})

	test('dateToSerial is the inverse', () => {
		expect(dateToSerial(new Date(Date.UTC(2026, 11, 10)))).toBe(46366)
		expect(dateToSerial(new Date(Date.UTC(1900, 0, 1)))).toBe(2)
		for (const serial of [0, 1, 45000.25, 46366.6354166667]) expect(dateToSerial(serialToDate(serial))).toBeCloseTo(serial, 8)
	})
})

describe('editing and alignment', () => {
	test('the edit box shows the input as typed', () => {
		expect(editText(3, '=1+2')).toBe('=1+2')
		expect(editText(3, '$total =1+2')).toBe('$total =1+2')
		expect(editText(0.5, '50%')).toBe('50%')
		expect(editText('hi', 'hi')).toBe('hi')
	})

	test('a cell without input shows its value so it can be typed back', () => {
		expect(editText(1234.5, undefined)).toBe('1234.5')
		expect(editText(true, '')).toBe('TRUE')
		expect(editText(null, undefined)).toBe('')
	})

	test('numbers line up right; text, booleans and errors do not', () => {
		expect(isNumericLike(3)).toBe(true)
		expect(isNumericLike(46366)).toBe(true)
		expect(isNumericLike('3')).toBe(false)
		expect(isNumericLike(true)).toBe(false)
		expect(isNumericLike({ error: '#N/A' })).toBe(false)
		expect(isNumericLike(null)).toBe(false)
	})
})

describe('which formats show dates', () => {
	test('date kinds, and custom codes for a date or a time of day (as Excel files bring them in); not amounts', () => {
		const custom = (code: string): NumberFormat => ({ kind: 'custom', code })
		for (const format of [{ kind: 'date' }, { kind: 'datetime' }, { kind: 'time' }, custom('yyyy-mm-dd'), custom('d mmm'), custom('h:mm AM/PM'), custom('dd/mm/yyyy hh:mm')] as NumberFormat[]) expect([format, showsDateOrTime(format)]).toEqual([format, true])
		for (const format of [undefined, { kind: 'number' }, { kind: 'duration' }, custom('[h]:mm'), custom('#,##0.00'), custom('@'), custom('0 kg')] as (NumberFormat | undefined)[]) expect([format, showsDateOrTime(format)]).toEqual([format, false])
	})

	test('which languages write decimal commas', () => {
		expect([writesDecimalComma('da-DK'), writesDecimalComma('de-DE'), writesDecimalComma('fr-FR'), writesDecimalComma('en-US'), writesDecimalComma('en_US')]).toEqual([true, true, true, false, false])
	})
})

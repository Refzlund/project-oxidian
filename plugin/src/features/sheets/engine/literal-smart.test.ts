import { describe, expect, test } from 'bun:test'
import { dateWordOffset } from './dates'
import { parseLiteral } from './literal'
import { formatCellValue } from '../number-format'

/*
	What the literal reader reads after this change: the added currencies, and NOT fractions, dates
	without a year or date words (those are read once, when typed: `typed-entry.ts`). The mutant each
	block kills is named in its title.
*/

/** Shown text with `Intl`'s no-break spaces as plain ones, to compare. */
const plain = (text: string) => text.replace(/\s/g, ' ')

describe('no new reading on load (mutant: fractions or dates without a year read by the literal reader)', () => {
	// Saved inputs are read again on every load: these were text before this change and must stay text.
	test.each(['1/2', '0 1/2', '1 1/2', '-1 1/2', '3/16', '10/12', '8/10', '0/5', '24/12', '12/25', '2024/1', '1/0', 'today', 'i går'])('%s stays text', (input) => {
		expect(parseLiteral(input)).toEqual({ value: input })
	})

	test('dates with a year read as before', () => {
		expect(parseLiteral('1/2/26')).toEqual({ value: 46054, format: { kind: 'date' } })
		expect(parseLiteral('10/12/2026')).toEqual({ value: 46366, format: { kind: 'date' } })
	})
})

describe('currencies (mutant: a symbol or word dropped from the table, or the amount-first form removed)', () => {
	test.each([
		['kr 100', 100, 'DKK', 2, true],
		['kr. 100', 100, 'DKK', 2, true],
		['100 kr', 100, 'DKK', 2, true],
		['100 kr.', 100, 'DKK', 2, true],
		['100kr', 100, 'DKK', 2, true],
		['DKK 100', 100, 'DKK', 2, false],
		['dkk 1,250.50', 1250.5, 'DKK', 2, false],
		['100 DKK', 100, 'DKK', 2, false],
		['-100 kr', -100, 'DKK', 2, true],
		['CHF 5', 5, 'CHF', 2, false],
		['5 CHF', 5, 'CHF', 2, false],
		['¥500', 500, 'JPY', 0, true],
		['₹1,000', 1000, 'INR', 2, true],
		['₩3000', 3000, 'KRW', 0, true],
		['R$ 10', 10, 'BRL', 2, true],
		['R$10.5', 10.5, 'BRL', 2, true]
	])('%s is %d %s', (input, value, currency, decimals, narrow) => {
		// (Typed as a symbol, `kr` or `¥`, it is shown as one: `symbol: 'narrow'`.)
		expect(parseLiteral(input)).toEqual({ value, format: { kind: 'currency', currency, decimals, ...(narrow ? { symbol: 'narrow' } : {}) } })
	})

	test('the number format shows each in its currency', () => {
		const shown = (input: string, locale: string) => {
			const literal = parseLiteral(input)
			return plain(formatCellValue(literal.value, literal.format, locale))
		}
		expect(shown('100 kr', 'da-DK')).toBe('100,00 kr.')
		// Typed as a symbol, it shows as one: `kr 100.00`, not `DKK 100.00`; typed as a code, as the code.
		expect(shown('100 kr', 'en-US')).toBe('kr 100.00')
		expect(shown('DKK 100', 'en-US')).toBe('DKK 100.00')
		expect(shown('¥500', 'en-US')).toBe('¥500')
		expect(shown('R$ 10', 'en-US')).toBe('R$10.00')
		expect(shown('CHF 5', 'en-US')).toBe('CHF 5.00')
	})

	test('a currency word without an amount, or with letters after it, is text', () => {
		expect(parseLiteral('kr')).toEqual({ value: 'kr' })
		expect(parseLiteral('kroner 100')).toEqual({ value: 'kroner 100' })
		expect(parseLiteral('100 krone')).toEqual({ value: '100 krone' })
		expect(parseLiteral('CHF')).toEqual({ value: 'CHF' })
		expect(parseLiteral('R$')).toEqual({ value: 'R$' })
		expect(parseLiteral('-$-5')).toEqual({ value: '-$-5' })
	})
})

describe('date words (mutant: a word dropped, partial matches allowed, or the `@` not required)', () => {
	test.each([
		['@today', 0],
		['@Today', 0],
		['  @TOMORROW ', 1],
		['@yesterday', -1],
		['@i dag', 0],
		['@I  Dag', 0],
		['@i morgen', 1],
		['@i går', -1]
	])('%s is %d days from today', (word, offset) => {
		expect(dateWordOffset(word)).toBe(offset)
	})

	test('only the whole input: a date word inside other text is nothing', () => {
		for (const text of ["@today's", '@today 12:00', 'not @today', '@idag', '@i går aftes', '@tomorow', '@ today']) expect(dateWordOffset(text)).toBeNull()
	})

	test('without its `@` a date word is a label, nothing more', () => {
		for (const text of ['today', 'Today', 'tomorrow', 'yesterday', 'i dag', 'I dag', 'i morgen', 'i går']) expect(dateWordOffset(text)).toBeNull()
	})

	test('the literal reader leaves date words as text (they are swapped for a date when typed, not when read)', () => {
		expect(parseLiteral('@today')).toEqual({ value: '@today' })
	})
})

import { describe, expect, test } from 'bun:test'
import { parseCell } from './address'
import { cellAt } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { quoteWords } from './quote-words'
import { applySplit, guessSeparator, pastedSplitSeparator, planSplit, readsAsOneValue, splitSource, splitText } from './split-text'

/** The input at an A1 address on Sheet 1. */
const inputAt = (s: ReturnType<typeof spreadsheetWith>, address: string) => cellAt(s, 's1', parseCell(address)!)?.input

describe('guessing the separator', () => {
	// Mutant killed: the "every text the same count" test dropped (the first separator splitting any text would win).
	test('the separator splitting every text alike wins over one splitting only some', () => {
		expect(guessSeparator(['New York; USA', 'Oslo; Norway'])).toBe(';')
		expect(guessSeparator(['Ada Lovelace, 1815', 'Alan Turing, 1912'])).toBe(',')
		expect(guessSeparator(['Smith; J, 1815', 'Turing, 1912'])).toBe(',')
	})

	// Mutant killed: preference order reversed (space before comma).
	test('a comma beats a space when both split every text alike', () => {
		expect(guessSeparator(['a b,c d', 'e f,g h'])).toBe(',')
		expect(guessSeparator(['Ada Lovelace', 'Alan Turing'])).toBe(' ')
	})

	// Mutant killed: blank texts counted (a blank row would make every separator disagree).
	test('blank texts are left out of the guess', () => {
		expect(guessSeparator(['a;b;c,d', '', '  ', 'e;f,g'])).toBe(',')
	})

	test('none fitting every text: the one splitting the most; none splitting any: a comma', () => {
		expect(guessSeparator(['a;b', 'c;d;e', 'f'])).toBe(';')
		expect(guessSeparator(['plain', 'words'])).toBe(',')
	})
})

describe('splitting a text', () => {
	// Mutant killed: quotes ignored (a quoted comma would split).
	test('quoted parts stay whole; unquoted ones are trimmed', () => {
		expect(splitText('"Smith, J", 5', ',')).toEqual(['Smith, J', '5'])
		expect(splitText('Smith, J, 5', ',')).toEqual(['Smith', 'J', '5'])
		expect(splitText('"say ""hi""";x', ';')).toEqual(['say "hi"', 'x'])
	})

	// Mutant killed: a run of spaces read as several separators (empty parts between them).
	test('a run of spaces is one separator; a run of commas is not', () => {
		expect(splitText('  a   b c ', ' ')).toEqual(['a', 'b', 'c'])
		expect(splitText('a,,b', ',')).toEqual(['a', '', 'b'])
	})

	test('a custom separator of several characters, and an empty one leaving the text whole', () => {
		expect(splitText('a -> b -> c', '->')).toEqual(['a', 'b', 'c'])
		expect(splitText('a,b', '')).toEqual(['a,b'])
	})

	test('an unclosed quote is a literal quote', () => {
		expect(splitText('"a,b', ',')).toEqual(['"a', 'b'])
	})
})

describe('planning and writing a split', () => {
	const texts = new Map([
		[0, 'Ada,Lovelace,1815'],
		[1, 'Alan,Turing']
	])

	// Mutant killed: overwrite counting starting at the split column itself (the cell split would count).
	test('the width is the most parts; only filled cells to the right count as written over', () => {
		const filled = new Set(['0,0', '1,0', '1,2'])
		const plan = planSplit(texts, 0, ',', (row, col) => filled.has(`${row},${col}`))
		expect(plan.width).toBe(3)
		expect(plan.overwritten).toBe(1)
		expect(planSplit(texts, 0, ',', (_, col) => col === 0).overwritten).toBe(0)
	})

	// Mutant killed: missing parts left alone (C2's old value would survive the split).
	test('parts go into the cell and the ones to its right; a short row clears the rest', () => {
		const s = spreadsheetWith({ A1: 'Ada,Lovelace,1815', A2: 'Alan,Turing', C2: 'old' })
		const plan = planSplit(texts, 0, ',', () => false)
		const split = applySplit(s, 's1', 0, plan)
		expect([inputAt(split, 'A1'), inputAt(split, 'B1'), inputAt(split, 'C1')]).toEqual(['Ada', 'Lovelace', '1815'])
		expect([inputAt(split, 'A2'), inputAt(split, 'B2'), inputAt(split, 'C2')]).toEqual(['Alan', 'Turing', undefined])
	})

	// Mutant killed: parts written as they are (`=x` would become a formula).
	test('a part that reads as a formula is written as text; emphasis round the cell is kept', () => {
		const s = spreadsheetWith({ A1: '**a,=b**' })
		const split = applySplit(s, 's1', 0, planSplit(new Map([[0, splitSource('**a,=b**', '')]]), 0, ',', () => false))
		expect(inputAt(split, 'A1')).toBe('**a**')
		expect(inputAt(split, 'B1')).toBe("'=b")
	})

	test('a quote cell offers the words it shows, and its parts are stored as a quote’s', () => {
		const words = ['Oslo; costs $5 <b>net</b>', 'Rome; costs $7 <b>net</b>']
		const quotes = new Set([0, 1])
		const inputs = words.map((text) => quoteWords(text))
		const texts = new Map(inputs.map((input, row) => [row, splitSource(input, '', true)]))
		expect([...texts.values()]).toEqual(words)
		// (The stored form's references end in `;`, which would win the guess and cut them; the shown words don't.)
		const prices = ['costs $5 net', 'costs $7 net'].map((text) => quoteWords(text))
		expect(guessSeparator(prices.map((input) => splitSource(input, '')))).toBe(';')
		expect(guessSeparator(prices.map((input) => splitSource(input, '', true)))).toBe(' ')
		const s = spreadsheetWith({ A1: inputs[0], A2: inputs[1] })
		const split = applySplit(s, 's1', 0, planSplit(texts, 0, ';', () => false, quotes))
		expect([inputAt(split, 'A1'), inputAt(split, 'B1')]).toEqual(['Oslo', quoteWords('costs $5 <b>net</b>')])
		expect(splitSource("'1990", '', true)).toBe('1990')
	})

	test('a formula offers what it shows; typed text what is inside its emphasis', () => {
		expect(splitSource('=A1&",x"', 'y,x')).toBe('y,x')
		expect(splitSource('**a,b**', '')).toBe('a,b')
		expect(splitSource(undefined, '')).toBe('')
	})
})

describe('a pasted line that is one value written with a comma', () => {
	/** The currencies typing reads, each written before and after an amount. */
	const currencies = ['$', '€', '£', '¥', '₹', '₩', 'R$', 'kr', 'kr.', 'DKK', 'dkk', 'CHF']

	// Mutant killed: the currency affix not stripped (`1.250,50 kr` would read as text).
	test('a decimal-comma amount with any currency, before or after, with or without a space', () => {
		for (const currency of currencies) {
			for (const line of [`${currency} 1.250,50`, `${currency}1.250,50`, `1.250,50 ${currency}`, `99,95 ${currency}`]) expect([line, readsAsOneValue(line)]).toEqual([line, true])
		}
	})

	// Mutant killed: the decimal-comma reader left out (`12,5` and `1.250,50` would read as text).
	test('a decimal-comma number, a percent, space or no-break-space grouping and the minus sign', () => {
		for (const line of ['12,5', '1.250,50', '12,5 %', '12,5%', '1 250,50', '1\u00a0250,50', '\u22122,5', '-1.250,50']) expect([line, readsAsOneValue(line)]).toEqual([line, true])
	})

	// Mutant killed: the sheet's own reader left out (`$1,250` and `Dec 1, 2026` would read as text).
	test('what typing reads as a value: amounts, numbers with thousands, dates', () => {
		for (const line of ['$1,250', '1,250 kr', '€1,250.50', '1,000', 'Dec 1, 2026', 'December 1, 2026', '50%']) expect([line, readsAsOneValue(line)]).toEqual([line, true])
	})

	// Mutant killed: the weekday not taken off (`Monday, December 1, 2026` would read as text).
	test('a long-form date with its weekday', () => {
		for (const line of ['Monday, December 1, 2026', 'Tuesday, January 5, 2027', 'Mon, Dec 1, 2026']) expect([line, readsAsOneValue(line)]).toEqual([line, true])
	})

	test('text with commas is not one value', () => {
		for (const line of ['Smith, John', 'a,b', '1,2,3', 'Paris, France', 'Sunday, Bloody Sunday', 'kr, øre']) expect([line, readsAsOneValue(line)]).toEqual([line, false])
	})
})

describe('offering to split pasted text', () => {
	// Mutant killed: the every-line-is-a-value check dropped (a column of amounts would be offered a split).
	test('comma- or semicolon-separated lines are offered; lines of values are not', () => {
		expect(pastedSplitSeparator('a,b\nc,d')).toBe(',')
		expect(pastedSplitSeparator('Smith, John\nDoe, Jane')).toBe(',')
		expect(pastedSplitSeparator('a;b\nc;d\n')).toBe(';')
		expect(pastedSplitSeparator('1.250,50 kr\n99,95 kr')).toBeNull()
		expect(pastedSplitSeparator('$1,250\n$3,400')).toBeNull()
		expect(pastedSplitSeparator('Monday, December 1, 2026\nTuesday, January 5, 2027')).toBeNull()
	})

	// Mutant killed: the two-line minimum dropped (every `Paris, France` pasted would be offered a split).
	test('a single line is not offered; two are', () => {
		expect(pastedSplitSeparator('Paris, France')).toBeNull()
		expect(pastedSplitSeparator('Paris, France\nRome, Italy')).toBe(',')
	})

	// Mutant killed: the tab check dropped (tab-separated text, which pastes into columns, would be offered).
	test('tab-separated text and lines without a separator are not offered', () => {
		expect(pastedSplitSeparator('a,b\tc\nd,e\tf')).toBeNull()
		expect(pastedSplitSeparator('a,b,c\tx\nd,e,f')).toBeNull()
		expect(pastedSplitSeparator('one\ntwo')).toBeNull()
		expect(pastedSplitSeparator('a,b\nno comma')).toBeNull()
	})

	test('one value among text lines does not stop the offer', () => {
		expect(pastedSplitSeparator('$1,250\nSmith, John')).toBe(',')
	})
})

import { describe, expect, test } from 'bun:test'
import { parseCell, parseRange } from './address'
import { cellAt, setStyle } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Spreadsheet } from './model'
import { trimmedInput, trimNotice, trimRanges, trimWhitespace } from './trim'

const range = (text: string) => parseRange(text)!
const inputAt = (s: Spreadsheet, address: string) => cellAt(s, 's1', parseCell(address)!)?.input

describe('trimming text', () => {
	// Mutant killed: the end trim dropped (leading and trailing spaces would stay).
	test('leading and trailing white space goes', () => {
		expect(trimWhitespace('  a  ')).toBe('a')
		expect(trimWhitespace('a')).toBe('a')
	})

	// Mutant killed: inner runs not collapsed (`/[ \t]+/` → `/\t+/`).
	test('a run of spaces or tabs inside becomes one space; single spaces stay', () => {
		expect(trimWhitespace('a   b\t\tc')).toBe('a b c')
		expect(trimWhitespace('a b c')).toBe('a b c')
	})

	// Mutant killed: trimming with `String.trim` (which takes a non-breaking space too).
	test('a non-breaking space is kept, as Sheets keeps it', () => {
		expect(trimWhitespace('\u00a010\u00a0kg ')).toBe('\u00a010\u00a0kg')
	})

	test('line breaks stay, without the spaces next to them', () => {
		expect(trimWhitespace(' a \n  b ')).toBe('a\nb')
	})
})

describe('trimming a cell', () => {
	// Mutant killed: the formula check dropped (a formula's spaces would be rewritten).
	test('a formula or a text with a calculation is left alone; typed text is trimmed', () => {
		expect(trimmedInput('=A1 &   "  x  "')).toBe('=A1 &   "  x  "')
		expect(trimmedInput('a  {{=1+1}}  ')).toBe('a  {{=1+1}}  ')
		expect(trimmedInput('  a   b ')).toBe('a b')
	})

	// Mutant killed: the text guard dropped (`  =1+1`, text because of its spaces, would become a formula).
	test('text that would read as a formula once trimmed stays text; other text is not marked', () => {
		expect(trimmedInput('  =1+1')).toBe("'=1+1")
		expect(trimmedInput('  1+1 ')).toBe('1+1')
	})

	test('emphasis round the text and a leading apostrophe are kept', () => {
		expect(trimmedInput('  **a   b**  ')).toBe('**a b**')
		expect(trimmedInput("'  007 ")).toBe("'007")
	})

	// Mutant killed: skipped rows ignored (a filtered-out row would be trimmed too).
	test('cells in the ranges are trimmed and counted; skipped rows and other cells are not', () => {
		let s = spreadsheetWith({ A1: ' a ', A2: ' b ', A3: 'c', B1: ' out ' })
		s = setStyle(s, 's1', [range('A1')], { bold: true })
		const done = trimRanges(s, 's1', [range('A1:A3')], new Set([1]))
		expect(done.changed).toBe(1)
		expect([inputAt(done.spreadsheet, 'A1'), inputAt(done.spreadsheet, 'A2'), inputAt(done.spreadsheet, 'B1')]).toEqual(['a', ' b ', ' out '])
		expect(cellAt(done.spreadsheet, 's1', parseCell('A1')!)?.style).toEqual({ bold: true })
	})

	test('nothing to trim gives back the same spreadsheet; the notice counts cells', () => {
		const s = spreadsheetWith({ A1: 'tidy' })
		expect(trimRanges(s, 's1', [range('A1')]).spreadsheet).toBe(s)
		expect(trimNotice(2)).toBe('Trimmed whitespace in 2 cells.')
		expect(trimNotice(1)).toBe('Trimmed whitespace in 1 cell.')
		expect(trimNotice(0)).toBe('No whitespace to trim.')
	})
})

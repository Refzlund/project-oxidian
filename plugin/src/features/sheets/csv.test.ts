import { describe, expect, test } from 'bun:test'
import { detectDelimiter, parseCsv, toCsv } from './csv'

describe('reading CSV', () => {
	test('records and fields, CRLF and LF alike, a trailing line end ignored', () => {
		expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
			['a', 'b'],
			['1', '2']
		])
		expect(parseCsv('a,b\n1,2')).toEqual([
			['a', 'b'],
			['1', '2']
		])
		expect(parseCsv('a,b\r1,2')).toEqual([
			['a', 'b'],
			['1', '2']
		])
	})

	test('quoted fields keep delimiters, quotes and line breaks', () => {
		expect(parseCsv('"a,b","say ""hi""","two\r\nlines"\n3,4,5')).toEqual([
			['a,b', 'say "hi"', 'two\r\nlines'],
			['3', '4', '5']
		])
	})

	test('a byte-order mark is skipped', () => {
		expect(parseCsv('\uFEFFname,age\nAda,36')).toEqual([
			['name', 'age'],
			['Ada', '36']
		])
	})

	test('empty fields, empty records and an empty text', () => {
		expect(parseCsv(',,\n\nx,', ',')).toEqual([['', '', ''], [''], ['x', '']])
		expect(parseCsv('')).toEqual([])
		expect(parseCsv('""')).toEqual([['']])
	})

	test('a quote that never closes is a literal quote', () => {
		expect(parseCsv('"open,b\nc,d', ',')).toEqual([
			['"open', 'b'],
			['c', 'd']
		])
	})

	test('text after a closing quote is kept', () => {
		expect(parseCsv('"ab"c,d', ',')).toEqual([['abc', 'd']])
	})

	test('an explicit delimiter wins over detection', () => {
		expect(parseCsv('a;b,c', ',')).toEqual([['a;b', 'c']])
	})
})

describe('detecting the delimiter', () => {
	test('comma, semicolon and tab', () => {
		expect(detectDelimiter('a,b,c\n1,2,3')).toBe(',')
		expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
		expect(detectDelimiter('a\tb\n1\t2')).toBe('\t')
	})

	test('a decimal-comma file is split on semicolons', () => {
		expect(parseCsv('Vare;Pris\nKaffe;12,50\nTe;8,25')).toEqual([
			['Vare', 'Pris'],
			['Kaffe', '12,50'],
			['Te', '8,25']
		])
	})

	test('commas inside quoted text do not count', () => {
		expect(detectDelimiter('name;note\nAda;"x, y, z"\nBo;"a, b"')).toBe(';')
		expect(detectDelimiter('name,note\nAda,"x; y"\nBo,"a; b"')).toBe(',')
	})

	test('uneven records: the delimiter giving the first record the most fields; none at all: comma', () => {
		expect(detectDelimiter('a;b;c\n1;2\n1,2')).toBe(';')
		expect(detectDelimiter('just one column\nof text')).toBe(',')
	})
})

describe('writing CSV', () => {
	test('only cells that need it are quoted, with CRLF line ends', () => {
		expect(toCsv([['a', 'b,c', 'say "hi"'], ['two\nlines', '', 'x']])).toBe('a,"b,c","say ""hi"""\r\n"two\nlines",,x')
	})

	test('another delimiter quotes that delimiter instead', () => {
		expect(toCsv([['1,5', 'a;b']], ';')).toBe('1,5;"a;b"')
	})

	test('a round trip gives the same rows', () => {
		const rows = [
			['name', 'note', 'amount'],
			['Ada', 'line 1\r\nline 2', '1,234.5'],
			['"quoted"', '', ' spaced ']
		]
		expect(parseCsv(toCsv(rows))).toEqual(rows)
		expect(parseCsv(toCsv(rows, ';'), ';')).toEqual(rows)
		expect(parseCsv(toCsv(rows, '\t'))).toEqual(rows)
	})
})

import { describe, expect, test } from 'bun:test'
import { parseReference, parseSizeOption, renderedReferenceText, takeReferencePosition, withSizeOption } from './reference'
import { scan } from './scan'

describe('reference options', () => {
	test('options follow | or \\| and leave the target alone', () => {
		expect(parseReference('Picture')).toEqual({ kind: 'property', name: 'Picture' })
		expect(parseReference('Picture|100')).toEqual({ kind: 'property', name: 'Picture', options: ['100'] })
		expect(parseReference('People/Arthur:Picture | 80x40 | circle')).toEqual({
			kind: 'property',
			note: 'People/Arthur',
			name: 'Picture',
			options: ['80x40', 'circle']
		})
		expect(parseReference('Picture\\|100')).toEqual({ kind: 'property', name: 'Picture', options: ['100'] })
		expect(parseReference('\\$x|5')).toEqual({ kind: 'variable', name: 'x', options: ['5'] })
		expect(parseReference('|100')).toBeNull()
		// A bare `|` still counts: it is what turns an image value into a picture.
		expect(parseReference('Picture|')).toEqual({ kind: 'property', name: 'Picture', options: [] })
	})

	test('sizes', () => {
		expect(parseSizeOption('100')).toEqual({ width: 100, height: 100 })
		expect(parseSizeOption(' 120x 60 ')).toEqual({ width: 120, height: 60 })
		expect(parseSizeOption('0')).toBeNull()
		expect(parseSizeOption('circle')).toBeNull()
		expect(parseSizeOption('12345')).toBeNull()
	})

	test('dragging writes or replaces the size, keeping other options', () => {
		expect(withSizeOption('Picture', { width: 64, height: 64 }, false)).toBe('Picture|64')
		expect(withSizeOption('Picture|circle|20', { width: 64, height: 32 }, false)).toBe('Picture|circle|64x32')
		expect(withSizeOption('Picture ', { width: 50, height: 50 }, true)).toBe('Picture\\|50')
		expect(withSizeOption('Picture\\|20', { width: 50, height: 50 }, false)).toBe('Picture\\|50')
		expect(withSizeOption('Picture|', { width: 50, height: 50 }, false)).toBe('Picture|50')
		expect(withSizeOption('Picture|100|circle|80x40', { width: 30, height: 30 }, false)).toBe('Picture|circle|30')
	})

	test('Reading view shows \\| as |', () => {
		expect(renderedReferenceText('Picture\\|100')).toBe('Picture|100')
	})
})

describe('cell references', () => {
	test('cells and ranges of another note carry `cells`, split at the first colon', () => {
		const one = parseReference('Budget:A6')
		expect(one).toMatchObject({ kind: 'property', note: 'Budget', name: 'A6' })
		expect(one?.kind === 'property' && one.cells?.range).toEqual({ start: { row: 5, col: 0 }, end: { row: 5, col: 0 } })
		const range = parseReference('Path/To/Budget:A1:C4')
		expect(range).toMatchObject({ kind: 'property', note: 'Path/To/Budget', name: 'A1:C4' })
		expect(range?.kind === 'property' && range.cells?.text).toBe('A1:C4')
		expect(parseReference("Budget:'Sheet 2'!B2")).toMatchObject({ note: 'Budget', cells: { sheet: 'Sheet 2' } })
	})

	test('fixed cells are cells, other $names stay variables', () => {
		expect(parseReference('Budget:$A$1')).toMatchObject({ kind: 'property', cells: { text: '$A$1' } })
		expect(parseReference('Budget:\\$Q1')).toMatchObject({ kind: 'property', cells: { text: '$Q1' } })
		expect(parseReference('Budget:$total')).toEqual({ kind: 'variable', note: 'Budget', name: 'total' })
		expect(parseReference('Budget$total')).toEqual({ kind: 'variable', note: 'Budget', name: 'total' })
	})

	test('properties that are not cell-shaped keep today’s meaning', () => {
		expect(parseReference('People/Arthur:Picture')).toEqual({ kind: 'property', note: 'People/Arthur', name: 'Picture' })
		expect(parseReference('A6')).toEqual({ kind: 'property', name: 'A6' })
	})
})

describe('takeReferencePosition', () => {
	test('escaped references in the file match their rendered text, in order', () => {
		// What auto-escape writes; Reading view shows each {{\$v}} as {{$v}}.
		const text = '**\\$v = 1**, so {{\\$v}} and later **\\$v = 2** then {{\\$v}}'
		const remaining = [...scan(text).references]
		const first = takeReferencePosition(remaining, '$v')
		const second = takeReferencePosition(remaining, '$v')
		expect(text.slice(first, first + 7)).toBe('{{\\$v}}')
		expect(second).toBeGreaterThan(first)
		expect(text.indexOf('**\\$v = 2**')).toBeLessThan(second)
		expect(takeReferencePosition(remaining, '$v')).toBe(Number.POSITIVE_INFINITY)
	})

	test('different references are matched separately', () => {
		const remaining = [...scan('{{$a}} {{$b}} {{$a}}').references]
		expect(takeReferencePosition(remaining, '$b')).toBe(7)
		expect(takeReferencePosition(remaining, '$a')).toBe(0)
		expect(takeReferencePosition(remaining, '$a')).toBe(14)
	})
})

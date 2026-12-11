/*
	`formatCellDisplay` hands rich values to the value core, so every caller of it (and of
	`formatCellValue`) shows them as cells should: the commit that adds that one line carries this test.
*/

import { expect, test } from 'bun:test'
import { formatCellDisplay, formatCellValue } from '../sheets/number-format'
import { cellDisplay } from './value-text'
import { complex, dateValue, exact, expression, interval, quantity, solutions } from './value'

const values = [exact(1n, 3n), complex(3, 4), quantity(5, 'km'), dateValue(46380, 'date'), expression({ type: 'symbol', name: 'x' }), solutions([-7, 7]), interval(-2, 2)]

test('formatCellDisplay shows a rich value as the value core does, in automatic and in a number format', () => {
	for (const value of values) {
		expect(formatCellDisplay(value, undefined, 'en-US')).toEqual(cellDisplay(value, undefined, 'en-US'))
		expect(formatCellValue(value, { kind: 'number', decimals: 2 }, 'en-US')).toBe(cellDisplay(value, { kind: 'number', decimals: 2 }, 'en-US').text)
	}
	expect(formatCellValue(exact(1n, 3n), { kind: 'number', decimals: 2 }, 'en-US')).toBe('0.33')
})

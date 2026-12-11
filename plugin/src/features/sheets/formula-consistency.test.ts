import { describe, expect, test } from 'bun:test'
import { parseCell } from './address'
import { formulaInconsistency, type InputReader } from './formula-consistency'

/** A sheet's inputs by A1 address. */
function sheet(inputs: Record<string, string>): InputReader {
	const byKey = new Map(Object.entries(inputs).map(([address, input]) => {
		const at = parseCell(address)!
		return [`${at.row},${at.col}`, input]
	}))
	return (row, col) => byKey.get(`${row},${col}`)
}

/** The inconsistency found at an address. */
const at = (inputs: Record<string, string>, address: string) => {
	const cell = parseCell(address)!
	return formulaInconsistency(sheet(inputs), cell.row, cell.col)
}

describe('a formula breaking its column (mutant: the neighbours not required to agree, or the shift left out)', () => {
	test('marked between two agreeing neighbours, with the formula they imply', () => {
		const found = at({ C1: '=A1*2', C2: '=A2*5', C3: '=A3*2' }, 'C2')
		expect(found).toEqual({ reason: 'Inconsistent formula: it differs from the formulas above and below it.', from: 'above', input: '=A2*2' })
	})

	test('not marked when it fits once shifted, or matches only in another case and spacing', () => {
		expect(at({ C1: '=A1*2', C2: '=A2*2', C3: '=A3*2' }, 'C2')).toBeNull()
		expect(at({ C1: '=SUM($A$1:A1)', C2: '=sum($a$1:a2)', C3: '=SUM($A$1:A3)' }, 'C2')).toBeNull()
		expect(at({ C1: '=A1*2', C2: '=A2 * 2', C3: '=A3*2' }, 'C2')).toBeNull()
	})

	test('not marked when the neighbours disagree, or one of them is no formula', () => {
		expect(at({ C1: '=A1*2', C2: '=A2*5', C3: '=A3*3' }, 'C2')).toBeNull()
		expect(at({ C1: '=A1*2', C2: '=A2*5', C3: '7' }, 'C2')).toBeNull()
		expect(at({ C2: '=A2*5', C3: '=A3*2' }, 'C2')).toBeNull()
	})

	test('a named cell or a literal is never marked, and never a neighbour', () => {
		expect(at({ C1: '=A1*2', C2: '$x =A2*5', C3: '=A3*2' }, 'C2')).toBeNull()
		expect(at({ C1: '$a =A1*2', C2: '=A2*5', C3: '$b =A3*2' }, 'C2')).toBeNull()
	})
})

describe('emphasis and strings (mutant: inputs compared with their emphasis, or spaces dropped inside strings)', () => {
	test('a bolded formula fitting its column is not marked; a broken one is, and its fix has no emphasis of its own', () => {
		expect(at({ C1: '=A1*2', C2: '**=A2*2**', C3: '=A3*2' }, 'C2')).toBeNull()
		expect(at({ C1: '**=A1*2**', C2: '=A2*5', C3: '**=A3*2**' }, 'C2')?.input).toBe('=A2*2')
	})

	test('a space inside a string is part of the formula', () => {
		expect(at({ C1: '=A1&" a"', C2: '=A2&"a"', C3: '=A3&" a"' }, 'C2')?.input).toBe('=A2&" a"')
	})
})

describe('a formula breaking its row (mutant: only columns checked)', () => {
	test('marked between agreeing left and right neighbours; the fix copies from the left', () => {
		expect(at({ A3: '=A1+A2', B3: '=B1*B2', C3: '=C1+C2' }, 'B3')).toEqual({
			reason: 'Inconsistent formula: it differs from the formulas left and right of it.',
			from: 'left',
			input: '=B1+B2'
		})
		expect(at({ A3: '=A1+A2', B3: '=B1+B2', C3: '=C1+C2' }, 'B3')).toBeNull()
	})

	test('a cell fitting its column is not marked for its row (mutant: the row checked after a fitting column)', () => {
		expect(at({ B2: '=A2*2', B3: '=A3*2', B4: '=A4*2', A3: '=X1', C3: '=Z1' }, 'B3')).toBeNull()
	})
})

describe('the cache (mutant: keyed without the axis)', () => {
	test('the same three inputs read along a row and along a column give each axis its own answer', () => {
		// Down a column, `=A1` two rows on is `=A3`: the neighbours agree, and `=X9` breaks them.
		const inputs = { B1: '=A1', B2: '=X9', B3: '=A3' }
		expect(at(inputs, 'B2')?.from).toBe('above')
		const row = { A5: '=A1', B5: '=X9', C5: '=A3' }
		// Along a row, `=A1` shifted two columns is `=C1`, not `=A3`: no pattern.
		expect(at(row, 'B5')).toBeNull()
	})
})

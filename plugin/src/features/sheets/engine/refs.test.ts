import { describe, expect, test } from 'bun:test'
import { maxRows } from '../address'
import { adjustForStructure, followedFormula, formulaRanges, formulaShape, functionAt, namedReference, normaliseFormula, relativeFormula, renameSheet, shiftFormula, type RowsReordered } from './refs'

describe('shiftFormula', () => {
	test('relative parts shift, `$` parts stay', () => {
		expect(shiftFormula('=A1+$B$1+B$2+$C3', 1, 1)).toBe('=B2+$B$1+C$2+$C4')
		expect(shiftFormula('=SUM(A1:B2)', 2, 0)).toBe('=SUM(A3:B4)')
		expect(shiftFormula('=SUM(A:A)', 5, 1)).toBe('=SUM(B:B)')
		expect(shiftFormula('=SUM(2:2)', 1, 3)).toBe('=SUM(3:3)')
		expect(shiftFormula("='Sheet 2'!A1", 1, 0)).toBe("='Sheet 2'!A2")
	})

	test('a reference pushed off the grid becomes #REF!', () => {
		expect(shiftFormula('=A1+B2', -1, 0)).toBe('=#REF!+B1')
		expect(shiftFormula('=SUM(A1:A2)', 0, -1)).toBe('=SUM(#REF!)')
		expect(shiftFormula(`=A${maxRows}`, 1, 0)).toBe('=#REF!')
	})

	test('strings, variables, outside references and spacing are untouched', () => {
		expect(shiftFormula('="A1" & A1 & $tax & {{Budget:A1}}', 1, 0)).toBe('="A1" & A2 & $tax & {{Budget:A1}}')
		expect(shiftFormula('$total =SUM(A1:A3)', 1, 0)).toBe('$total =SUM(A2:A4)')
		expect(shiftFormula('A1 is text', 1, 0)).toBe('A1 is text')
	})
})

describe('formulaShape', () => {
	test('every reference is left out, whatever it names and however it is written; the rest is kept', () => {
		expect(formulaShape('=SUM(B$2:B5)*2')).toBe('=SUM(#)*2')
		expect(formulaShape('=Data!A2+$A$1&"B2"')).toBe('=#+#&"B2"')
		expect(formulaShape('=SUM(B:B)+rate')).toBe('=SUM(#)+rate')
		expect(formulaShape('Total {{=B6}}')).toBe('Total {{=#}}')
	})

	test('a reference that lost its cells counts as one', () => {
		expect(formulaShape('=#REF!+1')).toBe(formulaShape('=B2+1'))
	})

	test('a number is not a reference, and an input that is no formula comes back as it is', () => {
		expect(formulaShape('=2+3')).toBe('=2+3')
		expect(formulaShape('B2')).toBe('B2')
	})
})

describe('relativeFormula', () => {
	test('references to its own sheet read as offsets from the cell; `$` parts as fixed rows and columns', () => {
		expect(relativeFormula('=B5*2', 5, 2)).toBe('=R[-1]C[-1]*2')
		expect(relativeFormula('=A2+B3', 1, 0)).toBe(relativeFormula('=A9+B10', 8, 0))
		expect(relativeFormula('=$B$5+B$5+$B5', 4, 1)).toBe('=R4C1+R4C[0]+R[0]C1')
	})

	test('whole columns and rows as offset ranges', () => {
		expect(relativeFormula('=SUM(A:A)', 0, 2)).toBe('=SUM(C[-2]:C[-2])')
		expect(relativeFormula('=SUM(3:5)', 4, 0)).toBe('=SUM(R[-2]:R[0])')
	})

	test('other sheets, `{{…}}`, strings, function names and plain text kept as written, so rows apart stay apart', () => {
		expect(relativeFormula('=Data!A9+LOG10(3)', 4, 1)).toBe('=Data!A9+LOG10(3)')
		expect(relativeFormula('=Data!A5', 4, 1)).not.toBe(relativeFormula('=Data!A9', 8, 1))
		expect(relativeFormula('="A1" & {{Budget:A1}}', 0, 0)).toBe('="A1" & {{Budget:A1}}')
		expect(relativeFormula('A1 is text', 3, 3)).toBe('A1 is text')
	})
})

describe('adjustForStructure', () => {
	const insertRow = { sheet: 'Sheet 1', axis: 'row' as const, at: 1, count: 1 }
	const deleteRows = { sheet: 'Sheet 1', axis: 'row' as const, at: 1, count: -2 }

	test('inserted rows move references below them and grow ranges across them', () => {
		expect(adjustForStructure('=A1+A5+$A$5', insertRow, 'Sheet 1')).toBe('=A1+A6+$A$6')
		expect(adjustForStructure('=SUM(A1:A3)', insertRow, 'Sheet 1')).toBe('=SUM(A1:A4)')
		expect(adjustForStructure('=SUM(A2:A3)', insertRow, 'Sheet 1')).toBe('=SUM(A3:A4)')
		expect(adjustForStructure('=SUM(A:A)', insertRow, 'Sheet 1')).toBe('=SUM(A:A)')
	})

	test('deleted rows make references into them #REF! and shrink ranges', () => {
		expect(adjustForStructure('=A2', deleteRows, 'Sheet 1')).toBe('=#REF!')
		expect(adjustForStructure('=A1+A10', deleteRows, 'Sheet 1')).toBe('=A1+A8')
		expect(adjustForStructure('=SUM(A1:A5)', deleteRows, 'Sheet 1')).toBe('=SUM(A1:A3)')
		expect(adjustForStructure('=SUM(A2:A5)', deleteRows, 'Sheet 1')).toBe('=SUM(A2:A3)')
		expect(adjustForStructure('=SUM(A2:A3)', deleteRows, 'Sheet 1')).toBe('=SUM(#REF!)')
		expect(adjustForStructure('=SUM(A3:A)', deleteRows, 'Sheet 1')).toBe('=SUM(A2:A)')
	})

	test('only references into the changed sheet move', () => {
		expect(adjustForStructure("='Sheet 2'!A5+A5", insertRow, 'Sheet 1')).toBe("='Sheet 2'!A5+A6")
		expect(adjustForStructure('=A5+Data!A5', { ...insertRow, sheet: 'data' }, 'Sheet 1')).toBe('=A5+Data!A6')
	})

	test('columns', () => {
		expect(adjustForStructure('=SUM(A:C)+D1', { sheet: 'Sheet 1', axis: 'col', at: 1, count: 1 }, 'Sheet 1')).toBe('=SUM(A:D)+E1')
		expect(adjustForStructure('=B1+C1', { sheet: 'Sheet 1', axis: 'col', at: 1, count: -1 }, 'Sheet 1')).toBe('=#REF!+B1')
	})
})

describe('followedFormula', () => {
	/** Remove duplicates undone on Sheet 1, rows 2 to 4, columns A to D: row 2 stays, row 3 goes to row 4, row 4 goes. */
	const undone: RowsReordered = { sheet: 'Sheet 1', first: 1, cols: [0, 3], order: [1, 3, -1] }
	/** A sort of rows 2 to 4, columns A to D, reversing them. */
	const reversed: RowsReordered = { sheet: 'Sheet 1', first: 1, cols: [0, 3], order: [3, 2, 1] }

	test('each reference names the cell it read where that cell went; `$` parts too, as the cells themselves moved', () => {
		expect(followedFormula('=B2*10', 'Sheet 1', reversed)).toBe('=B4*10')
		expect(followedFormula('=$B$2+B$4+$C3', 'Sheet 1', reversed)).toBe('=$B$4+B$2+$C3')
		expect(followedFormula('=B3*10', 'Sheet 1', undone)).toBe('=B4*10')
		expect(followedFormula("='Sheet 1'!B2", 'Sheet 2', reversed)).toBe("='Sheet 1'!B4")
	})

	test("what the move left where it was stays as written: other rows, other columns, other sheets, the formula's own sheet named otherwise", () => {
		expect(followedFormula('=B1+B5+E3+Data!B2', 'Sheet 1', reversed)).toBe('=B1+B5+E3+Data!B2')
		expect(followedFormula('=B2', 'Sheet 2', reversed)).toBe('=B2')
		expect(followedFormula('=B2', 'sheet 1', reversed)).toBe('=B4')
		expect(followedFormula('plain', 'Sheet 1', reversed)).toBe('plain')
	})

	test('a range follows when every cell it covers moved by one number of rows, none taken away', () => {
		expect(followedFormula('=SUM(A3:C3)', 'Sheet 1', undone)).toBe('=SUM(A4:C4)')
		expect(followedFormula('=SUM(B1:B2)', 'Sheet 1', undone)).toBe('=SUM(B1:B2)')
		expect(followedFormula('=SUM(B5:B9)+SUM(E2:E4)', 'Sheet 1', reversed)).toBe('=SUM(B5:B9)+SUM(E2:E4)')
	})

	test('anything else has nowhere to follow to: scattered, reordered, split by the columns, open-ended, or a cell taken away', () => {
		expect(followedFormula('=SUM(B2:B3)', 'Sheet 1', undone)).toBeNull()
		expect(followedFormula('=SUM(B2:B4)', 'Sheet 1', reversed)).toBeNull()
		expect(followedFormula('=SUM(B3:E3)', 'Sheet 1', undone)).toBeNull()
		expect(followedFormula('=SUM(B:B)', 'Sheet 1', reversed)).toBeNull()
		expect(followedFormula('=SUM(3:3)', 'Sheet 1', undone)).toBeNull()
		expect(followedFormula('=B4*10', 'Sheet 1', undone)).toBeNull()
		expect(followedFormula('=SUM(B2:B5)', 'Sheet 1', undone)).toBeNull()
	})

	test('a range open past the moved rows follows when none of them moved', () => {
		expect(followedFormula('=SUM(B:B)', 'Sheet 1', { ...reversed, order: [1, 2, 3] })).toBe('=SUM(B:B)')
		expect(followedFormula('=SUM(E:E)', 'Sheet 1', reversed)).toBe('=SUM(E:E)')
	})

	test("a named range, never rewritten, has nowhere to follow to over any cell the move moved; over cells it left, it stays", () => {
		const names = new Map([
			['qtys', namedReference("'Sheet 1'!B2:B4", 'Sheet 1')!],
			['crec', namedReference('A3:C3', 'Sheet 1')!],
			['heads', namedReference('$A$1:$D$1', 'Sheet 1')!],
			['there', namedReference("'Sheet 2'!B2:B4", 'Sheet 1')!]
		])
		expect(followedFormula('=INDEX(qtys,1)', 'Sheet 1', reversed, names)).toBeNull()
		expect(followedFormula('=COUNTA(CRec)', 'Sheet 1', undone, names)).toBeNull()
		expect(followedFormula('=COUNTA(heads)+SUM(there)+B2', 'Sheet 1', reversed, names)).toBe('=COUNTA(heads)+SUM(there)+B4')
		// (A word no name has is left alone: a function's own name, or one a formula gives a value with LET.)
		expect(followedFormula('=LET(x,B2,x*2)', 'Sheet 1', reversed, names)).toBe('=LET(x,B4,x*2)')
	})
})

describe('namedReference', () => {
	test("a name's range as a formula reads it: its sheet, or the first sheet when it names none; null when it isn't one", () => {
		expect(namedReference("'Sheet 2'!$B$2:$B$4", 'Sheet 1')).toMatchObject({ sheet: 'Sheet 2', start: { row: 1, col: 1, absRow: true }, end: { row: 3 } })
		expect(namedReference('B2', 'Sheet 1')).toMatchObject({ sheet: 'Sheet 1', start: { row: 1, col: 1 } })
		expect([namedReference('#REF!', 'Sheet 1'), namedReference('B2+B3', 'Sheet 1')]).toEqual([null, null])
	})
})

describe('renameSheet', () => {
	test('renames references to the sheet, quoting when needed', () => {
		expect(renameSheet("='Sheet 1'!A1+Data!B2+data!C3", 'Data', 'My Data')).toBe("='Sheet 1'!A1+'My Data'!B2+'My Data'!C3")
		expect(renameSheet("='My Data'!A1", 'My Data', 'Data')).toBe('=Data!A1')
		expect(renameSheet('="Data!A1"&A1', 'Data', 'X')).toBe('="Data!A1"&A1')
	})
})

describe('formulaRanges', () => {
	test('every reference with its span and cells', () => {
		expect(formulaRanges('=SUM(A1:B2, Data!C3)')).toEqual([
			{ start: 5, end: 10, text: 'A1:B2', range: { start: { row: 0, col: 0 }, end: { row: 1, col: 1 } } },
			{ start: 12, end: 19, text: 'Data!C3', sheet: 'Data', range: { start: { row: 2, col: 2 }, end: { row: 2, col: 2 } } }
		])
		expect(formulaRanges('=SUM(A1:')).toHaveLength(1)
		expect(formulaRanges('plain text A1')).toEqual([])
	})
})

describe('normaliseFormula', () => {
	test('upper-cases names and references, writes `;` between arguments as `,`', () => {
		expect(normaliseFormula('=sum(a1;b$2)+if(true;{1;2};0)')).toBe('=SUM(A1,B$2)+IF(TRUE,{1;2},0)')
		expect(normaliseFormula('=concat("a;b";$tax)')).toBe('=CONCAT("a;b",$tax)')
		expect(normaliseFormula("='sheet 2'!a1:b2+#n/a")).toBe("='sheet 2'!A1:B2+#N/A")
	})
})

describe('functionAt', () => {
	test('the innermost call and argument at the caret', () => {
		expect(functionAt('=ROUND(A1, ', 11)).toEqual({ name: 'ROUND', argIndex: 1 })
		expect(functionAt('=ROUND(', 7)).toEqual({ name: 'ROUND', argIndex: 0 })
		const nested = '=IF(A1>0, SUM(1,'
		expect(functionAt(nested, nested.length)).toEqual({ name: 'SUM', argIndex: 1 })
		expect(functionAt('=IF(A1, SUM(1,2), ', 18)).toEqual({ name: 'IF', argIndex: 2 })
		expect(functionAt('=SUM({1,2', 9)).toEqual({ name: 'SUM', argIndex: 0 })
		expect(functionAt('=1+2', 4)).toBeNull()
		expect(functionAt('=sum(1;', 7)).toEqual({ name: 'SUM', argIndex: 1 })
	})
})

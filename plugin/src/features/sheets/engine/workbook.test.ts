import { describe, expect, test } from 'bun:test'
import type { CellValue } from '../model'
import { evaluateStandalone, type ExternalResolver } from './workbook'
import { resultOf, spreadsheetWith, valueOf, workbookWith } from './workbook-fixture'

/** An external resolver over plain maps, whose contents tests may change. */
function resolver(variables: Record<string, CellValue> = {}, references: Record<string, CellValue | CellValue[][]> = {}): ExternalResolver & { variables: Record<string, CellValue> } {
	return {
		variables,
		variable: (name) => variables[name],
		reference: (raw) => references[raw] ?? { error: '#REF!', message: `No ${raw}` }
	}
}

describe('dependency updates', () => {
	test('a changed input recalculates what reads it and reports every changed cell', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '=SUM(A1:A2)', B1: '=A3*10', C1: '=5' })
		expect(valueOf(book, 'B1')).toBe(30)
		const changed = book.setInput('s1', 'A1', '10')
		expect(valueOf(book, 'A3')).toBe(12)
		expect(valueOf(book, 'B1')).toBe(120)
		expect([...changed].sort()).toEqual(['s1!A1', 's1!A3', 's1!B1'])
	})

	test('setting the same input again changes nothing', () => {
		const book = workbookWith({ A1: '1', B1: '=A1' })
		expect(book.setInput('s1', 'A1', '1').size).toBe(0)
	})

	test('clearing an input makes readers see a blank', () => {
		const book = workbookWith({ A1: '4', B1: '=A1*2', C1: '=ISBLANK(A1)' })
		book.setInput('s1', 'A1', undefined)
		expect(valueOf(book, 'A1')).toBeNull()
		expect(valueOf(book, 'B1')).toBe(0)
		expect(valueOf(book, 'C1')).toBe(true)
	})

	test('a whole-column reference sees a cell typed far below the data', () => {
		const book = workbookWith({ A1: '1', B1: '=SUM(A:A)', C1: '=COUNTA(A2:A)' })
		const changed = book.setInput('s1', 'A5000', '9')
		expect(valueOf(book, 'B1')).toBe(10)
		expect(valueOf(book, 'C1')).toBe(1)
		expect(changed.has('s1!B1')).toBe(true)
	})

	test('whole columns follow the used area when another column grows or shrinks it', () => {
		const book = workbookWith({ A1: '1', B10: 'x', D1: '=COUNTBLANK(A:A)', C1: '=SUM(A:A*0+1)', E2: '=COUNTBLANK(3:3)' })
		expect([valueOf(book, 'D1'), valueOf(book, 'C1'), valueOf(book, 'E2')]).toEqual([9, 10, 5])
		book.setInput('s1', 'B20', 'y')
		expect([valueOf(book, 'D1'), valueOf(book, 'C1')]).toEqual([19, 20])
		book.setInput('s1', 'B20', undefined)
		expect([valueOf(book, 'D1'), valueOf(book, 'C1')]).toEqual([9, 10])
		book.setInput('s1', 'H5', 'z')
		expect(valueOf(book, 'E2')).toBe(8)
	})

	test('a whole column spilled below the data does not feed on its own spill', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', C2: '=A:A' })
		expect(resultOf(book, 'C2')).toEqual([[1], [2], [3]])
		// The spill now ends on row 4, below the data; recalculating must not read A4 because of it.
		book.setInput('s1', 'A1', '5')
		expect(resultOf(book, 'C2')).toEqual([[5], [2], [3]])
		book.setInput('s1', 'A4', '4')
		expect(resultOf(book, 'C2')).toEqual([[5], [2], [3], [4]])
	})

	test('the range operator only depends on what can end the range, so an index to the right is no cycle', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', C1: '2', B1: '=SUM(A1:INDEX(A:A,C1))' })
		expect(valueOf(book, 'B1')).toBe(3)
		book.setInput('s1', 'C1', '3')
		expect(valueOf(book, 'B1')).toBe(6)
	})

	test('a range built with the range operator depends on everything inside it', () => {
		const book = workbookWith({ A1: '2', B1: '1', B2: '2', B3: '3', D1: '=SUM(B1:INDEX(B1:B3,A1))' })
		expect(valueOf(book, 'D1')).toBe(3)
		book.setInput('s1', 'A1', '3')
		expect(valueOf(book, 'D1')).toBe(6)
		book.setInput('s1', 'B3', '10')
		expect(valueOf(book, 'D1')).toBe(13)
	})

	test('a formula replaced by a literal stops reading its old references', () => {
		const book = workbookWith({ A1: '1', B1: '=A1+1' })
		book.setInput('s1', 'B1', '7')
		const changed = book.setInput('s1', 'A1', '2')
		expect(valueOf(book, 'B1')).toBe(7)
		expect(changed.has('s1!B1')).toBe(false)
	})

	test('long chains calculate without overflowing the stack', () => {
		const cells: Record<string, string> = { A1: '1' }
		for (let row = 2; row <= 20_000; row++) cells[`A${row}`] = `=A${row - 1}+1`
		const book = workbookWith(cells)
		expect(valueOf(book, 'A20000')).toBe(20_000)
		book.setInput('s1', 'A1', '101')
		expect(valueOf(book, 'A20000')).toBe(20_100)
	})

	test('a formula that does not parse shows #ERROR!, and readers see it', () => {
		const book = workbookWith({ A1: '=1+', B1: '=A1' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#ERROR!', message: 'Formula parse error.' })
		expect(valueOf(book, 'B1')).toMatchObject({ error: '#ERROR!' })
	})
})

describe('cycles', () => {
	test('every cell in a cycle is #REF! "Circular dependency detected", and readers see the error', () => {
		const book = workbookWith({ A1: '=B1+1', B1: '=A1+1', C1: '=A1' })
		const cycle: CellValue = { error: '#REF!', message: 'Circular dependency detected' }
		expect(valueOf(book, 'A1')).toEqual(cycle)
		expect(valueOf(book, 'B1')).toEqual(cycle)
		expect(valueOf(book, 'C1')).toMatchObject({ error: '#REF!' })
	})

	test('a cell reading itself, directly or through its own column, is a cycle', () => {
		const book = workbookWith({ A1: '=A1', B1: '=SUM(B:B)', C3: '=SUM(C1:C3)' })
		for (const address of ['A1', 'B1', 'C3']) expect(valueOf(book, address)).toMatchObject({ error: '#REF!', message: 'Circular dependency detected' })
	})

	test('breaking a cycle recalculates its cells', () => {
		const book = workbookWith({ A1: '=B1+1', B1: '=A1+1' })
		book.setInput('s1', 'B1', '5')
		expect(valueOf(book, 'A1')).toBe(6)
	})

	test('a branch IF does not take still counts as a dependency', () => {
		const book = workbookWith({ A1: '=IF(FALSE,B1,1)', B1: '=A1' })
		expect(valueOf(book, 'A1')).toMatchObject({ message: 'Circular dependency detected' })
	})
})

describe('spills', () => {
	test('an array result spills right and down, and spilled cells know their anchor', () => {
		const book = workbookWith({ B2: '=SEQUENCE(2,3)' })
		expect(resultOf(book, 'B2')).toEqual([
			[1, 2, 3],
			[4, 5, 6]
		])
		expect(book.spillSource('s1', 2, 3)).toEqual({ row: 1, col: 1 })
		expect(book.spillSource('s1', 1, 1)).toBeNull()
		expect(book.usedRange('s1')).toEqual({ start: { row: 0, col: 0 }, end: { row: 2, col: 3 } })
	})

	test('input in the way blocks the spill with #REF!, and clearing it lets the array spill again', () => {
		const book = workbookWith({ A1: '=SEQUENCE(3)', B1: '=SUM(A1:A3)' })
		expect(valueOf(book, 'B1')).toBe(6)

		const blocked = book.setInput('s1', 'A3', 'x')
		expect(valueOf(book, 'A1')).toEqual({ error: '#REF!', message: 'Array result was not expanded because it would overwrite data in A3.' })
		expect(valueOf(book, 'A2')).toBeNull()
		expect(valueOf(book, 'A3')).toBe('x')
		expect(valueOf(book, 'B1')).toMatchObject({ error: '#REF!' })
		expect([...blocked].sort()).toEqual(['s1!A1', 's1!A2', 's1!A3', 's1!B1'])

		const freed = book.setInput('s1', 'A3', undefined)
		expect(resultOf(book, 'A1')).toEqual([[1], [2], [3]])
		expect(valueOf(book, 'B1')).toBe(6)
		expect(freed.has('s1!A2')).toBe(true)
	})

	test('a spill that grows under a reader recalculates the reader', () => {
		const book = workbookWith({ A1: '2', B1: '=SEQUENCE(A1)', D1: '=B3+0', D2: '=SUM(B:B)' })
		expect(valueOf(book, 'D1')).toBe(0)
		const changed = book.setInput('s1', 'A1', '3')
		expect(valueOf(book, 'B3')).toBe(3)
		expect(valueOf(book, 'D1')).toBe(3)
		expect(valueOf(book, 'D2')).toBe(6)
		expect(changed.has('s1!B3')).toBe(true)
		expect(changed.has('s1!D1')).toBe(true)
	})

	test('a spill that shrinks blanks the cells it left', () => {
		const book = workbookWith({ A1: '3', B1: '=SEQUENCE(A1)' })
		const changed = book.setInput('s1', 'A1', '1')
		expect(valueOf(book, 'B1')).toBe(1)
		expect(valueOf(book, 'B3')).toBeNull()
		expect(book.spillSource('s1', 2, 1)).toBeNull()
		expect(changed.has('s1!B3')).toBe(true)
	})

	test('an array that shrinks to a smaller array blanks the cells it left, and reports them', () => {
		const book = workbookWith({ B1: '5', A1: '=SEQUENCE(B1)' })
		const changed = book.setInput('s1', 'B1', '2')
		expect(resultOf(book, 'A1')).toEqual([[1], [2]])
		expect(valueOf(book, 'A3')).toBeNull()
		expect(valueOf(book, 'A5')).toBeNull()
		expect([...changed].sort()).toEqual(['s1!A3', 's1!A4', 's1!A5', 's1!B1'])
	})

	test('every spilled cell whose value changed is reported, not only the anchor', () => {
		const book = workbookWith({ B1: '1', A1: '=SEQUENCE(3,1,B1)' })
		const changed = book.setInput('s1', 'B1', '10')
		expect(resultOf(book, 'A1')).toEqual([[10], [11], [12]])
		expect([...changed].sort()).toEqual(['s1!A1', 's1!A2', 's1!A3', 's1!B1'])
	})

	test('a formula whose result spills into cells it reads is circular, however it got there', () => {
		const book = workbookWith({ A1: '=SEQUENCE(B1)+SUM(A2:A3)*0', B1: '3' })
		const circular: CellValue = { error: '#REF!', message: 'Circular dependency detected' }
		expect(valueOf(book, 'A1')).toEqual(circular)
		book.setInput('s1', 'B1', '4')
		expect(valueOf(book, 'A1')).toEqual(circular)
		expect(valueOf(book, 'A2')).toBeNull()
	})

	test('a formula reading its own spill through another formula is circular, on load and after edits', () => {
		const circular: CellValue = { error: '#REF!', message: 'Circular dependency detected' }
		const loaded = workbookWith({ A1: '=SEQUENCE(3)+0*B1', B1: '=A3' })
		expect(valueOf(loaded, 'A1')).toEqual(circular)
		const edited = workbookWith({ A1: '=SEQUENCE(3)+0*B1' })
		edited.setInput('s1', 'B1', '=A3')
		expect(valueOf(edited, 'A1')).toEqual(circular)
		expect(valueOf(edited, 'A2')).toBeNull()
	})

	test('two spills that read each other: the earlier anchor spills, whichever came first', () => {
		const circular: CellValue = { error: '#REF!', message: 'Circular dependency detected' }
		const loaded = workbookWith({ A1: '=SEQUENCE(3)+0*C3', C1: '=SEQUENCE(3)+0*A3' })
		const later = workbookWith({ A1: '=SEQUENCE(3)+0*C3' })
		later.setInput('s1', 'C1', '=SEQUENCE(3)+0*A3')
		const earlier = workbookWith({ C1: '=SEQUENCE(3)+0*A3' })
		earlier.setInput('s1', 'A1', '=SEQUENCE(3)+0*C3')
		for (const book of [loaded, later, earlier]) {
			expect(resultOf(book, 'A1')).toEqual([[1], [2], [3]])
			expect(valueOf(book, 'C1')).toEqual(circular)
		}
	})

	test('a spill that feeds itself gives way even when a later spill is on the loop', () => {
		// D7's spill reaches D8, which A8 reads; B7 reads A8; D7 reads B7. That loop needs only D7's
		// own spill, so D7 gives way and A8 (later, but not needed for the loop) spills.
		const cells = { B6: 'x', B7: '=IF(A8>2,B6,B6)', A8: '=SEQUENCE(4)+0*D8', D7: '=SEQUENCE(4)+0*B7' }
		const loaded = workbookWith(cells)
		const edited = workbookWith({ B6: 'x', B7: '=IF(A8>2,B6,B6)', A8: '=SEQUENCE(4)+0*D8' })
		edited.setInput('s1', 'D7', cells.D7)
		for (const book of [loaded, edited]) {
			expect(valueOf(book, 'D7')).toMatchObject({ message: 'Circular dependency detected' })
			expect(resultOf(book, 'A8')).toEqual([[1], [2], [3], [4]])
			expect(valueOf(book, 'B7')).toBe('x')
		}
	})

	test('when a cycle through a spill is broken, the cells around it recover', () => {
		const book = workbookWith({ B1: '5', A1: '=SEQUENCE(3)+0*B1', C1: '=A3+1' })
		book.setInput('s1', 'B1', '=A1+C1*0')
		expect(valueOf(book, 'A1')).toMatchObject({ message: 'Circular dependency detected' })
		expect(valueOf(book, 'C1')).toBe(1)
		book.setInput('s1', 'A1', '7')
		expect(valueOf(book, 'B1')).toBe(7)
		expect(valueOf(book, 'C1')).toBe(1)
	})

	test('two spills: the second one is blocked by the first', () => {
		const book = workbookWith({ A1: '=SEQUENCE(3)', A2: '=1' })
		expect(valueOf(book, 'A1')).toMatchObject({ error: '#REF!' })
		expect(valueOf(book, 'A2')).toBe(1)
	})

	test('a reference to a range spills its values', () => {
		const book = workbookWith({ A1: 'a', A2: 'b', C1: '=A1:A2' })
		expect(resultOf(book, 'C1')).toEqual([['a'], ['b']])
	})
})

describe('sheets and named ranges', () => {
	test('formulas read other sheets by name and update when those cells change', () => {
		const book = workbookWith({ A1: "='Sheet 2'!A1*2", A2: '=SUM(Data!A1:B1)', "'Sheet 2'!A1": '21', 'Data!A1': '1', 'Data!B1': '2' }, { sheets: ['Sheet 2', 'Data'] })
		expect(valueOf(book, 'A1')).toBe(42)
		expect(valueOf(book, 'A2')).toBe(3)
		const changed = book.setInput('s2', 'A1', '1')
		expect(valueOf(book, 'A1')).toBe(2)
		expect(changed.has('s1!A1')).toBe(true)
	})

	test('sheet names are matched without case', () => {
		const book = workbookWith({ A1: '=data!A1', 'Data!A1': '5' }, { sheets: ['Data'] })
		expect(valueOf(book, 'A1')).toBe(5)
	})

	test('an unknown sheet is #REF!', () => {
		const book = workbookWith({ A1: '=Nope!A1' })
		expect(valueOf(book, 'A1')).toEqual({ error: '#REF!', message: "Unresolved sheet name 'Nope'." })
	})

	test('named ranges are read by name, without case, and update', () => {
		const book = workbookWith({ A1: '1', A2: '2', B1: '=SUM(prices)' }, { names: [{ name: 'Prices', range: "'Sheet 1'!A1:A2" }] })
		expect(valueOf(book, 'B1')).toBe(3)
		book.setInput('s1', 'A2', '5')
		expect(valueOf(book, 'B1')).toBe(6)
		expect(book.rangeByText('Prices')).toEqual([[1], [5]])
	})

	test('ranges by text: plain, quoted sheet, whole column, and errors', () => {
		const book = workbookWith({ A1: '1', A2: '2', "'Sheet 2'!B2": 'x' }, { sheets: ['Sheet 2'] })
		expect(book.rangeByText('A1:A2')).toEqual([[1], [2]])
		expect(book.rangeByText("'Sheet 2'!B1:B2")).toEqual([[null], ['x']])
		expect(book.rangeByText('A:A')).toEqual([[1], [2]])
		expect(book.rangeByText('B2', 's2')).toEqual([['x']])
		expect(book.rangeByText('Nope!A1')).toMatchObject({ error: '#REF!' })
		expect(book.rangeByText('hello world')).toMatchObject({ error: '#REF!' })
		expect(book.range('s1', { start: { row: 0, col: 0 }, end: { row: 1, col: 1 } })).toEqual([
			[1, null],
			[2, null]
		])
	})
})

describe('references built while calculating (OFFSET, INDIRECT)', () => {
	/**
	 * Applies edits one by one, then checks every listed cell against a fresh load of the final
	 * inputs (the incremental result must not depend on edit history).
	 */
	function editAndCompare(cells: Record<string, string>, edits: [string, string | undefined][], addresses: string[]) {
		const book = workbookWith(cells)
		const final = { ...cells }
		for (const [address, input] of edits) {
			book.setInput('s1', address, input)
			if (input === undefined) delete final[address]
			else final[address] = input
		}
		const fresh = workbookWith(final)
		for (const address of addresses) expect(valueOf(book, address), address).toEqual(valueOf(fresh, address))
		return book
	}

	test('a named cell that loses its name to another cell lets go of its INDIRECT target', () => {
		// B5 first owns $x and reads D1 through INDIRECT; A1 then takes $x, so B5 stops calculating.
		// D1 reading B5 afterwards must not see a cycle left over from B5's old target.
		const book = editAndCompare(
			{ B5: '$x =INDIRECT(C1)', C1: 'D1', D1: '7' },
			[
				['A1', '$x =1'],
				['D1', '=IFERROR(B5,0)+1']
			],
			['A1', 'B5', 'D1']
		)
		expect(valueOf(book, 'D1')).toBe(1)
	})

	test('position-only arguments are not reads: running totals with OFFSET and ROW of the own cell', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', B1: '=A1', B2: '=OFFSET(B2,-1,0)+A2', B3: '=OFFSET(B3,-1,0)+A3', C1: '=ROW(C1)', D1: '=ROWS(D1:D4)' })
		expect([valueOf(book, 'B2'), valueOf(book, 'B3'), valueOf(book, 'C1'), valueOf(book, 'D1')]).toEqual([3, 6, 1, 4])
		// The running total still follows edits through OFFSET's resolved target.
		editAndCompare({ A1: '1', A2: '2', B1: '=A1', B2: '=OFFSET(B2,-1,0)+A2' }, [['A1', '10']], ['B1', 'B2'])
		book.setInput('s1', 'A1', '10')
		expect(valueOf(book, 'B3')).toBe(15)
	})

	test('a named cell whose INDIRECT points at itself, losing its name, is not left in a cycle', () => {
		const book = editAndCompare({ B5: '$x =INDIRECT(C1)', C1: 'B5' }, [['A1', '$x =1']], ['A1', 'B5'])
		expect(valueOf(book, 'B5')).toMatchObject({ error: '#REF!', message: expect.stringContaining('already defined') })
	})

	test('editing the cell INDIRECT points at recalculates it, and the change is reported', () => {
		const book = workbookWith({ A1: '1', B1: '=INDIRECT("A1")*10' })
		expect(valueOf(book, 'B1')).toBe(10)
		const changed = book.setInput('s1', 'A1', '2')
		expect(valueOf(book, 'B1')).toBe(20)
		expect([...changed].sort()).toEqual(['s1!A1', 's1!B1'])
	})

	test('when the address text changes, INDIRECT follows the new cell and lets go of the old one', () => {
		const book = editAndCompare({ A1: '1', A2: '2', C1: 'A1', B1: '=INDIRECT(C1)' }, [['C1', 'A2']], ['B1'])
		expect(valueOf(book, 'B1')).toBe(2)
		expect(book.setInput('s1', 'A1', '100').has('s1!B1')).toBe(false)
		book.setInput('s1', 'A2', '7')
		expect(valueOf(book, 'B1')).toBe(7)
	})

	test('OFFSET follows its offset cell, and its new target updates it', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', C1: '1', B1: '=OFFSET(A1,C1,0)' })
		expect(valueOf(book, 'B1')).toBe(2)
		book.setInput('s1', 'C1', '2')
		expect(valueOf(book, 'B1')).toBe(3)
		book.setInput('s1', 'A3', '30')
		expect(valueOf(book, 'B1')).toBe(30)
	})

	test('a target that is itself a formula is calculated first, on load and after edits', () => {
		// D1 comes before B1 in load order, so it is calculated before the cell it points at at first.
		const cells = { D1: '=INDIRECT("B1")+1', A1: '1', B1: '=A1*10', E1: '=D1*2' }
		const book = workbookWith(cells)
		expect([valueOf(book, 'D1'), valueOf(book, 'E1')]).toEqual([11, 22])
		book.setInput('s1', 'A1', '2')
		expect([valueOf(book, 'D1'), valueOf(book, 'E1')]).toEqual([21, 42])
		editAndCompare(cells, [['A1', '3'], ['B1', '=A1*100']], ['B1', 'D1', 'E1'])
	})

	test('a range INDIRECT resolves to spills, and the spill follows edits inside the range', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', C1: '=INDIRECT("A1:A3")' })
		expect(resultOf(book, 'C1')).toEqual([[1], [2], [3]])
		const changed = book.setInput('s1', 'A2', '20')
		expect(resultOf(book, 'C1')).toEqual([[1], [20], [3]])
		expect(changed.has('s1!C2')).toBe(true)
	})

	test('a range with an OFFSET end depends on every cell inside it', () => {
		const book = workbookWith({ A1: '1', A2: '2', A3: '3', C1: '=SUM(A1:OFFSET(A1,2,0))' })
		expect(valueOf(book, 'C1')).toBe(6)
		book.setInput('s1', 'A2', '10')
		expect(valueOf(book, 'C1')).toBe(14)
	})

	test('INDIRECT reads other sheets and named ranges, and updates when they change', () => {
		const book = workbookWith(
			{ A1: "=INDIRECT(\"'Sheet 2'!B2\")", A2: '=SUM(INDIRECT("prices"))', "'Sheet 2'!B2": '5', B1: '1', B2: '2' },
			{ sheets: ['Sheet 2'], names: [{ name: 'Prices', range: "'Sheet 1'!B1:B2" }] }
		)
		expect([valueOf(book, 'A1'), valueOf(book, 'A2')]).toEqual([5, 3])
		book.setInput('s2', 'B2', '6')
		book.setInput('s1', 'B2', '4')
		expect([valueOf(book, 'A1'), valueOf(book, 'A2')]).toEqual([6, 5])
	})

	test('a cycle through INDIRECT or OFFSET is detected', () => {
		const book = workbookWith({ A1: '=INDIRECT("A1")', B1: '=INDIRECT(D1)', C1: '=B1+1', D1: 'C1', E1: '=OFFSET(E1,1,0)+1', E2: '=E1' })
		for (const address of ['A1', 'B1', 'C1', 'E1', 'E2']) expect(valueOf(book, address), address).toMatchObject({ error: '#REF!', message: 'Circular dependency detected' })
	})

	test('a cycle made by an edit is detected, and pointing INDIRECT elsewhere dissolves it', () => {
		const cells = { A1: '5', B1: '=INDIRECT(D1)', C1: '=B1+1', D1: 'A1' }
		const book = editAndCompare(cells, [['D1', 'C1']], ['B1', 'C1'])
		expect(valueOf(book, 'C1')).toMatchObject({ message: 'Circular dependency detected' })
		// The old target (C1) is still recorded on B1 when D1 changes; that stale edge must not keep the cycle.
		const after = editAndCompare(cells, [['D1', 'C1'], ['D1', 'A1']], ['B1', 'C1'])
		expect([valueOf(after, 'B1'), valueOf(after, 'C1')]).toEqual([5, 6])
	})
})

describe('named cells and variables', () => {
	test('`$name =expr` defines a variable other formulas read as $name', () => {
		const book = workbookWith({ A1: '2', A2: '3', A3: '$total =SUM(A1:A2)', B1: '=$total*10', B2: '\\$rate = 0.25', B3: '=$rate*$total' })
		expect(valueOf(book, 'A3')).toBe(5)
		expect(valueOf(book, 'B1')).toBe(50)
		expect(valueOf(book, 'B3')).toBe(1.25)
		book.setInput('s1', 'A1', '7')
		expect(valueOf(book, 'B1')).toBe(100)
		// Row-major: B2 (row 2) comes before A3 (row 3).
		expect(book.namedCells()).toEqual([
			{ name: 'rate', sheetId: 's1', row: 1, col: 1, value: 0.25 },
			{ name: 'total', sheetId: 's1', row: 2, col: 0, value: 10 }
		])
	})

	test('a named cell may come after the formula that reads it, and on another sheet', () => {
		const book = workbookWith({ A1: '=$tax*100', "'Sheet 2'!Z99": '$tax =0.2' }, { sheets: ['Sheet 2'] })
		expect(valueOf(book, 'A1')).toBe(20)
	})

	test('a second cell defining the same name is #REF!, until the first one goes away', () => {
		const book = workbookWith({ A1: '$x =1', A2: '$x =2', B1: '=$x' })
		expect(valueOf(book, 'A2')).toEqual({ error: '#REF!', message: "$x is already defined in 'Sheet 1'!A1." })
		expect(valueOf(book, 'B1')).toBe(1)
		book.setInput('s1', 'A1', undefined)
		expect(valueOf(book, 'A2')).toBe(2)
		expect(valueOf(book, 'B1')).toBe(2)
	})

	test('defining a name later recalculates formulas that read it', () => {
		const external = resolver({ y: 5 })
		const book = workbookWith({ B1: '=$y+1' }, { external })
		expect(valueOf(book, 'B1')).toBe(6)
		book.setInput('s1', 'A1', '$y =100')
		expect(valueOf(book, 'B1')).toBe(101)
		book.setInput('s1', 'A1', '7')
		expect(valueOf(book, 'B1')).toBe(6)
	})

	test('`$A1` is a cell and `$A1 = 5` stays text', () => {
		const book = workbookWith({ A1: '3', B1: '=$A1*2', B2: '$A1 = 5' })
		expect(valueOf(book, 'B1')).toBe(6)
		expect(valueOf(book, 'B2')).toBe('$A1 = 5')
	})

	test('named cells in a cycle are #REF!', () => {
		const book = workbookWith({ A1: '$a =$b+1', A2: '$b =$a+1' })
		expect(valueOf(book, 'A1')).toMatchObject({ message: 'Circular dependency detected' })
	})

	test('outside variables and references come from the resolver and refresh on request', () => {
		const external = resolver({ rate: 0.5 }, { 'Budget:A1:A2': [[1], [2]], born: 1990 })
		const book = workbookWith({ A1: '=$rate*10', A2: '=SUM({{Budget:A1:A2}})', A3: '={{born}}+1', A4: '=$nothing', A5: '=SUM(Budget:A1:A2)', A6: '=1+1' }, { external })
		expect(valueOf(book, 'A1')).toBe(5)
		expect(valueOf(book, 'A2')).toBe(3)
		expect(valueOf(book, 'A3')).toBe(1991)
		expect(valueOf(book, 'A4')).toMatchObject({ error: '#NAME?' })
		expect(valueOf(book, 'A5')).toBe(3)

		external.variables.rate = 2
		const changed = book.refreshExternal()
		expect(valueOf(book, 'A1')).toBe(20)
		expect([...changed]).toEqual(['s1!A1'])
	})

	test('a 2D outside reference spills', () => {
		const external = resolver({}, { 'Budget:A1:B1': [[1, 2]] })
		const book = workbookWith({ A1: '={{Budget:A1:B1}}' }, { external })
		expect(resultOf(book, 'A1')).toEqual([[1, 2]])
	})

	test('TODAY recalculates on refreshExternal', () => {
		let day = 10
		const book = workbookWith({ A1: '=DAY(TODAY())', B1: '=A1+1' }, { now: () => new Date(2026, 11, day) })
		expect(valueOf(book, 'B1')).toBe(11)
		day = 11
		const changed = book.refreshExternal()
		expect(valueOf(book, 'B1')).toBe(12)
		expect([...changed].sort()).toEqual(['s1!A1', 's1!B1'])
	})
})

describe('load', () => {
	test('load replaces everything', () => {
		const book = workbookWith({ A1: '1', B1: '=A1' })
		book.load(spreadsheetWith({ C3: '=2*3' }))
		expect(valueOf(book, 'B1')).toBeNull()
		expect(valueOf(book, 'C3')).toBe(6)
		expect(book.usedRange('s1')).toEqual({ start: { row: 0, col: 0 }, end: { row: 2, col: 2 } })
	})

	test('an empty sheet has no used range', () => {
		expect(workbookWith({}).usedRange('s1')).toBeNull()
	})
})

describe('standalone formulas', () => {
	test('evaluate with outside values only', () => {
		const external = resolver({ price: 4 }, { 'Budget:A1:A3': [[1], [2], [3]] })
		expect(evaluateStandalone('=SUM({{Budget:A1:A3}})*$price', external)).toBe(24)
		expect(evaluateStandalone('ROUND(2.5)', external)).toBe(3)
		expect(evaluateStandalone('=SEQUENCE(2)', external)).toEqual([[1], [2]])
		expect(evaluateStandalone('=A1', external)).toMatchObject({ error: '#REF!' })
		expect(evaluateStandalone('=1+', external)).toMatchObject({ error: '#ERROR!' })
		expect(evaluateStandalone('=$missing', external)).toMatchObject({ error: '#NAME?' })
	})
})

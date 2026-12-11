import { describe, expect, test } from 'bun:test'
import { cellAt } from './edit'
import { shownAsMarkdown } from './display'
import { spreadsheetWith, valueOf, workbookWith } from './engine/workbook-fixture'
import { flashBlock, flashFillBlock, flashFillPreview, plainInput, writeFlashFill, type FlashGrid } from './flash-fill-wiring'

/** A grid from rows of texts ('' empty). */
function grid(rows: string[][]): FlashGrid {
	return { rows: rows.length, cols: Math.max(...rows.map((r) => r.length)), text: (row, col) => rows[row]?.[col] ?? '' }
}

// Excel's "Messy data" sample: the data in A, First name / Last name / Birth date to fill in B, C, D.
const messy = [
	['Messy data', 'First name', 'Last name', 'Birth date'],
	['Priyanka Opera 3/7/1982', 'Priyanka', '', ''],
	['Amitabh Watchman 14/1/1963', '', '', ''],
	['Shah Rukh Don 10/12/1978', '', '', ''],
	['', '', '', ''],
	['Not in the block', '', '', '']
]

describe('what Flash Fill reads around a column', () => {
	test('the rows the neighbouring data spans, the contiguous columns with data, and the column’s texts', () => {
		const block = flashBlock(grid(messy), { row: 2, col: 1 })!
		expect([block.top, block.bottom]).toEqual([0, 3])
		// (Every column with a heading is in it; the row after the empty one is another block.)
		expect(block.sourceCols).toEqual([0, 2, 3])
		expect(block.sources.map((row) => row[0])).toEqual(['Messy data', 'Priyanka Opera 3/7/1982', 'Amitabh Watchman 14/1/1963', 'Shah Rukh Don 10/12/1978'])
		expect([...block.filled]).toEqual([
			[0, 'First name'],
			[1, 'Priyanka']
		])
	})

	test('columns left of it, then right of it, each in sheet order', () => {
		const block = flashBlock(grid([['a', 'b', '', 'c', 'd', '', 'far']]), { row: 0, col: 2 })!
		expect(block.sourceCols).toEqual([0, 1, 3, 4])
		// (An empty column ends it, as an empty row does.)
		expect(flashBlock(grid([['a', '', 'b', '']]), { row: 0, col: 3 })?.sourceCols).toEqual([2])
	})

	test('nothing next to the column: no block', () => {
		expect(flashBlock(grid([['', '', 'x']]), { row: 0, col: 0 })).toBeNull()
		expect(flashBlock(grid([['x', '', ''], ['', '', '']]), { row: 1, col: 2 })).toBeNull()
	})
})

describe('what Flash Fill writes', () => {
	test('the owner’s sample: first names under a heading, into the empty cells only', () => {
		const found = flashFillBlock(flashBlock(grid(messy), { row: 1, col: 1 })!)!
		expect(found.writes).toEqual([
			{ row: 2, value: 'Amitabh' },
			{ row: 3, value: 'Shah' }
		])
		expect(found.describe).toBe('the 1st word of column A')
	})

	test('the last name and the birth date, once the first names are in', () => {
		const filled = messy.map((row, i) => (i === 1 ? row : i === 2 ? [row[0], 'Amitabh', '', ''] : i === 3 ? [row[0], 'Shah', '', ''] : row))
		const last = filled.map((row, i) => (i === 1 ? [row[0], row[1], 'Opera', ''] : row))
		expect(flashFillBlock(flashBlock(grid(last), { row: 1, col: 2 })!)!.writes.map((w) => w.value)).toEqual(['Watchman', 'Don'])
		const date = filled.map((row, i) => (i === 1 ? [row[0], row[1], '', '3/7/1982'] : row))
		expect(flashFillBlock(flashBlock(grid(date), { row: 1, col: 3 })!)!.writes.map((w) => w.value)).toEqual(['14/1/1963', '10/12/1978'])
	})

	test('a cell already holding something is an example, and isn’t written', () => {
		const rows = messy.map((row, i) => (i === 3 ? [row[0], 'Shah', '', ''] : row))
		expect(flashFillBlock(flashBlock(grid(rows), { row: 1, col: 1 })!)?.writes).toEqual([{ row: 2, value: 'Amitabh' }])
	})

	test('only below the first example: empty cells above it stay empty, as Excel leaves them', () => {
		const rows = [...messy.slice(0, 4).map((row, i) => (i === 1 ? [row[0], '', '', ''] : i === 3 ? [row[0], 'Shah', '', ''] : row)), ['Kim Lee Plain 1/2/1990', '', '', '']]
		const found = flashFillBlock(flashBlock(grid(rows), { row: 3, col: 1 })!)!
		expect(found.writes).toEqual([{ row: 4, value: 'Kim' }])
		// (The heading row is no example: the fill still starts after the first real one.)
		const typed = flashFillPreview(flashBlock(grid(rows), { row: 2, col: 1 })!, 2, 'Amitabh')!
		expect(typed.writes).toEqual([{ row: 4, value: 'Kim' }])
	})

	test('no example that fits: nothing', () => {
		expect(flashFillBlock(flashBlock(grid([['abc', 'zzz9'], ['def', '']]), { row: 0, col: 1 })!)).toBeNull()
	})
})

describe('the preview while an example is typed', () => {
	test('from the other examples and the text so far, not the cell typed in', () => {
		const block = flashBlock(grid(messy), { row: 2, col: 1 })!
		const preview = flashFillPreview(block, 2, 'Ami')!
		expect(preview.writes).toEqual([{ row: 3, value: 'Shah' }])
	})

	test('nothing on the first example (no other one to learn from)', () => {
		const first = messy.map((row, i) => (i === 1 ? [row[0], '', '', ''] : row))
		expect(flashFillPreview(flashBlock(grid(first), { row: 1, col: 1 })!, 1, 'Pri')).toBeNull()
	})
})

describe('a big sheet', () => {
	// The block grows a side at a time and reads each new line once; reading the whole block again on every
	// step was quadratic (10k rows took 18 s a key while typing an example).
	test('10,000 rows: the block, the fill and a preview stay well under a second', () => {
		// (The empty column after the data is what a sheet has: the line the block re-read each step.)
		const rows = Array.from({ length: 10_000 }, (_, i) => [`First${i} Last${i}`, i === 0 ? 'First0' : '', i % 3 ? 'x' : '', '', i === 0 ? 'far' : ''])
		const plain = grid(rows)
		let reads = 0
		const big: FlashGrid = { ...plain, text: (row, col) => (reads++, plain.text(row, col)) }
		const started = performance.now()
		const block = flashBlock(big, { row: 5_000, col: 1 })!
		// (Each cell read about once: re-reading the side lines read 25 million on this sheet.)
		expect(reads).toBeLessThan(2 * 10_000 * 5)
		const filled = flashFillBlock(block)!
		const preview = flashFillPreview(block, 1, 'First1')!
		const took = performance.now() - started
		expect([block.top, block.bottom]).toEqual([0, 9_999])
		expect(filled.writes).toHaveLength(9_999)
		expect(filled.writes[9_998]).toEqual({ row: 9_999, value: 'First9999' })
		expect(preview.writes).toHaveLength(9_998)
		expect(took).toBeLessThan(1_000)
	}, 20_000)
})

describe('plain values', () => {
	test('text and numbers as typed; anything the sheet would read as something else kept as text', () => {
		expect(plainInput('Priyanka')).toBe('Priyanka')
		expect(plainInput('12')).toBe('12')
		expect(plainInput('0045')).toBe("'0045")
		expect(plainInput('=1+2')).toBe("'=1+2")
		expect(plainInput('{x}')).toBe('{x}')
		expect(plainInput("'quoted")).toBe("''quoted")
	})

	test('text a cell would render as Markdown is kept as text, so it shows as written', () => {
		expect(plainInput('__init__')).toBe("'__init__")
		expect(plainInput('**bold**')).toBe("'**bold**")
		expect(plainInput('#12')).toBe("'#12")
		expect(plainInput('2*3*4')).toBe("'2*3*4")
		expect(plainInput('C:\\dir')).toBe('C:\\dir')
		expect(plainInput('Plain words')).toBe('Plain words')
	})

	test('whatever is written, the cell’s value is exactly the text, and it shows without Markdown', () => {
		for (const text of ['__init__', '**bold**', '#12', '2*3*4', '0045', '=1+2', "'quoted", 'Priyanka', '12', '3/7/1982', '[[Note]]', '{{x}}']) {
			const input = plainInput(text)
			const value = valueOf(workbookWith({ A1: input }), 'A1')
			expect(typeof value === 'number' ? String(value) : value).toBe(text)
			expect(shownAsMarkdown(input, text)).toBe(false)
		}
	})

	test('written into empty cells only, as one change', () => {
		const sheet = spreadsheetWith({ B1: 'kept' })
		const next = writeFlashFill(sheet, 's1', 1, [
			{ row: 0, value: 'over' },
			{ row: 1, value: 'new' }
		])
		expect(cellAt(next, 's1', { row: 0, col: 1 })?.input).toBe('kept')
		expect(cellAt(next, 's1', { row: 1, col: 1 })?.input).toBe('new')
		expect(writeFlashFill(sheet, 's1', 1, [{ row: 0, value: 'over' }])).toBe(sheet)
	})
})

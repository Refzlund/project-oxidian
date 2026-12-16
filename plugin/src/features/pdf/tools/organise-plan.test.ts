import { describe, expect, test } from 'bun:test'
import { makeRemap } from '../core/remap'
import { corpusFile } from '../testing/corpus'
import { pageText, readWithPdfjs } from '../write/pdfjs-in-tests'
import { organise } from './engine'
import { describeChange, dropTarget, gridDropAt, gridPositions, moveIsNoOp, organised, type OrganiseStep } from './organise-plan'

describe('dropping pages in the grid', () => {
	test('lands before the first page at the drop place that isn’t moving, or at the end', () => {
		expect(dropTarget(6, [2], 5)).toBe(5)
		expect(dropTarget(6, [5, 6], 5)).toBeNull()
		expect(dropTarget(6, [3], 3)).toBe(4)
		expect(dropTarget(6, [1], 7)).toBeNull()
	})

	test('a move that changes nothing is recognised (pages already together, right there)', () => {
		expect(moveIsNoOp(6, [3, 4], 5)).toBe(true)
		expect(moveIsNoOp(6, [5, 6], null)).toBe(true)
		expect(moveIsNoOp(6, [3, 5], 6)).toBe(false)
		expect(moveIsNoOp(6, [4, 3], 5)).toBe(false)
	})
})

describe('what the grid shows', () => {
	test('each original page’s new number agrees with the companion’s remap for the same actions', () => {
		const steps: OrganiseStep[] = [
			{ kind: 'delete', pages: [2] },
			{ kind: 'move', pages: [4], before: 1 },
			{ kind: 'duplicate', pages: [1] },
			{ kind: 'insertBlank', before: 2 }
		]
		// The same actions as `core/remap.ts` operations, which annotations are moved by.
		const remap = makeRemap(5, [
			{ op: 'delete', at: 2 },
			{ op: 'move', from: 4, to: 1 },
			{ op: 'duplicate', at: 1 },
			{ op: 'insert', at: 2 }
		])
		const { slots, map } = organised(5, steps)
		expect(map).toEqual(remap.pages)
		expect(slots.length).toBe(remap.count)
	})

	test('the summary says what changed', () => {
		const { slots, map } = organised(4, [
			{ kind: 'delete', pages: [4] },
			{ kind: 'rotate', pages: [1], by: 90 },
			{ kind: 'move', pages: [3], before: 1 }
		])
		expect(describeChange(4, slots, map)).toBe('1 page deleted, 1 page turned, pages moved (4 pages → 3)')
		const none = organised(4, [])
		expect(describeChange(4, none.slots, none.map)).toBe('No changes')
	})
})

describe('pages on disk found in the grid (the sidebar\'s page menu)', () => {
	test('each page at its position now, ascending; deleted pages left out; a duplicated page by its first copy', () => {
		const { map } = organised(4, [
			{ kind: 'delete', pages: [2] },
			{ kind: 'move', pages: [3], before: 1 },
			{ kind: 'duplicate', pages: [2] }
		])
		// Steps count the grid as it stands: [1, 3, 4] → [4, 1, 3] → [4, 1, 1, 3]. Page 2 is gone.
		expect(map).toEqual([2, null, 4, 1])
		expect(gridPositions(map, [1, 2, 3, 4])).toEqual([1, 2, 4])
		expect(gridPositions(map, [2])).toEqual([])
		expect(gridPositions(map, [9])).toEqual([])
	})

	test('pages dropped next to a page on disk land beside it in the grid, wherever it is there now', () => {
		// [1, 2, 3, 4] with page 2 deleted and page 4 moved first: the grid is [4, 1, 3].
		const { map, slots } = organised(4, [
			{ kind: 'delete', pages: [2] },
			{ kind: 'move', pages: [3], before: 1 }
		])
		expect(map).toEqual([2, null, 3, 1])
		const at = (page: number, after: boolean) => gridDropAt(map, { page, after }, slots.length)
		expect(at(4, false)).toBe(1)
		expect(at(4, true)).toBe(2)
		expect(at(3, true)).toBe(4)
		// Beside a page deleted there: before the next page still in it, or after the one before it.
		expect(at(2, false)).toBe(3)
		expect(at(2, true)).toBe(3)
	})

	test('beside a deleted page with none left that way: the grid’s end, or its start', () => {
		expect(gridDropAt(organised(3, [{ kind: 'delete', pages: [3] }]).map, { page: 3, after: false }, 2)).toBe(3)
		expect(gridDropAt(organised(3, [{ kind: 'delete', pages: [1] }]).map, { page: 1, after: true }, 2)).toBe(1)
	})
})

describe('organising a real PDF', () => {
	test('the written file has the grid’s pages, in the grid’s order, and the same page map', async () => {
		const file = await corpusFile('text')
		const steps: OrganiseStep[] = [
			{ kind: 'move', pages: [3], before: 1 },
			{ kind: 'delete', pages: [3] }
		]
		const output = await organise(file.bytes, steps, {})
		expect(output.map).toEqual(organised(file.pages, steps).map)
		const pdf = await readWithPdfjs(output.bytes)
		expect(pdf.numPages).toBe(2)
		expect(await pageText(output.bytes, 1)).toContain(file.pageText[2].split(' ')[0])
		await pdf.destroy()
	})
})

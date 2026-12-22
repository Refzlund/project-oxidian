import { describe, expect, test } from 'bun:test'
import { addPath, certain, isLine, type Outline, type Shapes } from './drawn-shapes'
import type { UserRect } from './types'

const outline = (...points: [number, number][]): Outline => ({ points: points.map(([x, y]) => ({ x, y })), curved: false })
const box = ([l, b, r, t]: UserRect): Outline => outline([l, b], [r, b], [r, t], [l, t])

/** Where a painted path is. */
const placed = (outlines: Outline[], { fill = true, line = 0, pattern = false } = {}) => {
	const shapes: Shapes = { letters: [], plain: [] }
	addPath(shapes, outlines, { fill, line, pattern })
	return shapes
}
/** How many of its outlines may be letters, and how many are plainly none. */
const count = (...given: Parameters<typeof placed>) => Object.values(placed(...given)).map((places) => places.length)

describe('which shapes may be letters', () => {
	test('not a table’s: a line long and thin, a bar longer than any letter’s, a block', () => {
		expect(count([box([0, 0, 300, 0.5]), box([0, 0, 0.5, 24]), box([0, 0, 80, 5]), box([0, 0, 30, 14])])).toEqual([0, 4])
		expect(count([outline([0, 0], [0, 40])], { fill: false, line: 1 })).toEqual([0, 1])
	})

	test('the strokes some letters are made of: an I, a dash, a dot; and a cell’s short side', () => {
		expect(count([box([0, 0, 1.4, 10]), box([0, 0, 7, 1.2]), box([0, 0, 1, 1])])).toEqual([3, 0])
		// (The two sides of a cell 14 points high; its long ones are lines.)
		expect(placed([box([0, 0, 100, 14])], { fill: false, line: 1 })).toEqual({
			letters: [[-0.5, -0.5, 0.5, 14.5], [99.5, -0.5, 100.5, 14.5]],
			plain: [[-0.5, -0.5, 100.5, 0.5], [-0.5, 13.5, 100.5, 14.5]]
		})
	})

	test('anything curved, slanted or with more corners, however large, and whatever a pattern fills', () => {
		expect(count([{ ...box([0, 0, 300, 20]), curved: true }, outline([0, 0], [300, 20]), outline([0, 0], [300, 0], [300, 20]), outline([0, 0], [300, 0], [300, 20], [150, 20], [150, 10], [0, 10])])).toEqual([4, 0])
		expect(count([box([0, 0, 300, 20])], { pattern: true })).toEqual([1, 0])
	})
})

test('a line of a table is at least 24 points long, and 40 times as long as it’s thick', () => {
	expect([isLine(24, 0.5), isLine(23, 0.1), isLine(24, 1), isLine(80, 2)]).toEqual([true, false, false, true])
})

test('text is what’s seen at its place, unless something is drawn within a point of it', () => {
	const letters: UserRect[] = [[0, 0, 5, 10], [6, 0, 11, 10], [30, 0, 35, 10]]
	expect(certain(letters, (letter) => letter, [[11.5, 9, 20, 30]])).toEqual([letters[0], letters[2]])
})

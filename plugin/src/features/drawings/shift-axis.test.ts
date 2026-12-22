import { describe, expect, test } from 'bun:test'
import { nearestRay } from '../../shared/axis-lock'
import { placeMove, shiftClicked, shiftDragged } from './shift-axis'

const box = { x: 3, y: 5, w: 40, h: 20 }
const across = nearestRay(1, 0)!
const diagonal = nearestRay(1, 1)!
/** A shape standing still with its left edge at x and its top at y. */
const other = (x: number, y: number) => ({ x, y, w: 1000, h: 1000 })

describe('where a move lands', () => {
	test('free: on other shapes’ edges, both ways, else on the grid; with nothing to snap to, where it is', () => {
		expect(placeMove({ dx: 95, dy: 47 }, null, box, { others: [other(100, 50)], reach: 6, grid: 20 })).toEqual({ dx: 97, dy: 45, guides: [{ x: 100 }, { y: 50 }] })
		expect(placeMove({ dx: 60, dy: 50 }, null, box, { others: [], reach: 6, grid: 20 })).toEqual({ dx: 57, dy: 55, guides: [] })
		expect(placeMove({ dx: 60.5, dy: 50 }, null, box, { others: [], reach: 6, grid: 0 })).toEqual({ dx: 60.5, dy: 50, guides: [] })
		expect(placeMove({ dx: 60, dy: 50 }, null, box, null)).toEqual({ dx: 60, dy: 50, guides: [] })
	})

	test('kept across: it meets an edge across, never one that would take it off its line', () => {
		// (The other shape's top is 2 below this one's: a free move would take it.)
		expect(placeMove({ dx: 95, dy: 0 }, across, box, { others: [other(100, 7)], reach: 6, grid: 20 })).toEqual({ dx: 97, dy: 0, guides: [{ x: 100 }] })
		// Only that one near: the grid, across alone, though the shape started off it.
		expect(placeMove({ dx: 60, dy: 0 }, across, box, { others: [other(500, 7)], reach: 6, grid: 20 })).toEqual({ dx: 57, dy: 0, guides: [] })
	})

	test('kept to a diagonal: what it meets moves it both ways alike', () => {
		const placed = placeMove({ dx: 95, dy: 95 }, diagonal, box, { others: [other(100, 5000)], reach: 6, grid: 20 })
		expect(placed).toEqual({ dx: 97, dy: 97, guides: [{ x: 100 }] })
		expect(placeMove({ dx: 60, dy: 60 }, diagonal, box, { others: [], reach: 6, grid: 20 })).toEqual({ dx: 57, dy: 57, guides: [] })
	})
})

test('a Shift-click adds a group, or takes it away when all of it was selected', () => {
	expect(shiftClicked(new Set(['a']), new Set(['b', 'c']))).toEqual(new Set(['a', 'b', 'c']))
	expect(shiftClicked(new Set(['a', 'b']), new Set(['b', 'c']))).toEqual(new Set(['a', 'b', 'c']))
	expect(shiftClicked(new Set(['a', 'b', 'c']), new Set(['b', 'c']))).toEqual(new Set(['a']))
})

test('a Shift-drag moves the selection when it began on it, else what it began on', () => {
	expect(shiftDragged(new Set(['a', 'b']), new Set(['b']), 'b')).toEqual(new Set(['a', 'b']))
	expect(shiftDragged(new Set(['a']), new Set(['b', 'c']), 'b')).toEqual(new Set(['b', 'c']))
})

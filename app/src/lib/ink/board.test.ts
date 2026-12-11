import { describe, expect, test } from 'bun:test'
import { inkPoint, type StrokeElement } from '@oxidian/drawing'
import { boardFit, cellAt, dayShape, fromBoard, inkCommands, layoutCells, strokeHit, strokeInLasso, toBoard, type BoardStroke } from './board'
import { strokeFrom } from './stroke'

const stroke = (id: string, x: number, y: number): StrokeElement => strokeFrom([inkPoint(x, y, 0.5), inkPoint(x + 10, y + 5, 0.5), inkPoint(x + 20, y, 0.5)], { id, size: 2, stroke: 'default', pressure: false })

describe('the month board', () => {
	const cells = layoutCells('2026-11-30', 5, 7 * 50 + 6 * 4, 5 * 80 + 4 * 4)

	test('cells fill the board in rows of seven', () => {
		expect(cells).toHaveLength(35)
		expect(cells[0]).toEqual({ day: '2026-11-30', x: 0, y: 0, w: 50, h: 80 })
		expect(cells[8]).toEqual({ day: '2026-12-08', x: 54, y: 84, w: 50, h: 80 })
	})

	test('a point belongs to the cell it is in, or the nearest one from a gap', () => {
		expect(cellAt(cells, 60, 90).day).toBe('2026-12-08')
		expect(cellAt(cells, 51, 10).day).toBe('2026-11-30')
		expect(cellAt(cells, -30, -30).day).toBe('2026-11-30')
		expect(cellAt(cells, 9999, 9999).day).toBe('2027-01-03')
	})

	test('a new day takes its cell’s shape, so writing is unscaled; a noted day keeps its own', () => {
		const cell = cells[8]
		expect(dayShape(cell, null)).toEqual([100, 160])
		expect(boardFit(cell, dayShape(cell, null))).toEqual({ scale: 0.5, x: 54, y: 84 })
		// A note written in a square day is contained in the tall cell, centred.
		expect(boardFit(cell, dayShape(cell, [100, 100]))).toEqual({ scale: 0.5, x: 54, y: 84 + 15 })
	})

	test('strokes round-trip between day and board units, keeping their id', () => {
		const fit = boardFit(cells[8], [100, 100])
		const el = stroke('abc', 10, 20)
		const back = fromBoard(toBoard(el, fit), fit)
		expect(back.id).toBe('abc')
		expect(back.x).toBeCloseTo(el.x, 9)
		expect(back.y).toBeCloseTo(el.y, 9)
		expect(back.size).toBeCloseTo(el.size, 9)
		expect(back.points[2][0]).toBeCloseTo(el.points[2][0], 9)
	})
})

describe('what Save sends', () => {
	const a = stroke('a', 0, 0)
	const b = stroke('b', 10, 10)
	const before = new Map<string, BoardStroke>([
		['a', { day: '2026-12-10', el: a }],
		['b', { day: '2026-12-10', el: b }]
	])

	test('nothing changed: nothing sent', () => {
		expect(inkCommands(before, new Map(before), () => 160, () => true)).toEqual([])
	})

	test('a new stroke on a day without a note sends the day’s height', () => {
		const c = stroke('c', 5, 5)
		const after = new Map(before).set('c', { day: '2026-12-11', el: c })
		expect(inkCommands(before, after, () => 160, (d) => d === '2026-12-10')).toEqual([{ t: 'ink', day: '2026-12-11', height: 160, add: [c] }])
	})

	test('an erased stroke is removed by id; a moved one is re-sent with the same id', () => {
		const moved = { ...b, x: 30 }
		const after = new Map<string, BoardStroke>([['b', { day: '2026-12-10', el: moved }]])
		expect(inkCommands(before, after, () => 160, () => true)).toEqual([{ t: 'ink', day: '2026-12-10', add: [moved], remove: ['a'] }])
	})

	test('a stroke lassoed into another day leaves the old day and joins the new one', () => {
		const after = new Map(before).set('b', { day: '2026-12-12', el: b })
		// 12-10 has its note already (no height); 12-12 is new (its height is sent).
		expect(inkCommands(before, after, () => 120, (d) => d === '2026-12-10')).toEqual([
			{ t: 'ink', day: '2026-12-10', remove: ['b'] },
			{ t: 'ink', day: '2026-12-12', height: 120, add: [b] }
		])
	})
})

describe('eraser and lasso', () => {
	const el = stroke('x', 100, 100)

	test('the eraser hits a stroke near its line, not near its box corner', () => {
		expect(strokeHit(el, 110, 105, 2)).toBe(true)
		expect(strokeHit(el, 100, 106, 1)).toBe(false)
		expect(strokeHit(el, 300, 300, 10)).toBe(false)
	})

	test('the lasso takes strokes mostly inside it', () => {
		const around: [number, number][] = [[90, 90], [130, 90], [130, 120], [90, 120]]
		expect(strokeInLasso(el, around)).toBe(true)
		const half: [number, number][] = [[90, 90], [104, 90], [104, 120], [90, 120]]
		expect(strokeInLasso(el, half)).toBe(false)
	})
})

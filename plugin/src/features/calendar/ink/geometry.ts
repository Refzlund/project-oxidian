/*
	──────────────────────────────
	   Day units and the month grid
	──────────────────────────────
	Where handwriting goes, as plain numbers. The writing screen lays the month out in DAY UNITS: every
	cell is 100 wide and as tall as the screen makes it, so a stroke drawn in a cell is already in that
	day's units once the cell's corner is taken off. A day whose note was written in another shape (a
	phone's tall day shown on a desktop's wide one) is fitted into its cell evenly, as everywhere else.

	→ KEY: "contain": the recorded day is scaled by ONE factor (the smaller of the two ratios) and
	  centred, exactly SVG's default `preserveAspectRatio="xMidYMid meet"`. So a view drawing an
	  `InkPreview` with its box as the viewBox shows the same thing the writer shows, except that the
	  preview's box grows to take in any stroke that ran past the day's edge (never clipped), which
	  draws that day a little smaller.
	→ Pure: no DOM, no Obsidian.
*/

import { inkPoint } from '@oxidian/drawing/ink'
import { inkDayWidth } from '@oxidian/drawing/ink-day'
import type { StrokeElement } from '@oxidian/drawing/model'
import { addDays, dayOf, mondayOf, parts, type Day } from '@oxidian/calendar'

/** A width and a height. */
export interface Size {
	w: number
	h: number
}

/** A rectangle, in the units of whatever holds it. */
export interface Box extends Size {
	x: number
	y: number
}

/** How a recorded day is drawn into a cell: `cell = offset + day × scale`. */
export interface Fit {
	scale: number
	dx: number
	dy: number
}

/**
 * Fits a recorded day into a cell evenly (contain): the largest single scale at which the whole day
 * fits, centred on the axis with room to spare.
 * @param day - the recorded day's shape, in day units (`[100, height]`)
 * @param cell - the cell's size, in any unit
 */
export function containFit(day: Size, cell: Size): Fit {
	const scale = Math.min(cell.w / day.w, cell.h / day.h)
	return { scale, dx: (cell.w - day.w * scale) / 2, dy: (cell.h - day.h * scale) / 2 }
}

/** Rounds to 1/1000, so converted strokes stay short in files (`tidy` rounds positions to 1/100 anyway). */
const fine = (n: number) => Math.round(n * 1000) / 1000

/**
 * A stroke moved and scaled: `out = in × scale + (dx, dy)`, its thickness scaled with it.
 * @param stroke - the stroke (not changed)
 * @param fit - the scale and offset to apply
 */
export function transformStroke(stroke: StrokeElement, fit: Fit): StrokeElement {
	const { scale, dx, dy } = fit
	return {
		...stroke,
		x: stroke.x * scale + dx,
		y: stroke.y * scale + dy,
		w: stroke.w * scale,
		h: stroke.h * scale,
		size: fine(stroke.size * scale),
		...(stroke.grain ? { grain: stroke.grain * scale } : {}),
		points: stroke.points.map((p) => inkPoint(fine(p[0] * scale), fine(p[1] * scale), p[2], p[3]))
	}
}

/**
 * The reverse of `transformStroke` with the same fit: from the cell back into the recorded day.
 * @param fit - the fit that drew the day into the cell
 */
export const inverseFit = (fit: Fit): Fit => ({ scale: 1 / fit.scale, dx: -fit.dx / fit.scale, dy: -fit.dy / fit.scale })

/**
 * Where a cell's corner moves a recorded day to, in the writer's world: the day's fit, shifted by the cell.
 * @param fit - the day's fit into its cell
 * @param cell - the cell's place in the world
 */
export const placedFit = (fit: Fit, cell: Box): Fit => ({ scale: fit.scale, dx: fit.dx + cell.x, dy: fit.dy + cell.y })

/** One day of the writer's grid. */
export interface GridCell extends Box {
	date: Day
	/** Belongs to the month being written on (the others are the weeks' leading and trailing days). */
	inMonth: boolean
	row: number
	col: number
}

/** The writer's month, laid out in day units. */
export interface MonthGrid {
	/** The month's first day. */
	month: Day
	cells: GridCell[]
	rows: number
	/** A cell's height (its width is always 100). */
	cellHeight: number
	/** The space between cells. */
	gap: number
	/** The whole grid's size. */
	size: Size
	/**
	 * The one-day writer's page (`dayGrid`): its writing is cropped onto the date on save, and a day it
	 * cropped before is shown at the size it was written (`dayFit` in `plan.ts`).
	 */
	oneDay: boolean
}

/**
 * The weeks (Monday to Sunday) holding a month, laid out in day units.
 * @param anyDay - any day of the month
 * @param cellHeight - each cell's height in day units (the screen's cell height ÷ its width × 100)
 * @param gap - the space between cells, in day units
 */
export function monthGrid(anyDay: Day, cellHeight: number, gap: number): MonthGrid {
	const { y, m } = parts(anyDay)
	const month = dayOf(y, m, 1)
	const first = mondayOf(month)
	const cells: GridCell[] = []
	for (let i = 0; ; i++) {
		const date = addDays(first, i)
		const row = Math.floor(i / 7)
		// A week starting past the month ends the grid.
		if (i % 7 === 0 && i > 0 && parts(date).m !== m) break
		const col = i % 7
		cells.push({ date, inMonth: parts(date).m === m, row, col, x: col * (inkDayWidth + gap), y: row * (cellHeight + gap), w: inkDayWidth, h: cellHeight })
	}
	const rows = cells.length / 7
	return { month, cells, rows, cellHeight, gap, size: { w: 7 * inkDayWidth + 6 * gap, h: rows * cellHeight + (rows - 1) * gap }, oneDay: false }
}

/**
 * One day alone, as a grid of one cell: the one-day writer's page, a cell as big as the screen.
 * @param day - the day written on
 * @param cellHeight - the cell's height in day units (the screen's height ÷ its width × 100)
 */
export function dayGrid(day: Day, cellHeight: number): MonthGrid {
	const { y, m } = parts(day)
	const cell: GridCell = { date: day, inMonth: true, row: 0, col: 0, x: 0, y: 0, w: inkDayWidth, h: cellHeight }
	return { month: dayOf(y, m, 1), cells: [cell], rows: 1, cellHeight, gap: 0, size: { w: inkDayWidth, h: cellHeight }, oneDay: true }
}

/**
 * The cell a point belongs to: the one it's in, or the nearest (a point in a gap, or past the edge).
 * @param cells - the grid's cells (at least one)
 * @param x - the point, in the grid's units
 * @param y - the point, in the grid's units
 */
export function cellAt(cells: readonly GridCell[], x: number, y: number): GridCell {
	let best = cells[0]
	let bestDistance = Infinity
	for (const cell of cells) {
		const dx = Math.max(cell.x - x, 0, x - (cell.x + cell.w))
		const dy = Math.max(cell.y - y, 0, y - (cell.y + cell.h))
		const distance = dx * dx + dy * dy
		if (distance < bestDistance) {
			best = cell
			bestDistance = distance
		}
	}
	return best
}

/**
 * Whether a point is inside a closed polygon (even-odd rule; the last point joins the first).
 * @param polygon - its corners, in order
 */
export function insidePolygon(polygon: readonly (readonly number[])[], x: number, y: number): boolean {
	let inside = false
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [xi, yi] = polygon[i]
		const [xj, yj] = polygon[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
	}
	return inside
}

/**
 * The strokes a lasso catches: those with at least half their points inside it, so a loop drawn
 * roughly around a word takes the word without needing to clear every tail.
 * @param polygon - the lasso's path, in the strokes' units (three points or more)
 * @param strokes - the strokes to pick from
 * @returns the ids caught
 */
export function lassoPicks(polygon: readonly (readonly number[])[], strokes: readonly StrokeElement[]): Set<string> {
	const picked = new Set<string>()
	if (polygon.length < 3) return picked
	for (const s of strokes) {
		const inside = s.points.filter((p) => insidePolygon(polygon, s.x + p[0], s.y + p[1])).length
		if (s.points.length && inside * 2 >= s.points.length) picked.add(s.id)
	}
	return picked
}

/**
 * The box around some strokes, or null for none.
 * @param strokes - strokes in one unit
 */
export function boundsOfStrokes(strokes: readonly StrokeElement[]): Box | null {
	if (!strokes.length) return null
	const x = Math.min(...strokes.map((s) => s.x))
	const y = Math.min(...strokes.map((s) => s.y))
	const right = Math.max(...strokes.map((s) => s.x + s.w))
	const bottom = Math.max(...strokes.map((s) => s.y + s.h))
	return { x, y, w: right - x, h: bottom - y }
}

/**
 * The day a stroke belongs to: the one its first point is in.
 * @param cells - the grid's cells
 * @param stroke - the stroke, in the grid's units
 */
export function cellOfStroke(cells: readonly GridCell[], stroke: StrokeElement): GridCell {
	const start = stroke.points[0] ?? [0, 0]
	return cellAt(cells, stroke.x + start[0], stroke.y + start[1])
}

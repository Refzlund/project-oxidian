/*
	──────────────────────────────
	    The writing board's maths
	──────────────────────────────
	"Write on calendar" draws on the whole month at once, in BOARD units (CSS pixels at 100 %
	zoom). Each stroke is stored in DAY units (a day is 100 wide), in the day it STARTS on.
	These functions move strokes between the two and work out what Save sends.

	→ KEY: a day with a note keeps the shape it was written in (`[100, H]` from the note), shown
	  contained in its cell; a day without one takes its cell's shape, so new writing is unscaled.
	→ KEY: Save sends, per day touched, the strokes added or changed (same id = replaced) and the
	  ids removed, with the cell's height for a day whose note doesn't exist yet.
*/

import { addDays, type Day } from '@oxidian/calendar'
import type { StrokeElement } from '@oxidian/drawing'
import type { Command } from '../native/contract'
import { containFit, toDay, type Fit } from './fit'
import { transformStroke } from './stroke'

/** A day's cell on the board. */
export interface Cell {
	day: Day
	x: number
	y: number
	w: number
	h: number
}

/**
 * @description The month grid's cells: `weeks` rows of 7 from `first`, filling `width` × `height`.
 * @param gap - space between cells, in board units
 */
export function layoutCells(first: Day, weeks: number, width: number, height: number, gap = 4): Cell[] {
	const w = (width - gap * 6) / 7
	const h = (height - gap * (weeks - 1)) / weeks
	const out: Cell[] = []
	for (let r = 0; r < weeks; r++) for (let c = 0; c < 7; c++) out.push({ day: addDays(first, r * 7 + c), x: c * (w + gap), y: r * (h + gap), w, h })
	return out
}

/**
 * @description The first locked day writing would land on, or null when none: a stroke belongs to the day it starts
 * on, so each start point's cell is the day it would be written in (`WriteSession`'s locked days, `inkWaiting`).
 * @param starts - board points where strokes would start (a new stroke's first point, a moved stroke's new start)
 */
export function lockedLanding(cells: readonly Cell[], locked: ReadonlySet<Day>, starts: readonly (readonly [number, number])[]): Day | null {
	if (!locked.size || !cells.length) return null
	for (const [x, y] of starts) {
		const day = cellAt(cells, x, y).day
		if (locked.has(day)) return day
	}
	return null
}

/** The cell a board point is in; outside every cell (a gap, an edge), the nearest one. */
export function cellAt(cells: readonly Cell[], x: number, y: number): Cell {
	let best = cells[0]
	let bestDistance = Infinity
	for (const cell of cells) {
		const dx = Math.max(cell.x - x, 0, x - (cell.x + cell.w))
		const dy = Math.max(cell.y - y, 0, y - (cell.y + cell.h))
		const d = dx * dx + dy * dy
		if (d === 0) return cell
		if (d < bestDistance) [best, bestDistance] = [cell, d]
	}
	return best
}

/** The shape a day's writing uses: its note's, or its cell's when it has no note. */
export const dayShape = (cell: Cell, noteShape: readonly [number, number] | null): [number, number] => (noteShape ? [noteShape[0], noteShape[1]] : [100, (cell.h * 100) / cell.w])

/** How a day's units map onto the board: the contain fit, moved to the cell. */
export function boardFit(cell: Cell, shape: readonly [number, number]): Fit {
	const fit = containFit(shape, cell.w, cell.h)
	return { scale: fit.scale, x: fit.x + cell.x, y: fit.y + cell.y }
}

/** A stroke in day units → board units (for drawing and hit tests). */
export const toBoard = (el: StrokeElement, fit: Fit) => transformStroke(el, fit.scale, fit.x, fit.y)

/** A stroke in board units → a day's units. */
export function fromBoard(el: StrokeElement, fit: Fit): StrokeElement {
	const origin = toDay(fit, 0, 0)
	return transformStroke(el, 1 / fit.scale, origin.x, origin.y)
}

/** A stroke on the board: which day owns it, and its element in that day's units. */
export interface BoardStroke {
	day: Day
	el: StrokeElement
}

/** An Ink note the calendar shows without its text, so its day's writing isn't on the board yet (`inkWaiting`). */
export interface InkWaiting {
	fileId: string
	day: Day
}

/**
 * @description The Ink notes shown without their text. While the vault on this phone is linked, a drawing's text is
 * read from the vault, and one the vault doesn't hold as the server does (not synced yet, the folder unreadable, a
 * text the server didn't send) comes without. Its day can't be written on until the text is loaded: the board would
 * show it empty, and new writing would take a fresh day's shape instead of the note's.
 * @param entries - the calendar's entries (`app.entries`)
 */
export function inkWaiting(entries: readonly { event: { ink: boolean; start: Day }; item: { fileId: string; text?: string } }[]): InkWaiting[] {
	return entries.filter((entry) => entry.event.ink && entry.item.text === undefined).map((entry) => ({ fileId: entry.item.fileId, day: entry.event.start }))
}

/** The writing session's strokes: as loaded, now, and the undo and redo steps between. */
export interface StrokeHistory {
	original: ReadonlyMap<string, BoardStroke>
	strokes: ReadonlyMap<string, BoardStroke>
	undo: readonly ReadonlyMap<string, BoardStroke>[]
	redo: readonly ReadonlyMap<string, BoardStroke>[]
}

/**
 * @description The history with a day's writing added to every step, once its note's text came (`inkWaiting`): as if
 * it had been loaded at the start, so Save sends nothing for it and undo never takes it away. A step that WAS the
 * original stays the original (the same map), so undoing back to the start still means "nothing to save".
 * @param loaded - the day's strokes, from its note
 */
export function withDayLoaded(history: StrokeHistory, day: Day, loaded: readonly StrokeElement[]): StrokeHistory {
	const done = new Map<ReadonlyMap<string, BoardStroke>, ReadonlyMap<string, BoardStroke>>()
	const add = (step: ReadonlyMap<string, BoardStroke>) => {
		let next = done.get(step)
		if (!next) {
			const map = new Map(step)
			for (const el of loaded) if (!map.has(el.id)) map.set(el.id, { day, el })
			done.set(step, (next = map))
		}
		return next
	}
	return { original: add(history.original), strokes: add(history.strokes), undo: history.undo.map(add), redo: history.redo.map(add) }
}

/**
 * @description The `ink` commands that turn `before` into `after`.
 * @param before - strokes as loaded from the Ink notes, by id
 * @param after - strokes now, by id
 * @param heights - each day's height in day units, sent for days whose note doesn't exist yet
 * @param hasNote - whether a day already has an Ink note (only new notes need `height`)
 * @returns one command per day touched, in day order
 */
export function inkCommands(before: ReadonlyMap<string, BoardStroke>, after: ReadonlyMap<string, BoardStroke>, heights: (day: Day) => number, hasNote: (day: Day) => boolean): Command[] {
	const touched = new Map<Day, { add: StrokeElement[]; remove: string[] }>()
	const of = (day: Day) => {
		let t = touched.get(day)
		if (!t) touched.set(day, (t = { add: [], remove: [] }))
		return t
	}
	for (const [id, was] of before) {
		const now = after.get(id)
		if (!now || now.day !== was.day) of(was.day).remove.push(id)
	}
	for (const [id, now] of after) {
		const was = before.get(id)
		if (!was || was.day !== now.day || was.el !== now.el) of(now.day).add.push(now.el)
	}
	return [...touched]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([day, t]) => {
			const cmd: Command = { t: 'ink', day }
			if (!hasNote(day)) cmd.height = Math.round(heights(day) * 100) / 100
			if (t.add.length) cmd.add = t.add
			if (t.remove.length) cmd.remove = t.remove
			return cmd
		})
}

/** Distance from (px, py) to the segment a–b. */
function segmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const dx = bx - ax
	const dy = by - ay
	const length = dx * dx + dy * dy
	const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0
	return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** True when a board-unit stroke passes within `radius` of (x, y). */
export function strokeHit(el: StrokeElement, x: number, y: number, radius: number): boolean {
	const reach = radius + el.size / 2
	if (x < el.x - reach || x > el.x + el.w + reach || y < el.y - reach || y > el.y + el.h + reach) return false
	const pts = el.points
	if (pts.length === 1) return Math.hypot(el.x + pts[0][0] - x, el.y + pts[0][1] - y) <= reach
	for (let i = 1; i < pts.length; i++) {
		if (segmentDistance(x, y, el.x + pts[i - 1][0], el.y + pts[i - 1][1], el.x + pts[i][0], el.y + pts[i][1]) <= reach) return true
	}
	return false
}

/** True when (x, y) is inside the polygon (even-odd rule). */
export function inPolygon(polygon: readonly (readonly [number, number])[], x: number, y: number): boolean {
	let inside = false
	for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
		const [xi, yi] = polygon[i]
		const [xj, yj] = polygon[j]
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
	}
	return inside
}

/** True when most of a board-unit stroke's points are inside the lasso. */
export function strokeInLasso(el: StrokeElement, lasso: readonly (readonly [number, number])[]): boolean {
	if (lasso.length < 3) return false
	const inside = el.points.filter((p) => inPolygon(lasso, el.x + p[0], el.y + p[1])).length
	return inside * 2 >= el.points.length
}

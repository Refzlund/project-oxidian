/*
	──────────────────────────────
	   What saving the writer does
	──────────────────────────────
	Turns the writing screen's page (every stroke, in its world units) into one change per day: create
	its Ink note, rewrite the note's block, delete the note, or nothing. Decided here, applied by
	`writer.ts`, so the whole decision is testable without a vault.

	→ KEY: each stroke belongs to the day its FIRST point is in (`cellOfStroke`); a stroke moved by the
	  lasso to another day leaves its old note and joins the new one.
	→ KEY: a stroke the writer didn't touch is written back exactly as it was read (`PageStroke.from`),
	  never converted there and back, so opening and saving can't drift or rescale another device's
	  writing, and the merge sees no change where there was none.
	→ GOTCHA: the note may have changed since the writer read it (sync from the phone). `resolveChange`
	  then merges ours into what's there now, shape by shape, against what was read.
*/

import { type InkDay, fitsInkLimit, inkDayWidth, isInkNoteDisposable, newInkNote, parseInkDay, serializeInkDay, writeInkDay } from '@oxidian/drawing/ink-day'
import { drawingBlock, parseDrawing } from '@oxidian/drawing/format'
import { mergeDrawings } from '@oxidian/drawing/merge'
import { emptyDrawing, type StrokeElement } from '@oxidian/drawing/model'
import type { Day } from '@oxidian/calendar'
import { boundsOfStrokes, cellOfStroke, containFit, type GridCell, inverseFit, type MonthGrid, placedFit, transformStroke, type Fit } from './geometry'

/** A day's Ink note as the writer read it. */
export interface LoadedDay {
	date: Day
	/** The note's path in the vault. */
	path: string
	/** The note's whole text when read (the merge's base). */
	text: string
	ink: InkDay
}

/** A stroke on the writer's page. */
export interface PageStroke {
	/** The stroke in the writer's world units. Replaced (never changed in place) by every edit. */
	stroke: StrokeElement
	/** Where it was read from, while it's the same object as when it was read. */
	from?: {
		date: Day
		/** It as saved in its note, in that day's units. */
		saved: StrokeElement
		/** The world-unit stroke it was read as: `stroke` is still this object while untouched. */
		drawn: StrokeElement
	}
}

/** One day's change on saving. */
export type DayChange =
	| { kind: 'create'; date: Day; ink: InkDay; text: string }
	| { kind: 'write'; date: Day; loaded: LoadedDay; ink: InkDay }
	| { kind: 'delete'; date: Day; loaded: LoadedDay }

/** What saving does: the changes, and the days too full to take them. */
export interface SavePlan {
	changes: DayChange[]
	/** Days whose note would pass the 256 KB limit; nothing is saved for them. */
	full: Day[]
}

/**
 * The shape a day's strokes are written in: the shape its note records, or (for a new note) the
 * shape of its cell on this screen.
 * @param grid - the writer's month
 * @param loaded - the day's note, when it has one
 */
export const frameOf = (grid: MonthGrid, loaded: LoadedDay | undefined): [number, number] => loaded?.ink.day ?? [100, grid.cellHeight]

/**
 * How a day's recorded strokes are drawn in its cell on the page (world units).
 * @param frame - the recorded day's shape
 * @param cell - the cell, in world units
 */
export function dayToWorld(frame: readonly [number, number], cell: GridCell): Fit {
	return placedFit(containFit({ w: frame[0], h: frame[1] }, cell), cell)
}

/**
 * The page's strokes for the days a note was read for: each converted into its cell, remembering
 * where it came from.
 * @param grid - the writer's month
 * @param loaded - the notes read, by day
 */
export function pageFrom(grid: MonthGrid, loaded: ReadonlyMap<Day, LoadedDay>): PageStroke[] {
	const page: PageStroke[] = []
	for (const cell of grid.cells) {
		const day = loaded.get(cell.date)
		if (!day) continue
		const fit = dayToWorld(day.ink.day, cell)
		for (const saved of day.ink.strokes) {
			const drawn = transformStroke(saved, fit)
			page.push({ stroke: drawn, from: { date: day.date, saved, drawn } })
		}
	}
	return page
}

/** Whether two lists hold the same strokes, in the same order. */
const sameStrokes = (a: readonly StrokeElement[], b: readonly StrokeElement[]) =>
	a.length === b.length && a.every((s, i) => s === b[i] || JSON.stringify(s) === JSON.stringify(b[i]))

/**
 * Each day's strokes as they'd be saved: assigned by their first point, in that day's units.
 * @param grid - the writer's month
 * @param loaded - the notes read, by day
 * @param page - every stroke on the page
 */
export function strokesByDay(grid: MonthGrid, loaded: ReadonlyMap<Day, LoadedDay>, page: readonly PageStroke[]): Map<Day, StrokeElement[]> {
	const byDay = new Map<Day, StrokeElement[]>()
	for (const item of page) {
		const cell = cellOfStroke(grid.cells, item.stroke)
		const untouched = item.from && item.from.drawn === item.stroke && item.from.date === cell.date
		const saved = untouched ? item.from!.saved : transformStroke(item.stroke, inverseFit(dayToWorld(frameOf(grid, loaded.get(cell.date)), cell)))
		const list = byDay.get(cell.date) ?? []
		list.push(saved)
		byDay.set(cell.date, list)
	}
	return byDay
}

/**
 * What saving the page does, day by day.
 * @param grid - the writer's month
 * @param loaded - the notes read when the writer opened, by day
 * @param page - every stroke on the page now
 */
export function planSave(grid: MonthGrid, loaded: ReadonlyMap<Day, LoadedDay>, page: readonly PageStroke[]): SavePlan {
	const byDay = strokesByDay(grid, loaded, page)
	const changes: DayChange[] = []
	const full: Day[] = []

	for (const cell of grid.cells) {
		const date = cell.date
		const strokes = byDay.get(date) ?? []
		const day = loaded.get(date)
		if (!day) {
			if (!strokes.length) continue
			const ink: InkDay = { day: frameOf(grid, undefined), strokes, drawing: emptyDrawing() }
			const text = newInkNote(date, ink)
			if (fitsInkLimit(text)) changes.push({ kind: 'create', date, ink, text })
			else full.push(date)
			continue
		}
		if (sameStrokes(strokes, day.ink.strokes)) continue
		const ink: InkDay = { ...day.ink, strokes }
		if (isInkNoteDisposable(day.text, ink)) changes.push({ kind: 'delete', date, loaded: day })
		else if (fitsInkLimit(writeInkDay(day.text, ink))) changes.push({ kind: 'write', date, loaded: day, ink })
		else full.push(date)
	}
	return { changes, full }
}

/**
 * Which of some days would pass the 256 KB limit with the page as it is: checked as each stroke is
 * finished, so the writer says a day is full the moment it is, not at Save.
 * @param grid - the writer's month
 * @param loaded - the notes read, by day
 * @param page - every stroke on the page
 * @param dates - the days to check (the ones just written on)
 */
export function fullDays(grid: MonthGrid, loaded: ReadonlyMap<Day, LoadedDay>, page: readonly PageStroke[], dates: Iterable<Day>): Day[] {
	const byDay = strokesByDay(grid, loaded, page)
	return [...new Set(dates)].filter((date) => {
		const strokes = byDay.get(date) ?? []
		const day = loaded.get(date)
		const text = day ? writeInkDay(day.text, { ...day.ink, strokes }) : newInkNote(date, { day: frameOf(grid, undefined), strokes, drawing: emptyDrawing() })
		return !fitsInkLimit(text)
	})
}

/** The margin left around cropped writing, as a share of its larger side. */
const cropMargin = 0.06
/** Cropping never zooms writing in more than this, against the whole page it was written on. */
const cropMaxZoom = 3

/**
 * @description A day cropped to its writing, for the one-day writer: the recorded day becomes the box around
 * the strokes (with a margin), so a view fitting the day onto its date fits the WRITING onto it, however
 * small it was written on the big page. Strokes move and scale with the box; the day stays 100 wide.
 * @param ink - the day as written on the big page (its frame is the page)
 * @returns the cropped day; the same day when it holds no strokes
 */
export function cropToWriting(ink: InkDay): InkDay {
	const bounds = boundsOfStrokes(ink.strokes)
	if (!bounds) return ink
	const [pageW, pageH] = ink.day
	// A stroke's box is its points'; half the thickest pen reaches past it.
	const reach = Math.max(...ink.strokes.map((s) => s.size)) / 2
	const margin = Math.max(bounds.w, bounds.h) * cropMargin + reach
	// Grown about its middle to the smallest box allowed (one dot must not fill the whole date).
	const w = Math.max(bounds.w + 2 * margin, pageW / cropMaxZoom)
	const h = Math.max(bounds.h + 2 * margin, pageH / cropMaxZoom)
	const x = bounds.x + bounds.w / 2 - w / 2
	const y = bounds.y + bounds.h / 2 - h / 2
	const scale = inkDayWidth / w
	const fit: Fit = { scale, dx: -x * scale, dy: -y * scale }
	return { ...ink, day: [inkDayWidth, Math.round(h * scale * 1000) / 1000], strokes: ink.strokes.map((s) => transformStroke(s, fit)) }
}

/**
 * @description A save plan's change with its day cropped to its writing (`cropToWriting`), for the one-day
 * writer. A create's text is made again from the cropped day; a delete is left alone.
 */
export function croppedChange(change: DayChange): DayChange {
	if (change.kind === 'delete') return change
	const ink = cropToWriting(change.ink)
	return change.kind === 'create' ? { ...change, ink, text: newInkNote(change.date, ink) } : { ...change, ink }
}

/** What to do with an existing note, decided against its text as it is now. */
export type Resolution = { kind: 'write'; text: string } | { kind: 'delete' } | { kind: 'full' }

/**
 * Settles a write or delete against the note's current text: when it changed since it was read, ours is
 * merged into it (both devices' strokes are kept), and the result decides between writing and deleting.
 * @param current - the note's text now
 * @param change - the planned change (from `planSave`)
 */
export function resolveChange(current: string, change: Extract<DayChange, { kind: 'write' | 'delete' }>): Resolution {
	const { loaded } = change
	const ours: InkDay = change.kind === 'write' ? change.ink : { ...loaded.ink, strokes: [] }
	let ink = ours
	if (current !== loaded.text) {
		const theirs = parseInkDay(current)
		const merged = mergeDrawings(loaded.ink.drawing, parseDrawing(serializeInkDay(ours)), theirs.drawing).drawing
		// Read back through the format, so the day shape is checked the one way it always is.
		ink = parseInkDay(drawingBlock(merged))
	}
	if (isInkNoteDisposable(current, ink)) return { kind: 'delete' }
	const text = writeInkDay(current, ink)
	return fitsInkLimit(text) ? { kind: 'write', text } : { kind: 'full' }
}

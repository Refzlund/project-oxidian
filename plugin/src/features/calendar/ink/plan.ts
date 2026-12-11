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
	  writing, and the merge sees no change where there was none. (The one-day writer's crop is the
	  exception: it moves and scales the whole day, but only when something on it changed.)
	→ KEY: the one-day writer crops a day to its writing and records the crop's zoom in the note
	  (`pageZoom`). Reopening puts the day on the page at exactly 1 / that zoom, on every screen, so
	  earlier writing comes back at the size it was written and the next crop is measured against the
	  page again, never against the last crop. Without it, every save zoomed the day's earlier writing
	  again (a dot grew 1.8 → 5.4 → 12.7).
	→ GOTCHA: writing that doesn't fit this screen (written in a taller window, or past the page's edge)
	  is NOT shrunk onto the page: the writer's camera zooms out to show it (`InkSession.layout`).
	  Shrinking it here was saved by the next crop, so earlier writing came back thinner than new
	  writing after every screen change (1.7x after one round trip, 2.4x after two).
	→ GOTCHA: the note may have changed since the writer read it (sync from the phone). `resolveChange`
	  then merges ours into what's there now, shape by shape, against what was read.
*/

import { type InkDay, fitsInkLimit, inkDayWidth, isInkNoteDisposable, newInkNote, parseInkDay, serializeInkDay, writeInkDay } from '@oxidian/drawing/ink-day'
import { drawingBlock, parseDrawing } from '@oxidian/drawing/format'
import { mergeDrawings } from '@oxidian/drawing/merge'
import { emptyDrawing, type StrokeElement } from '@oxidian/drawing/model'
import type { Day } from '@oxidian/calendar'
import { boundsOfStrokes, cellOfStroke, containFit, type GridCell, inverseFit, type MonthGrid, placedFit, type Size, transformStroke, type Fit } from './geometry'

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
 * The note header field holding the one-day writer's crop zoom: one unit of the page the day was written
 * on is this many day units. Kept in the block's header, which `ink-day.ts` carries through every rewrite (the
 * plugin's writers, and the server's `ink` command the app writes through); the widgets only read the block.
 */
export const pageZoomField = 'pageZoom'

/**
 * The crop zoom a day records (`pageZoomField`), or null when it records none (a day the month writer or
 * the phone made, or one cropped before the zoom was recorded).
 * @param ink - the day as read
 */
export function pageZoomOf(ink: InkDay): number | null {
	const zoom = ink.drawing[pageZoomField]
	return typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 ? zoom : null
}

/**
 * How a day's recorded strokes are drawn in its cell on the page (world units). Every day is fitted into
 * its cell (`dayToWorld`), except a day the one-day writer cropped, reopened there: it is shown at
 * exactly the size it was written (1 / its zoom), its writing centred on the page, even where that
 * reaches past the page (the writer's camera zooms out to show it all).
 * → GOTCHA: fitting the cropped frame into the big cell instead shows the writing up to 3x bigger, and
 *   the next crop then zooms it again, compounding. The zoom must be inverted here.
 * → GOTCHA: never smaller than 1 / its zoom to fit a short screen: the next crop measures the page
 *   through this scale and records it, so the shrink was saved and earlier writing ended up thinner
 *   than the pen writing beside it.
 * @param grid - the writer's page
 * @param loaded - the day's note, when it has one
 * @param cell - the day's cell
 */
export function dayFit(grid: MonthGrid, loaded: LoadedDay | undefined, cell: GridCell): Fit {
	const frame = frameOf(grid, loaded)
	const zoom = grid.oneDay && loaded ? pageZoomOf(loaded.ink) : null
	if (zoom === null) return dayToWorld(frame, cell)

	// The writing's box, reaching half the thickest pen past its points (an empty day: its frame).
	const strokes = loaded!.ink.strokes
	const reach = strokes.length ? Math.max(...strokes.map((s) => s.size)) / 2 : 0
	const bounds = boundsOfStrokes(strokes) ?? { x: 0, y: 0, w: frame[0], h: frame[1] }
	const box = { x: bounds.x - reach, y: bounds.y - reach, w: bounds.w + 2 * reach, h: bounds.h + 2 * reach }
	const scale = 1 / zoom
	return {
		scale,
		dx: cell.x + cell.w / 2 - (box.x + box.w / 2) * scale,
		dy: cell.y + cell.h / 2 - (box.y + box.h / 2) * scale
	}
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
		const fit = dayFit(grid, day, cell)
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
		const saved = untouched ? item.from!.saved : transformStroke(item.stroke, inverseFit(dayFit(grid, loaded.get(cell.date), cell)))
		const list = byDay.get(cell.date) ?? []
		list.push(saved)
		byDay.set(cell.date, list)
	}
	return byDay
}

/**
 * A day as it would be saved with these strokes: its note's day with them in place (a new day: the
 * cell's shape), cropped to its writing on the one-day writer's page.
 * @param grid - the writer's page
 * @param cell - the day's cell
 * @param day - the day's note, when it has one
 * @param strokes - its strokes, in its units (`strokesByDay`)
 */
function savedInk(grid: MonthGrid, cell: GridCell, day: LoadedDay | undefined, strokes: StrokeElement[]): InkDay {
	const ink: InkDay = day ? { ...day.ink, strokes } : { day: frameOf(grid, undefined), strokes, drawing: emptyDrawing() }
	return grid.oneDay ? cropToWriting(ink, { fit: dayFit(grid, day, cell), cell }) : ink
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
			const ink = savedInk(grid, cell, undefined, strokes)
			const text = newInkNote(date, ink)
			if (fitsInkLimit(text)) changes.push({ kind: 'create', date, ink, text })
			else full.push(date)
			continue
		}
		// Compared before any crop: a day nobody changed is not re-cropped.
		if (sameStrokes(strokes, day.ink.strokes)) continue
		const ink = savedInk(grid, cell, day, strokes)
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
		const cell = grid.cells.find((c) => c.date === date)
		if (!cell) return false
		const day = loaded.get(date)
		const ink = savedInk(grid, cell, day, byDay.get(date) ?? [])
		const text = day ? writeInkDay(day.text, ink) : newInkNote(date, ink)
		return !fitsInkLimit(text)
	})
}

/** The margin left around cropped writing, as a share of its larger side. */
const cropMargin = 0.06
/** Cropping never zooms writing in more than this, against the whole page it was written on. */
const cropMaxZoom = 3

/** The page a day was shown on, for measuring its crop against. */
export interface CropPage {
	/** How the day was drawn on the page (`dayFit`): its scale is page units per day unit. */
	fit: Fit
	/** The page's size, in page units. */
	cell: Size
}

/**
 * @description A day cropped to its writing, for the one-day writer: the recorded day becomes the box around
 * the strokes (with a margin), so a view fitting the day onto its date fits the WRITING onto it, however
 * small it was written on the big page. Strokes move and scale with the box; the day stays 100 wide. The
 * zoom from the page to the new day is recorded (`pageZoomField`), so reopening can undo it (`dayFit`).
 * → KEY: the 3x cap is measured against the PAGE (through `page.fit`), never against the day's current
 *   frame: a day cropped before has a frame that is already the last crop, so capping against it let each
 *   save zoom another 3x.
 * @param ink - the day, in its own units
 * @param page - the page it was shown on; without one, its own frame is the page at scale 1 (a new day)
 * @returns the cropped day; the same day when it holds no strokes
 */
export function cropToWriting(ink: InkDay, page?: CropPage): InkDay {
	const bounds = boundsOfStrokes(ink.strokes)
	if (!bounds) return ink
	// Page units per day unit, and the page measured in day units.
	const shown = page?.fit.scale ?? 1
	const [pageW, pageH] = page ? [page.cell.w / shown, page.cell.h / shown] : ink.day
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
	// One page unit was 1 / shown day units, and each of those is now `scale` of them.
	const drawing = { ...ink.drawing, [pageZoomField]: Math.round((scale / shown) * 1e6) / 1e6 }
	return { ...ink, day: [inkDayWidth, Math.round(h * scale * 1000) / 1000], strokes: ink.strokes.map((s) => transformStroke(s, fit)), drawing }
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

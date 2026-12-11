/*
	──────────────────────────────
	     The writing screen's state
	──────────────────────────────
	Everything the writing screen knows, kept out of its component: the month's grid, the strokes on
	the page, the tool and colour, undo and redo, the lasso's selection, and the camera (zoom and pan).
	`InkWriter.svelte` only turns pointer events into calls here and draws what's here.

	→ KEY: the page is in WORLD units, which are day units laid side by side (`geometry.ts`): a cell is
	  100 wide. Screen pixels become world units through the camera alone (`toWorld`).
	→ KEY: every edit replaces `page` with a new array of new stroke objects. Undo is a stack of old
	  arrays, and "unsaved" is `page !== initial`, so undoing back to the start is not unsaved.
	→ Pen settings are in screen pixels and turned into world units by the current zoom, as the
	  drawings' pen does: smoothing, corners and the eraser feel the same at every zoom.
	→ KEY: the one-day writer shows a day it cropped before at exactly the size it was written (`dayFit`),
	  even where that reaches past the page; the camera then starts zoomed out to show all of it, and
	  may zoom out that far again. Shrinking the writing onto the page instead was saved by the next
	  crop, so it came back thinner than the pen beside it.
*/

import type { Day } from '@oxidian/calendar'
import { cornersOf, fairLine, inkPath, inkPoint, type InkPoint, type WidthSource } from '@oxidian/drawing/ink'
import { inkDayWidth } from '@oxidian/drawing/ink-day'
import type { StrokeElement } from '@oxidian/drawing/model'
import { eraseFromStroke, strokeFrom, strokePath } from '../../drawings/pen'
import { boundsOfStrokes, type Box, cellOfStroke, dayGrid, lassoPicks, monthGrid, type MonthGrid } from './geometry'
import { fullDays, type LoadedDay, type PageStroke, pageFrom } from './plan'

/** What the pointer does on the page. */
export type InkTool = 'pen' | 'eraser' | 'lasso'

/** The pen colours offered, as theme colour names (`shared/colors.ts`), so they suit light and dark. */
export const inkColors = ['default', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple'] as const

/** An event drawn faintly in its day, so you can see what you're writing next to. */
export interface DayEvent {
	title: string
	/** A CSS colour. */
	color: string
}

/** The pen's thickness, in day units (about 1.5 px on a phone's day at 100%). */
const penSize = 1.4
/**
 * The pen on the one-day writer, where a day is as wide as the screen: about 8 px there, and about 1-2 px
 * once the writing is fitted onto its date.
 */
const dayPenSize = 0.6
/** The gap between days, in day units. */
const gap = 4
/** Days are never shorter than this, in day units, however wide and short the window. */
const minCellHeight = 40
/** The closest zoom, as a multiple of the whole month fitting the width. */
const maxZoom = 8
/** The eraser's reach, in screen pixels. */
const eraserReach = 10

/** A stroke being drawn: its points (world units) with widths, and when each came. */
interface LiveStroke {
	points: [number, number, number][]
	times: number[]
	/** The device reports real pressure (a pen). */
	pressure: boolean
}

/** A lasso being drawn, or the selection being dragged. */
type LassoGesture = { kind: 'draw'; points: [number, number][] } | { kind: 'move'; from: [number, number]; before: PageStroke[] }

/**
 * The box the camera keeps in reach: the grid, grown to take in every stroke on the page with half its
 * pen past its points (writing the one-day writer reopened past its page).
 * @param grid - the writer's page
 * @param page - the strokes on it
 */
function reachOf(grid: MonthGrid, page: readonly PageStroke[]): Box {
	const strokes = page.map((p) => p.stroke)
	const bounds = boundsOfStrokes(strokes)
	if (!bounds) return { x: 0, y: 0, ...grid.size }
	const pen = Math.max(...strokes.map((s) => s.size)) / 2
	const x = Math.min(0, bounds.x - pen)
	const y = Math.min(0, bounds.y - pen)
	return { x, y, w: Math.max(grid.size.w, bounds.x + bounds.w + pen) - x, h: Math.max(grid.size.h, bounds.y + bounds.h + pen) - y }
}

/** Everything the writing screen knows (see the file's note). */
export class InkSession {
	/** The month's first day. */
	readonly month: Day
	readonly loaded: ReadonlyMap<Day, LoadedDay>
	readonly events: ReadonlyMap<Day, DayEvent[]>
	/** The one day written on (the one-day writer), or null for the whole month. */
	readonly single: Day | null
	/** The pen's thickness, in day units. */
	readonly penSize: number

	/** The month laid out; null until the screen's size is known (`layout`). */
	grid = $state.raw<MonthGrid | null>(null)
	page = $state.raw<PageStroke[]>([])
	#initial: PageStroke[] = []

	tool = $state<InkTool>('pen')
	color = $state<string>('default')
	/** Ids of the strokes the lasso caught. */
	selection = $state.raw<ReadonlySet<string>>(new Set())

	/** The screen's size, in CSS pixels. */
	viewport = $state.raw({ w: 0, h: 0 })
	/** 1 shows the whole month's width; more zooms in. */
	zoom = $state(1)
	/** Where the world's corner is on screen, in CSS pixels. */
	pan = $state.raw({ x: 0, y: 0 })

	live = $state.raw<LiveStroke | null>(null)
	lasso = $state.raw<LassoGesture | null>(null)

	#undo: PageStroke[][] = []
	#redo: PageStroke[][] = []
	/** Counts edits, so `canUndo` and `canRedo` follow the (plain) stacks. */
	#version = $state(0)
	/**
	 * What the camera keeps in reach, in world units: the grid, and (on the one-day writer) the writing
	 * reopened past its page. Set on the first `layout`.
	 */
	#extent: Box = { x: 0, y: 0, w: 0, h: 0 }
	/** The page before the eraser gesture under way, or null. */
	#erasing: PageStroke[] | null = null
	/** Where the eraser was at the gesture's last point (world units), so it sweeps between points. */
	#eraserWas: [number, number] | null = null

	/**
	 * Outlines already worked out, by the stroke's points array. A path is relative to the stroke's
	 * corner, so a stroke dragged by the lasso (a new object sharing its points) keeps its outline;
	 * every edit that changes the shape makes new points.
	 */
	#paths = new WeakMap<StrokeElement['points'], string>()

	readonly unsaved = $derived(this.page !== this.#initial)
	readonly canUndo = $derived(this.#version >= 0 && this.#undo.length > 0)
	readonly canRedo = $derived(this.#version >= 0 && this.#redo.length > 0)
	/** CSS pixels per world unit. */
	readonly scale = $derived(this.grid && this.viewport.w ? (this.viewport.w / this.grid.size.w) * this.zoom : 1)
	/** The box around the selected strokes, in world units. */
	readonly selectionBox = $derived<Box | null>(boundsOfStrokes(this.page.filter((p) => this.selection.has(p.stroke.id)).map((p) => p.stroke)))

	/**
	 * @param month - any day of the month to write on
	 * @param loaded - the month's Ink notes, by day
	 * @param events - the month's events, by day
	 * @param single - write on this day alone, as big as the screen (the one-day writer)
	 */
	constructor(month: Day, loaded: ReadonlyMap<Day, LoadedDay>, events: ReadonlyMap<Day, DayEvent[]>, single: Day | null = null) {
		this.month = month
		this.loaded = loaded
		this.events = events
		this.single = single
		this.penSize = single ? dayPenSize : penSize
	}

	/*
		──────────────────────────────
		      Layout and camera
		──────────────────────────────
	*/

	/**
	 * Sets the screen's size. The first time, lays the month out to fill it: the days' height in day
	 * units follows the screen's shape, and that's the shape new writing records. The one-day writer
	 * then starts zoomed out as far as it takes to show all its writing (never further than the page).
	 * @param w - the drawing area's width, in CSS pixels
	 * @param h - its height
	 */
	layout(w: number, h: number): void {
		if (w <= 0 || h <= 0) return
		this.viewport = { w, h }
		if (!this.grid && this.single) {
			this.grid = dayGrid(this.single, (h / w) * inkDayWidth)
			this.page = this.#initial = pageFrom(this.grid, this.loaded)
			this.#extent = reachOf(this.grid, this.page)
			this.zoom = this.#minZoom()
		} else if (!this.grid) {
			const rows = monthGrid(this.month, minCellHeight, gap).rows
			const unitsPerPixel = (7 * inkDayWidth + 6 * gap) / w
			const cellHeight = Math.max(minCellHeight, (h * unitsPerPixel - (rows - 1) * gap) / rows)
			this.grid = monthGrid(this.month, cellHeight, gap)
			this.page = this.#initial = pageFrom(this.grid, this.loaded)
			this.#extent = { x: 0, y: 0, ...this.grid.size }
		}
		// A new screen shape can need more zoom than before for the reach to fill it.
		this.zoom = Math.max(this.zoom, this.#minZoom())
		this.pan = this.#clamped(this.pan.x, this.pan.y)
	}

	/**
	 * A screen point (relative to the drawing area) in world units.
	 * @param x - CSS pixels from the area's left
	 * @param y - CSS pixels from its top
	 */
	toWorld(x: number, y: number): [number, number] {
		return [(x - this.pan.x) / this.scale, (y - this.pan.y) / this.scale]
	}

	/**
	 * Zooms keeping one screen point still (under the fingers, or the mouse).
	 * @param zoom - the new zoom (kept between 1 and the closest)
	 * @param x - the still point, CSS pixels from the area's left
	 * @param y - CSS pixels from its top
	 */
	zoomAt(zoom: number, x: number, y: number): void {
		const [wx, wy] = this.toWorld(x, y)
		this.zoom = Math.min(maxZoom, Math.max(this.#minZoom(), zoom))
		this.pan = this.#clamped(x - wx * this.scale, y - wy * this.scale)
	}

	/**
	 * Moves the view by some screen pixels.
	 * @param dx - CSS pixels right
	 * @param dy - CSS pixels down
	 */
	panBy(dx: number, dy: number): void {
		this.pan = this.#clamped(this.pan.x + dx, this.pan.y + dy)
	}

	/**
	 * The farthest the camera zooms out: the month fitting the width (1), or on the one-day writer, all of
	 * its reach (`#extent`) on screen when that is more than the page.
	 */
	#minZoom(): number {
		if (!this.grid || !this.single || !this.viewport.w) return 1
		// At zoom 1 the screen shows the grid's width, and the screen's height at that scale. (Worked out
		// in `dayGrid`'s order, so a page that just fits gives exactly 1, not 0.9999999999999999.)
		const shownHeight = (this.viewport.h / this.viewport.w) * this.grid.size.w
		return Math.min(1, this.grid.size.w / this.#extent.w, shownHeight / this.#extent.h)
	}

	/** Keeps the reach (`#extent`) on screen: no empty space past its edges, centred when it's smaller than the screen. */
	#clamped(x: number, y: number): { x: number; y: number } {
		if (!this.grid) return { x: 0, y: 0 }
		const scale = this.scale
		const extent = this.#extent
		/**
		 * One axis of the pan.
		 * @param value - the pan asked for, CSS pixels
		 * @param start - the reach's near edge, world units
		 * @param length - its length, world units
		 * @param room - the screen's length, CSS pixels
		 */
		const clamp = (value: number, start: number, length: number, room: number) => {
			const size = length * scale
			if (size <= room) return (room - size) / 2 - start * scale
			return Math.min(-start * scale, Math.max(room - size - start * scale, value))
		}
		return { x: clamp(x, extent.x, extent.w, this.viewport.w), y: clamp(y, extent.y, extent.h, this.viewport.h) }
	}

	/*
		──────────────────────────────
		            Editing
		──────────────────────────────
	*/

	/**
	 * Replaces the page as one undoable step.
	 * @param next - the new page
	 * @param before - the page to go back to (when the change was shown live, the page before it began)
	 */
	#commit(next: PageStroke[], before: PageStroke[] = this.page): void {
		if (next === before) return
		this.#undo.push(before)
		this.#redo = []
		this.page = next
		this.#version++
	}

	undo(): void {
		const previous = this.#undo.pop()
		if (!previous) return
		this.#redo.push(this.page)
		this.page = previous
		this.selection = new Set()
		this.#version++
	}

	redo(): void {
		const next = this.#redo.pop()
		if (!next) return
		this.#undo.push(this.page)
		this.page = next
		this.selection = new Set()
		this.#version++
	}

	/**
	 * Picks a tool; leaving the lasso drops its selection.
	 * @param tool - the tool
	 */
	setTool(tool: InkTool): void {
		this.cancelGesture()
		this.tool = tool
		if (tool !== 'lasso') this.selection = new Set()
	}

	/**
	 * Drops whatever the pointer was doing, as if it never began: a second finger came down to pinch, the
	 * system took the pointer, or the tool changed. What an eraser gesture had cut comes back, as on the
	 * drawings canvas: the first finger of a pinch must not keep what it erased before the second landed.
	 */
	cancelGesture(): void {
		this.live = null
		if (this.#erasing) {
			this.page = this.#erasing
			this.#erasing = null
			this.#eraserWas = null
		}
		if (this.lasso?.kind === 'move') this.page = this.lasso.before
		this.lasso = null
	}

	/** The outline of a page stroke, in world units relative to its corner. */
	pathOf(stroke: StrokeElement): string {
		let path = this.#paths.get(stroke.points)
		if (path === undefined) {
			path = strokePath(stroke)
			this.#paths.set(stroke.points, path)
		}
		return path
	}

	/** The stroke being drawn, outlined (world units), or ''. */
	livePath(): string {
		const live = this.live
		if (!live) return ''
		return inkPath(live.points, { size: this.penSize, widthBy: live.pressure ? ['pressure'] : [], brush: 'clean', seed: 'live', complete: false })
	}

	/*
		──────────────────────────────
		              Pen
		──────────────────────────────
	*/

	/**
	 * Starts a stroke.
	 * @param x - world units
	 * @param y - world units
	 * @param pressure - the pen's pressure 0–1, or null when the device has none
	 * @param time - the event's timestamp, ms
	 */
	penDown(x: number, y: number, pressure: number | null, time: number): void {
		this.live = { points: [[x, y, pressure ?? 0.5]], times: [time], pressure: pressure !== null }
	}

	/** Adds a point to the stroke being drawn (same units as `penDown`). */
	penMove(x: number, y: number, pressure: number | null, time: number): void {
		const live = this.live
		if (!live) return
		const last = live.points[live.points.length - 1]
		// Points closer than a quarter pixel add nothing but weight.
		if (Math.hypot(x - last[0], y - last[1]) * this.scale < 0.25) return
		this.live = { ...live, points: [...live.points, [x, y, pressure ?? 0.5]], times: [...live.times, time] }
	}

	/**
	 * Finishes the stroke: smoothed as the drawings' pen smooths, then put on the page — unless its day
	 * is full, when it's dropped.
	 * @returns the day that's full, or null when the stroke was kept (or there was none)
	 */
	penUp(): Day | null {
		const live = this.live
		this.live = null
		if (!live || !this.grid) return null
		let points = live.points
		// A dot: two points, so it has an outline.
		if (points.length === 1) points = [points[0], [points[0][0] + 0.05, points[0][1] + 0.05, points[0][2]]]

		const pixel = 1 / this.scale
		const corners = cornersOf(points, 6 * pixel)
		const marked: InkPoint[] = points.map((p, i) => inkPoint(p[0], p[1], live.pressure ? Math.min(1, Math.max(0.05, p[2])) : 0.5, corners[i] ? 1 : 0))
		const error = Math.max(2.5 * pixel, this.penSize * 0.25)
		const widthBy: WidthSource[] = live.pressure ? ['pressure'] : []
		const stroke = strokeFrom(fairLine(marked, error, 6 * pixel), { size: this.penSize, stroke: this.color, pressure: live.pressure, widthBy, tolerance: 0.05 * pixel })

		const next = [...this.page, { stroke }]
		const full = fullDays(this.grid, this.loaded, next, [cellOfStroke(this.grid.cells, stroke).date])
		if (full.length) return full[0]
		this.#commit(next)
		return null
	}

	/*
		──────────────────────────────
		            Eraser
		──────────────────────────────
	*/

	/** Starts an eraser gesture: everything it erases until `eraseEnd` is one undo step. */
	eraseStart(): void {
		this.#erasing = this.page
		this.#eraserWas = null
	}

	/** The eraser's radius on screen, in CSS pixels: what the eraser circle shows. */
	get eraserRadius(): number {
		return eraserReach
	}

	/**
	 * Erases what the eraser's circle touches on its way from the last point: exactly those parts of
	 * strokes (a line cut in two becomes two strokes; an end it brushes is shaved back).
	 * @param x - world units
	 * @param y - world units
	 */
	eraseAt(x: number, y: number): void {
		if (!this.#erasing) return
		const radius = eraserReach / this.scale
		const from = this.#eraserWas ? { x: this.#eraserWas[0], y: this.#eraserWas[1] } : undefined
		this.#eraserWas = [x, y]
		let changed = false
		const next: PageStroke[] = []
		for (const item of this.page) {
			const pieces = eraseFromStroke(item.stroke, { x, y }, radius, from)
			if (!pieces) {
				next.push(item)
				continue
			}
			changed = true
			for (const piece of pieces) next.push({ stroke: piece })
		}
		if (changed) this.page = next
	}

	/** Deletes every stroke on the page, as one undoable step (the one-day writer's "delete all"). */
	deleteAll(): void {
		this.cancelGesture()
		if (this.page.length) this.#commit([])
		this.selection = new Set()
	}

	eraseEnd(): void {
		const before = this.#erasing
		this.#erasing = null
		this.#eraserWas = null
		if (before && before !== this.page) this.#commit(this.page, before)
	}

	/*
		──────────────────────────────
		             Lasso
		──────────────────────────────
	*/

	/**
	 * Starts a lasso gesture: inside the selection it drags the selection, elsewhere it draws a new loop.
	 * @param x - world units
	 * @param y - world units
	 */
	lassoDown(x: number, y: number): void {
		const box = this.selectionBox
		const slack = 8 / this.scale
		if (box && x >= box.x - slack && x <= box.x + box.w + slack && y >= box.y - slack && y <= box.y + box.h + slack) {
			this.lasso = { kind: 'move', from: [x, y], before: this.page }
		} else {
			this.selection = new Set()
			this.lasso = { kind: 'draw', points: [[x, y]] }
		}
	}

	/** Extends the loop, or drags the selection (same units as `lassoDown`). */
	lassoMove(x: number, y: number): void {
		const lasso = this.lasso
		if (!lasso) return
		if (lasso.kind === 'draw') {
			this.lasso = { kind: 'draw', points: [...lasso.points, [x, y]] }
			return
		}
		const dx = x - lasso.from[0]
		const dy = y - lasso.from[1]
		this.page = lasso.before.map((item) => (this.selection.has(item.stroke.id) ? { ...item, stroke: { ...item.stroke, x: item.stroke.x + dx, y: item.stroke.y + dy } } : item))
	}

	/**
	 * Finishes the gesture: a loop selects what it caught; a drag is put down as one undo step, unless
	 * it would overfill a day, when everything goes back.
	 * @returns the day that's full, or null
	 */
	lassoUp(): Day | null {
		const lasso = this.lasso
		this.lasso = null
		if (!lasso || !this.grid) return null
		if (lasso.kind === 'draw') {
			this.selection = lassoPicks(
				lasso.points,
				this.page.map((p) => p.stroke)
			)
			return null
		}
		if (this.page === lasso.before) return null
		const moved = this.page.filter((p) => this.selection.has(p.stroke.id)).map((p) => cellOfStroke(this.grid!.cells, p.stroke).date)
		const full = fullDays(this.grid, this.loaded, this.page, moved)
		if (full.length) {
			this.page = lasso.before
			return full[0]
		}
		this.#commit(this.page, lasso.before)
		return null
	}

	/** Deletes the selected strokes (one undo step). */
	deleteSelection(): void {
		if (!this.selection.size) return
		const selected = this.selection
		this.selection = new Set()
		this.#commit(this.page.filter((p) => !selected.has(p.stroke.id)))
	}
}

/*
	──────────────────────────────
	   Write on calendar: the session
	──────────────────────────────
	Everything the writing screen does, apart from drawing it: the tools (pen, eraser, lasso),
	undo and redo, pinch-zoom and pan, palm rejection, and Save (one `ink` command per day touched).

	→ KEY: strokes are kept in DAY units, each in the day it starts on (`board.ts`); the board
	  converts them for drawing and hit tests.
	→ KEY: palm rejection: while a pen is down, touches are ignored; once a pen has been used,
	  fingers only zoom and pan (they never draw), as on Samsung's screen.
	→ The whole edit is one undo history of immutable stroke maps: undo restores the map, so
	  "nothing to save" is simply `strokes === original`.
	→ KEY: a day whose Ink note came without its text (the vault on this phone is linked and behind:
	  board.ts `inkWaiting`) is locked until the page loads it (`loadDay`): no stroke may start on it or be
	  moved onto it, since the board can't show its writing and would give new writing the wrong shape.
*/

import { addDays, daysBetween, type Day } from '@oxidian/calendar'
import { inkPath, parseInkDay, type InkPoint, type StrokeElement } from '@oxidian/drawing'
import { weekStartOf } from '../calendar/month-window'
import type { Command } from '../native/contract'
import { app } from '../state.svelte'
import { boardFit, cellAt, dayShape, fromBoard, inkCommands, inkWaiting, layoutCells, lockedLanding, strokeHit, strokeInLasso, toBoard, withDayLoaded, type BoardStroke, type Cell, type InkWaiting } from './board'
import type { Fit } from './fit'
import { PEN_SIZES, strokeFrom, transformStroke } from './stroke'

export type Tool = 'pen' | 'eraser' | 'lasso'
export type PenSize = keyof typeof PEN_SIZES

/** Screen pixels the eraser reaches, whatever the zoom. */
const ERASER_PX = 12
const MAX_ZOOM = 5

/** One pointer being tracked. */
interface Pointer {
	id: number
	type: string
	x: number
	y: number
}

/** The writing screen's state. */
export class WriteSession {
	/** The month shown: its first day. */
	monthStart = $state<Day>('')
	cells = $state.raw<Cell[]>([])
	boardWidth = $state(0)
	boardHeight = $state(0)

	tool = $state<Tool>('pen')
	color = $state<string>('default')
	size = $state<PenSize>('medium')

	/** The strokes as loaded (a day's are added when its note's text comes: `loadDay`). */
	original = $state.raw<ReadonlyMap<string, BoardStroke>>(new Map())
	strokes = $state.raw<ReadonlyMap<string, BoardStroke>>(new Map())
	#undo = $state.raw<ReadonlyMap<string, BoardStroke>[]>([])
	#redo = $state.raw<ReadonlyMap<string, BoardStroke>[]>([])
	canUndo = $derived(this.#undo.length > 0)
	canRedo = $derived(this.#redo.length > 0)
	/** True when there's writing to save (undoing back to the start makes it false again). */
	get dirty(): boolean {
		return this.strokes !== this.original
	}

	/** The stroke being drawn, in board units. */
	live = $state.raw<{ d: string; color: string } | null>(null)
	/** The lasso being drawn, in board units. */
	lasso = $state.raw<[number, number][] | null>(null)
	selection = $state.raw<ReadonlySet<string>>(new Set())
	/** How far the selection is being dragged, in board units. */
	drag = $state({ dx: 0, dy: 0 })

	zoom = $state(1)
	panX = $state(0)
	panY = $state(0)
	/** Bumped on each zoom change, so the "329 %" pill shows for a moment. */
	zoomShown = $state(0)

	saving = $state(false)

	#pointers = new Map<number, Pointer>()
	#penSeen = false
	#gesture: 'none' | 'draw' | 'erase' | 'lasso' | 'drag' | 'pinch' | 'pan' = 'none'
	#drawId = -1
	#points: InkPoint[] = []
	#pinch: { distance: number; mx: number; my: number; zoom: number; panX: number; panY: number } | null = null
	#erased = false

	/** Each day's note shape, from the Ink notes when the session started (empty notes too). */
	#noteShapes = new Map<Day, [number, number]>()
	/**
	 * The shape a day WITHOUT a note takes, fixed when writing first lands on it, so its strokes
	 * and the height Save sends agree even if the month, the phone's rotation or the cells change.
	 */
	#newShapes = new Map<Day, [number, number]>()

	/** The Ink notes whose text the page must load (`loadDay`) before their days can be written on. */
	readonly waiting: readonly InkWaiting[]
	/** Days not to write on: their Ink note's writing isn't on the board yet (see the section note). */
	locked = $state.raw<ReadonlySet<Day>>(new Set())
	/** Of `locked`, the days whose text couldn't be had (`unavailable`): they stay locked. */
	unavailableDays = $state.raw<ReadonlySet<Day>>(new Set())
	/** The notes still waiting, by file id. */
	#pending = new Map<string, Day>()
	/** Told when writing was refused on a locked day, so the page can say why. */
	readonly #refused: (day: Day) => void

	/**
	 * @param month - any day of the month to show first
	 * @param refused - told the day when a stroke starting on, or moved onto, a locked day is dropped
	 */
	constructor(month: Day, refused: (day: Day) => void = () => {}) {
		this.#refused = refused
		const loaded = new Map<string, BoardStroke>()
		for (const entry of app.entries) {
			if (!entry.event.ink || entry.item.text === undefined) continue
			const ink = parseInkDay(entry.item.text)
			const day = entry.event.start
			if (!this.#noteShapes.has(day)) this.#noteShapes.set(day, ink.day)
			for (const el of ink.strokes) loaded.set(el.id, { day, el })
		}
		this.original = loaded
		this.strokes = loaded
		this.waiting = inkWaiting(app.entries)
		for (const { fileId, day } of this.waiting) this.#pending.set(fileId, day)
		this.locked = new Set(this.waiting.map((w) => w.day))
		this.showMonth(month)
	}

	/**
	 * @description A waiting Ink note's text came (`waiting`): its writing joins the board as if loaded at the start,
	 * and its day is unlocked once every note of that day has come.
	 */
	loadDay(fileId: string, text: string) {
		const day = this.#pending.get(fileId)
		if (day === undefined) return
		this.#pending.delete(fileId)
		const ink = parseInkDay(text)
		if (!this.#noteShapes.has(day)) this.#noteShapes.set(day, ink.day)
		const next = withDayLoaded({ original: this.original, strokes: this.strokes, undo: this.#undo, redo: this.#redo }, day, ink.strokes)
		this.original = next.original
		this.strokes = next.strokes
		this.#undo = [...next.undo]
		this.#redo = [...next.redo]
		if (![...this.#pending.values()].includes(day)) this.locked = new Set([...this.locked].filter((d) => d !== day))
	}

	/** @description A waiting Ink note's text couldn't be had: its day stays locked, and the page says so. */
	unavailable(fileId: string) {
		const day = this.#pending.get(fileId)
		if (day !== undefined) this.unavailableDays = new Set([...this.unavailableDays, day])
	}

	/** Shows the month holding `day` (unsaved writing elsewhere is kept). */
	showMonth(day: Day) {
		this.monthStart = `${day.slice(0, 8)}01`
		this.selection = new Set()
		this.#layout()
	}

	/** The board's size changed (or the month did). */
	resize(width: number, height: number) {
		this.boardWidth = width
		this.boardHeight = height
		this.#layout()
		this.#clampPan()
	}

	#layout() {
		if (!this.monthStart || !this.boardWidth) return
		const first = weekStartOf(this.monthStart, app.prefs.weekStart)
		const nextMonth = `${addDays(this.monthStart, 32).slice(0, 8)}01`
		const weeks = Math.ceil(daysBetween(first, nextMonth) / 7)
		this.cells = layoutCells(first, weeks, this.boardWidth, this.boardHeight)
	}

	/** The cell of a day on the board, if shown. */
	cellOf(day: Day): Cell | undefined {
		return this.cells.find((c) => c.day === day)
	}

	/** How a day's units map onto the board. */
	fitOf(cell: Cell): Fit {
		return boardFit(cell, dayShape(cell, this.#noteShapes.get(cell.day) ?? this.#newShapes.get(cell.day) ?? null))
	}

	/** Fixes a noteless day's shape the first time writing lands on it; returns its fit. */
	#claim(cell: Cell): Fit {
		if (!this.#noteShapes.has(cell.day) && !this.#newShapes.has(cell.day)) this.#newShapes.set(cell.day, dayShape(cell, null))
		return this.fitOf(cell)
	}

	/** The strokes on the shown days, in board units, grouped by day (for drawing). */
	visible = $derived.by(() => {
		const out = new Map<Day, { cell: Cell; strokes: StrokeElement[] }>()
		for (const cell of this.cells) out.set(cell.day, { cell, strokes: [] })
		for (const bs of this.strokes.values()) {
			const slot = out.get(bs.day)
			if (slot) slot.strokes.push(toBoard(bs.el, this.fitOf(slot.cell)))
		}
		return out
	})

	/*
		──────────────────────────────
		          History
		──────────────────────────────
	*/

	#commit(next: ReadonlyMap<string, BoardStroke>) {
		this.#undo = [...this.#undo, this.strokes]
		this.#redo = []
		this.strokes = next
	}

	undo() {
		const previous = this.#undo[this.#undo.length - 1]
		if (!previous) return
		this.#undo = this.#undo.slice(0, -1)
		this.#redo = [...this.#redo, this.strokes]
		this.strokes = previous
		this.selection = new Set()
	}

	redo() {
		const next = this.#redo[this.#redo.length - 1]
		if (!next) return
		this.#redo = this.#redo.slice(0, -1)
		this.#undo = [...this.#undo, this.strokes]
		this.strokes = next
		this.selection = new Set()
	}

	setTool(tool: Tool) {
		this.tool = tool
		if (tool !== 'lasso') this.selection = new Set()
	}

	/*
		──────────────────────────────
		          Pointers
		──────────────────────────────
	*/

	/** A pointer's position on the board (undoing zoom and pan). */
	#board(p: { x: number; y: number }, viewport: DOMRect) {
		return { x: (p.x - viewport.left - this.panX) / this.zoom, y: (p.y - viewport.top - this.panY) / this.zoom }
	}

	down(e: PointerEvent, viewport: DOMRect) {
		const pensDown = [...this.#pointers.values()].some((p) => p.type === 'pen')
		if (e.pointerType === 'pen') this.#penSeen = true
		// Palm rejection: a hand resting while the pen writes.
		if (e.pointerType === 'touch' && pensDown) return
		this.#pointers.set(e.pointerId, { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY })
		const touches = [...this.#pointers.values()].filter((p) => p.type === 'touch')

		if (touches.length >= 2) {
			// A second finger: stop drawing, start pinching.
			this.#abandon()
			const [a, b] = touches
			this.#gesture = 'pinch'
			this.#pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2 - viewport.left, my: (a.y + b.y) / 2 - viewport.top, zoom: this.zoom, panX: this.panX, panY: this.panY }
			return
		}
		if (e.pointerType === 'touch' && this.#penSeen) {
			this.#gesture = 'pan'
			return
		}
		const at = this.#board({ x: e.clientX, y: e.clientY }, viewport)
		this.#drawId = e.pointerId
		if (this.tool === 'pen') {
			this.#gesture = 'draw'
			this.#points = [[at.x, at.y, pressureOf(e)]]
			this.#updateLive()
		} else if (this.tool === 'eraser') {
			this.#gesture = 'erase'
			this.#erased = false
			this.#eraseAt(at.x, at.y)
		} else if (this.selection.size && this.#inSelection(at.x, at.y)) {
			this.#gesture = 'drag'
			this.#points = [[at.x, at.y, 0]]
			this.drag = { dx: 0, dy: 0 }
		} else {
			this.#gesture = 'lasso'
			this.selection = new Set()
			this.lasso = [[at.x, at.y]]
		}
	}

	move(e: PointerEvent, viewport: DOMRect) {
		const pointer = this.#pointers.get(e.pointerId)
		if (!pointer) return
		const last = { x: pointer.x, y: pointer.y }
		pointer.x = e.clientX
		pointer.y = e.clientY

		if (this.#gesture === 'pinch' && this.#pinch) {
			const [a, b] = [...this.#pointers.values()].filter((p) => p.type === 'touch')
			if (!a || !b) return
			const pinch = this.#pinch
			const zoom = Math.max(1, Math.min(MAX_ZOOM, (pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance))
			const mx = (a.x + b.x) / 2 - viewport.left
			const my = (a.y + b.y) / 2 - viewport.top
			// Keep the board point that was under the fingers under them.
			const bx = (pinch.mx - pinch.panX) / pinch.zoom
			const by = (pinch.my - pinch.panY) / pinch.zoom
			this.#setView(zoom, mx - bx * zoom, my - by * zoom)
			return
		}
		if (this.#gesture === 'pan') {
			this.#setView(this.zoom, this.panX + e.clientX - last.x, this.panY + e.clientY - last.y)
			return
		}
		if (e.pointerId !== this.#drawId) return
		const at = this.#board({ x: e.clientX, y: e.clientY }, viewport)
		if (this.#gesture === 'draw') {
			// Coalesced events keep a fast stroke smooth.
			const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : []
			for (const c of events.length ? events : [e]) {
				const p = this.#board({ x: c.clientX, y: c.clientY }, viewport)
				this.#points.push([p.x, p.y, pressureOf(c)])
			}
			this.#updateLive()
		} else if (this.#gesture === 'erase') this.#eraseAt(at.x, at.y)
		else if (this.#gesture === 'lasso' && this.lasso) this.lasso = [...this.lasso, [at.x, at.y]]
		else if (this.#gesture === 'drag') this.drag = { dx: at.x - this.#points[0][0], dy: at.y - this.#points[0][1] }
	}

	up(e: PointerEvent) {
		if (!this.#pointers.delete(e.pointerId)) return
		if (this.#gesture === 'pinch' || this.#gesture === 'pan') {
			if (![...this.#pointers.values()].some((p) => p.type === 'touch')) this.#gesture = 'none'
			return
		}
		if (e.pointerId !== this.#drawId) return
		if (this.#gesture === 'draw') this.#finishStroke(e.pointerType === 'pen')
		else if (this.#gesture === 'lasso') this.#finishLasso()
		else if (this.#gesture === 'drag') this.#finishDrag()
		this.#gesture = 'none'
		this.#drawId = -1
	}

	cancel(e: PointerEvent) {
		this.#pointers.delete(e.pointerId)
		if (e.pointerId === this.#drawId) this.#abandon()
		if (!this.#pointers.size) this.#gesture = 'none'
	}

	/** Drops whatever was half-drawn (a second finger arrived, the pointer was cancelled). */
	#abandon() {
		if (this.#gesture === 'drag') this.drag = { dx: 0, dy: 0 }
		this.live = null
		this.lasso = null
		this.#points = []
		this.#drawId = -1
		this.#gesture = 'none'
	}

	#setView(zoom: number, panX: number, panY: number) {
		if (zoom !== this.zoom) this.zoomShown++
		this.zoom = zoom
		this.panX = panX
		this.panY = panY
		this.#clampPan()
	}

	#clampPan() {
		this.panX = Math.min(0, Math.max(this.boardWidth - this.boardWidth * this.zoom, this.panX))
		this.panY = Math.min(0, Math.max(this.boardHeight - this.boardHeight * this.zoom, this.panY))
	}

	/** Resets the zoom to 100 %. */
	resetZoom() {
		this.#setView(1, 0, 0)
	}

	/*
		──────────────────────────────
		         The tools
		──────────────────────────────
	*/

	/** The pen's size on the board, for the day under the stroke's start. */
	#boardSize(cell: Cell) {
		return PEN_SIZES[this.size] * this.fitOf(cell).scale
	}

	#updateLive() {
		const first = this.#points[0]
		const cell = cellAt(this.cells, first[0], first[1])
		this.live = { d: inkPath(this.#points, { size: this.#boardSize(cell), widthBy: ['pressure'], brush: 'clean', seed: 'live', complete: false }), color: this.color }
	}

	#finishStroke(pen: boolean) {
		const points = this.#points
		this.live = null
		this.#points = []
		if (!points.length || !this.cells.length) return
		const cell = cellAt(this.cells, points[0][0], points[0][1])
		const refused = lockedLanding(this.cells, this.locked, [[points[0][0], points[0][1]]])
		if (refused) return this.#refused(refused)
		const fit = this.#claim(cell)
		const dayPoints = points.map((p) => [(p[0] - fit.x) / fit.scale, (p[1] - fit.y) / fit.scale, p[2]] as InkPoint)
		const el = strokeFrom(dayPoints, { size: PEN_SIZES[this.size], stroke: this.color, pressure: pen, widthBy: pen ? ['pressure'] : [] })
		this.#commit(new Map(this.strokes).set(el.id, { day: cell.day, el }))
	}

	#eraseAt(x: number, y: number) {
		const radius = ERASER_PX / this.zoom
		const hit: string[] = []
		for (const slot of this.visible.values()) for (const el of slot.strokes) if (strokeHit(el, x, y, radius)) hit.push(el.id)
		if (!hit.length) return
		const next = new Map(this.strokes)
		for (const id of hit) next.delete(id)
		// One erasing gesture is one undo step.
		if (this.#erased) this.strokes = next
		else this.#commit(next)
		this.#erased = true
	}

	#finishLasso() {
		const lasso = this.lasso
		this.lasso = null
		if (!lasso || lasso.length < 3) return
		const chosen = new Set<string>()
		for (const slot of this.visible.values()) for (const el of slot.strokes) if (strokeInLasso(el, lasso)) chosen.add(el.id)
		this.selection = chosen
	}

	/** The selection's box on the board. */
	selectionBox = $derived.by(() => {
		if (!this.selection.size) return null
		let x1 = Infinity
		let y1 = Infinity
		let x2 = -Infinity
		let y2 = -Infinity
		for (const slot of this.visible.values()) {
			for (const el of slot.strokes) {
				if (!this.selection.has(el.id)) continue
				x1 = Math.min(x1, el.x - el.size)
				y1 = Math.min(y1, el.y - el.size)
				x2 = Math.max(x2, el.x + el.w + el.size)
				y2 = Math.max(y2, el.y + el.h + el.size)
			}
		}
		return Number.isFinite(x1) ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null
	})

	#inSelection(x: number, y: number) {
		const box = this.selectionBox
		return !!box && x >= box.x - 12 && x <= box.x + box.w + 12 && y >= box.y - 12 && y <= box.y + box.h + 12
	}

	#finishDrag() {
		const { dx, dy } = this.drag
		this.drag = { dx: 0, dy: 0 }
		this.#points = []
		if (!dx && !dy) return
		// A stroke belongs to the day it starts on, so a moved one may change day.
		const moves: { id: string; moved: StrokeElement; start: [number, number] }[] = []
		for (const slot of this.visible.values()) {
			for (const board of slot.strokes) {
				if (!this.selection.has(board.id)) continue
				const moved = transformStroke(board, 1, dx, dy)
				const start = moved.points[0] ?? [0, 0]
				moves.push({ id: board.id, moved, start: [moved.x + start[0], moved.y + start[1]] })
			}
		}
		// The selection stays where it was: nothing may land on a day whose writing isn't on the board. Checked before
		// any day's shape is claimed for it.
		const refused = lockedLanding(this.cells, this.locked, moves.map((m) => m.start))
		if (refused) return this.#refused(refused)
		const next = new Map(this.strokes)
		for (const { id, moved, start } of moves) {
			const cell = cellAt(this.cells, start[0], start[1])
			next.set(id, { day: cell.day, el: fromBoard(moved, this.#claim(cell)) })
		}
		this.#commit(next)
	}

	/** Deletes the lasso's selection. */
	deleteSelection() {
		if (!this.selection.size) return
		const next = new Map(this.strokes)
		for (const id of this.selection) next.delete(id)
		this.selection = new Set()
		this.#commit(next)
	}

	/*
		──────────────────────────────
		           Save
		──────────────────────────────
	*/

	/** The `ink` commands Save sends. */
	commands(): Command[] {
		const heights = (day: Day) => this.#newShapes.get(day)?.[1] ?? 100
		return inkCommands(this.original, this.strokes, heights, (day) => this.#noteShapes.has(day))
	}
}

/** A pointer's pressure as a stroke width (0–1): a pen's real pressure, else an even 0.5. */
function pressureOf(e: PointerEvent): number {
	return e.pointerType === 'pen' && e.pressure > 0 ? Math.round(e.pressure * 1000) / 1000 : 0.5
}

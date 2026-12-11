/*
	──────────────────────────────
	   An interactive chart's state
	──────────────────────────────
	What one interactive chart remembers while it is on screen: hidden legend entries, the zoom, the
	pointer's and the keyboard's point, a brush being dragged, and the last announcement. Nothing here is
	saved. Gestures arrive as plain numbers in the chart's own pixels; the pure rules live in
	`interaction.ts`, this only sequences them.

	→ GOTCHA: hidden keys and zooms mean different things per chart type (a series vs a slice; a row
	  position vs an x value), so both are remembered WITH the type they were made on and dropped when the
	  definition switches type — a hidden "series 1" must not hide "slice 1" of the pie it became.
*/

import {
	announcement,
	brushZoom,
	hitFor,
	moveFocus,
	nearestHit,
	panZoom,
	pinchZoom,
	soloHidden,
	toggleHidden,
	zoomAround,
	type Hit,
	type PointRef
} from './interaction'
import { isZoomable, legendEntries, type ChartLayout, type ZoomAxis } from './layout'
import type { ChartType } from './definition'
import type { ResolvedChart } from './series'

/** A pressed pointer. */
interface Pressed {
	x: number
	y: number
	startX: number
	startY: number
	type: string
	/** It has moved far enough to be a drag rather than a click. */
	dragging: boolean
}

/** What the chart's state reads from the component: the chart and its current layout. */
export type ChartSource = () => { chart: ResolvedChart; layout: ChartLayout } | null

/** How far a press may move and still be a click, in px. */
const clickSlop = 4

/** What a key press did. */
export interface KeyOutcome {
	handled: boolean
	/** A point Enter or Space chose, to report as a click. */
	activate?: PointRef
}

/** One interactive chart's passing state; see the section note. */
export class ChartView {
	#hidden = $state<{ type: ChartType | null; keys: ReadonlySet<number> }>({ type: null, keys: new Set() })
	#zoom = $state<{ type: ChartType | null; domain: [number, number] | null }>({ type: null, domain: null })
	/** The point under the pointer. */
	hover = $state<Hit | null>(null)
	/** The point the arrow keys are on. */
	focus = $state<PointRef | null>(null)
	/** A drag across the plot, in px, while it zooms. */
	brush = $state<{ from: number; to: number } | null>(null)
	/** The last thing said to screen readers. */
	message = $state('')

	#pressed = new Map<number, Pressed>()
	#pinch: { start: ZoomAxis; distance: number } | null = null
	#pan: ZoomAxis | null = null
	#source: ChartSource

	/** @param source - reads the chart and its layout as they are now */
	constructor(source: ChartSource) {
		this.#source = source
	}

	/** The legend keys hidden on a chart of this type. */
	hiddenFor(type: ChartType): ReadonlySet<number> {
		return this.#hidden.type === type ? this.#hidden.keys : new Set()
	}

	/** The x domain zoomed into on a chart of this type, or `null`. */
	zoomFor(type: ChartType): [number, number] | null {
		return this.#zoom.type === type ? this.#zoom.domain : null
	}

	/** The point the tooltip is about: the pointer's, else the keyboard's (while it is still drawn). */
	get shown(): Hit | null {
		const source = this.#source()
		if (!source) return null
		if (this.hover) return this.hover
		return this.focus ? hitFor(source.layout, this.focus) : null
	}

	/** Sets the zoom (`null`: everything). */
	#setZoom(type: ChartType, domain: [number, number] | null) {
		this.#zoom = { type, domain }
	}

	/**
	 * A pointer went down on the plot.
	 * @returns whether to capture it (every press on the plot is captured, so a drag can leave it)
	 */
	down(id: number, x: number, y: number, type: string): boolean {
		const source = this.#source()
		if (!source) return false
		this.#pressed.set(id, { x, y, startX: x, startY: y, type, dragging: false })
		const { chart, layout } = source
		const zoomable = isZoomable(chart) && layout.zoom
		if (this.#pressed.size === 2 && zoomable) {
			// A second finger: a pinch, which ends any scrub, pan or brush.
			const [a, b] = [...this.#pressed.values()]
			this.#pinch = { start: layout.zoom!, distance: Math.abs(a.x - b.x) }
			this.#pan = null
			this.brush = null
			this.hover = null
			return true
		}
		if (type === 'touch') {
			this.#pan = zoomable && this.zoomFor(chart.type) ? layout.zoom : null
			this.hover = nearestHit(layout, x, y)
		}
		return true
	}

	/** A pointer moved over the plot, pressed or not. */
	move(id: number, x: number, y: number, type: string) {
		const source = this.#source()
		if (!source) return
		const { chart, layout } = source
		const pressed = this.#pressed.get(id)
		if (!pressed) {
			if (type !== 'touch') this.hover = nearestHit(layout, x, y)
			return
		}
		pressed.x = x
		pressed.y = y
		if (Math.hypot(x - pressed.startX, y - pressed.startY) > clickSlop) pressed.dragging = true

		if (this.#pinch && this.#pressed.size >= 2) {
			const [a, b] = [...this.#pressed.values()]
			this.#setZoom(chart.type, pinchZoom(chart, this.#pinch.start, this.#pinch.distance, Math.abs(a.x - b.x), (a.x + b.x) / 2))
			return
		}
		if (pressed.type === 'touch') {
			// One finger: moves a zoomed-in view, else scrubs the tooltip along the data.
			if (this.#pan && pressed.dragging) this.#setZoom(chart.type, panZoom(this.#pan, x - pressed.startX))
			else this.hover = nearestHit(layout, x, y)
			return
		}
		if (pressed.dragging && isZoomable(chart) && layout.zoom) {
			this.brush = { from: pressed.startX, to: x }
			this.hover = null
		}
	}

	/**
	 * A pointer lifted.
	 * @returns the point clicked (a press that didn't drag), to report to the place holding the chart
	 */
	up(id: number, x: number, y: number): PointRef | null {
		const pressed = this.#pressed.get(id)
		this.#pressed.delete(id)
		const source = this.#source()
		if (!pressed || !source) return null
		const { chart, layout } = source

		if (this.#pinch) {
			if (this.#pressed.size < 2) this.#pinch = null
			return null
		}
		if (this.brush) {
			// (Where it lifted, which may be past the last move.)
			const zoom = layout.zoom ? brushZoom(chart, layout.zoom, this.brush.from, x) : null
			this.brush = null
			if (zoom) this.#setZoom(chart.type, zoom)
			return null
		}
		this.#pan = null
		if (pressed.dragging) return null
		const hit = nearestHit(layout, x, y)
		if (pressed.type === 'touch') this.hover = hit
		return hit ? { series: hit.series, index: hit.index } : null
	}

	/** A pointer was taken away (the system scrolled, or the window lost it). */
	cancel(id: number) {
		this.#pressed.delete(id)
		if (this.#pressed.size < 2) this.#pinch = null
		this.#pan = null
		this.brush = null
	}

	/** The pointer left the chart. */
	leave() {
		if (this.#pressed.size === 0) this.hover = null
	}

	/** Shows everything again. */
	resetZoom() {
		this.#zoom = { type: null, domain: null }
	}

	/** Clicking a legend entry: hides or shows it. */
	toggle(key: number) {
		const source = this.#source()
		if (!source) return
		this.#hidden = { type: source.chart.type, keys: toggleHidden(this.hiddenFor(source.chart.type), key) }
		this.hover = null
	}

	/** Double-clicking a legend entry: shows only it (again: shows all). */
	solo(key: number) {
		const source = this.#source()
		if (!source) return
		const keys = legendEntries(source.chart, new Set()).map((e) => e.key)
		this.#hidden = { type: source.chart.type, keys: soloHidden(this.hiddenFor(source.chart.type), key, keys) }
		this.hover = null
	}

	/**
	 * A key pressed while the plot has focus: arrows, Home and End move between points (and say where
	 * they are); `+` and `-` zoom about the middle; `0` or Escape shows everything; Enter or Space clicks
	 * the focused point.
	 */
	key(key: string): KeyOutcome {
		const source = this.#source()
		if (!source) return { handled: false }
		const { chart, layout } = source

		if ((key === 'Enter' || key === ' ') && this.focus && hitFor(layout, this.focus)) return { handled: true, activate: this.focus }
		if (layout.zoom && (key === '+' || key === '=' || key === '-')) {
			const middle = (layout.zoom.range[0] + layout.zoom.range[1]) / 2
			this.#setZoom(chart.type, zoomAround(chart, layout.zoom, middle, key === '-' ? 0.5 : 2))
			return { handled: true }
		}
		if (key === '0' || key === 'Escape') {
			const had = this.zoomFor(chart.type) !== null || this.hover !== null
			this.resetZoom()
			this.hover = null
			return { handled: had }
		}

		const next = moveFocus(layout, this.focus, key)
		if (next === undefined) return { handled: false }
		this.focus = next
		this.hover = null
		this.message = next ? announcement(chart, layout, next) : 'Nothing is shown.'
		return { handled: true }
	}

	/** The plot lost keyboard focus. */
	blur() {
		this.focus = null
	}
}

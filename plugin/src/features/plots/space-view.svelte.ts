/*
	──────────────────────────────
	   A 3D plot's on-screen state
	──────────────────────────────
	What one drawn 3D plot works out and remembers: its samples (once per figure), the angle it is turned
	to, its layout at that angle and size, and the point under the pointer. Nothing here is saved: a plot
	opens at `defaultCamera` again. `SpacePlot.svelte` draws from this; the pure rules are `space.ts`.

	→ KEY: turning re-projects the samples and never works a curve out again: the samples depend on the
	  figure only, the layout on the samples, the angle and the size.
	→ NOTE: a drag turns the plot at half a degree per px, and reaches the layout at most once per frame
	  (`perFrame`), as a slider does.
*/

import { placeTooltip, tooltipSize } from '../charts/interaction'
import type { PlotFigure } from './plot-model'
import { perFrame } from './per-frame'
import { defaultCamera, describeSpace, layoutSpace, nearestSpaceHit, sampleSpace, spaceTooltip, turned, type Camera, type SpaceLayout, type SpacePointMark } from './space'
import { WorkLimit } from './work-limit'

/** How long working a 3D plot's surfaces out may take (`work-limit.ts`), as a 2D plot's curves. */
const drawingMs = 300

/** Degrees a plot turns per px dragged. */
const degreesPerPx = 0.5

/** Degrees an arrow key turns a plot. */
export const keyStep = 10

/** What the state reads from the component, as it is now. */
export interface SpaceInput {
	figure: PlotFigure
	/** The box, in px. */
	width: number
	height: number
	/** Whether it turns (an interactive plot), so its description says how. */
	turnable: boolean
}

/** One drawn 3D plot's state; see the section note. */
export class SpaceView {
	/** The angle it is turned to. */
	camera = $state.raw<Camera>(defaultCamera)
	/** The point under the pointer. */
	hit = $state.raw<SpacePointMark | null>(null)

	#input: () => SpaceInput
	/** A drag in progress: where it started, and the angle then. */
	#drag: { x: number; y: number; camera: Camera; moved: boolean } | null = null
	/** Passes a drag's angle on once per frame. */
	#turnTo: (key: 'camera', camera: Camera) => void

	/**
	 * @param input - reads the figure and box as they are now
	 * @param schedule - when a drag's angle reaches the layout (the next animation frame; a stand-in in tests)
	 */
	constructor(input: () => SpaceInput, schedule?: (flush: () => void) => unknown) {
		this.#input = input
		this.#turnTo = perFrame((_: 'camera', camera: Camera) => (this.camera = camera), schedule)
	}

	/** The figure, by identity, so turning or resizing doesn't sample it again. */
	readonly #figure = $derived.by(() => this.#input().figure)

	/** The samples and how long they took (`limit`, for its notice). */
	readonly #sample = $derived.by(() => {
		const limit = new WorkLimit(drawingMs)
		return { sample: sampleSpace(this.#figure, limit), limit }
	})

	/** Everything placed, at the angle and size now. */
	readonly layout: SpaceLayout = $derived.by(() => {
		const { width, height } = this.#input()
		const { sample, limit } = this.#sample
		return layoutSpace(sample, this.#figure, this.camera, { width, height, limit })
	})

	/** The plot in words, for screen readers. */
	readonly description = $derived.by(() => describeSpace(this.layout, undefined, this.#input().turnable))

	/** The tooltip for the point under the pointer: what it says, its size and where it goes. */
	readonly tooltip = $derived.by(() => {
		if (!this.hit) return null
		const content = spaceTooltip(this.layout, this.hit)
		const size = tooltipSize(content)
		return { content, size, at: placeTooltip(this.hit, size, { width: this.layout.width, height: this.layout.height }) }
	})

	/** A press at a point in the plot's px: the start of a drag (its tooltip goes, as the plot will turn). */
	press(x: number, y: number) {
		this.#drag = { x, y, camera: this.camera, moved: false }
	}

	/**
	 * The pointer moved, at a point in the plot's px: during a drag, the plot turns; otherwise (when
	 * `hover` allows it) the point under it gets the tooltip.
	 * @param hover - whether a pointer that isn't dragging shows the point under it (not a finger)
	 */
	move(x: number, y: number, hover: boolean) {
		const drag = this.#drag
		if (drag) {
			const [dx, dy] = [x - drag.x, y - drag.y]
			if (!drag.moved && Math.hypot(dx, dy) < 4) return
			drag.moved = true
			this.hit = null
			this.#turnTo('camera', turned(drag.camera, { turn: dx * degreesPerPx, tilt: dy * degreesPerPx }))
			return
		}
		if (hover) this.hit = nearestSpaceHit(this.layout, x, y)
	}

	/** The press ended at a point: a tap (no drag) shows the point there. */
	release(x: number, y: number) {
		const tap = this.#drag && !this.#drag.moved
		this.#drag = null
		if (tap) this.hit = nearestSpaceHit(this.layout, x, y)
	}

	/** The pointer left the plot. */
	leave() {
		if (!this.#drag) this.hit = null
	}

	/**
	 * A key pressed on the focused plot: the arrows turn it by `keyStep`, Home puts it back.
	 * @returns whether the key was used (so the caller stops it scrolling the page)
	 */
	key(key: string): boolean {
		const by: Record<string, Camera> = {
			ArrowLeft: { turn: -keyStep, tilt: 0 },
			ArrowRight: { turn: keyStep, tilt: 0 },
			ArrowUp: { turn: 0, tilt: keyStep },
			ArrowDown: { turn: 0, tilt: -keyStep }
		}
		if (key === 'Home') this.camera = defaultCamera
		else if (by[key]) this.camera = turned(this.camera, by[key])
		else return false
		this.hit = null
		return true
	}

	/** Puts the plot back at the angle it opened at. */
	reset() {
		this.camera = defaultCamera
	}
}

/*
	──────────────────────────────
	   The wheel, smoothly
	──────────────────────────────
	The PDF view scrolls by the wheel as a reader does (the editor hands it the wheel, `DrawingHost.scrollWheel`):
	a notch of a mouse wheel scrolls the distance set in the settings (`pdf.wheelStep`), gliding there over a
	moment, and further notches add to where it's going; a touchpad's (or a free-spinning wheel's) small steps
	move the view at once, as far as they say, since they already come many to a movement.

	→ GOTCHA: Chromium reports a notch in pixels (`deltaMode` 0), as a touchpad's movement is, and how many
	  depends on Windows' "lines to scroll" and the display's scale. What tells a notch apart on Windows (and
	  Linux) is `wheelDelta`: 120 a notch, and a touchpad's or a high-resolution wheel's parts of one are
	  rarely a whole multiple of it.
	→ NOTE: not on macOS, where Chromium is said to give a touchpad's `wheelDelta` as three times its pixels,
	  so a movement of 40 px would read as a notch: there (`readsNotches` false, Obsidian's `Platform.isMacOS`,
	  which iPhones and iPads report too) the pixels are taken as they are, as before this, unchecked on a Mac.
	→ NOTE: with the system's "reduce motion" on, a notch moves at once.
*/

/** What's read of a wheel event (`WheelEvent`, with Chromium's `wheelDeltaX`/`Y`). */
export interface WheelReading {
	deltaMode: number
	deltaX: number
	deltaY: number
	wheelDeltaX?: number
	wheelDeltaY?: number
}

/** `wheelDelta` of one notch of a mouse wheel. */
const notch = 120

/** Lines one notch scrolls where the wheel counts lines (`deltaMode` 1): the system's usual three. */
const linesPerNotch = 3

/** A wheel's page (`deltaMode` 2): this share of the view. */
const pageShare = 0.9

/**
 * How far a wheel event scrolls the view, in screen pixels (positive: what's further right or down shows).
 * @param step - how far one notch scrolls (`pdf.wheelStep`)
 * @param view - the view's size, for a wheel that counts pages
 * @param readsNotches - whether pixel events can be told apart as notches (`wheelDelta`; not on macOS)
 * @returns the distance, and whether it came from notches (which glide) rather than a touchpad's movement
 */
export function wheelMove(e: WheelReading, step: number, view: { width: number; height: number }, readsNotches = true): { dx: number; dy: number; notched: boolean } {
	if (e.deltaMode === 2) return { dx: e.deltaX * view.width * pageShare, dy: e.deltaY * view.height * pageShare, notched: true }
	if (e.deltaMode === 1) return { dx: (e.deltaX / linesPerNotch) * step, dy: (e.deltaY / linesPerNotch) * step, notched: true }
	const x = readsNotches ? notchesOf(e.deltaX, e.wheelDeltaX) : null
	const y = readsNotches ? notchesOf(e.deltaY, e.wheelDeltaY) : null
	if (x === null || y === null) return { dx: e.deltaX, dy: e.deltaY, notched: false }
	return { dx: x * step, dy: y * step, notched: true }
}

/**
 * Whole notches along one axis, the way `delta` scrolls; 0 when it doesn't; null when it's a touchpad's (or
 * a free-spinning wheel's) movement rather than notches, or `wheelDelta` isn't there to tell.
 */
function notchesOf(delta: number, wheelDelta: number | undefined): number | null {
	if (!delta) return 0
	if (!wheelDelta || wheelDelta % notch !== 0) return null
	return Math.sign(delta) * Math.abs(wheelDelta / notch)
}

/** How long a glide takes to cover most of its way (ms): about 95% in three times this. */
export const glideTime = 45

/**
 * How much of a glide's distance left to cover the next `ms` cover (eased: quick at first, slowing to a stop).
 * The last half pixel is covered at once, so a glide ends.
 */
export function glideStep(left: number, ms: number): number {
	const step = left * (1 - Math.exp(-ms / glideTime))
	return Math.abs(left - step) < 0.5 ? left : step
}

/**
 * Glides the view by notches of the wheel, a frame at a time; a notch while gliding adds to where it's going.
 * @param move - moves the view by screen pixels (as `wheelMove` counts them)
 * @param win - the window whose frames it moves in (a pop-out's own)
 */
export class WheelGlide {
	#left = { x: 0, y: 0 }
	#frame: number | null = null
	#last = 0

	constructor(
		private win: () => Window | null,
		private move: (dx: number, dy: number) => void
	) {}

	/** Adds a distance to glide (screen pixels). */
	add(dx: number, dy: number): void {
		this.#left.x += dx
		this.#left.y += dy
		const win = this.win()
		if (this.#frame !== null || !win) return
		this.#last = win.performance.now()
		this.#frame = win.requestAnimationFrame(this.#step)
	}

	/** Stops where it is (the view moved some other way, or the editor closed). */
	stop(): void {
		if (this.#frame !== null) this.win()?.cancelAnimationFrame(this.#frame)
		this.#frame = null
		this.#left = { x: 0, y: 0 }
	}

	#step = (now: number) => {
		this.#frame = null
		const win = this.win()
		// (At most a few frames' worth after a long gap, so a busy window doesn't jump. A frame's time is when it
		// began, which can be before the notch that asked for it: that first frame counts as one.)
		const ms = now > this.#last ? Math.min(50, now - this.#last) : 16
		this.#last = now
		const dx = glideStep(this.#left.x, ms)
		const dy = glideStep(this.#left.y, ms)
		this.#left.x -= dx
		this.#left.y -= dy
		if (dx || dy) this.move(dx, dy)
		if ((this.#left.x || this.#left.y) && win) this.#frame = win.requestAnimationFrame(this.#step)
	}
}

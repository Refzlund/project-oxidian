/*
	──────────────────────────────
	   Wheel scrolling by weeks
	──────────────────────────────
	The month view moves one whole week per wheel notch, gliding there, and notches that come quickly
	add up (each moves the TARGET a week further, and the glide speeds up with the distance left), so
	a fast spin still runs through months. Dragging the scrollbar and touch scrolling stay free, and
	whatever stops off a week line (them, or a wheel event the browser scrolls itself) glides onto one.

	→ The pure part is `wheelWeeks` (how many weeks a wheel event is worth) and `glideStep` (one
	  frame of the glide); `weekWheel` wires them to a scroller.
	→ GOTCHA: the month view re-anchors its range by moving `scrollTop` (virtual-weeks.ts), which
	  would yank a glide off course; `shift` moves the glide's target by the same amount.
*/

/** A trackpad's small deltas add up to this many pixels before they move a week. */
export const TRACKPAD_STEP = 60
/** A single wheel event this large or larger is a mouse-wheel notch: one week. */
export const NOTCH = 50
/** How long scrolling must have stopped before it is pulled onto the nearest week line. */
export const SETTLE_MS = 140

/**
 * @description How many weeks a wheel event moves, and the leftover small-delta sum to carry on.
 * @param deltaPx - the event's vertical delta in pixels (positive scrolls down)
 * @param carried - the small deltas carried from earlier events
 */
export function wheelWeeks(deltaPx: number, carried: number): { weeks: number; carried: number } {
	if (Math.abs(deltaPx) >= NOTCH) return { weeks: Math.sign(deltaPx), carried: 0 }
	const sum = carried + deltaPx
	const weeks = Math.trunc(sum / TRACKPAD_STEP)
	return { weeks, carried: sum - weeks * TRACKPAD_STEP }
}

/**
 * @description One frame of the glide: an exponential ease toward the target, so a far target (many
 * quick notches) is crossed fast and a near one settles gently. Snaps when under half a pixel.
 * @param from - the scroll position now
 * @param to - the target position
 * @param ms - the time since the last frame
 */
export function glideStep(from: number, to: number, ms: number): number {
	const left = to - from
	if (Math.abs(left) <= 1) return to
	const eased = left * (1 - Math.exp(-Math.max(0, ms) / 70))
	// At least a pixel a frame: an ease alone crawls through its last pixels.
	return from + Math.sign(left) * Math.max(1, Math.abs(eased))
}

/** The glide's handle: what the month view calls back. */
export interface WeekWheel {
	/** The range was re-anchored by `px` (scrollTop moved by -px): move the target with it. */
	shift(px: number): void
	/** Stops a glide where it is (the view is jumping somewhere itself). */
	stop(): void
	/** Removes the listener and stops any glide. */
	destroy(): void
}

/**
 * @description Makes the wheel move `scroller` by whole rows (`rowHeight()` pixels each), smoothly.
 * @param scroller - the scrolling element
 * @param rowHeight - the current row height (it changes with the pane's size)
 */
export function weekWheel(scroller: HTMLElement, rowHeight: () => number): WeekWheel {
	const win = scroller.ownerDocument.defaultView ?? window
	let target: number | null = null
	let carried = 0
	let frame = 0
	let last = 0
	/**
	 * Where the glide is, kept HERE rather than read back from `scrollTop` each frame: the browser
	 * rounds `scrollTop` to device pixels (at 125% scaling, 0.8px), so a small step read back was
	 * rounded away and the last pixels crept in over seconds.
	 */
	let pos = 0

	const tick = (now: number) => {
		if (target === null) return
		pos = glideStep(pos, target, now - last)
		last = now
		scroller.scrollTop = pos
		if (pos === target) {
			target = null
			frame = 0
			return
		}
		frame = win.requestAnimationFrame(tick)
	}

	const glideTo = (to: number) => {
		target = to
		if (!frame) {
			pos = scroller.scrollTop
			last = win.performance.now()
			frame = win.requestAnimationFrame(tick)
		}
	}

	const onwheel = (event: WheelEvent) => {
		// Ctrl+wheel zooms, and a mostly sideways scroll isn't ours. An event the browser won't let us
		// cancel scrolls natively whatever we do: handling it too would add its pixels to a glide.
		// What these leave off a week line, `settle` puts back.
		if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.cancelable) return
		event.preventDefault()
		const px = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * scroller.clientHeight : event.deltaY
		const step = wheelWeeks(px, carried)
		carried = step.carried
		if (!step.weeks) return
		const row = rowHeight()
		const from = target ?? scroller.scrollTop
		const max = scroller.scrollHeight - scroller.clientHeight
		glideTo(Math.min(max, Math.max(0, (Math.round(from / row) + step.weeks) * row)))
	}

	// Once scrolling stops off a week line (a native scroll, a fling, a resize), glide onto the nearest
	// one, so the weeks never drift. Not while a pointer is down: the scrollbar is being dragged.
	let pressed = false
	let settleTimer = 0
	const settle = () => {
		settleTimer = 0
		if (target !== null || pressed) return
		const row = rowHeight()
		const nearest = Math.round(scroller.scrollTop / row) * row
		if (Math.abs(nearest - scroller.scrollTop) > 0.5) glideTo(nearest)
	}
	const onscroll = () => {
		if (target !== null) return
		win.clearTimeout(settleTimer)
		settleTimer = win.setTimeout(settle, SETTLE_MS)
	}
	const onpress = () => (pressed = true)
	const onrelease = () => {
		pressed = false
		onscroll()
	}

	scroller.addEventListener('wheel', onwheel, { passive: false })
	scroller.addEventListener('scroll', onscroll, { passive: true })
	scroller.addEventListener('pointerdown', onpress)
	win.addEventListener('pointerup', onrelease)
	win.addEventListener('pointercancel', onrelease)
	return {
		shift(px) {
			if (target === null) return
			target -= px
			pos -= px
		},
		stop() {
			if (frame) win.cancelAnimationFrame(frame)
			frame = 0
			target = null
			carried = 0
		},
		destroy() {
			scroller.removeEventListener('wheel', onwheel)
			scroller.removeEventListener('scroll', onscroll)
			scroller.removeEventListener('pointerdown', onpress)
			win.removeEventListener('pointerup', onrelease)
			win.removeEventListener('pointercancel', onrelease)
			win.clearTimeout(settleTimer)
			if (frame) win.cancelAnimationFrame(frame)
			target = null
		}
	}
}

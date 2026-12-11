/*
	──────────────────────────────
	   Wheel scrolling by weeks
	──────────────────────────────
	The month view moves one whole week per wheel notch (and per arrow key), gliding there, and
	notches that come quickly add up (each moves the TARGET a week further, and the glide speeds up
	with the distance left), so a fast spin still runs through months. Dragging the scrollbar, touch
	and middle-click auto-scroll stay free, and whatever stops off a week line (them, or a wheel event
	the browser scrolls itself) glides onto the next line in the direction it was going.

	→ The pure parts are `isNotch`/`wheelWeeks` (what a wheel event is worth), `glideStep` (one frame
	  of the glide) and `settleTarget`/`lineTolerance` (where a stopped scroll glides to); `weekWheel`
	  wires them to a scroller.
	→ GOTCHA: the month view re-anchors its range by moving `scrollTop` (virtual-weeks.ts), which
	  would yank a glide off course and read as a scroll the other way; `shift` moves the glide's
	  target, and the remembered position, by the same amount.
	→ GOTCHA: settling to the NEAREST line (the first version) undid every native scroll shorter than
	  half a row: an arrow key's 40px, and slow auto-scroll's 1px steps, snapped straight back.
	→ GOTCHA: the settle's "next line in the direction" must not fire for a position that IS on a line.
	  Chromium rounds `scrollTop` to the NEAREST device pixel, so zoomed out (devicePixelRatio below 1:
	  Obsidian's Ctrl+− folds into it) a write of exactly `k·row` reads back up to half a device pixel
	  off, which is more than half a CSS pixel; read as "just past the line, going down", it glided a
	  whole extra week per notch, per arrow key and per month jump. So "on a line" is within one device
	  pixel (`lineTolerance`).
*/

/** A trackpad's small deltas add up to this many pixels before they move a week. */
export const TRACKPAD_STEP = 60
/** Without `wheelDeltaY` to go by, a single wheel event this large or larger is a mouse-wheel notch. */
export const NOTCH = 50
/** How long scrolling must have stopped before it is pulled onto a week line; also how long a quiet
 * wheel keeps its leftover small deltas. */
export const SETTLE_MS = 140
/** The class of middle-click auto-scroll's overlay (features/auto-scroll), there while it runs. */
export const AUTO_SCROLL_OVERLAY = 'oxidian-autoscroll'

/** The parts of a wheel event that tell a mouse notch from a trackpad. */
export interface WheelLike {
	deltaMode: number
	deltaY: number
	/** Chromium's legacy delta: a multiple of 120 per mouse notch, whatever the lines-per-notch setting. */
	wheelDeltaY?: number
}

/**
 * @description Whether a wheel event is one mouse-wheel notch (one week) rather than a slice of a
 * trackpad's smooth scroll (summed up). Line and page deltas are always notches; in pixel mode a
 * `wheelDeltaY` that is a whole multiple of 120 is a notch, so Windows' "1 line per notch" (33px) still
 * moves a week and a fast trackpad flick (large deltas, odd `wheelDeltaY`) is summed rather than
 * counted one week per event. The size of one event decides only when `wheelDeltaY` is missing.
 * @param event - the wheel event
 * @param smoothGesture - whether an earlier event of the same gesture (no pause longer than
 *   `SETTLE_MS`) was not a notch: then a pixel-mode event is a slice too, whatever its numbers
 */
export function isNotch(event: WheelLike, smoothGesture = false): boolean {
	if (event.deltaMode !== 0) return true
	// macOS gives a trackpad `wheelDeltaY` of -3 × deltaY, so any slice that happens to be a multiple
	// of 40px passes the 120 test; once a gesture has shown itself smooth, it stays summed.
	if (smoothGesture) return false
	if (typeof event.wheelDeltaY === 'number' && event.wheelDeltaY !== 0) return event.wheelDeltaY % 120 === 0
	return Math.abs(event.deltaY) >= NOTCH
}

/**
 * @description How many weeks a wheel event moves, and the leftover small-delta sum to carry on.
 * @param deltaPx - the event's vertical delta in pixels (positive scrolls down)
 * @param carried - the small deltas carried from earlier events
 * @param notch - whether the event is a mouse notch (`isNotch`); by its size when not given
 */
export function wheelWeeks(deltaPx: number, carried: number, notch = Math.abs(deltaPx) >= NOTCH): { weeks: number; carried: number } {
	if (notch) return { weeks: Math.sign(deltaPx), carried: 0 }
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

/**
 * @description How far from a week line a scroll position still counts as ON it: one device pixel, and
 * never less than half a CSS pixel. The browser rounds `scrollTop` to the nearest device pixel, so a
 * position written exactly on a line can read back anywhere within half a device pixel of it.
 * @param devicePixelRatio - device pixels per CSS pixel (below 1 when zoomed out); 1 when unknown
 */
export function lineTolerance(devicePixelRatio: number): number {
	return Math.max(0.5, 1 / (devicePixelRatio > 0 ? devicePixelRatio : 1))
}

/**
 * @description The week line a scroll that stopped at `top` glides onto: the next one in the direction
 * it was travelling, so a short scroll (an arrow key, a slow auto-scroll step) still gets somewhere;
 * the nearest one when the direction is unknown. A position within `onLine` of a line stays there.
 * @param top - where the scroll stopped
 * @param row - the row height
 * @param direction - the sign of the last movement: 1 down, -1 up, 0 unknown
 * @param max - the largest scroll position
 * @param onLine - how close to a line counts as on it, in CSS pixels (`lineTolerance`)
 */
export function settleTarget(top: number, row: number, direction: number, max: number, onLine = 0.5): number {
	const nearest = Math.round(top / row) * row
	if (Math.abs(nearest - top) <= onLine) return nearest
	const line = direction > 0 ? Math.ceil(top / row) * row : direction < 0 ? Math.floor(top / row) * row : nearest
	return Math.min(Math.max(0, max), Math.max(0, line))
}

/** The glide's handle: what the month view calls back. */
export interface WeekWheel {
	/** The range was re-anchored by `px` (scrollTop moved by -px): move the target with it. */
	shift(px: number): void
	/** Stops a glide where it is (the view is jumping somewhere itself). */
	stop(): void
	/** Removes the listeners and stops any glide. */
	destroy(): void
}

/**
 * @description Makes the wheel and the arrow keys move `scroller` by whole rows (`rowHeight()` pixels
 * each), smoothly, and pulls any other scroll onto a week line once it stops.
 * @param scroller - the scrolling element
 * @param rowHeight - the current row height (it changes with the pane's size)
 */
export function weekWheel(scroller: HTMLElement, rowHeight: () => number): WeekWheel {
	const doc = scroller.ownerDocument
	const win = doc.defaultView ?? window
	let target: number | null = null
	let carried = 0
	let lastWheel = -Infinity
	/** Whether the wheel gesture going on has sent a slice that was not a notch (see `isNotch`). */
	let smooth = false
	let frame = 0
	let last = 0
	/**
	 * Where the glide is, kept HERE rather than read back from `scrollTop` each frame: the browser
	 * rounds `scrollTop` to device pixels (at 125% scaling, 0.8px; zoomed out, 2px or more), so a small
	 * step read back was rounded away and the last pixels crept in over seconds, or never.
	 */
	let pos = 0

	const maxTop = () => scroller.scrollHeight - scroller.clientHeight
	// Read each time: Ctrl+−/+ in Obsidian changes it while the view stays open.
	const onLine = () => lineTolerance(win.devicePixelRatio)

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

	/** Moves the glide's target by whole weeks, from the week line it is on or heading for. */
	const stepWeeks = (weeks: number) => {
		const row = rowHeight()
		// Re-rounded to a line: a scroll that stopped between lines must not carry its offset along.
		const from = target ?? scroller.scrollTop
		glideTo(Math.min(maxTop(), Math.max(0, (Math.round(from / row) + weeks) * row)))
	}

	const onwheel = (event: WheelEvent) => {
		// Ctrl+wheel zooms, and a mostly sideways scroll isn't ours. An event the browser won't let us
		// cancel scrolls natively whatever we do: handling it too would add its pixels to a glide.
		// What these leave off a week line, `settle` puts right.
		if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.cancelable) return
		event.preventDefault()
		// A leftover from a gesture that has ended must not count toward the next one.
		if (event.timeStamp - lastWheel > SETTLE_MS) {
			carried = 0
			smooth = false
		}
		lastWheel = event.timeStamp
		const px = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * scroller.clientHeight : event.deltaY
		const notch = isNotch(event as WheelLike, smooth)
		if (!notch) smooth = true
		const step = wheelWeeks(px, carried, notch)
		carried = step.carried
		if (step.weeks) stepWeeks(step.weeks)
	}

	// Arrow keys and Page Up/Down step whole weeks like the wheel. Left to the browser, an arrow's 40px
	// stops between lines and the settle glide then fights the key repeats.
	const onkeydown = (event: KeyboardEvent) => {
		if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
		if (isTyping(event.target)) return
		const row = rowHeight()
		const page = Math.max(1, Math.floor(scroller.clientHeight / row))
		const weeks = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[event.key]
		if (!weeks) return
		event.preventDefault()
		stepWeeks(weeks)
	}

	// Once scrolling stops off a week line (a native scroll, a fling, a resize), glide onto the next
	// line in the direction it went, so the weeks never drift. Not while something still holds the
	// scroll: a pointer dragging the scrollbar, a finger on the screen, or middle-click auto-scroll.
	let pressed = false
	let touching = false
	let direction = 0
	let lastTop = scroller.scrollTop
	let settleTimer = 0
	const settle = () => {
		settleTimer = 0
		if (target !== null || pressed || touching) return
		if (doc.querySelector(`.${AUTO_SCROLL_OVERLAY}`)) {
			// Auto-scroll moves in steps far apart at low speed; settle only once it has ended.
			settleTimer = win.setTimeout(settle, SETTLE_MS)
			return
		}
		const top = scroller.scrollTop
		const line = settleTarget(top, rowHeight(), direction, maxTop(), onLine())
		if (Math.abs(line - top) > onLine()) glideTo(line)
	}
	const onscroll = () => {
		const top = scroller.scrollTop
		if (top !== lastTop) direction = Math.sign(top - lastTop)
		lastTop = top
		if (target !== null) return
		win.clearTimeout(settleTimer)
		settleTimer = win.setTimeout(settle, SETTLE_MS)
	}
	const onpress = () => (pressed = true)
	const onrelease = () => {
		pressed = false
		onscroll()
	}
	// A finger is tracked by touch events, not `pressed`: Chromium cancels a touch's pointer as soon as
	// its pan starts, while the finger is still down.
	const ontouchstart = () => (touching = true)
	const ontouchend = (event: TouchEvent) => {
		if (event.touches.length) return
		touching = false
		onscroll()
	}

	scroller.addEventListener('wheel', onwheel, { passive: false })
	scroller.addEventListener('keydown', onkeydown)
	scroller.addEventListener('scroll', onscroll, { passive: true })
	scroller.addEventListener('pointerdown', onpress)
	scroller.addEventListener('touchstart', ontouchstart, { passive: true })
	win.addEventListener('pointerup', onrelease)
	win.addEventListener('pointercancel', onrelease)
	win.addEventListener('touchend', ontouchend)
	win.addEventListener('touchcancel', ontouchend)
	return {
		shift(px) {
			lastTop -= px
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
			scroller.removeEventListener('keydown', onkeydown)
			scroller.removeEventListener('scroll', onscroll)
			scroller.removeEventListener('pointerdown', onpress)
			scroller.removeEventListener('touchstart', ontouchstart)
			win.removeEventListener('pointerup', onrelease)
			win.removeEventListener('pointercancel', onrelease)
			win.removeEventListener('touchend', ontouchend)
			win.removeEventListener('touchcancel', ontouchend)
			win.clearTimeout(settleTimer)
			if (frame) win.cancelAnimationFrame(frame)
			target = null
		}
	}
}

/** Whether a key goes to a text field (or an editable), which keeps its arrows for the caret. */
function isTyping(target: EventTarget | null): boolean {
	const el = target as HTMLElement | null
	if (!el || typeof el.closest !== 'function') return false
	return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

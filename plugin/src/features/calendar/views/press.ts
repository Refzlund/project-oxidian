/*
	──────────────────────────────
	     Presses, taps and drags
	──────────────────────────────
	One gesture helper for every calendar view. A mouse or pen drags as soon as it moves a few pixels;
	a FINGER must first hold still for a long press (as `shared/long-press.ts` measures it), so
	scrolling a calendar on a phone never moves an event by accident. A finger that moves before the
	long press is a scroll: the gesture is dropped and the page scrolls as usual.

	→ GOTCHA: once a long press has started a drag, the browser would still start scrolling on the next
	  finger move; a non-passive `touchmove` listener that calls `preventDefault` holds the page still
	  until the finger lifts.
*/

import { longPressDelay } from '../../../shared/long-press'

/** What a gesture reports. Every callback gets the pointer event that caused it. */
export interface PressHandlers {
	/** Released without dragging (a click or a tap). */
	onTap?(e: PointerEvent): void
	/**
	 * A finger held still for a long press. Return true to end the gesture there (the press made
	 * something, e.g. a new event); otherwise a drag starts, if `onDrag` is given.
	 */
	onLongPress?(e: PointerEvent): boolean | void
	/** The pointer moved while dragging (also called once when the drag starts). */
	onDrag?(e: PointerEvent): void
	/** The drag ended with the pointer lifted. */
	onDrop?(e: PointerEvent): void
	/** The drag ended without a drop (Escape, or the system took the pointer). */
	onCancel?(): void
}

/** How far a mouse may move and still click, in pixels; a finger gets the long-press slop. */
const mouseSlop = 4
const touchSlop = 10

/**
 * @description Follows one press from `pointerdown` to lift. Call it from a `pointerdown` handler.
 * @param down - the `pointerdown` event; only the primary button starts anything
 * @param handlers - what to do on a tap, a long press, a drag and a drop
 * @returns a function that cancels the gesture (for a view being destroyed mid-drag)
 */
export function followPress(down: PointerEvent, handlers: PressHandlers): () => void {
	if (down.button !== 0) return () => {}
	const doc = (down.target as Node | null)?.ownerDocument ?? document
	const win = doc.defaultView ?? window
	const touch = down.pointerType === 'touch'
	const target = down.currentTarget as Element | null
	let dragging = false
	let done = false
	let held = false
	let timer = 0

	const holdStill = (e: TouchEvent) => {
		if (dragging) e.preventDefault()
	}
	const noMenu = (e: Event) => {
		// The system's own long-press menu would cover the drag.
		if (held) e.preventDefault()
	}

	const finish = () => {
		done = true
		win.clearTimeout(timer)
		win.removeEventListener('pointermove', move, true)
		win.removeEventListener('pointerup', up, true)
		win.removeEventListener('pointercancel', cancel, true)
		win.removeEventListener('keydown', key, true)
		doc.removeEventListener('touchmove', holdStill)
		win.setTimeout(() => doc.removeEventListener('contextmenu', noMenu, true), 600)
	}
	const startDrag = (e: PointerEvent) => {
		if (!handlers.onDrag) return
		dragging = true
		try {
			target?.setPointerCapture(e.pointerId)
		} catch {
			// RECOVER: capture is a nicety (the window listeners already follow the pointer); a pointer
			// that has already lifted can't be captured, and the next event ends the gesture anyway.
		}
		handlers.onDrag(e)
	}
	const move = (e: PointerEvent) => {
		if (e.pointerId !== down.pointerId || done) return
		if (dragging) {
			e.preventDefault()
			handlers.onDrag?.(e)
			return
		}
		const far = Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > (touch ? touchSlop : mouseSlop)
		if (!far) return
		// A finger moving before the long press is a scroll, not ours.
		if (touch && !held) return finish()
		startDrag(e)
	}
	const up = (e: PointerEvent) => {
		if (e.pointerId !== down.pointerId || done) return
		finish()
		if (dragging) {
			handlers.onDrop?.(e)
			// The click the browser sends right after a drag isn't a click on whatever is under the pointer.
			// It arrives before any timer runs, so a timer drops the listener when no click follows.
			win.addEventListener('click', swallow, { capture: true, once: true })
			win.setTimeout(() => win.removeEventListener('click', swallow, true), 0)
		} else if (!held) handlers.onTap?.(e)
	}
	const swallow = (c: Event) => {
		c.preventDefault()
		c.stopPropagation()
	}
	const cancel = (e: PointerEvent) => {
		if (e.pointerId !== down.pointerId || done) return
		finish()
		if (dragging) handlers.onCancel?.()
	}
	const key = (e: KeyboardEvent) => {
		if (e.key !== 'Escape' || !dragging) return
		e.preventDefault()
		finish()
		handlers.onCancel?.()
	}

	win.addEventListener('pointermove', move, true)
	win.addEventListener('pointerup', up, true)
	win.addEventListener('pointercancel', cancel, true)
	win.addEventListener('keydown', key, true)
	if (touch) {
		doc.addEventListener('touchmove', holdStill, { passive: false })
		doc.addEventListener('contextmenu', noMenu, true)
		timer = win.setTimeout(() => {
			if (done) return
			held = true
			navigator.vibrate?.(10)
			if (handlers.onLongPress?.(down)) return finish()
			startDrag(down)
		}, longPressDelay)
	}
	return () => {
		if (done) return
		finish()
		if (dragging) handlers.onCancel?.()
	}
}

/**
 * @description What kind of pointer a `contextmenu` came from: `touch` whenever Chromium's `sourceCapabilities`
 * says it came from touch, else its own `pointerType` (Chromium, so Obsidian on the desktop and on Android,
 * sends it as a PointerEvent), else null.
 * → Touch is asked first: a WebView that reported a finger's long press as `pointerType: 'mouse'` would
 *   otherwise open the writer under the finger. Trusting the touch flag costs nothing either way.
 * @param e - the `contextmenu` event
 * @returns `mouse`, `pen` or `touch`, or null when the event doesn't say
 */
export function pointerKindOf(e: MouseEvent): string | null {
	const source = (e as { sourceCapabilities?: { firesTouchEvents?: boolean } | null }).sourceCapabilities
	if (source?.firesTouchEvents) return 'touch'
	const kind = (e as Partial<PointerEvent>).pointerType
	return typeof kind === 'string' && kind ? kind : null
}

/**
 * @description Whether a right-click on a day should open its writer: it is on the day's own space (not on an
 * event or a control in it), and it came from a mouse or a pen, never a finger. On the day's own space the
 * browser's menu is stopped either way.
 * → GOTCHA: a finger's long press also sends `contextmenu`: Android while the finger is held (its own
 *   long-press timeout, 400–500 ms, can beat `followPress`'s 550 ms), Windows on release. Waiting for
 *   `followPress` to mark it handled let it through, so holding a day to make an event opened the writer.
 *   A touch `contextmenu` is now never a right-click, whenever it arrives.
 * → NOTE: an event that doesn't say its pointer (`pointerKindOf` null) counts as a mouse. That rests on a
 *   belief nothing here has checked: that iOS (whose WebKit sends no `pointerType` on `contextmenu` and has
 *   no `sourceCapabilities`) sends no `contextmenu` for a long press. Unconfirmed on a device.
 * @param e - the `contextmenu` event
 * @returns true when the caller should act on the day
 */
export function dayMenu(e: MouseEvent): boolean {
	if (e.defaultPrevented) return false
	const target = e.target as Element | null
	if (target?.closest?.('.oxc-seg, .oxc-week-bar, .oxc-bar, .oxc-item, button, a, input')) return false
	e.preventDefault()
	return pointerKindOf(e) !== 'touch'
}

/**
 * @description The element under a point carrying `attribute`, and the attribute's value: which day
 * cell (or hour column) a dragged event is over.
 * @param doc - the view's document (a popped-out window has its own)
 * @param x - client x
 * @param y - client y
 * @param attribute - e.g. `data-oxc-day`
 */
export function valueUnder(doc: Document, x: number, y: number, attribute: string): string | null {
	for (const el of doc.elementsFromPoint(x, y)) {
		const hit = el.closest(`[${attribute}]`)
		if (hit) return hit.getAttribute(attribute)
	}
	return null
}

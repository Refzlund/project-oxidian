export interface LongPressOptions {
	/** Runs just before the menu is asked for (to drop a drag or stroke the press began). */
	onStart?: () => void
	/** Whether a press by this pointer may open the menu. Default: fingers. */
	accepts?: (e: PointerEvent) => boolean
}

/** How long to hold still, and how far a press can drift and still count. */
export const longPressDelay = 550
const slop = 10

/**
 * A long-press opens the element's context menu. iOS doesn't send `contextmenu` for a long-press, so
 * after holding still for a moment this sends one itself, at the pointer; where the system does send one
 * (Android when held, Windows on release), whichever comes first wins and the others are dropped. A pen
 * going down or drawing anywhere on the element cancels it (a palm resting while writing isn't a press).
 * A Svelte attachment: returns its cleanup.
 */
export function longPressMenu(options: LongPressOptions = {}) {
	const accepts = options.accepts ?? ((e: PointerEvent) => e.pointerType === 'touch')
	return (el: Element) => {
		const win = (el.ownerDocument.defaultView ?? window) as Window & typeof globalThis
		const now = () => win.performance.now()
		let timer = 0
		let start: { x: number; y: number; id: number; target: EventTarget | null } | null = null
		/** The pointer whose press opened the menu, until it lifts; and when it opened or lifted. */
		let firedId: number | null = null
		let firedAt = -Infinity
		let sending = false
		const cancel = () => {
			win.clearTimeout(timer)
			start = null
		}
		const down = (e: Event) => {
			const p = e as PointerEvent
			// A second pointer (a pinch, or a pen landing) isn't a long-press.
			if (start) return cancel()
			if (!accepts(p)) return
			start = { x: p.clientX, y: p.clientY, id: p.pointerId, target: p.target }
			timer = win.setTimeout(() => {
				if (!start) return
				const { x, y, id, target } = start
				start = null
				firedId = id
				firedAt = now()
				options.onStart?.()
				sending = true
				try {
					const at = target && target !== el && el.contains(target as Node) ? target : el
					at.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
				} finally {
					sending = false
				}
			}, longPressDelay)
		}
		const move = (e: Event) => {
			const p = e as PointerEvent
			if (!start) return
			if (p.pointerId === start.id) {
				if (Math.hypot(p.clientX - start.x, p.clientY - start.y) > slop) cancel()
			} else if (p.pointerType === 'pen' && p.buttons) cancel()
		}
		const end = (e: Event) => {
			const id = (e as PointerEvent).pointerId
			if (start && id === start.id) cancel()
			// Lifting after the menu opened: the system's own menu (Windows sends it now) and the click follow.
			if (id === firedId) {
				firedId = null
				firedAt = now()
			}
		}
		const menu = (e: Event) => {
			if (sending) return
			// (A lift that never arrived doesn't block menus for good.)
			if (firedId !== null && now() - firedAt > 10000) firedId = null
			if (firedId !== null || now() - firedAt < 1000) {
				// The system's own, after ours: already handled.
				e.preventDefault()
				e.stopImmediatePropagation()
				return
			}
			// The system's own, first: ours isn't needed.
			cancel()
		}
		// The pointer lifting after a long-press isn't a click (on the zoom label, that would reset the zoom).
		const click = (e: Event) => {
			if (firedId !== null || now() - firedAt < 1000) {
				firedId = null
				firedAt = -Infinity
				e.preventDefault()
				e.stopImmediatePropagation()
			}
		}
		el.addEventListener('click', click, true)
		el.addEventListener('pointerdown', down)
		el.addEventListener('pointermove', move)
		// (The lift is also heard on the window: the menu may be under the pointer by then.)
		for (const target of [el, win]) {
			target.addEventListener('pointerup', end, true)
			target.addEventListener('pointercancel', end, true)
		}
		el.addEventListener('contextmenu', menu, true)
		return () => {
			cancel()
			el.removeEventListener('click', click, true)
			el.removeEventListener('pointerdown', down)
			el.removeEventListener('pointermove', move)
			for (const target of [el, win]) {
				target.removeEventListener('pointerup', end, true)
				target.removeEventListener('pointercancel', end, true)
			}
			el.removeEventListener('contextmenu', menu, true)
		}
	}
}

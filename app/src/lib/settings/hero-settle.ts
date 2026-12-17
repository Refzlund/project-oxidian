/*
	──────────────────────────────
	   Letting go half-collapsed
	──────────────────────────────
	Settings' header follows the scroll (hero.ts), so a finger can leave it half-collapsed. When the scroll comes
	to rest there, the page glides on to the end the user meant, expanded or collapsed.

	→ KEY: which end, by where it rests (SETTLE): within the first 30% of the collapse it springs back open, past
	  70% it finishes collapsing, and in between the way the finger last moved decides. A short pull is a peek
	  and a long one a commitment, whichever way it went; only the middle is unclear, and there the gesture
	  says what was meant. A fling that carries past either end never needs settling.
	→ The direction ignores a reversal of under TURN px: a lifting finger wobbles back a pixel or two.
	→ It waits for the scroll to end (`scrollend`: the finger lifted and any fling stopped) and never moves the
	  page under a finger; a scroll that ended under one (a finger stopping the glide) settles when it lifts.
	  The exception is a quick swipe whose momentum would run out part-way: that is taken over the moment the
	  finger lifts, in one glide, so the page never stops and starts again (hero-fling.ts).
	→ GOTCHA: while taking over, the page can't be scrolled by touch (`overflow: hidden` on the root), which is
	  what stops the webview's own momentum; a finger touching down ends the glide and gives scrolling back.
*/

import { COLLAPSE } from './hero.ts'
import { type Glide, glideAt, glideFor, releaseSpeed, type Sample, shortSwipeStop } from './hero-fling.ts'

/** Where, as shares of COLLAPSE, the nearest end stops deciding and the gesture's direction starts. */
export const SETTLE = { springBack: 0.3, finish: 0.7 } as const

/** How far, px, the scroll must come back before it counts as turning round. */
export const TURN = 4

/** About one frame, ms. */
const FRAME_MS = 16

/** Without `scrollend`, how long the page must sit still (no finger on it) to count as at rest, ms. */
const QUIET_MS = 150

/** The scroll gesture so far: which way it last went and the furthest point in that direction. */
export interface Gesture {
	/** 1 down the page (collapsing), −1 up (expanding), 0 not yet known. */
	direction: -1 | 0 | 1
	/** The furthest scroll position, px, reached in that direction (where a turn is measured from). */
	extreme: number
}

/** @description The gesture after the page scrolled to `scrolled` px. */
export function followGesture(was: Gesture, scrolled: number): Gesture {
	// Still going the same way: the furthest point moves along.
	if (was.direction === 1 && scrolled >= was.extreme) return { direction: 1, extreme: scrolled }
	if (was.direction === -1 && scrolled <= was.extreme) return { direction: -1, extreme: scrolled }

	if (Math.abs(scrolled - was.extreme) < TURN) return was
	return { direction: scrolled > was.extreme ? 1 : -1, extreme: scrolled }
}

/**
 * @description Where a scroll that came to rest at `scrolled` should glide to: 0 (expanded) or COLLAPSE, or null
 * when the header isn't half-collapsed.
 * @param direction - the way the gesture last went (Gesture.direction)
 */
export function settleTarget(scrolled: number, direction: Gesture['direction']): number | null {
	if (scrolled <= 0 || scrolled >= COLLAPSE) return null
	const share = scrolled / COLLAPSE
	if (share < SETTLE.springBack) return 0
	if (share > SETTLE.finish) return COLLAPSE
	if (direction === 0) return share < 0.5 ? 0 : COLLAPSE
	return direction === 1 ? COLLAPSE : 0
}

/** The parts of the window settling uses (a stand-in in tests). */
export type SettleWindow = Pick<
	Window,
	'scrollY' | 'scrollTo' | 'addEventListener' | 'removeEventListener' | 'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame' | 'performance' | 'document'
>

/**
 * @description Watches the page's scrolling and glides a half-collapsed header to the end settleTarget picks: at
 * once when a quick swipe lifts that would run out part-way (hero-fling.ts), otherwise when the scroll comes to
 * rest there. At once, with no glide, if the phone asks for reduced motion.
 * @returns stops watching
 */
export function settleOnRelease(win: SettleWindow): () => void {
	let gesture: Gesture = { direction: 0, extreme: win.scrollY }
	let fingers = 0
	/** The scroll ended under a finger (one that stopped the glide, say): settle when it lifts, unless it scrolls. */
	let heldBack = false
	let quiet: ReturnType<typeof setTimeout> | undefined
	/** Where the page was while the finger dragged it, for the swipe's speed as it lifts. */
	let samples: Sample[] = []
	/** The glide taking a short swipe over, while it runs. */
	let gliding: { frame: number } | null = null
	// → NOTE: `scrollend` came in Chrome 114; older webviews count a quiet spell with no finger down instead.
	const hasScrollEnd = 'onscrollend' in win
	const reducedMotion = () => win.matchMedia('(prefers-reduced-motion: reduce)').matches

	function settle() {
		if (gliding) return
		heldBack = fingers > 0
		if (heldBack) return
		const target = settleTarget(win.scrollY, gesture.direction)
		if (target === null) return
		win.scrollTo({ top: target, behavior: reducedMotion() ? 'auto' : 'smooth' })
	}

	function waitForQuiet() {
		clearTimeout(quiet)
		quiet = setTimeout(settle, QUIET_MS)
	}

	function scrolled() {
		gesture = followGesture(gesture, win.scrollY)
		if (gliding) return
		if (fingers > 0) samples = [...samples.slice(-15), { at: win.performance.now(), y: win.scrollY }]
		// A finger dragging (or a fling after it) gets a scrollend of its own.
		heldBack = false
		if (!hasScrollEnd) waitForQuiet()
	}

	/**
	 * @description Takes a short swipe over as it lifts: stops the webview's momentum (a page that can't be scrolled
	 * by touch has none) and glides from wherever it got to, at the swipe's speed, on to the end.
	 */
	function takeOver(target: number, speed: number) {
		if (reducedMotion()) return win.scrollTo({ top: target, behavior: 'auto' })
		const root = win.document.documentElement
		root.style.overflow = 'hidden'
		let glide: Glide | null = null
		let start: number | undefined
		const step = (now: number) => {
			if (!gliding) return
			// From where the page is at the first frame (the momentum may have moved it a little already), and a
			// frame's worth in, so that first frame already moves on.
			glide ??= glideFor(win.scrollY, target, speed)
			start ??= now - FRAME_MS
			win.scrollTo({ top: glideAt(glide, now - start), behavior: 'instant' })
			if (now - start < glide.duration) gliding.frame = win.requestAnimationFrame(step)
			else stopGliding()
		}
		gliding = { frame: win.requestAnimationFrame(step) }
	}

	function stopGliding() {
		if (!gliding) return
		win.cancelAnimationFrame(gliding.frame)
		gliding = null
		win.document.documentElement.style.overflow = ''
	}

	function touched(event: Event) {
		const before = fingers
		fingers = (event as TouchEvent).touches.length
		if (fingers > 0) {
			// A finger on the page stops a glide where it is (to settle when it lifts, unless it scrolls on); the
			// first finger down starts a new swipe, a second one joins the swipe already going.
			if (gliding) heldBack = true
			stopGliding()
			if (before === 0) samples = []
			return
		}
		// A cancelled touch (the system took it) never flings.
		const speed = event.type === 'touchcancel' ? 0 : releaseSpeed(samples, win.performance.now())
		const stop = shortSwipeStop(win.scrollY, speed)
		const target = stop === null ? null : settleTarget(stop, speed > 0 ? 1 : -1)
		if (target !== null) return takeOver(target, speed)
		if (!hasScrollEnd) waitForQuiet()
		else if (heldBack) settle()
	}

	win.addEventListener('scroll', scrolled, { passive: true })
	if (hasScrollEnd) win.addEventListener('scrollend', settle)
	for (const type of ['touchstart', 'touchend', 'touchcancel']) win.addEventListener(type, touched, { passive: true })
	return () => {
		clearTimeout(quiet)
		stopGliding()
		win.removeEventListener('scroll', scrolled)
		win.removeEventListener('scrollend', settle)
		for (const type of ['touchstart', 'touchend', 'touchcancel']) win.removeEventListener(type, touched)
	}
}

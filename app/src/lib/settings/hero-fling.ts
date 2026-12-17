/*
	──────────────────────────────
	    A swipe that falls short
	──────────────────────────────
	A quick swipe on Settings' header lifts with speed, and the page's momentum carries on. If it would run out
	part-way through the collapse, the page would come to rest and only then glide to an end (hero-settle.ts),
	a visible stop and restart. Instead, as the finger lifts, the page takes over and glides to the end in one
	motion, starting at the swipe's own speed.

	→ KEY: only for a swipe whose momentum would surely stop inside the collapse (shortSwipeStop); which end it then
	  glides to is the same rule as for a page at rest there (hero-settle.ts' settleTarget). One that might carry
	  past either end is left to the webview, so a fling meant for the list isn't cut short at the bar.
	→ GOTCHA: flingDistance is an ESTIMATE: the WebView flings with Chromium's ui::Scroller, a port of Android's
	  OverScroller, whose spline this is, in css px. The speed is read as Android's VelocityTracker reads it
	  (releaseSpeed; none if it stopped before lifting), and a swipe is taken over only if half as far again
	  would still stop short (SWIPE.margin): erring long costs only the old stop-then-settle, erring short
	  would cut a fling meant for the list at the bar.
*/

import { COLLAPSE } from './hero.ts'

/** A scroll position, px, and when the page was there, ms. */
export interface Sample {
	at: number
	y: number
}

/** How a swipe's speed is read and when it counts as a swipe. */
export const SWIPE = {
	/** The speed is read from the page's track over the last this-many ms (Android's VelocityTracker: 100). */
	recent: 100,
	/** A finger that hasn't moved for this long before lifting has stopped, ms (Android's VelocityTracker: 40). */
	stopped: 40,
	/** Slower than this, px/s, and the finger was placed, not swiped: no momentum follows. */
	minSpeed: 150,
	/**
	 * How much further than estimated the momentum might carry: a swipe is only taken over if even that would stop
	 * inside the collapse. Erring long costs only the old stop-then-settle; erring short cuts a fling at the bar.
	 */
	margin: 1.5
} as const

/**
 * @description The page's speed as the finger lifted, px/s (positive down the page), from the scroll positions it
 * passed; none if it had stopped before lifting. As Android's VelocityTracker reads it: a curve (y = a + b·t + c·t²)
 * fitted by least squares through the last 100 ms of the track, its slope where the track ends. An average over
 * those moments would read a flick that speeds up until it lifts far too slow.
 */
export function releaseSpeed(samples: readonly Sample[], now: number): number {
	const last = samples.at(-1)
	if (!last || now - last.at > SWIPE.stopped) return 0
	const recent = samples.filter((sample) => last.at - sample.at <= SWIPE.recent)
	if (recent.length < 2) return 0
	const first = recent[0]
	if (recent.length === 2) return last.at === first.at ? 0 : ((last.y - first.y) * 1000) / (last.at - first.at)

	// Times in seconds before the end, so the slope at t = 0 is the speed at the end.
	const points = recent.map((sample) => ({ t: (sample.at - last.at) / 1000, y: sample.y }))
	const sum = (term: (point: { t: number; y: number }) => number) => points.reduce((total, point) => total + term(point), 0)
	const [n, t1, t2, t3, t4] = [points.length, sum((p) => p.t), sum((p) => p.t ** 2), sum((p) => p.t ** 3), sum((p) => p.t ** 4)]
	const [y0, y1, y2] = [sum((p) => p.y), sum((p) => p.t * p.y), sum((p) => p.t ** 2 * p.y)]
	// The normal equations for a, b, c, solved for b by Cramer's rule.
	const det = n * (t2 * t4 - t3 * t3) - t1 * (t1 * t4 - t3 * t2) + t2 * (t1 * t3 - t2 * t2)
	if (Math.abs(det) < 1e-12) return ((last.y - first.y) * 1000) / (last.at - first.at)
	return (n * (y1 * t4 - t3 * y2) - y0 * (t1 * t4 - t3 * t2) + t2 * (t1 * y2 - y1 * t2)) / det
}

/**
 * @description How far, px, the page's momentum carries it from a release at `speed` px/s (signed like it):
 * Android's fling spline (OverScroller.getSplineFlingDistance) at 160 dpi, where a css px is a density-free px.
 */
export function flingDistance(speed: number): number {
	const decelerationRate = Math.log(0.78) / Math.log(0.9)
	const friction = 0.015 * 9.80665 * 39.37 * 160 * 0.84
	const distance = friction * Math.exp((decelerationRate / (decelerationRate - 1)) * Math.log((0.35 * Math.abs(speed)) / friction))
	return Math.sign(speed) * distance
}

/**
 * @description Where the momentum of a release at `scrolled` px and `speed` px/s would leave the page, px, when that
 * is part-way through the collapse; null to let the webview's momentum run (too slow to be a swipe, or carrying
 * past either end).
 */
export function shortSwipeStop(scrolled: number, speed: number): number | null {
	if (Math.abs(speed) < SWIPE.minSpeed) return null
	const distance = flingDistance(speed)
	const furthest = scrolled + distance * SWIPE.margin
	if (furthest <= 0 || furthest >= COLLAPSE) return null
	return scrolled + distance
}

/**
 * One glide to an end: from where, to where, how long it takes (ms), and how fast it sets off as a multiple of
 * the glide's own average pace (0 from rest; 2 is braking evenly to a stop; never over 3, where it would overshoot).
 */
export interface Glide {
	from: number
	to: number
	duration: number
	launch: number
}

/** The shortest and longest a glide may take, ms. */
const GLIDE_MS = { shortest: 120, longest: 400, back: 300 } as const

/**
 * @description The glide from `from` to `to` for a swipe at `speed` px/s. Going the swipe's way it sets off at the
 * swipe's speed and slows to a stop on the end, braking evenly when that takes 120–400 ms; against it (a short
 * swipe springing back) it turns round and eases there in 300 ms.
 */
export function glideFor(from: number, to: number, speed: number): Glide {
	const distance = Math.abs(to - from)
	const sameWay = Math.sign(to - from) === Math.sign(speed) && speed !== 0 && distance > 0
	if (!sameWay) return { from, to, duration: GLIDE_MS.back, launch: 0 }
	// Braking evenly from `speed` to a stop covers the distance in twice the time it would take at full speed.
	const duration = Math.min(GLIDE_MS.longest, Math.max(GLIDE_MS.shortest, ((2 * distance) / Math.abs(speed)) * 1000))
	return { from, to, duration, launch: Math.min(3, (Math.abs(speed) * duration) / 1000 / distance) }
}

/**
 * @description Where a glide is `elapsed` ms in, px: a cubic that sets off at its launch pace and comes to rest on the
 * end (a launch of 2 is the even brake, 0 eases in and out).
 */
export function glideAt(glide: Glide, elapsed: number): number {
	const s = Math.min(1, Math.max(0, elapsed / glide.duration))
	const share = glide.launch * (s ** 3 - 2 * s ** 2 + s) + (3 * s ** 2 - 2 * s ** 3)
	return glide.from + (glide.to - glide.from) * share
}

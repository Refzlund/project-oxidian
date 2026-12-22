import type { DrawingCamera } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'

/*
	──────────────────────────────
	   A phone reader's gestures
	──────────────────────────────
	The arithmetic of the PDF view's finger gestures (design → Phones), pure so it's tested without a screen:
	how fast a finger was moving when it let go and how a fling carries on from there, a pinch's camera, and
	what makes two taps a double-tap. `touch-input.ts` listens and moves the camera by them.

	→ KEY: a fling decays exponentially (`flingTime`), as iOS's and most web readers' do: it covers v·τ in all,
	  quickly at first. A finger that stopped before it let go (`stillFor`) doesn't fling.
	→ NOTE: velocities are screen pixels per millisecond, positive the way the finger moved. The view moves the
	  other way to what comes into it: the caller turns a finger's motion into a scroll.
*/

/** A finger's place at a moment (`PointerEvent.timeStamp`, client pixels). */
export interface MotionSample {
	t: number
	x: number
	y: number
}

/** How far back a release's speed is read (ms): a finger's motion over its last moments. */
export const motionWindow = 100

/** A finger held this long (ms) without moving before it let go was stopped: it doesn't fling. */
export const stillFor = 60

/** The fastest fling (px/ms), as Android caps one (8000 dp a second). */
export const maxFlingSpeed = 8

/** The slowest release that flings (px/ms); slower, the pages stop with the finger. */
export const minFlingSpeed = 0.15

/** A fling's time constant (ms): its speed falls to 1/e in this long, and it covers speed × this in all. */
export const flingTime = 325

/** Below this speed (px/ms) a fling has stopped. */
export const flingRest = 0.02

/**
 * @description How fast a finger was moving as it let go: over its samples within `motionWindow` of the release,
 *   from the first to the last. Zero when it had held still for `stillFor` before letting go, or when there's too
 *   little to read. Capped at `maxFlingSpeed`, its direction kept.
 * @param samples - the finger's places, oldest first (the press and each move)
 * @param at - when it let go (the release's `timeStamp`)
 * @returns pixels per millisecond, the way the finger moved
 * @example releaseVelocity([{ t: 0, x: 0, y: 0 }, { t: 50, x: 0, y: -100 }], 55) // { x: 0, y: -2 }
 */
export function releaseVelocity(samples: readonly MotionSample[], at: number): DisplayPoint {
	const last = samples.at(-1)
	if (!last || at - last.t > stillFor) return { x: 0, y: 0 }
	const first = samples.find((s) => last.t - s.t <= motionWindow) ?? last
	const ms = last.t - first.t
	if (ms <= 0) return { x: 0, y: 0 }
	const v = { x: (last.x - first.x) / ms, y: (last.y - first.y) / ms }
	const speed = Math.hypot(v.x, v.y)
	return speed > maxFlingSpeed ? { x: (v.x / speed) * maxFlingSpeed, y: (v.y / speed) * maxFlingSpeed } : v
}

/**
 * @description One frame of a fling: how far it moves in `ms`, and its speed after, decaying with `flingTime`
 *   (the distance is exact for the decay, whatever the frame's length).
 * @returns the distance (pixels, the way it was going) and the velocity left (pixels per ms)
 */
export function flingStep(velocity: DisplayPoint, ms: number): { dx: number; dy: number; velocity: DisplayPoint } {
	const decay = Math.exp(-ms / flingTime)
	const travel = flingTime * (1 - decay)
	return { dx: velocity.x * travel, dy: velocity.y * travel, velocity: { x: velocity.x * decay, y: velocity.y * decay } }
}

/** Whether a fling going at this velocity has stopped (`flingRest`). */
export const flingStopped = (velocity: DisplayPoint): boolean => Math.hypot(velocity.x, velocity.y) < flingRest

/** Two fingers' places (client pixels, or the view's: the same for both of a pinch). */
export type FingerPair = readonly [DisplayPoint, DisplayPoint]

/**
 * @description The camera of a pinch, as the drawing editor pinches: zoomed by how much further apart the
 *   fingers are than when it began, about their middle, and moved with it, so what was under each finger stays
 *   under it. The zoom stays within the editor's (10–800%).
 * @param from - the camera when the second finger came down
 * @param began - the fingers then, and `now` where they are, in the view's pixels (its top-left is the camera's origin)
 */
export function pinchCamera(from: DrawingCamera, began: FingerPair, now: FingerPair, limits = { min: 0.1, max: 8 }): DrawingCamera {
	const apart = (pair: FingerPair) => Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) || 1
	const middle = (pair: FingerPair) => ({ x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 })
	const zoom = Math.min(limits.max, Math.max(limits.min, (from.zoom * apart(now)) / apart(began)))
	const k = zoom / from.zoom
	const [m0, m1] = [middle(began), middle(now)]
	return { zoom, x: m1.x - (m0.x - from.x) * k, y: m1.y - (m0.y - from.y) * k }
}

/** A tap: where and when it let go. */
export interface Tap {
	t: number
	x: number
	y: number
}

/** The longest a double-tap's second tap may follow its first (ms), as Android counts one. */
export const doubleTapTime = 300

/** How far apart a double-tap's two taps may be (client pixels). */
export const doubleTapReach = 40

/** Whether a tap is the second of a double-tap after `before`. */
export const isDoubleTap = (before: Tap | null, now: Tap): boolean => !!before && now.t - before.t <= doubleTapTime && Math.hypot(now.x - before.x, now.y - before.y) <= doubleTapReach

/** How much a double-tap zooms in. */
export const doubleTapZoom = 2

/**
 * @description Where a double-tap takes the camera (as phones' readers do): zoomed in `doubleTapZoom` times
 *   about the tap; or, when the last double-tap zoomed in and nothing has zoomed since, back out to the zoom
 *   before it, about the tap. At the editor's largest zoom, where it can't zoom in, it zooms out as many times.
 *   The zoom stays within the editor's.
 * @param at - the tap, in the view's pixels
 * @param before - the zoom before the last double-tap zoomed in, while it's still the zoom it left; else null
 * @returns the camera, and the zoom to go back to by the next double-tap (null after going out)
 */
export function doubleTapCamera(camera: DrawingCamera, at: DisplayPoint, before: number | null, limits = { min: 0.1, max: 8 }): { camera: DrawingCamera; back: number | null } {
	const back = before !== null && before < camera.zoom
	const out = back || camera.zoom >= limits.max - 1e-9
	const wanted = back ? before : out ? camera.zoom / doubleTapZoom : camera.zoom * doubleTapZoom
	const zoom = Math.min(limits.max, Math.max(limits.min, wanted))
	const k = zoom / camera.zoom
	return { camera: { zoom, x: at.x - (at.x - camera.x) * k, y: at.y - (at.y - camera.y) * k }, back: out ? null : camera.zoom }
}

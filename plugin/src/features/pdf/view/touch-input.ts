import type { Component } from 'obsidian'
import { tapReach } from '../../drawings/finger-pan'
import type { DrawingCamera, DrawingSession } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import { selectsText } from './host-tools'
import { onPages } from './on-pages'
import type { PenWatch } from './pen-watch'
import { doubleTapCamera, doubleTapTime, flingStep, flingStopped, isDoubleTap, minFlingSpeed, motionWindow, pinchCamera, releaseVelocity, type FingerPair, type MotionSample, type Tap } from './touch-gestures'

/*
	──────────────────────────────
	   A phone reader's view
	──────────────────────────────
	The PDF view's finger gestures that move its camera (design → Phones), beside the drawing editor's own pan
	and pinch: a pan let go while moving flings on and slows to a stop; two fingers pinch under the text tools
	too, whose presses go past the editor to the text; and a double-tap with the pointer tool zooms in about it,
	and back out. The arithmetic is `touch-gestures.ts`'s.

	→ KEY: the editor says when its pan is let go (`DrawingHost.panReleased`); how fast the finger was moving is
	  read here, from the moves this element heard on the way to the editor.
	→ KEY: a fling moves the camera within the limits (`CameraNav.carryBy`), so it stops along an edge it reaches
	  and carries on along the other; any other move of the camera, or a press, stops it.
	→ KEY: only fingers on the pages count (`on-pages.ts`): a control over them keeps its own presses, so Undo
	  tapped twice never zooms, and a tap on a button while the pages fling still presses it.
	→ NOTE: a tap on the pages that stops a fling does nothing at all, as on a phone: the editor drops it before
	  it hears the lift (`DrawingSession.cancelPress`; its tap would select a shape, or follow a link in a text
	  box), and its click is nobody's (a link or a mark on the pages under it isn't followed).
	→ NOTE: palm rejection as the editor's (`pen-watch.ts`): while a pen is down a finger is left alone (no pinch
	  under the pen), and once one has been used a finger's double-tap zooms nothing.
	→ NOTE: the finger left down after a pinch flings only from its own moves, after the pinch: lifting both
	  fingers of a pinch together never flings the pages the way they spread.
*/

/** What the gestures need from the view. */
export interface TouchInputHost {
	/** The element around the editor: presses are heard on it. */
	el: HTMLElement
	session: DrawingSession
	/** The camera now (`CameraNav.camera`, or as last asked). */
	camera(): DrawingCamera
	/** Moves the camera (`CameraNav.setCamera`). */
	setCamera(camera: DrawingCamera): void
	/** A step of a fling: the pages carried on by screen pixels, within the limits (`CameraNav.carryBy`). */
	carryBy(dx: number, dy: number): { x: boolean; y: boolean }
	/** The editor's canvas on screen (client pixels): the view's pixels count from its top-left. */
	viewBox(): DOMRect | null
	/** Whether a tap here is something's own (a link, a mark, a shape): a double-tap there doesn't zoom. */
	tapTaken(e: PointerEvent): boolean
	/** The pens on the view, for palm rejection (shared with `touch-text.ts`). */
	pens: Pick<PenWatch, 'penDown' | 'fingersOnlyMove'>
}

/** How long after a tap that stopped a fling its click may still come (ms): later clicks are pressed anew. */
const clickWithin = 1000

/** How long a double-tap's zoom takes (ms). */
const zoomTime = 220

/** The longest frame counted (ms): after a stall (a busy frame, a hidden window) a fling doesn't jump. */
const longestFrame = 50

/** A fling: the pages carried on the way the finger went, slowing to a stop (see the file's notes). */
export class Fling {
	#velocity: DisplayPoint | null = null
	#frame: number | null = null
	#last: number | null = null

	/**
	 * @param win - the editor's window (its frames)
	 * @param carry - moves the pages by screen pixels the way the finger went; which ways the limits stopped them
	 */
	constructor(
		private win: () => Window | null,
		private carry: (dx: number, dy: number) => { x: boolean; y: boolean }
	) {}

	/** Starts a fling at a finger's velocity (pixels per ms): too slow, nothing. Stops one going first. */
	start(velocity: DisplayPoint): void {
		this.stop()
		const win = this.win()
		if (!win || Math.hypot(velocity.x, velocity.y) < minFlingSpeed) return
		this.#velocity = velocity
		this.#frame = win.requestAnimationFrame((at) => this.#tick(at))
	}

	/** Whether a fling is going. */
	get running(): boolean {
		return this.#velocity !== null
	}

	/** Stops a fling going, where it is. */
	stop(): void {
		if (this.#frame !== null) this.win()?.cancelAnimationFrame(this.#frame)
		this.#frame = null
		this.#velocity = null
		this.#last = null
	}

	/** One frame: as far as the fling goes since the last, slower; an edge reached stops it that way. */
	#tick(at: number): void {
		const velocity = this.#velocity
		const win = this.win()
		this.#frame = null
		if (!velocity || !win) return
		// (The first frame moves a frame's worth: the finger let go about one frame ago.)
		const ms = this.#last === null ? 16 : Math.min(at - this.#last, longestFrame)
		this.#last = at
		const step = flingStep(velocity, ms)
		const stopped = this.carry(step.dx, step.dy)
		const next = { x: stopped.x ? 0 : step.velocity.x, y: stopped.y ? 0 : step.velocity.y }
		if (flingStopped(next)) return this.stop()
		this.#velocity = next
		this.#frame = win.requestAnimationFrame((later) => this.#tick(later))
	}
}

/** A finger down on the view. */
interface Finger {
	/** Where it was, oldest first (its press and moves), for its speed. */
	samples: MotionSample[]
	/** Its press: where and when. */
	down: MotionSample
	/** It went past a tap's reach. */
	moved: boolean
	/** Another finger was down with it (a pinch, two fingers resting): it's no tap. */
	paired: boolean
	/**
	 * When it became the finger left after a pinch: its speed counts only its moves since, and it doesn't fling
	 * when let go sooner than `motionWindow` after (the pinch's own end).
	 */
	since?: number
}

/** The most samples kept per finger: a release's speed reads only the last `motionWindow` ms of them. */
const keptSamples = 24

/** The view's finger gestures (see the file's notes). */
export class TouchInput {
	readonly fling: Fling
	#fingers = new Map<number, Finger>()
	/** Two fingers pinching under a text tool: the camera and where they were when the second came down. */
	#pinch: { camera: DrawingCamera; began: FingerPair; ids: [number, number] } | null = null
	/** The last tap, for a double-tap. */
	#lastTap: Tap | null = null
	/** The zoom before the last double-tap zoomed in, while it's still the zoom it left. */
	#back: { from: number; left: number } | null = null
	/** A double-tap's zoom going: its frame. */
	#zooming: number | null = null
	/** The finger whose press stopped a fling: its tap does nothing (see the file's notes). */
	#stopper: number | null = null
	/** Until when (the window's `performance.now()`) the click of a tap that stopped a fling is nobody's. */
	#swallowUntil = 0
	/**
	 * The finger lifted last, kept until the next press: the editor hears a release after this element's window
	 * does (`panReleased` reads its moves then).
	 */
	#lifted: { pointer: number; finger: Finger } | null = null

	constructor(private host: TouchInputHost) {
		this.fling = new Fling(
			() => host.el.ownerDocument.defaultView,
			(dx, dy) => host.carryBy(dx, dy)
		)
	}

	/** Starts listening, for as long as `owner` is loaded. */
	listen(owner: Component): void {
		const { el } = this.host
		const win = el.ownerDocument.defaultView as Window
		owner.registerDomEvent(el, 'pointerdown', (e) => this.#pressed(e), { capture: true })
		owner.registerDomEvent(el, 'pointermove', (e) => this.#moved(e), { capture: true })
		owner.registerDomEvent(win, 'pointerup', (e) => this.#released(e), { capture: true })
		owner.registerDomEvent(win, 'pointercancel', (e) => this.#forget(e.pointerId, e.timeStamp), { capture: true })
		// (Captured, and before the pages' clicks (`page-pointer.ts`).)
		owner.registerDomEvent(el, 'click', (e) => this.#clicked(e), { capture: true })
		owner.register(() => this.stop())
	}

	/** Stops a fling or a double-tap's zoom going (the camera moved otherwise, the view closing). */
	stop(): void {
		this.fling.stop()
		this.#stopZoom()
	}

	/** The editor's pan was let go (`DrawingHost.panReleased`): a finger's flings on at the speed it was moving. */
	panReleased(e: PointerEvent): void {
		const finger = this.#fingers.get(e.pointerId) ?? (this.#lifted?.pointer === e.pointerId ? this.#lifted.finger : null)
		if (e.pointerType !== 'touch' || !finger) return
		// (A pinch's end: both fingers let go together.)
		if (finger.since !== undefined && e.timeStamp - finger.since < motionWindow) return
		const velocity = releaseVelocity(finger.samples, e.timeStamp)
		this.fling.start(velocity)
	}

	/** A press: what moves the view on its own stops; a finger is followed (its speed, a tap, a pinch). */
	#pressed(e: PointerEvent): void {
		// (Any press stops what moves the view on its own, as a finger on a phone's pages does; a control's too.)
		const flinging = this.fling.running
		this.stop()
		this.#lifted = null
		this.#stopper = null
		this.#swallowUntil = 0
		if (e.pointerType !== 'touch' || !onPages(e.target) || this.host.pens.penDown) return
		if (flinging) this.#stopper = e.pointerId
		const at = { t: e.timeStamp, x: e.clientX, y: e.clientY }
		const paired = this.#fingers.size > 0
		for (const finger of this.#fingers.values()) finger.paired = true
		this.#fingers.set(e.pointerId, { samples: [at], down: at, moved: false, paired })
		this.#pinchIfTwo()
	}

	/** A finger moved: kept for its speed, and a pinch under a text tool follows it. */
	#moved(e: PointerEvent): void {
		const finger = this.#fingers.get(e.pointerId)
		if (!finger) return
		finger.samples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY })
		if (finger.samples.length > keptSamples) finger.samples.shift()
		if (Math.hypot(e.clientX - finger.down.x, e.clientY - finger.down.y) >= tapReach) finger.moved = true
		const pinch = this.#pinch
		if (!pinch) return
		const now = this.#pair(pinch.ids)
		if (now) this.host.setCamera(pinchCamera(pinch.camera, pinch.began, now))
	}

	/** A finger lifted: a tap (and a double-tap's zoom), unless it stopped a fling; what it was pinching ends. */
	#released(e: PointerEvent): void {
		const finger = this.#fingers.get(e.pointerId)
		if (!finger) return
		this.#forget(e.pointerId, e.timeStamp)
		this.#lifted = { pointer: e.pointerId, finger }
		if (this.#stopper === e.pointerId) {
			this.#stopper = null
			this.#lastTap = null
			if (!finger.moved) this.#stoppedFling()
			return
		}
		if (finger.paired || finger.moved || e.timeStamp - finger.down.t > doubleTapTime) {
			this.#lastTap = null
			return
		}
		this.#tapped(e)
	}

	/**
	 * A tap that stopped a fling does nothing: the editor drops the press before it hears the lift (this hears it
	 * first, in the window's capture phase), and its click is nobody's.
	 */
	#stoppedFling(): void {
		this.host.session.cancelPress?.()
		const win = this.host.el.ownerDocument.defaultView
		this.#swallowUntil = (win?.performance.now() ?? 0) + clickWithin
	}

	/**
	 * A finger is gone (lifted, or taken by the system), and any pinch it was part of. A finger left alone after
	 * a pinch counts its speed afresh from now (see the file's notes).
	 * @param at - when it went (the event's `timeStamp`)
	 */
	#forget(pointer: number, at: number): void {
		const gone = this.#fingers.get(pointer)
		this.#fingers.delete(pointer)
		if (this.#pinch?.ids.includes(pointer)) this.#pinch = null
		const [left] = this.#fingers.values()
		if (!gone?.paired || this.#fingers.size !== 1 || !left) return
		const last = left.samples.at(-1)
		left.samples = last ? [last] : []
		left.since = at
	}

	/**
	 * Two fingers down with a text tool: a pinch, as the editor pinches with its own tools (under a text tool the
	 * editor hears no presses: they go to the text).
	 */
	#pinchIfTwo(): void {
		if (this.#fingers.size !== 2 || !selectsText(this.host.session.activeTool)) return
		const ids = [...this.#fingers.keys()] as [number, number]
		const began = this.#pair(ids)
		if (began) this.#pinch = { camera: this.host.camera(), began, ids }
	}

	/** Two fingers' places in the view's pixels; null when one is gone or the view isn't shown. */
	#pair(ids: readonly [number, number]): FingerPair | null {
		const box = this.host.viewBox()
		const [a, b] = ids.map((id) => this.#fingers.get(id)?.samples.at(-1))
		if (!box || !a || !b) return null
		return [
			{ x: a.x - box.left, y: a.y - box.top },
			{ x: b.x - box.left, y: b.y - box.top }
		]
	}

	/** A finger's tap with the pointer or hand tool: a second one soon after, where nothing takes it, zooms. */
	#tapped(e: PointerEvent): void {
		const tap = { t: e.timeStamp, x: e.clientX, y: e.clientY }
		const tool = this.host.session.activeTool
		const double = isDoubleTap(this.#lastTap, tap)
		this.#lastTap = double ? null : tap
		// (Once a pen has been used, a finger's taps may be a resting hand's: they zoom nothing.)
		if (!double || (tool !== 'select' && tool !== 'hand') || this.host.pens.fingersOnlyMove || this.host.tapTaken(e)) return
		const box = this.host.viewBox()
		if (!box) return
		const camera = this.host.camera()
		// (Back out only while the zoom is still the one the last double-tap left.)
		const before = this.#back && Math.abs(this.#back.left - camera.zoom) < 1e-6 ? this.#back.from : null
		const next = doubleTapCamera(camera, { x: tap.x - box.left, y: tap.y - box.top }, before)
		this.#back = next.back === null ? null : { from: next.back, left: next.camera.zoom }
		this.#zoomTo(camera, next.camera, { x: tap.x - box.left, y: tap.y - box.top })
	}

	/** Zooms from one camera to another about a point of the view (pixels), easing out over `zoomTime`. */
	#zoomTo(from: DrawingCamera, to: DrawingCamera, at: DisplayPoint): void {
		const win = this.host.el.ownerDocument.defaultView
		if (!win) return this.host.setCamera(to)
		const start = win.performance.now()
		const frame = (now: number) => {
			const share = Math.min(1, (now - start) / zoomTime)
			const eased = 1 - (1 - share) ** 3
			// (Zoomed evenly on a log scale, the point under the tap kept where it is.)
			const zoom = from.zoom * (to.zoom / from.zoom) ** eased
			const k = zoom / from.zoom
			this.host.setCamera(share >= 1 ? to : { zoom, x: at.x - (at.x - from.x) * k, y: at.y - (at.y - from.y) * k })
			this.#zooming = share >= 1 ? null : win.requestAnimationFrame(frame)
		}
		this.#zooming = win.requestAnimationFrame(frame)
	}

	/** A double-tap's zoom stops where it is. */
	#stopZoom(): void {
		if (this.#zooming !== null) this.host.el.ownerDocument.defaultView?.cancelAnimationFrame(this.#zooming)
		this.#zooming = null
	}

	/** The click of the tap that stopped a fling goes nowhere (see the file's notes), if it comes soon enough. */
	#clicked(e: MouseEvent): void {
		const now = this.host.el.ownerDocument.defaultView?.performance.now() ?? 0
		if (now > this.#swallowUntil) return
		this.#swallowUntil = 0
		e.preventDefault()
		// (Immediate: the pages' own click listener, `page-pointer.ts`, is on this element too, after this one.)
		e.stopImmediatePropagation()
	}
}

import { cursorFor, deadZone, handlesMiddleClickItself, holdDelay, panSlop, scrollTargetFrom, speed, type ScrollTarget } from './scroll'
import { surfaceAt, type ScrollSurface } from './surfaces'

/**
 * `press`: the middle button is down and the pointer hasn't left the dead zone; releasing now keeps
 * auto-scroll on (`sticky`). `drag`: it has left the dead zone; releasing ends auto-scroll. `sticky`:
 * the button is up; the next press anywhere (or a key, the wheel, leaving the window) ends it.
 * On a surface (`surfaces.ts`) a press starts in `wait`: moving it pans the surface (`pan`, until it's
 * released), holding it still for a moment makes it a `press`, and letting go makes it `sticky`.
 */
export type Phase = 'wait' | 'pan' | 'press' | 'drag' | 'sticky'

/** What a session moves: elements scrolled (a note, a code block), or a surface's view. */
interface Mover {
	/** The directions it scrolls in: the mark's arrows and the cursor follow them. */
	axes: { x: boolean; y: boolean }
	/** Whether what it moves is still in the window (a closed pane ends the session). */
	alive(): boolean
	/** Scrolls by whole pixels, as `scrollLeft`/`scrollTop` grow. */
	scrollBy(dx: number, dy: number): void
	/** A surface's: a drag pans it, and only a click or a hold turns auto-scroll on. */
	pans: boolean
}

interface Session {
	win: Window
	target: Mover
	phase: Phase
	originX: number
	originY: number
	x: number
	y: number
	/** Covers the window once the session shows (none while a surface's press waits). */
	overlay: HTMLElement | null
	/** The animation frame scrolling it; null while nothing auto-scrolls (`wait`, `pan`). */
	frame: number | null
	/** A surface's press waiting to become a hold; null otherwise. */
	hold: number | null
	last: number
	/** Fractions of a pixel scrolled but not yet applied. */
	restX: number
	restY: number
}

const middle = 1
/** How long after a swallowed release its click, auxclick or contextmenu may still come. */
const clickGrace = 500
const svgNs = 'http://www.w3.org/2000/svg'

/**
 * Middle-button auto-scroll, as in a web browser. Listens in the capture phase on each window, so a
 * middle press it uses never reaches Obsidian (no rectangular selection or extra cursors in the editor).
 */
export class AutoScroll {
	#session: Session | null = null
	/** Buttons whose press was used here; their release and click are swallowed. */
	#swallowButtons = new Set<number>()
	/** Per button, until when the click (or auxclick, or contextmenu) that follows a swallowed release may come. */
	#swallowClicks = new Map<number, number>()

	constructor(private readonly enabled: () => boolean) {}

	get phase(): Phase | null {
		return this.#session?.phase ?? null
	}

	/** Listens on `win`; returns a function that stops listening. */
	attach(win: Window): () => void {
		const listeners: [string, (e: Event) => void][] = [
			['pointerdown', (e) => this.#onPointerDown(e as PointerEvent)],
			['mousedown', (e) => this.#onMouseDown(e as MouseEvent)],
			['pointerup', (e) => this.#onPointerUp(e as PointerEvent)],
			['mouseup', (e) => this.#onMouseUp(e as MouseEvent)],
			['pointermove', (e) => this.#onMove(e as PointerEvent)],
			['mousemove', (e) => this.#onMove(e as MouseEvent)],
			['click', (e) => this.#onClick(e as MouseEvent)],
			['auxclick', (e) => this.#onClick(e as MouseEvent)],
			['contextmenu', (e) => this.#onClick(e as MouseEvent)],
			['keydown', (e) => this.#onKeyDown(e as KeyboardEvent)],
			['wheel', () => this.stop()]
		]
		const onBlur = () => {
			if (this.#session?.win === win) this.stop()
		}
		for (const [type, listener] of listeners) win.addEventListener(type, listener, { capture: true })
		win.addEventListener('blur', onBlur)
		return () => {
			for (const [type, listener] of listeners) win.removeEventListener(type, listener, { capture: true })
			win.removeEventListener('blur', onBlur)
			if (this.#session?.win === win) this.stop()
		}
	}

	stop() {
		const session = this.#session
		if (!session) return
		this.#session = null
		if (session.frame !== null) session.win.cancelAnimationFrame(session.frame)
		if (session.hold !== null) session.win.clearTimeout(session.hold)
		session.overlay?.remove()
	}

	/** Whether a press is used here (ending auto-scroll, or starting it), and what it starts on. */
	#takesPress(e: MouseEvent): { start: Mover | null } | null {
		if (this.#session) return { start: null }
		const { target } = e
		if (e.button !== middle || !isElement(target)) return null
		// A surface decides for itself, before the canvas inside it is taken for one that pans on its own.
		const surface = surfaceAt(target)
		if (surface) return surface.surface.takes(e) ? { start: surfaceMover(surface.el, surface.surface) } : null
		if (!this.enabled() || handlesMiddleClickItself(target)) return null
		const scroll = scrollTargetFrom(target)
		// In an editor the middle button would otherwise select a block of text, even with nothing to scroll.
		if (!scroll && !target.closest('.cm-editor')) return null
		return { start: scroll ? elementMover(scroll) : null }
	}

	// Chromium sends pointerdown only for the first button pressed, and mousedown for every button,
	// so the decision is made on mousedown. Pointerdown is only kept from Obsidian.
	#onPointerDown(e: PointerEvent) {
		if (e.pointerType !== 'mouse') {
			this.stop()
			return
		}
		if (this.#takesPress(e)) e.stopImmediatePropagation()
	}

	#onMouseDown(e: MouseEvent) {
		// A click still expected from an earlier release never came; this press makes its own.
		this.#swallowClicks.delete(e.button)
		const press = this.#takesPress(e)
		if (!press) {
			// A new press of a button whose release was never seen: nothing left to swallow.
			this.#swallowButtons.delete(e.button)
			return
		}
		block(e)
		this.#swallowButtons.add(e.button)
		if (this.#session) this.stop()
		else if (press.start) this.#start(e, press.start)
	}

	#onPointerUp(e: PointerEvent) {
		if (this.#swallowButtons.has(e.button) || (e.button === middle && this.#held())) e.stopImmediatePropagation()
	}

	#onMouseUp(e: MouseEvent) {
		const swallowed = this.#swallowButtons.delete(e.button)
		if (e.button === middle) this.#release()
		if (!swallowed) return
		// preventDefault also stops pasting the selection on Linux.
		block(e)
		this.#swallowClicks.set(e.button, Date.now() + clickGrace)
	}

	#onClick(e: MouseEvent) {
		const until = this.#swallowClicks.get(e.button)
		if (until === undefined) return
		this.#swallowClicks.delete(e.button)
		if (Date.now() < until) block(e)
	}

	#onMove(e: MouseEvent) {
		const session = this.#session
		if (!session) return
		// The release happened where it wasn't seen (outside the window, say).
		if (this.#held() && (e.buttons & 4) === 0) {
			this.#release()
			return
		}
		const dx = e.clientX - session.originX
		const dy = e.clientY - session.originY
		if (session.phase === 'wait' && Math.hypot(dx, dy) > panSlop) this.#startPan(session)
		if (session.phase === 'pan') {
			// The pages follow the pointer: dragging down shows what's above.
			session.target.scrollBy(session.x - e.clientX, session.y - e.clientY)
			session.x = e.clientX
			session.y = e.clientY
			return
		}
		session.x = e.clientX
		session.y = e.clientY
		if (session.phase === 'press' && Math.hypot(dx, dy) > deadZone) session.phase = 'drag'
		if (session.overlay) session.overlay.style.cursor = cursorFor(dx, dy, session.target.axes)
	}

	#onKeyDown(e: KeyboardEvent) {
		if (!this.#session) return
		this.stop()
		if (e.key === 'Escape') block(e)
	}

	/** Whether the middle button is still down in this session. */
	#held(): boolean {
		const phase = this.#session?.phase
		return phase === 'wait' || phase === 'pan' || phase === 'press' || phase === 'drag'
	}

	/**
	 * The middle button went up: a press without moving keeps auto-scroll on (on a surface, only while it's
	 * turned on), a drag or a pan ends it.
	 */
	#release() {
		const session = this.#session
		if (!session) return
		if (session.phase === 'press') session.phase = 'sticky'
		else if (session.phase === 'wait' && this.enabled()) this.#scroll(session, 'sticky')
		else if (session.phase !== 'sticky') this.stop()
	}

	#start(e: MouseEvent, target: Mover) {
		const win = (e.view as Window | null) ?? (e.target as Element).ownerDocument.defaultView
		if (!win) return
		const session: Session = {
			win,
			target,
			phase: 'wait',
			originX: e.clientX,
			originY: e.clientY,
			x: e.clientX,
			y: e.clientY,
			overlay: null,
			frame: null,
			hold: null,
			last: 0,
			restX: 0,
			restY: 0
		}
		this.#session = session
		if (!target.pans) this.#scroll(session, 'press')
		// A surface's press held still is a hold: auto-scroll while it's held.
		else if (this.enabled())
			session.hold = win.setTimeout(() => {
				session.hold = null
				if (this.#session === session && session.phase === 'wait') this.#scroll(session, 'press')
			}, holdDelay)
	}

	/** Auto-scroll shows and runs: the mark where the press was, and the frames that scroll. */
	#scroll(session: Session, phase: 'press' | 'sticky') {
		session.phase = phase
		if (session.hold !== null) session.win.clearTimeout(session.hold)
		session.hold = null
		session.overlay?.remove()
		session.overlay = createOverlay(session.win.document, session.originX, session.originY, session.target.axes, true)
		session.overlay.style.cursor = cursorFor(session.x - session.originX, session.y - session.originY, session.target.axes)
		session.frame = session.win.requestAnimationFrame(this.#frame)
	}

	/** A surface's press moved: it pans, under a cover that keeps the pointer from hovering anything meanwhile. */
	#startPan(session: Session) {
		session.phase = 'pan'
		if (session.hold !== null) session.win.clearTimeout(session.hold)
		session.hold = null
		// (From the press: the few pixels moved before it counted as a pan move the pages too.)
		session.x = session.originX
		session.y = session.originY
		session.overlay = createOverlay(session.win.document, session.originX, session.originY, session.target.axes, false)
		session.overlay.style.cursor = 'grabbing'
	}

	#frame = (now: number) => {
		const session = this.#session
		if (!session) return
		if (!session.target.alive()) {
			this.stop()
			return
		}
		// A long gap (a busy or hidden window) scrolls at most a tenth of a second's worth.
		scrollFor(session, session.last ? Math.min(0.1, (now - session.last) / 1000) : 0)
		session.last = now
		session.frame = session.win.requestAnimationFrame(this.#frame)
	}
}

/** Scrolls `session`'s target for `seconds` at the speed its pointer sets. */
function scrollFor(session: Session, seconds: number) {
	const { axes } = session.target
	let dx = 0
	let dy = 0
	if (axes.x) {
		session.restX += speed(session.x - session.originX) * seconds
		dx = Math.trunc(session.restX)
		session.restX -= dx
	}
	if (axes.y) {
		session.restY += speed(session.y - session.originY) * seconds
		dy = Math.trunc(session.restY)
		session.restY -= dy
	}
	if (dx || dy) session.target.scrollBy(dx, dy)
}

/** Elements that scroll (`scrollTargetFrom`), moved by their scroll position. */
function elementMover(target: ScrollTarget): Mover {
	const { x, y } = target
	return {
		axes: { x: !!x, y: !!y },
		alive: () => (!x || x.isConnected) && (!y || y.isConnected),
		scrollBy: (dx, dy) => {
			if (x && dx) x.scrollLeft += dx
			if (y && dy) y.scrollTop += dy
		},
		pans: false
	}
}

/** A surface's view (`surfaces.ts`): its axes as the press began. */
function surfaceMover(el: Element, surface: ScrollSurface): Mover {
	return { axes: surface.axes(), alive: () => el.isConnected, scrollBy: (dx, dy) => surface.scrollBy(dx, dy), pans: true }
}

function block(e: Event) {
	e.preventDefault()
	e.stopImmediatePropagation()
}

/** `instanceof Element` fails for elements of a pop-out window. */
function isElement(target: EventTarget | null): target is Element {
	return !!target && typeof (target as Element).closest === 'function'
}

/**
 * Covers the window, so the pointer can't hover or click anything while scrolling, and marks the origin
 * (`mark`: auto-scroll's; a surface's pan has none).
 */
function createOverlay(doc: Document, x: number, y: number, axes: { x: boolean; y: boolean }, mark: boolean): HTMLElement {
	const overlay = doc.createElement('div')
	overlay.className = 'oxidian-autoscroll'
	overlay.style.cursor = cursorFor(0, 0, axes)
	if (!mark) {
		doc.body.append(overlay)
		return overlay
	}

	const svg = doc.createElementNS(svgNs, 'svg')
	svg.setAttribute('class', 'oxidian-autoscroll-origin')
	svg.setAttribute('viewBox', '-16 -16 32 32')
	svg.style.left = `${x}px`
	svg.style.top = `${y}px`
	const add = (name: string, attrs: Record<string, string>) => {
		const el = doc.createElementNS(svgNs, name)
		for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
		svg.append(el)
	}
	add('circle', { r: '14.5', class: 'oxidian-autoscroll-ring' })
	add('circle', { r: '2', class: 'oxidian-autoscroll-arrow' })
	if (axes.y) {
		add('path', { d: 'M0 -11 L4 -6 L-4 -6 Z', class: 'oxidian-autoscroll-arrow' })
		add('path', { d: 'M0 11 L4 6 L-4 6 Z', class: 'oxidian-autoscroll-arrow' })
	}
	if (axes.x) {
		add('path', { d: 'M-11 0 L-6 4 L-6 -4 Z', class: 'oxidian-autoscroll-arrow' })
		add('path', { d: 'M11 0 L6 4 L6 -4 Z', class: 'oxidian-autoscroll-arrow' })
	}
	overlay.append(svg)
	doc.body.append(overlay)
	return overlay
}

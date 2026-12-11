import { cursorFor, deadZone, handlesMiddleClickItself, scrollTargetFrom, speed, type ScrollTarget } from './scroll'

/**
 * `press`: the middle button is down and the pointer hasn't left the dead zone; releasing now keeps
 * auto-scroll on (`sticky`). `drag`: it has left the dead zone; releasing ends auto-scroll. `sticky`:
 * the button is up; the next press anywhere (or a key, the wheel, leaving the window) ends it.
 */
export type Phase = 'press' | 'drag' | 'sticky'

interface Session {
	win: Window
	target: ScrollTarget
	phase: Phase
	originX: number
	originY: number
	x: number
	y: number
	overlay: HTMLElement
	frame: number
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
		session.win.cancelAnimationFrame(session.frame)
		session.overlay.remove()
	}

	/** Whether a press with `button` on `target` is used here (ending auto-scroll, or starting it). */
	#takesPress(button: number, target: EventTarget | null): { start: ScrollTarget | null } | null {
		if (this.#session) return { start: null }
		if (button !== middle || !this.enabled() || !isElement(target)) return null
		if (handlesMiddleClickItself(target)) return null
		const scroll = scrollTargetFrom(target)
		// In an editor the middle button would otherwise select a block of text, even with nothing to scroll.
		if (!scroll && !target.closest('.cm-editor')) return null
		return { start: scroll }
	}

	// Chromium sends pointerdown only for the first button pressed, and mousedown for every button,
	// so the decision is made on mousedown. Pointerdown is only kept from Obsidian.
	#onPointerDown(e: PointerEvent) {
		if (e.pointerType !== 'mouse') {
			this.stop()
			return
		}
		if (this.#takesPress(e.button, e.target)) e.stopImmediatePropagation()
	}

	#onMouseDown(e: MouseEvent) {
		// A click still expected from an earlier release never came; this press makes its own.
		this.#swallowClicks.delete(e.button)
		const press = this.#takesPress(e.button, e.target)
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
		session.x = e.clientX
		session.y = e.clientY
		const dx = session.x - session.originX
		const dy = session.y - session.originY
		if (session.phase === 'press' && Math.hypot(dx, dy) > deadZone) session.phase = 'drag'
		session.overlay.style.cursor = cursorFor(dx, dy, { x: !!session.target.x, y: !!session.target.y })
	}

	#onKeyDown(e: KeyboardEvent) {
		if (!this.#session) return
		this.stop()
		if (e.key === 'Escape') block(e)
	}

	#held(): boolean {
		const phase = this.#session?.phase
		return phase === 'press' || phase === 'drag'
	}

	/** The middle button went up: a press without moving keeps auto-scroll on, a drag ends it. */
	#release() {
		const session = this.#session
		if (!session) return
		if (session.phase === 'press') session.phase = 'sticky'
		else if (session.phase === 'drag') this.stop()
	}

	#start(e: MouseEvent, target: ScrollTarget) {
		const win = (e.view as Window | null) ?? (e.target as Element).ownerDocument.defaultView
		if (!win) return
		const overlay = createOverlay(win.document, e.clientX, e.clientY, target)
		this.#session = {
			win,
			target,
			phase: 'press',
			originX: e.clientX,
			originY: e.clientY,
			x: e.clientX,
			y: e.clientY,
			overlay,
			frame: win.requestAnimationFrame(this.#frame),
			last: 0,
			restX: 0,
			restY: 0
		}
	}

	#frame = (now: number) => {
		const session = this.#session
		if (!session) return
		const { target } = session
		if ((target.x && !target.x.isConnected) || (target.y && !target.y.isConnected)) {
			this.stop()
			return
		}
		// A long gap (a busy or hidden window) scrolls at most a tenth of a second's worth.
		scrollFor(session, session.last ? Math.min(0.1, (now - session.last) / 1000) : 0)
		session.last = now
		session.frame = session.win.requestAnimationFrame(this.#frame)
	}
}

/** Scrolls `session`'s targets for `seconds` at the speed its pointer sets. */
function scrollFor(session: Session, seconds: number) {
	const { x, y } = session.target
	if (x) {
		session.restX += speed(session.x - session.originX) * seconds
		const step = Math.trunc(session.restX)
		if (step) {
			x.scrollLeft += step
			session.restX -= step
		}
	}
	if (y) {
		session.restY += speed(session.y - session.originY) * seconds
		const step = Math.trunc(session.restY)
		if (step) {
			y.scrollTop += step
			session.restY -= step
		}
	}
}

function block(e: Event) {
	e.preventDefault()
	e.stopImmediatePropagation()
}

/** `instanceof Element` fails for elements of a pop-out window. */
function isElement(target: EventTarget | null): target is Element {
	return !!target && typeof (target as Element).closest === 'function'
}

/** Covers the window, so the pointer can't hover or click anything while scrolling, and marks the origin. */
function createOverlay(doc: Document, x: number, y: number, target: ScrollTarget): HTMLElement {
	const overlay = doc.createElement('div')
	overlay.className = 'oxidian-autoscroll'
	overlay.style.cursor = cursorFor(0, 0, { x: !!target.x, y: !!target.y })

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
	if (target.y) {
		add('path', { d: 'M0 -11 L4 -6 L-4 -6 Z', class: 'oxidian-autoscroll-arrow' })
		add('path', { d: 'M0 11 L4 6 L-4 6 Z', class: 'oxidian-autoscroll-arrow' })
	}
	if (target.x) {
		add('path', { d: 'M-11 0 L-6 4 L-6 -4 Z', class: 'oxidian-autoscroll-arrow' })
		add('path', { d: 'M11 0 L6 4 L6 -4 Z', class: 'oxidian-autoscroll-arrow' })
	}
	overlay.append(svg)
	doc.body.append(overlay)
	return overlay
}

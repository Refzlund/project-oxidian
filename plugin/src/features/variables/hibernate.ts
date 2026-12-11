/**
 * Live Preview throws away what it draws once it is scrolled far out of view (or the cursor enters it),
 * and draws it again when it is back, so an embedded page (a map) would load again from scratch. Instead,
 * an element marked with `hibernateAttr` is moved aside, still loaded, when its drawing is thrown away, and
 * moved back into the next drawing of the same reference, as it was (where the map was moved to, too).
 *
 * A frame only stays loaded when moved with `moveBefore` (Chromium 133+); without it, nothing changes.
 */
export const hibernateAttr = 'data-oxidian-hibernate'

const roomClass = 'oxidian-hibernating'
/** How long a hibernating element is kept, and how many at most (each map is a whole web page). */
export const keepFor = 5 * 60_000
export const keepAtMost = 4

interface Sleeper {
	key: string
	el: HTMLElement
	/** Its own inline style, put back when it wakes. */
	style: string
	timer: ReturnType<typeof setTimeout>
}

const sleepers: Sleeper[] = []

type Movable = Node & { moveBefore(node: Node, child: Node | null): void }
const canMove = (node: Node | null): node is Movable =>
	!!node && typeof (node as Partial<Movable>).moveBefore === 'function'

const keyOf = (el: Element, scope: string) => `${scope}\n${el.getAttribute(hibernateAttr)}`

/** Off screen, but on the page: a frame taken off the page unloads. */
function room(doc: Document): HTMLElement {
	const found = doc.body.querySelector<HTMLElement>(`:scope > .${roomClass}`)
	if (found) return found
	const el = doc.createElement('div')
	el.className = roomClass
	el.setAttribute('aria-hidden', 'true')
	el.setAttribute('inert', '')
	el.style.cssText =
		'position:fixed;left:-100000px;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none'
	doc.body.append(el)
	return el
}

function discard(sleeper: Sleeper) {
	clearTimeout(sleeper.timer)
	const i = sleepers.indexOf(sleeper)
	if (i >= 0) sleepers.splice(i, 1)
	sleeper.el.remove()
}

/**
 * Moves the marked elements in `dom`, a drawing being thrown away, aside while still loaded. `scope` names
 * what was drawn (the note and reference), so they only come back into a drawing of the same.
 */
export function hibernate(dom: HTMLElement, scope: string) {
	if (!dom.isConnected) return
	for (const el of dom.querySelectorAll<HTMLElement>(`[${hibernateAttr}]`)) {
		const to = room(el.ownerDocument)
		if (!canMove(to)) return
		const style = el.style.cssText
		// Keeps its size, so the page inside isn't laid out again.
		const { width, height } = el.getBoundingClientRect()
		if (width && height) {
			el.style.width = `${width}px`
			el.style.height = `${height}px`
		}
		to.moveBefore(el, null)
		const sleeper: Sleeper = { key: keyOf(el, scope), el, style, timer: setTimeout(() => discard(sleeper), keepFor) }
		sleepers.push(sleeper)
		while (sleepers.length > keepAtMost) discard(sleepers[0]!)
	}
}

/**
 * For a new drawing `dom` of `scope`: once it is on the page, each marked element in it is swapped for the
 * one hibernating for the same, if there is one. Until then, the new ones stay off the page, so they don't
 * start loading (the old drawing is often thrown away just after the new one is made).
 */
export function wake(dom: HTMLElement, scope: string, frames = 3) {
	const marked = [...dom.querySelectorAll<HTMLElement>(`[${hibernateAttr}]`)]
	if (!marked.length) return
	const spots = marked.map((el) => {
		const spot = el.ownerDocument.createComment('')
		el.replaceWith(spot)
		return { el, spot }
	})
	const settle = (left: number) => {
		if (!dom.isConnected && left > 0) {
			requestAnimationFrame(() => settle(left - 1))
			return
		}
		for (const { el, spot } of spots) {
			const parent = spot.parentNode
			if (!parent) continue
			const key = keyOf(el, scope)
			const sleeper = dom.isConnected
				? sleepers.find((s) => s.key === key && s.el.ownerDocument === dom.ownerDocument)
				: undefined
			if (sleeper && canMove(parent)) {
				clearTimeout(sleeper.timer)
				sleepers.splice(sleepers.indexOf(sleeper), 1)
				sleeper.el.style.cssText = sleeper.style
				parent.moveBefore(sleeper.el, spot)
			} else {
				parent.insertBefore(el, spot)
			}
			spot.remove()
		}
	}
	queueMicrotask(() => settle(frames))
}

/** Unloads everything hibernating (when the plugin unloads). */
export function wakeNone() {
	const docs = new Set([document, ...sleepers.map((s) => s.el.ownerDocument)])
	for (const sleeper of [...sleepers]) discard(sleeper)
	for (const doc of docs) doc.querySelectorAll(`.${roomClass}`).forEach((el) => el.remove())
}

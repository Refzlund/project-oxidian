import { boundsOf, contains, routeArrow, type Rect } from './geometry'
import { mindOf, withIdeas } from './mindmap'
import { isComment, isPath, newId, type DrawingElement, type PathElement } from './model'

/** Pure changes to a drawing's elements. Each returns a new array; elements are never changed in place. */

/**
 * The elements the canvas draws and works with: all but comment pins. Pins are kept and saved with the
 * rest, but nothing that takes shapes (drawing, picking, the marquee, snapping, arrows, fitting the view,
 * pictures and export) takes them; the editor's `shown` starts from this.
 *
 * @example canvasElements([rect, pin]) // [rect]
 */
export const canvasElements = (elements: readonly DrawingElement[]): DrawingElement[] => elements.filter((el) => !isComment(el))

export function byId(elements: readonly DrawingElement[]) {
	const map = new Map(elements.map((el) => [el.id, el]))
	return (id: string) => map.get(id)
}

/**
 * What else an arrow's end may be attached to, by id, beside the elements (a PDF's highlights,
 * `DrawingHost.attachTargets`), as a box (`targetShape`). Undefined where there's no such thing.
 */
export type AttachTargets = (id: string) => DrawingElement | undefined

/**
 * Re-routes every attached arrow, and drops attachments to shapes that are gone.
 *
 * @param targets - things beside the elements arrows stay attached to (a PDF's highlights)
 */
export function reroute(elements: readonly DrawingElement[], targets?: AttachTargets): DrawingElement[] {
	const own = byId(elements)
	const find: AttachTargets = targets ? (id) => own(id) ?? targets(id) : own
	return elements.map((el) => {
		if (!isPath(el) || (!el.start && !el.end)) return el
		let next: PathElement = el
		if (el.start && !find(el.start.id)) next = { ...next, start: undefined }
		if (el.end && !find(el.end.id)) next = { ...next, end: undefined }
		next = clean(next)
		return routeArrow(next, find)
	})
}

function clean<T extends DrawingElement>(el: T): T {
	const out = { ...el }
	for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
	return out
}

/** Elements inside a frame (entirely within its box), which move with it. */
export function insideFrame(elements: readonly DrawingElement[], frame: DrawingElement): DrawingElement[] {
	const box = boundsOf(frame)
	return elements.filter((el) => el.id !== frame.id && el.type !== 'frame' && contains(box, boundsOf(el)))
}

/** The ids moved when `ids` are dragged: frames take what's inside them, a mind map's ideas what branches from them. */
export function movingIds(elements: readonly DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const out = withIdeas(elements, ids)
	for (const el of elements) if (ids.has(el.id) && el.type === 'frame') for (const inner of insideFrame(elements, el)) out.add(inner.id)
	return out
}

/**
 * Moves elements. An arrow that moves while a shape it's attached to stays behind lets go of that
 * shape (or of a target beside the elements, which never moves with them); arrows attached to moving
 * shapes follow them.
 *
 * @param targets - things beside the elements arrows stay attached to (`reroute`)
 */
export function moveBy(elements: readonly DrawingElement[], ids: ReadonlySet<string>, dx: number, dy: number, targets?: AttachTargets): DrawingElement[] {
	const moved = elements.map((el) => {
		if (!ids.has(el.id)) return el
		let next: DrawingElement = { ...el, x: el.x + dx, y: el.y + dy }
		if (isPath(next)) {
			const path = next
			if (path.start && !ids.has(path.start.id)) next = clean({ ...path, start: undefined })
			const p2 = next as PathElement
			if (p2.end && !ids.has(p2.end.id)) next = clean({ ...p2, end: undefined })
		}
		return next
	})
	return reroute(moved, targets)
}

/** The elements without `ids`; arrows attached to them let go. @param targets - as for `reroute` */
export function remove(elements: readonly DrawingElement[], ids: ReadonlySet<string>, targets?: AttachTargets): DrawingElement[] {
	return reroute(elements.filter((el) => !ids.has(el.id)), targets)
}

/** The elements with `ids` changed by `change`; arrows follow. @param targets - as for `reroute` */
export function update(elements: readonly DrawingElement[], ids: ReadonlySet<string>, change: (el: DrawingElement) => DrawingElement, targets?: AttachTargets): DrawingElement[] {
	return reroute(elements.map((el) => (ids.has(el.id) ? clean(change(el)) : el)), targets)
}

export function bringToFront(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	return [...elements.filter((el) => !ids.has(el.id)), ...elements.filter((el) => ids.has(el.id))]
}

export function sendToBack(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	return [...elements.filter((el) => ids.has(el.id)), ...elements.filter((el) => !ids.has(el.id))]
}

/** Groups the shapes among `ids` (a comment pin there stays out: a pin is never selected). */
export function group(elements: readonly DrawingElement[], ids: ReadonlySet<string>, id = newId()): DrawingElement[] {
	const members = new Set(canvasElements(elements).filter((el) => ids.has(el.id)).map((el) => el.id))
	if (members.size < 2) return [...elements]
	return elements.map((el) => (members.has(el.id) ? { ...el, groups: [...(el.groups ?? []), id] } : el))
}

/** Undoes the outermost group of each selected element. */
export function ungroup(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	const outer = new Set(elements.filter((el) => ids.has(el.id) && el.groups?.length).map((el) => el.groups!.at(-1)!))
	return elements.map((el) => {
		if (!el.groups?.length || !outer.has(el.groups.at(-1)!)) return el
		const groups = el.groups.slice(0, -1)
		const next = { ...el, groups }
		if (!groups.length) delete (next as Record<string, unknown>).groups
		return next
	})
}

/**
 * What clicking an element selects: everything in its outermost group, but no comment pin. A pin can sit
 * in a group, and selecting the group would otherwise take it along (to be moved, deleted or copied).
 */
export function selectionFor(elements: readonly DrawingElement[], el: DrawingElement): Set<string> {
	if (isComment(el)) return new Set()
	const outer = el.groups?.at(-1)
	if (!outer) return new Set([el.id])
	return new Set(canvasElements(elements).filter((e) => e.groups?.includes(outer)).map((e) => e.id))
}

/**
 * Copies of elements with new ids, moved by an offset. Attachments and groups among the copies point to
 * the copies; attachments to shapes that weren't copied are dropped. Comment pins aren't copied.
 *
 * → NOTE: a copied pin would be a second anchor for the same thread, and this release can't write the
 *   thread's lines to give the copy its own. Duplicating pins with their threads replaces this (U6).
 */
export function copies(all: readonly DrawingElement[], dx = 0, dy = 0, random?: () => number): DrawingElement[] {
	const source = canvasElements(all)
	const ids = new Map(source.map((el) => [el.id, newId(random)]))
	const groupIds = new Map<string, string>()
	const groupFor = (g: string) => {
		if (!groupIds.has(g)) groupIds.set(g, newId(random))
		return groupIds.get(g)!
	}
	return reroute(
		source.map((el) => {
			const next: Record<string, unknown> = { ...el, id: ids.get(el.id)!, x: el.x + dx, y: el.y + dy }
			if (el.groups) next.groups = el.groups.map(groupFor)
			// A copied idea branches from the copy of its parent; with its parent left behind, from the same
			// parent (a duplicate is its sibling). Pasted where that parent isn't, it's a map of its own.
			const mind = mindOf(el)
			if (mind?.parent && ids.has(mind.parent)) next.mind = { ...mind, parent: ids.get(mind.parent)! }
			if (isPath(el)) {
				next.start = el.start && ids.has(el.start.id) ? { id: ids.get(el.start.id)! } : undefined
				next.end = el.end && ids.has(el.end.id) ? { id: ids.get(el.end.id)! } : undefined
			}
			return clean(next as DrawingElement)
		})
	)
}

/** A frame by its name, ignoring case and spaces at the ends. */
export function frameNamed(elements: readonly DrawingElement[], name: string): DrawingElement | null {
	const wanted = name.trim().toLowerCase()
	return elements.find((el) => el.type === 'frame' && typeof el.name === 'string' && el.name.trim().toLowerCase() === wanted) ?? null
}

/** Undo and redo, as a list of whole states (drawings are small enough). */
export class History<T> {
	#past: T[] = []
	#future: T[] = []
	constructor(private limit = 200) {}

	/** Records the state before a change. */
	push(before: T) {
		this.#past.push(before)
		if (this.#past.length > this.limit) this.#past.shift()
		this.#future = []
	}

	undo(current: T): T | null {
		const previous = this.#past.pop()
		if (previous === undefined) return null
		this.#future.push(current)
		return previous
	}

	redo(current: T): T | null {
		const next = this.#future.pop()
		if (next === undefined) return null
		this.#past.push(current)
		return next
	}

	get canUndo() {
		return this.#past.length > 0
	}
	get canRedo() {
		return this.#future.length > 0
	}

	clear() {
		this.#past = []
		this.#future = []
	}
}

/** Clipboard text for elements, recognised when pasted into a drawing. */
export const clipboardKey = 'oxidian-drawing-clipboard'

/** The clipboard's text for `elements`, without comment pins (`copies` makes none of them either). */
export function toClipboard(elements: readonly DrawingElement[]): string {
	return JSON.stringify({ [clipboardKey]: 1, elements: canvasElements(elements) })
}

export function fromClipboard(text: string): DrawingElement[] | null {
	try {
		const data = JSON.parse(text) as Record<string, unknown>
		if (!data || data[clipboardKey] !== 1 || !Array.isArray(data.elements)) return null
		return data.elements as DrawingElement[]
	} catch {
		return null
	}
}

export function boundsOfAll(elements: readonly DrawingElement[]): Rect | null {
	if (!elements.length) return null
	const rects = elements.map(boundsOf)
	const x1 = Math.min(...rects.map((r) => r.x))
	const y1 = Math.min(...rects.map((r) => r.y))
	const x2 = Math.max(...rects.map((r) => r.x + r.w))
	const y2 = Math.max(...rects.map((r) => r.y + r.h))
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

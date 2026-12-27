import { boundsOf } from '../../drawings/geometry'
import type { DrawingElement } from '../../drawings/model'
import { displayMatrix, displaySize, elementToCanvas, elementToUser, type DisplayBox, type DisplayPoint, type Matrix } from '../core/coords'
import { layoutPages, nearestPage, type LayoutOptions, type PageSlot } from '../core/layout'
import { isPdfKind, type Annotation, type InkAnnotation, type PageGeometry } from '../core/types'

/*
	──────────────────────────────
	   Stored annotations ↔ canvas
	──────────────────────────────
	The drawing editor works in world space (points, y down, pages at their slots); the companion note stores
	each drawing element in its page's user space (`core/coords.ts`). This turns one into the other, places the
	slots so writing beside a page makes room for itself (`core/layout.ts`), and decides which page an element
	belongs to (design → Pinned to pages, even outside them).

	→ KEY: an element the editor hands back unchanged (the same object it was given) keeps its stored form
	  exactly, so opening and saving never drifts coordinates by rounding.
	→ KEY: a new element belongs to the page whose slot is nearest where it started; an element keeps its page
	  through every later change, except a MOVE that puts its centre on another page, which moves it there.
	  (Recolouring a note written beside page 2 that overhangs page 3 never moves it to page 3.)
	→ KEY: one deleted and brought back (undo) has the page it had when it went (`gone`). Its own `page` is only the
	  one it was made on, which it may have left since.
	→ NOTE: elements on pages the PDF doesn't have (an older numbering, a page since deleted) aren't given to
	  the editor, and are kept as they are.
*/

/** Every page's slot and display matrix, index 0 = page 1. */
export interface Arrangement {
	slots: PageSlot[]
	matrices: Matrix[]
}

/** What the editor was given for one ink annotation: the canvas object, and the stored annotation it came from. */
export interface Shown {
	canvas: DrawingElement
	stored: InkAnnotation
}

/** Whether an annotation is a drawing element (ink, shapes, text boxes) rather than one of the PDF's own kinds. */
export const isInk = (a: Annotation): a is InkAnnotation => !isPdfKind(a)

/** Whether a page number names a page the arrangement has. */
const onPage = (page: unknown, count: number): page is number => Number.isInteger(page) && (page as number) >= 1 && (page as number) <= count

/** The outside boxes worked out per annotation object and page matrix: unchanged annotations aren't measured again. */
const outsideCache = new WeakMap<Annotation, { matrix: Matrix; box: DisplayBox | null }>()

/**
 * The part of an element's box (rotation included) outside its page, as the box of the whole element in the
 * page's display space; null when it lies within the page.
 */
function outsideOf(annotation: InkAnnotation, size: { w: number; h: number }, matrix: Matrix): DisplayBox | null {
	const cached = outsideCache.get(annotation)
	if (cached && cached.matrix === matrix) return cached.box
	// (Only the box matters: the element without its points, so a long stroke isn't copied to be measured.)
	const { id, type, x, y, w, h, angle } = annotation
	const shown = elementToCanvas({ id, type, x, y, w, h, ...(angle ? { angle } : {}) } as DrawingElement, { x: 0, y: 0 }, matrix)
	const b = boundsOf(shown)
	const inside = b.x >= 0 && b.y >= 0 && b.x + b.w <= size.w && b.y + b.h <= size.h
	const box = inside ? null : b
	outsideCache.set(annotation, { matrix, box })
	return box
}

/** The union of two boxes (either may be missing). */
function union(a: DisplayBox | null, b: DisplayBox): DisplayBox {
	if (!a) return b
	const x = Math.min(a.x, b.x)
	const y = Math.min(a.y, b.y)
	return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/**
 * Places every page: its display matrix (its `/Rotate` and the view's turn) and its slot, which grows to hold
 * the writing beside it (and *Room to write*).
 * @param rotation - the view's turn (clockwise degrees): of every page, or of each (index 0 = page 1)
 * @param matrices - the matrices of an arrangement made before, reused when the turns are the same, so cached
 *   outside boxes stay valid
 */
export function arrange(geometries: readonly PageGeometry[], rotation: number | readonly number[], options: LayoutOptions, annotations: readonly Annotation[], matrices?: readonly Matrix[]): Arrangement {
	const turn = (i: number) => (typeof rotation === 'number' ? rotation : (rotation[i] ?? 0))
	const own = geometries.map((g, i) => matrices?.[i] ?? displayMatrix(g, turn(i)))
	const sizes = geometries.map((g, i) => displaySize(g, turn(i)))
	const outside: (DisplayBox | null)[] = geometries.map(() => null)
	for (const annotation of annotations) {
		if (!isInk(annotation) || annotation.unplaced || !onPage(annotation.page, geometries.length)) continue
		const i = annotation.page - 1
		const box = outsideOf(annotation, sizes[i], own[i])
		if (box) outside[i] = union(outside[i], box)
	}
	return { slots: layoutPages(sizes.map((size, i) => ({ ...size, outside: outside[i] })), options), matrices: own }
}

/** Whether two arrangements put every page in the same place (only their extents may differ). */
export function samePages(a: readonly PageSlot[], b: readonly PageSlot[]): boolean {
	return a.length === b.length && a.every((slot, i) => slot.page.x === b[i].page.x && slot.page.y === b[i].page.y && slot.page.w === b[i].page.w && slot.page.h === b[i].page.h)
}

/**
 * The ink annotations as the editor shows them, with what each came from (for `storedFrom`).
 * @returns elements in stored order; annotations on pages the PDF doesn't have, on pages not shown (hidden
 *   slots), and unplaced ones, are left out (and so kept as they are, `storedFrom`)
 * @param held - the editor's element for an annotation, where it has one for it as it is: used as it is
 */
export function inkOnCanvas(annotations: readonly Annotation[], arrangement: Arrangement, held?: (stored: InkAnnotation) => DrawingElement | undefined): { elements: DrawingElement[]; shown: Map<string, Shown> } {
	const elements: DrawingElement[] = []
	const shown = new Map<string, Shown>()
	for (const annotation of annotations) {
		if (!isInk(annotation) || annotation.unplaced || !onPage(annotation.page, arrangement.slots.length)) continue
		if (arrangement.slots[annotation.page - 1].hidden) continue
		const i = annotation.page - 1
		const canvas = held?.(annotation) ?? elementToCanvas(annotation, arrangement.slots[i].page, arrangement.matrices[i]) as DrawingElement
		elements.push(canvas)
		shown.set(annotation.id, { canvas, stored: annotation })
	}
	return { elements, shown }
}

/** How far each page moved between two arrangements of the same pages, by 1-based page; pages that stayed are left out. */
export function pageMoves(before: readonly PageSlot[], after: readonly PageSlot[]): Map<number, { dx: number; dy: number }> {
	const moves = new Map<number, { dx: number; dy: number }>()
	after.forEach((slot, i) => {
		const old = before[i]
		if (!old) return
		const dx = slot.page.x - old.page.x
		const dy = slot.page.y - old.page.y
		if (dx || dy) moves.set(i + 1, { dx, dy })
	})
	return moves
}

/**
 * An editor element moved with its page (`pageMoves`); the same object when its page stayed. Points are kept
 * relative to `x`/`y`, so moving those moves the whole element.
 * @param page - the page it belongs to (what was stored for it; `el.page` stamped on new ones otherwise)
 */
export function movedWith<T extends DrawingElement>(el: T, page: number | undefined, moves: ReadonlyMap<number, { dx: number; dy: number }>): T {
	const move = page === undefined ? undefined : moves.get(page)
	return move ? { ...el, x: el.x + move.dx, y: el.y + move.dy } : el
}

/** Where an element starts: a stroke's or line's first point, else its centre (a pasted shape). */
function startOf(el: DrawingElement): DisplayPoint {
	const first = Array.isArray(el.points) ? (el.points as number[][])[0] : null
	return first ? { x: el.x + first[0], y: el.y + first[1] } : { x: el.x + el.w / 2, y: el.y + el.h / 2 }
}

/** The page (1-based) whose box holds a world point, or null between pages. */
function pageUnder(slots: readonly PageSlot[], p: DisplayPoint): number | null {
	const i = slots.findIndex(({ page: s }) => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h)
	return i < 0 ? null : i + 1
}

/**
 * The page a new element belongs to: the one whose slot is nearest where it started.
 * @returns a 1-based page, or null when there are no pages
 */
export function pageOfNew(el: DrawingElement, slots: readonly PageSlot[]): number | null {
	const i = nearestPage(slots, startOf(el))
	return i < 0 ? null : i + 1
}

/** The page and numbering an element changed in the editor belongs to now (see the file's notes). */
function pinOf(el: DrawingElement, before: Shown | undefined, slots: readonly PageSlot[], pageMap: number): { page: number; map: number } | null {
	if (!before) {
		// New: stamped by the host as it was made (`created`), else placed by where it starts.
		const stamped = el as Partial<InkAnnotation>
		if (onPage(stamped.page, slots.length) && Number.isInteger(stamped.map)) return { page: stamped.page, map: stamped.map! }
		const page = pageOfNew(el, slots)
		return page === null ? null : { page, map: pageMap }
	}
	const { page, map } = before.stored
	const moved = before.canvas.x !== el.x || before.canvas.y !== el.y
	if (!moved) return { page, map }
	const under = pageUnder(slots, { x: el.x + el.w / 2, y: el.y + el.h / 2 })
	return under !== null && under !== page && pageUnder(slots, { x: before.canvas.x + before.canvas.w / 2, y: before.canvas.y + before.canvas.h / 2 }) !== under ? { page: under, map: pageMap } : { page, map }
}

/**
 * The companion's annotations after the editor changed its elements: ink converted back to user space (only
 * what changed), the PDF's own kinds and ink the editor wasn't given kept as they were and where they were.
 * @param elements - the editor's elements now, in its drawing order
 * @param previous - the companion's placed annotations the editor's elements were made from
 * @param shown - what the editor was given (`inkOnCanvas`), updated in place with what it has now
 * @param pageMap - the companion's current numbering, stamped on elements given a page here
 * @param gone - the elements deleted before, as they were last, updated in place: one that returns keeps its page
 * @param current - what changes in an element for the note's numbering now (`core/remap.ts` `withCurrentSource`): null
 *   for one that has no place in it, which isn't stored
 */
export function storedFrom(
	elements: readonly DrawingElement[],
	previous: readonly Annotation[],
	shown: Map<string, Shown>,
	arrangement: Arrangement,
	pageMap: number,
	gone = new Map<string, Shown>(),
	current: (stored: InkAnnotation) => InkAnnotation | null = (stored) => stored
): Annotation[] {
	const givenBefore = new Set(shown.keys())
	const ink: InkAnnotation[] = []
	const now = new Map<string, Shown>()
	for (const el of elements) {
		const before = shown.get(el.id)
		if (before && before.canvas === el) {
			ink.push(before.stored)
			now.set(el.id, before)
			continue
		}
		const last = gone.get(el.id)
		// (Of pages numbered otherwise since, its page says nothing.)
		const pin = pinOf(el, before ?? (last?.stored.map === pageMap ? last : undefined), arrangement.slots, pageMap)
		if (!pin) continue
		const i = pin.page - 1
		const stored = current({ ...elementToUser(el, arrangement.slots[i].page, arrangement.matrices[i]), page: pin.page, map: pin.map } as InkAnnotation)
		if (!stored) continue
		ink.push(stored)
		now.set(el.id, { canvas: el, stored })
	}
	for (const [id, entry] of shown) if (!now.has(id)) gone.set(id, entry)
	shown.clear()
	for (const [id, entry] of now) shown.set(id, entry)

	// The editor's elements fill the places of what it was given, in its own order; everything else keeps its line.
	// → GOTCHA: "given" is what the editor held (`shown`), never "is ink": a comment pin pasted into the editor (a
	//   drawing's pinned shape) is held there but stored as a PDF kind, and asking `isInk` kept its old line AND
	//   wrote the editor's again on every edit, one more copy of the line each time.
	const result: Annotation[] = []
	let next = 0
	for (const annotation of previous) {
		if (!givenBefore.has(annotation.id)) result.push(annotation)
		else if (next < ink.length) result.push(ink[next++])
	}
	result.push(...ink.slice(next))
	return result
}

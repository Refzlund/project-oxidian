import type { CommentTarget, DrawingElement } from '@oxidian/drawing/model'
import { pinWorld } from '../../drawings/comment-pins'
import { applyMatrix, elementToCanvas, invertMatrix, rectToDisplay, type DisplayBox, type DisplayPoint, type Matrix } from '../../pdf/core/coords'
import type { PageSlot } from '../../pdf/core/layout'
import { isCommentMark, isPdfKind, type Annotation, type CommentAnnotation, type Companion, type HighlightAnnotation, type PageNumber, type UserPoint, type UserRect } from '../../pdf/core/types'
import { highlightAt, markSelection } from '../../pdf/view/highlights'
import type { PdfTextSelection } from '../../pdf/view/text-selection'
import type { Rect } from '../host'

/*
	──────────────────────────────
	   Comment pins on PDF pages
	──────────────────────────────
	Where a PDF comment's pin is, and where a click puts one (Docs/Comments (design).md → In PDFs). A pin is the
	drawing `comment` element with a `page`, stored in that page's user space (`CommentAnnotation`); `on` names
	what it's on: a highlight (or a quoted passage), or a drawing element (a shape, a text box, a stroke). Pure,
	so the host, the copy and the tests share it.

	→ KEY: a pin's place is worked out from what it's on, as that is NOW: `fx`/`fy` are fractions of a highlight's
	  box (from its top-left as the page is read, user-space y up), or of a drawing element's unrotated box (from
	  its top-left, as the drawing editor gives them: `pinSpotAt`), or `t` along a line or stroke. A pin whose
	  target is gone (deleted, or not placed) sits at its own `x`/`y` on its own page, which are kept as they were
	  when it was placed.
	→ KEY: a drawing element's fractions are read in its own frame, which only flips between the page's user space
	  (y up) and the editor's canvas (y down) and turns with the page (`core/coords.ts`), so they mean the same
	  spot on the element whatever the page's or the view's rotation. Worked out here by flipping the element
	  into a y-down frame (`yDown`) and asking the drawing's own `pinWorld`, so a PDF pin on a shape sits exactly
	  where the same pin in a drawing would.
*/

/** Where a new pin goes (a draft's `spot`): a point on a page, what it's on, or text to make a highlight of. */
export interface PdfPinSpot {
	page: PageNumber
	/** The pin's tip in the page's user space. */
	x: number
	y: number
	/** What it's on: a highlight, or a drawing element (absent on the bare page). */
	on?: CommentTarget
	/**
	 * Text selected (the selection pop-up's *Comment*): made a highlight with no colour when the thread's first
	 * message is sent, and the pin goes on it (`commentHighlight`). Nothing is written before.
	 */
	selection?: PdfTextSelection
}

/** Every page's slot and display matrix, index 0 = page 1 (`pdf/view/canvas-elements.ts` `Arrangement`). */
export interface PageArrangement {
	slots: readonly PageSlot[]
	matrices: readonly Matrix[]
}

/** A pin, worked out on its page and in the world (the editor's canvas). */
export interface PlacedPdfPin {
	/** The pin element's id. */
	id: string
	thread: string
	/** The page it's on (its target's page when it's on one). */
	page: PageNumber
	/** Its tip in that page's user space. */
	point: UserPoint
	/** Its tip in the world; null when its page isn't placed (not in the PDF, or not shown). */
	world: DisplayPoint | null
	/** The id of what it's on, when that is there. */
	target?: string
	/** Whether that is a drawing element (the editor outlines it) or a highlight (the page layer draws it). */
	targetKind?: 'element' | 'mark'
	/** That target's world box, for the leader line and emphasis. */
	box?: DisplayBox
}

/** Pins are written with this many decimals in user space: a hundredth of a point. */
const pointDigits = 2
/** Fractions are written with this many decimals, as the drawing writes them. */
const fractionDigits = 4

const round = (value: number, digits: number) => {
	const k = 10 ** digits
	return Math.round(value * k) / k
}
const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** The map from user space (y up) to a y-down frame with no turn: what `yDown` flips an element with. */
const flipY: Matrix = { a: 1, b: 0, c: 0, d: -1, e: 0, f: 0 }

/** Whether an annotation is a comment's pin. */
export const isPin = (a: Annotation): a is CommentAnnotation => a.type === 'comment'

/** Whether an annotation marks text with its lines' rectangles (a highlight, or a quoted passage's anchor). */
const isMark = (a: Annotation): a is Annotation & { quads: UserRect[] } => (a.type === 'highlight' || a.type === 'quote') && Array.isArray((a as { quads?: unknown }).quads) && (a as { quads: unknown[] }).quads.length > 0

/** A drawing element (stroke, shape, text box), as the PDF stores it: anything not a PDF kind (pins are one). */
const isElementAnnotation = (a: Annotation): boolean => !isPdfKind(a)

/** The box around a mark's lines, in user space: left, bottom, right, top. */
export function markBox(quads: readonly UserRect[]): UserRect {
	return [Math.min(...quads.map((q) => Math.min(q[0], q[2]))), Math.min(...quads.map((q) => Math.min(q[1], q[3]))), Math.max(...quads.map((q) => Math.max(q[0], q[2]))), Math.max(...quads.map((q) => Math.max(q[1], q[3])))]
}

/** A drawing element of a page, in a y-down frame of that page's user space (x the same, y negated). */
const yDown = (el: Annotation) => elementToCanvas(el as unknown as DrawingElement, { x: 0, y: 0 }, flipY)

/**
 * @description Where a pin's tip is on its page now: on what it's on, or at its own spot.
 * @param byId - the companion's placed annotations, by id
 * @example pinPoint({ ...pin, on: { id: 'h', fx: 0, fy: 0 } }, byId) // the highlight's top-left, on its page
 */
export function pinPoint(pin: CommentAnnotation, byId: ReadonlyMap<string, Annotation>): { page: PageNumber; point: UserPoint; target?: Annotation } {
	const target = pin.on ? byId.get(pin.on.id) : undefined
	if (!pin.on || !target || target.unplaced) return { page: pin.page, point: { x: pin.x, y: pin.y } }
	if (isMark(target)) {
		const [left, bottom, right, top] = markBox(target.quads)
		const point = { x: left + clamp01(pin.on.fx ?? 0) * (right - left), y: top - clamp01(pin.on.fy ?? 0) * (top - bottom) }
		return { page: target.page, point, target }
	}
	if (!isElementAnnotation(target)) return { page: pin.page, point: { x: pin.x, y: pin.y } }
	const shape = yDown(target)
	const at = pinWorld({ id: pin.id, type: 'comment', x: pin.x, y: -pin.y, w: 0, h: 0, thread: pin.thread, on: pin.on }, (id) => (id === shape.id ? shape : undefined))
	return { page: target.page, point: { x: at.x, y: -at.y }, target }
}

/** A page's slot corner and display matrix, when the page is placed and shown; null otherwise. */
function placed(arrangement: PageArrangement, page: PageNumber): { corner: DisplayPoint; matrix: Matrix } | null {
	const slot = arrangement.slots[page - 1]
	const matrix = arrangement.matrices[page - 1]
	if (!slot || slot.hidden || !matrix) return null
	return { corner: { x: slot.page.x, y: slot.page.y }, matrix }
}

/** A user-space point of a page in the world; null when the page isn't placed. */
export function userToWorld(arrangement: PageArrangement, page: PageNumber, point: UserPoint): DisplayPoint | null {
	const at = placed(arrangement, page)
	if (!at) return null
	const display = applyMatrix(at.matrix, point)
	return { x: at.corner.x + display.x, y: at.corner.y + display.y }
}

/** A world point in a page's user space (beside the page too); null when the page isn't placed. */
export function worldToUser(arrangement: PageArrangement, page: PageNumber, world: DisplayPoint): UserPoint | null {
	const at = placed(arrangement, page)
	if (!at) return null
	return applyMatrix(invertMatrix(at.matrix), { x: world.x - at.corner.x, y: world.y - at.corner.y })
}

/** The shown page whose box holds a world point; null beside the pages. */
export function pageAtWorld(arrangement: PageArrangement, world: DisplayPoint): PageNumber | null {
	const index = arrangement.slots.findIndex((slot) => !slot.hidden && world.x >= slot.page.x && world.x <= slot.page.x + slot.page.w && world.y >= slot.page.y && world.y <= slot.page.y + slot.page.h)
	return index < 0 ? null : index + 1
}

/** A target's world box: a mark's lines, or a drawing element's box as drawn (rotation included). */
function targetBox(arrangement: PageArrangement, target: Annotation): DisplayBox | undefined {
	const at = placed(arrangement, target.page)
	if (!at) return undefined
	if (isMark(target)) {
		const box = rectToDisplay(at.matrix, markBox(target.quads))
		return { x: at.corner.x + box.x, y: at.corner.y + box.y, w: box.w, h: box.h }
	}
	const shown = elementToCanvas(target as unknown as DrawingElement, at.corner, at.matrix)
	const corners = rotatedCorners(shown)
	const xs = corners.map((p) => p.x)
	const ys = corners.map((p) => p.y)
	return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }
}

/** The four corners of an element's box as drawn, turned by its `angle` (degrees clockwise) about its centre. */
function rotatedCorners(el: DrawingElement): DisplayPoint[] {
	const cx = el.x + el.w / 2
	const cy = el.y + el.h / 2
	const turn = ((el.angle ?? 0) * Math.PI) / 180
	const cos = Math.cos(turn)
	const sin = Math.sin(turn)
	return [
		[el.x, el.y],
		[el.x + el.w, el.y],
		[el.x, el.y + el.h],
		[el.x + el.w, el.y + el.h]
	].map(([x, y]) => ({ x: cx + (x - cx) * cos - (y - cy) * sin, y: cy + (x - cx) * sin + (y - cy) * cos }))
}

/**
 * @description Every placed pin of a companion, worked out on its page and in the world, in reading order: by
 *   world height, then left to right; pins whose page isn't shown last.
 */
export function placePdfPins(annotations: readonly Annotation[], arrangement: PageArrangement): PlacedPdfPin[] {
	const byId = new Map(annotations.filter((a) => !a.unplaced).map((a) => [a.id, a]))
	const pins: PlacedPdfPin[] = []
	for (const annotation of annotations) {
		if (!isPin(annotation) || annotation.unplaced) continue
		const { page, point, target } = pinPoint(annotation, byId)
		const pin: PlacedPdfPin = { id: annotation.id, thread: annotation.thread, page, point, world: userToWorld(arrangement, page, point) }
		if (target) {
			pin.target = target.id
			pin.targetKind = isMark(target) ? 'mark' : 'element'
			const box = targetBox(arrangement, target)
			if (box) pin.box = box
		}
		pins.push(pin)
	}
	return pins.sort((a, b) => {
		if (!a.world || !b.world) return a.world ? -1 : b.world ? 1 : a.page - b.page
		return a.world.y - b.world.y || a.world.x - b.world.x
	})
}

/**
 * @description Where the Comment tool's click puts a pin: on the drawing element the editor found under it
 *   (`editorOn`, the topmost: drawing is drawn over the page), else on the topmost highlight there, else on
 *   the bare page; with `bare` (Alt held), always on the bare page. Null beside the pages, where nothing is.
 * @param world - where the click was (the editor's spot on its element, when it found one)
 * @param editorOn - what the editor's `pinSpotAt` put the pin on: a drawing element, with where on it
 */
export function pdfSpotAt(annotations: readonly Annotation[], arrangement: PageArrangement, world: DisplayPoint, editorOn: CommentTarget | undefined, bare: boolean): PdfPinSpot | null {
	const element = !bare && editorOn ? annotations.find((a) => a.id === editorOn.id && !a.unplaced && isElementAnnotation(a)) : undefined
	if (element) {
		const point = worldToUser(arrangement, element.page, world)
		if (point) return { page: element.page, x: round(point.x, pointDigits), y: round(point.y, pointDigits), on: { ...editorOn! } }
	}
	const page = pageAtWorld(arrangement, world)
	if (page === null) return null
	const point = worldToUser(arrangement, page, world)!
	const spot: PdfPinSpot = { page, x: round(point.x, pointDigits), y: round(point.y, pointDigits) }
	const mark = bare ? null : markAt(annotations, page, point)
	if (mark) {
		const [left, bottom, right, top] = markBox(mark.quads)
		spot.on = { id: mark.id, fx: round(right > left ? clamp01((point.x - left) / (right - left)) : 0, fractionDigits), fy: round(top > bottom ? clamp01((top - point.y) / (top - bottom)) : 0, fractionDigits) }
	}
	return spot
}

/**
 * The topmost highlight under a page point, else a comment's highlight there (another comment on commented
 * text); a quoted passage isn't drawn, so it takes no comment.
 */
function markAt(annotations: readonly Annotation[], page: PageNumber, point: UserPoint): HighlightAnnotation | null {
	const shown = highlightAt(annotations, page, point)
	if (shown) return shown
	for (let i = annotations.length - 1; i >= 0; i--) {
		const a = annotations[i]
		if (!isCommentMark(a) || a.page !== page || a.unplaced) continue
		if ((a as HighlightAnnotation).quads.some(([l, b, r, t]) => point.x >= l && point.x <= r && point.y >= b && point.y <= t)) return a as HighlightAnnotation
	}
	return null
}

/**
 * @description The spot for a comment on selected text (or on the highlight clicked): the start of its first
 *   line, carrying the selection to be made a highlight when the thread is written.
 */
export function selectionSpot(selection: PdfTextSelection): PdfPinSpot | null {
	const part = selection.parts[0]
	if (!part?.quads.length) return null
	const [left, , , top] = markBox(part.quads.slice(0, 1))
	return { page: part.page, x: round(left, pointDigits), y: round(top, pointDigits), selection }
}

/**
 * @description The companion with a commented selection made a highlight with no colour (`color: 'none'`) on
 *   each page it runs over, each stamped with the thread (`comment`), and the id of the highlight the pin goes
 *   on: the clicked one, or the first part's. A part that is highlighted exactly already keeps its highlight as
 *   it is (never recoloured); the others become highlights with no colour.
 * @param newId - makes ids for new highlights
 * @param thread - the thread they are made for (they go with its pin: `withoutPin`)
 */
export function commentHighlight(companion: Companion, selection: PdfTextSelection, newId: () => string, thread: string): { companion: Companion; id: string | null } {
	if (selection.highlight) return { companion, id: companion.annotations.some((a) => a.id === selection.highlight!.id) ? selection.highlight.id : null }
	const exact = (part: PdfTextSelection['parts'][number]) =>
		companion.annotations.find((a): a is HighlightAnnotation => a.type === 'highlight' && !a.unplaced && a.page === part.page && !!part.selection && sameNumbers((a as HighlightAnnotation).selection, part.selection))
	const fresh = selection.parts.filter((part) => !exact(part))
	const marked = fresh.length ? markSelection(companion, { ...selection, parts: fresh }, 'none', 'highlight', newId) : { companion, ids: [] }
	if (marked.ids.length) {
		const made = new Set(marked.ids)
		marked.companion = { ...marked.companion, annotations: marked.companion.annotations.map((a) => (made.has(a.id) ? ({ ...a, comment: thread } as Annotation) : a)) }
	}
	const first = selection.parts[0]
	if (!first) return { companion, id: null }
	const existing = exact(first)
	return { companion: marked.companion, id: existing ? existing.id : (marked.ids[0] ?? null) }
}

/** Whether two `selection=` number lists are the same. */
const sameNumbers = (a: readonly number[] | undefined, b: readonly number[]) => !!a && a.length === b.length && a.every((n, i) => n === b[i])

/**
 * @description The pin element for a spot (a new thread, or one placed again).
 * @param map - the page numbering version the page is counted in (the companion's `pageMap`)
 */
export function pinAnnotation(spot: { page: PageNumber; x: number; y: number; on?: CommentTarget }, thread: string, id: string, map: number): CommentAnnotation {
	const pin: CommentAnnotation = { id, type: 'comment', page: spot.page, map, x: round(spot.x, pointDigits), y: round(spot.y, pointDigits), w: 0, h: 0, thread }
	if (spot.on) pin.on = { ...spot.on }
	return pin
}

/** Space between the pages and the gutter, and between the gutter and the pane's edge (CSS px). */
const gutterGap = 24
const edgeGap = 12
/** The narrowest column: a pin and its gap, when there's no room beside the pages. */
const narrowest = 32

/**
 * @description Where the gutter column goes over the editor: beside the pages shown now (on the side the setting
 *   says), as wide as the room left; with no room, a column of pins at the pane's edge, over the pages.
 * @param slots - the pages' slots (their extents: the writing beside them counts as page)
 * @param camera - world to screen: `screen = world * zoom + (x, y)`
 * @param size - the editor's size (CSS px)
 * @returns the column's left edge and width, in the editor's pixels
 */
export function gutterColumn(slots: readonly PageSlot[], camera: { x: number; y: number; zoom: number }, size: { w: number; h: number }, side: 'left' | 'right'): { x: number; width: number } {
	let left = Infinity
	let right = -Infinity
	for (const slot of slots) {
		if (slot.hidden) continue
		const top = slot.extent.y * camera.zoom + camera.y
		const bottom = (slot.extent.y + slot.extent.h) * camera.zoom + camera.y
		if (bottom < 0 || top > size.h) continue
		left = Math.min(left, slot.extent.x * camera.zoom + camera.x)
		right = Math.max(right, (slot.extent.x + slot.extent.w) * camera.zoom + camera.x)
	}
	if (left === Infinity) {
		left = size.w / 2
		right = size.w / 2
	}
	const from = side === 'right' ? Math.max(0, right) + gutterGap : edgeGap
	const width = side === 'right' ? size.w - edgeGap - from : Math.min(size.w, left) - gutterGap - edgeGap
	if (width >= narrowest) return { x: Math.round(from), width: Math.round(width) }
	return { x: side === 'right' ? Math.round(size.w - narrowest) : 0, width: narrowest }
}

/** A world box on screen, as a `Rect` in the editor's pixels. */
export function screenRect(box: DisplayBox, camera: { x: number; y: number; zoom: number }): Rect {
	return { x: box.x * camera.zoom + camera.x, y: box.y * camera.zoom + camera.y, w: box.w * camera.zoom, h: box.h * camera.zoom }
}

/**
 * @description The companion without a thread's pin, and without the highlights with no colour that held it:
 *   those made for the thread on every page its text ran over (`comment`), and the one under the pin, unless
 *   another pin is on it. With no pin they're invisible, and nobody could find them. A pin that couldn't be
 *   placed (`unplaced`) goes too.
 * @returns the companion (the same one when the thread has no pin) and what was taken away, pins first
 */
export function withoutPin(companion: Companion, thread: string): { companion: Companion; removed: Annotation[] } {
	const unplaced = companion.unplaced ?? []
	const ofThread = (a: Annotation): a is CommentAnnotation => isPin(a) && a.thread === thread
	const pins = companion.annotations.filter(ofThread)
	if (!pins.length && !unplaced.some(ofThread)) return { companion, removed: [] }
	const stillOn = new Set(companion.annotations.filter((a): a is CommentAnnotation => isPin(a) && a.thread !== thread && !!a.on).map((pin) => pin.on!.id))
	const under = new Set(pins.flatMap((pin) => (pin.on ? [pin.on.id] : [])))
	const marks = companion.annotations.filter((a) => isCommentMark(a) && ((a as HighlightAnnotation).comment === thread || under.has(a.id)) && !stillOn.has(a.id))
	const gone = new Set([...pins, ...marks].map((a) => a.id))
	// (One on a page since deleted (*Couldn't place*) goes too: invisible there, and listed nowhere.)
	const lost = (a: Annotation) => ofThread(a) || (isCommentMark(a) && (a as HighlightAnnotation).comment === thread)
	return {
		companion: { ...companion, annotations: companion.annotations.filter((a) => !gone.has(a.id)), unplaced: unplaced.filter((a) => !lost(a)) },
		removed: [...pins, ...marks]
	}
}

/**
 * @description The companion with annotations put (back): each replaces one with its id, or joins the end. A
 *   thread's pin replaces any other pin of the same thread, placed or not (a thread has one pin).
 */
export function withAnnotations(companion: Companion, added: readonly Annotation[]): Companion {
	const ids = new Set(added.map((a) => a.id))
	const threads = new Set(added.filter(isPin).map((pin) => pin.thread))
	const replaced = (a: Annotation) => ids.has(a.id) || (isPin(a) && threads.has(a.thread))
	return { ...companion, annotations: [...companion.annotations.filter((a) => !replaced(a)), ...added], unplaced: (companion.unplaced ?? []).filter((a) => !replaced(a)) }
}

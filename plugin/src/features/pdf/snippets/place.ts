import { boundsOfAll, copies, group } from '../../drawings/edit'
import { newId, type DrawingElement } from '../../drawings/model'
import type { DrawingCamera } from '../../drawings/session.svelte'
import type { Snippet } from './model'

/*
	──────────────────────────────
	      Placing a snippet
	──────────────────────────────
	A placed snippet is a COPY of its elements, with new ids (design → Snippets and signatures): editing the
	snippet later never changes pages already signed. The copy is scaled and centred where it was dropped,
	and a text snippet's variables are worked out then (`text.ts`).

	→ KEY: every placed element carries `snippet`, the path of the snippet it came from. *Save a copy*
	  (`write/copy.ts`) reads it to keep or leave out placed snippets as one choice.
	→ KEY: sizes that are lengths scale with it (stroke widths, a pen's size, font sizes, corner radii), so a
	  signature placed at half size looks like the same signature, smaller.
	→ KEY: what's placed is one group, so a signature of five strokes is picked, moved and resized as one.
	→ NOTE: bound settings (`bind`, from a drawing's values) are dropped: the values they read belong to the
	  snippet's note, and a page has none.
*/

/** A world point (the drawing editor's canvas: a PDF's points). */
export interface Point {
	x: number
	y: number
}

/** A world box. */
export interface Box {
	x: number
	y: number
	w: number
	h: number
}

/** What placing needs of a snippet: where it came from, and what it holds. */
export type Placeable = Pick<Snippet, 'path' | 'elements'>

/** Fields that are lengths, scaled with the snippet. */
const lengths = ['strokeWidth', 'size', 'fontSize', 'radius'] as const

/** An element scaled by `scale` about `origin`, its own lengths and points with it. */
function scaled(el: DrawingElement, origin: Point, scale: number): DrawingElement {
	const out: Record<string, unknown> = { ...el, x: origin.x + (el.x - origin.x) * scale, y: origin.y + (el.y - origin.y) * scale, w: el.w * scale, h: el.h * scale }
	for (const key of lengths) if (typeof out[key] === 'number') out[key] = (out[key] as number) * scale
	// Points are relative to (x, y); a stroke's third and fourth values (width 0–1, corner) aren't lengths.
	if (Array.isArray(el.points)) out.points = (el.points as number[][]).map(([px, py, ...rest]) => [px * scale, py * scale, ...rest])
	return out as DrawingElement
}

/**
 * Copies of a snippet's elements, placed on the canvas: new ids (groups and arrows' attachments follow them),
 * scaled, centred on `at`, and each marked with the snippet's path (`snippet`).
 * @param scale - world units per snippet unit (`defaultScale` for a drop or a tap)
 * @param options.text - works out a text's variables (`resolveSnippetText`); texts are kept as written without it
 * @param options.random - for new ids (tests)
 * @returns new elements; `[]` for an empty snippet
 */
export function placeSnippet(snippet: Placeable, at: Point, scale: number, options: { text?: (text: string) => string; random?: () => number } = {}): DrawingElement[] {
	// (The copies' own box: copying routes attached lines again, which can move them.)
	const copied = copies(snippet.elements, 0, 0, options.random)
	const bounds = boundsOfAll(copied)
	if (!bounds) return []
	const origin = { x: bounds.x, y: bounds.y }
	// Its box's top-left goes where centring the scaled box on `at` puts it.
	const dx = at.x - (bounds.w * scale) / 2 - origin.x
	const dy = at.y - (bounds.h * scale) / 2 - origin.y
	const placed = copied.map((el) => {
		const moved = scaled(el, origin, scale)
		const out: Record<string, unknown> = { ...moved, x: moved.x + dx, y: moved.y + dy, snippet: snippet.path }
		delete out.bind
		if (options.text && typeof out.text === 'string') out.text = options.text(out.text)
		return out as DrawingElement
	})
	const together = placed.every((el) => el.groups?.length && el.groups.at(-1) === placed[0].groups?.at(-1))
	return together ? placed : group(placed, new Set(placed.map((el) => el.id)), newId(options.random))
}

/** The scale that fits a snippet into a box (never enlarging past `most`). */
export function fitScale(elements: readonly DrawingElement[], box: { w: number; h: number }, most = Infinity): number {
	const bounds = boundsOfAll(elements)
	if (!bounds || !(bounds.w > 0 || bounds.h > 0)) return 1
	const across = bounds.w > 0 ? box.w / bounds.w : Infinity
	const down = bounds.h > 0 ? box.h / bounds.h : Infinity
	return Math.min(across, down, most)
}

/**
 * The room a dropped snippet gets, in points: about a signature's size on a letter or A4 page (two inches
 * across). A snippet drawn at the drawing view's 100% is far larger than that on a page.
 */
const dropRoom = { w: 144, h: 56 }
/** The size text from a text snippet is placed at, in points: body text on a page. */
const dropFontSize = 11

/**
 * The scale a snippet is placed at when dropped or tapped: a text snippet's largest text at body size; any
 * other snippet shrunk into a signature's room (never enlarged).
 */
export function defaultScale(snippet: Placeable): number {
	const texts = snippet.elements.filter((el) => el.type === 'text')
	const largest = Math.max(0, ...texts.map((el) => (typeof el.fontSize === 'number' ? el.fontSize : 0)))
	if (texts.length === snippet.elements.length && largest > 0) return dropFontSize / largest
	return fitScale(snippet.elements, dropRoom, 1)
}

/**
 * The world point under a pointer, as the editor works it out (`Drawing.svelte`'s `toWorld`).
 * @param canvas - the on-screen box of the editor's canvas (`svg.oxidian-drawing-canvas`)
 */
export function worldAt(camera: DrawingCamera, canvas: { left: number; top: number }, clientX: number, clientY: number): Point {
	return { x: (clientX - canvas.left - camera.x) / camera.zoom, y: (clientY - canvas.top - camera.y) / camera.zoom }
}

/** The world point in the middle of the editor's canvas (where a tapped snippet goes). */
export function viewCentre(camera: DrawingCamera, canvas: { left: number; top: number; width: number; height: number }): Point {
	return worldAt(camera, canvas, canvas.left + canvas.width / 2, canvas.top + canvas.height / 2)
}

/** A text box holding one line, sized for its text (the editor grows it to fit once shown). */
export function textElement(text: string, at: Point, fontSize: number, random?: () => number): DrawingElement {
	return { id: newId(random), type: 'text', x: at.x, y: at.y, w: Math.max(fontSize, text.length * fontSize * 0.56), h: fontSize * 1.4, text, fontSize, stroke: 'default' } as DrawingElement
}

/** The smallest a date is written to fit beside its signature, in points. */
const smallestDate = 7

/** How much of a signing area the signature may take across, leaving the rest for the date. */
const signatureShare = 0.65

/** Under this many points both ways, a dragged area is a click. */
const slimmest = 12
/**
 * When a dragged area is a line and when it's a box, by its short side: up to `line` of its long side it's a line, from
 * `box` it's a box. In between it's partly each, so a drag that drifts a little more never signs at quite another size.
 * Dragged down, it's never a line once it's wide enough to sign in (`line` and `box` in points): and it turns into a box
 * more slowly there, as a signature lies down and the two ways differ far more.
 */
const lying = { line: 0.15, box: 0.2 }
const standing = { line: 0.15, box: 0.5, points: { line: 24, box: 60 } }
/** The most room up from a line a signature signed along it takes, in points: about an inch. */
const aboveLine = 72

/** How far a value is from one to another, 0 to 1. */
const along = (value: number, from: number, to: number) => Math.min(1, Math.max(0, (value - from) / (to - from)))
/** The value a share of the way from one to another. */
const between = (from: number, to: number, share: number) => from + (to - from) * share
/** The size a share of the way from one to another, by equal steps in proportion (a size doubled is as far as one halved). */
const sized = (from: number, to: number, share: number) => from ** (1 - share) * to ** share

/** What signing in an area takes besides the area. */
export interface SignInAreaOptions {
	/** Works out a text signature's variables. */
	text?: (text: string) => string
	/** The page signed on, in world units: what's placed is kept on it. Without one it goes where it falls. */
	page?: Box | null
	/** For new ids (tests). */
	random?: () => number
}

/**
 * *Sign*'s elements for an area the person chose: the signature as large as fits its left part, and the date
 * beside it, or under the signature when there's no room beside it. The date is marked as part of the
 * signature (`snippet`), so *Save a copy* keeps or leaves out both together.
 * @param area - one hardly there is a click: the signature goes there at its default size. One dragged along a line (a
 *   signature line, more or less level) isn't high enough to fill: the signature takes the line's length and stands on
 *   it. One dragged more or less straight down isn't wide enough: the signature takes its height.
 * @param date - the date as written (`resolveSnippetText('{{date}}', …)`); `''` for none
 */
export function signInArea(signature: Placeable, date: string, area: Box, options: SignInAreaOptions = {}): DrawingElement[] {
	const click = Math.max(area.w, area.h) < slimmest
	const placed = click ? signAt(signature, date, { x: area.x + area.w / 2, y: area.y + area.h / 2 }, options) : signAlong(signature, date, area, options)
	return options.page ? keptOn(placed, options.page) : placed
}

/** The signature and the date in an area dragged, as a line, a box or something between (`lying`, `standing`). */
function signAlong(signature: Placeable, date: string, dragged: Box, options: SignInAreaOptions): DrawingElement[] {
	const bounds = boundsOfAll(signature.elements)
	const share = date ? signatureShare : 1
	const lies = dragged.w >= dragged.h
	const level = lies ? along(dragged.h, lying.line * dragged.w, lying.box * dragged.w) : 1
	const foot = dragged.y + dragged.h

	// Straight down: wide enough for the height dragged, within the room a dropped signature gets twice over.
	const proportion = bounds && bounds.h > 0 ? Math.max(1, bounds.w / bounds.h) : 1
	const widened = Math.max(dragged.w, Math.min(2 * dropRoom.w, dragged.h * proportion) / share)
	const upright = along(dragged.w, Math.min(standing.line * dragged.h, standing.points.line), Math.min(standing.box * dragged.h, standing.points.box))
	const area = lies ? dragged : { ...dragged, w: sized(widened, dragged.w, upright) }

	// Along a line: up to an inch above it, or what the page has there.
	const above = options.page ? Math.min(aboveLine, Math.max(slimmest, foot - options.page.y)) : aboveLine
	const pad = Math.min(area.w, area.h) * 0.05 * level
	const across = area.w * share - 2 * pad
	const scale = sized(fitScale(signature.elements, { w: across, h: above }), fitScale(signature.elements, { w: across, h: area.h - 2 * pad }), level)
	const placedW = (bounds?.w ?? 0) * scale
	const placedH = (bounds?.h ?? 0) * scale
	// (Standing on a line; in the middle of a box.)
	const middle = between(foot - placedH / 2, area.y + area.h / 2, level)
	const placed = placeSnippet(signature, { x: area.x + pad + placedW / 2, y: middle }, scale, options)
	if (!date) return placed

	const gap = between(dropFontSize / 2, pad, level)
	const beside = area.x + pad + placedW + gap
	const largest = between(dropFontSize, Math.min(14, Math.max(6, area.h * 0.3)), level)
	// Smaller if that's what it takes to stay beside the signature, as long as it can be read.
	const fitting = largest * Math.min(1, (area.x + area.w - pad - beside) / textElement(date, { x: 0, y: 0 }, largest, options.random).w)
	// (After a line it stays beside the signature whatever: there's nothing under a line to write in.)
	const fits = level < 1 || fitting >= smallestDate
	const dateBox = textElement(date, { x: 0, y: 0 }, fits ? Math.max(smallestDate, fitting) : largest, options.random)
	const at = fits ? { x: beside, y: between(foot - dateBox.h, area.y + area.h / 2 - dateBox.h / 2, level) } : { x: area.x + pad, y: middle + placedH / 2 + pad }
	return [...placed, { ...dateBox, ...at, snippet: signature.path }]
}

/** Elements moved together as little as puts them on a page; one larger than it keeps to its left and top. */
function keptOn(elements: DrawingElement[], page: Box): DrawingElement[] {
	const bounds = boundsOfAll(elements)
	if (!bounds) return elements
	const shift = (at: number, size: number, from: number, room: number) => Math.max(from, Math.min(at, from + room - size)) - at
	const dx = shift(bounds.x, bounds.w, page.x, page.w)
	const dy = shift(bounds.y, bounds.h, page.y, page.h)
	return dx || dy ? elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy })) : elements
}

/** The signature at its default size centred where the person clicked, the date (if any) beside it. */
function signAt(signature: Placeable, date: string, at: Point, options: SignInAreaOptions): DrawingElement[] {
	const placed = placeSnippet(signature, at, defaultScale(signature), options)
	const bounds = boundsOfAll(placed)
	if (!date || !bounds) return placed
	const dateBox = textElement(date, { x: 0, y: 0 }, dropFontSize, options.random)
	return [...placed, { ...dateBox, x: bounds.x + bounds.w + dropFontSize, y: at.y - dateBox.h / 2, snippet: signature.path }]
}

/**
 * A snippet dropped or tapped onto the page: at its default size (`defaultScale`), centred on `at`, its texts'
 * variables worked out.
 * @param text - works out a text's variables (`resolveSnippetText` with the PDF's context)
 */
export function dropSnippet(snippet: Placeable, at: Point, text: (text: string) => string, random?: () => number): DrawingElement[] {
	return placeSnippet(snippet, at, defaultScale(snippet), { text, random })
}

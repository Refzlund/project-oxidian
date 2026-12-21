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

/** Under this many points in a direction, a dragged area is a line in the other (or, in both, a click). */
const slimmest = 12
/** The most room up from a line a signature signed along it takes, in points: about an inch. */
const aboveLine = 72

/**
 * *Sign*'s elements for an area the person chose: the signature as large as fits its left part, and the date
 * beside it, or under the signature when there's no room beside it. The date is marked as part of the
 * signature (`snippet`), so *Save a copy* keeps or leaves out both together.
 * @param area - one hardly there is a click: the signature goes there at its default size. One dragged along a line (a
 *   signature line, level) has no height to fill: the signature takes the line's length and stands on it. One dragged
 *   straight down has no width: the signature takes its height.
 * @param date - the date as written (`resolveSnippetText('{{date}}', …)`); `''` for none
 * @param options.text - works out a text signature's variables
 */
export function signInArea(signature: Placeable, date: string, area: Box, options: { text?: (text: string) => string; random?: () => number } = {}): DrawingElement[] {
	if (Math.max(area.w, area.h) < slimmest) return signAt(signature, date, { x: area.x + area.w / 2, y: area.y + area.h / 2 }, options)
	if (area.h < slimmest) return signOnLine(signature, date, area, options)
	// (Wide enough for the height dragged, within the room a dropped signature gets twice over.)
	if (area.w < slimmest) return signInArea(signature, date, { ...area, w: Math.min(2 * dropRoom.w, area.h * proportion(signature)) / (date ? signatureShare : 1) }, options)
	const pad = Math.min(area.w, area.h) * 0.05
	const room = { w: area.w * (date ? signatureShare : 1) - 2 * pad, h: area.h - 2 * pad }
	const scale = fitScale(signature.elements, room)
	const bounds = boundsOfAll(signature.elements)
	const placedW = (bounds?.w ?? 0) * scale
	const placedH = (bounds?.h ?? 0) * scale
	const placed = placeSnippet(signature, { x: area.x + pad + placedW / 2, y: area.y + area.h / 2 }, scale, options)
	if (!date) return placed

	const beside = area.x + pad + placedW + pad
	const largest = Math.min(14, Math.max(6, area.h * 0.3))
	// Smaller if that's what it takes to stay beside the signature, as long as it can be read.
	const fitting = largest * Math.min(1, (area.x + area.w - pad - beside) / textElement(date, { x: 0, y: 0 }, largest, options.random).w)
	const dateBox = textElement(date, { x: 0, y: 0 }, fitting >= smallestDate ? fitting : largest, options.random)
	const fits = fitting >= smallestDate
	const at = fits ? { x: beside, y: area.y + area.h / 2 - dateBox.h / 2 } : { x: area.x + pad, y: area.y + area.h / 2 + placedH / 2 + pad }
	return [...placed, { ...dateBox, ...at, snippet: signature.path }]
}

/** A signature's width over its height, 1 for one that has no height (a single level stroke). */
function proportion(signature: Placeable): number {
	const bounds = boundsOfAll(signature.elements)
	return bounds && bounds.h > 0 ? Math.max(1, bounds.w / bounds.h) : 1
}

/** The signature along a line the person dragged, in its own proportions with its foot on the line, the date (if any) after it. */
function signOnLine(signature: Placeable, date: string, line: Box, options: { text?: (text: string) => string; random?: () => number }): DrawingElement[] {
	const foot = line.y + line.h
	const scale = fitScale(signature.elements, { w: line.w * (date ? signatureShare : 1), h: aboveLine })
	const bounds = boundsOfAll(signature.elements)
	const w = (bounds?.w ?? 0) * scale
	const h = (bounds?.h ?? 0) * scale
	const placed = placeSnippet(signature, { x: line.x + w / 2, y: foot - h / 2 }, scale, options)
	if (!date) return placed

	const beside = line.x + w + dropFontSize / 2
	const fitting = dropFontSize * Math.min(1, (line.x + line.w - beside) / textElement(date, { x: 0, y: 0 }, dropFontSize, options.random).w)
	const dateBox = textElement(date, { x: 0, y: 0 }, Math.max(smallestDate, fitting), options.random)
	return [...placed, { ...dateBox, x: beside, y: foot - dateBox.h, snippet: signature.path }]
}

/** The signature at its default size centred where the person clicked, the date (if any) beside it. */
function signAt(signature: Placeable, date: string, at: Point, options: { text?: (text: string) => string; random?: () => number }): DrawingElement[] {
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

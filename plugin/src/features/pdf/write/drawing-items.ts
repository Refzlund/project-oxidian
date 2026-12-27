/*
	──────────────────────────────
	   Drawing elements for a copy
	──────────────────────────────
	The drawing engine's elements on PDF pages (pen and highlighter strokes, shapes, lines and arrows, text
	boxes, pictures) as export items (`annotations.ts`) in user space.

	→ KEY: an element is stored in its page's user space (`core/coords.ts`): (x, y) is its unturned box's
	  BOTTOM-left, its points are relative to (x, y) with y up, and `angle` turns it CLOCKWISE (as seen on
	  the page shown without `/Rotate`) around its box's middle. `placer` is the one place that applies this.
	→ NOTE: what a reader's annotation can't hold is said in a note, not dropped silently: a turned text box
	  or picture is written upright, a bent line straight between its points, a rounded rectangle square.
	→ KEY: a colour's opacity (`red/50`) is the item's, so what's under it on the page shows through as in the editor.
	  An item has one opacity, so where two paints meet (a shape's line and its fill, a text on its background) each
	  is mixed with the paper's white instead (`save/light-colours.ts`).
*/

import type { BoxElement, DrawingElement, HeadType, PathElement, StrokeElement } from '@oxidian/drawing/model'
import { leftOutNote } from '../core/left-out'
import type { PageNumber, UserPoint, UserRect } from '../core/types'
import { parseColor } from '../../../shared/colors'
import { cropOf, isCropped } from '../../drawings/crop'
import { isArc, sliceOf } from '../../drawings/ellipse-arc'
import { dashArray } from '../../drawings/line-style'
import { defaultTextSize } from '../../drawings/selection-look'
import { textColorOf } from '../../drawings/text-color'
import { isAutoSized } from '../../drawings/text-size'
import type { CurvedOutline, ExportItem, LineEnd } from './annotations'

/** What mapping elements needs from the caller (the plugin's drawing engine and vault). */
export interface DrawingItemDeps {
	/** A stored colour (a name such as `default` or `red`, or `#rrggbb`) as `#rrggbb`, in the light theme. */
	colour: (stored: string) => string
	/**
	 * A stored FILL as `#rrggbb`: the editor fills a named colour as a light tint of it, so a fill can't be
	 * looked up like a line colour. `colour` when not given.
	 */
	fillColour?: (stored: string) => string
	/**
	 * A pen or highlighter stroke's filled outline(s), in the stroke's OWN frame (the frame of its `points`:
	 * relative to x/y, y up), as `@oxidian/drawing`'s ink outline gives them.
	 */
	strokeOutline: (stroke: StrokeElement) => [number, number][][]
	/** The layers of a stroke drawn in some, from the bottom, each with its own opacity, in the same frame; null for one that is a single outline. */
	strokeShades?: (stroke: StrokeElement) => { outline: [number, number][][]; opacity: number }[] | null
	/** A picture's file (`src`), as PNG or JPEG bytes; undefined when it can't be read. */
	imageBytes?: (src: string) => Promise<Uint8Array | undefined>
	/**
	 * The part of a picture's file an image shows (`cropOf`), as PNG or JPEG bytes with nothing else of it; undefined when it
	 * can't be made. An image that shows a part is never written from `imageBytes`.
	 */
	croppedImage?: (src: string, crop: [number, number, number, number]) => Promise<Uint8Array | undefined>
	/** A text box's or shape label's text as shown, plain (variables worked out: `SaveContext.shownTexts`); `plainText` of it as typed by default. */
	plainText?: (element: BoxElement) => string
	/** A picture (PNG) of an element the copy can't draw itself (a chart, plot, icon, frame, PDF region, quote). */
	picture?: (element: BoxElement) => Promise<Uint8Array | undefined>
}

/** An element pinned to a page. */
export type PlacedElement = DrawingElement & { page: PageNumber }

/** The items an element becomes, and what couldn't be written as it is. */
export interface DrawingItems {
	items: ExportItem[]
	notes: string[]
	/** The one of `notes` that is about a shape's label. */
	labelNote?: string
}

/** The drawing editor's defaults for what an element leaves out. */
const defaults = { stroke: 'default', strokeWidth: 2 }

/** Maps a point of an element's own frame (relative to x/y, y up) to user space, turned by its angle. */
export function placer(el: DrawingElement): (px: number, py: number) => UserPoint {
	const cx = el.x + el.w / 2
	const cy = el.y + el.h / 2
	const turn = ((el.angle ?? 0) * Math.PI) / 180
	const cos = Math.cos(turn)
	const sin = Math.sin(turn)
	return (px, py) => {
		const dx = el.x + px - cx
		const dy = el.y + py - cy
		// Clockwise as seen with y up: (dx, dy) → (dx·cos + dy·sin, −dx·sin + dy·cos).
		return { x: cx + dx * cos + dy * sin, y: cy - dx * sin + dy * cos }
	}
}

/** An element's unturned box in user space. */
const boxOf = (el: DrawingElement): UserRect => [el.x, el.y, el.x + el.w, el.y + el.h]

/** A drawing editor line end as the nearest one PDF's `/LE` has. */
const lineEnds: Record<HeadType, LineEnd> = {
	none: 'None',
	arrow: 'OpenArrow',
	triangle: 'ClosedArrow',
	'triangle-open': 'OpenArrow',
	circle: 'Circle',
	'circle-open': 'Circle',
	diamond: 'Diamond',
	'diamond-open': 'Diamond',
	bar: 'Butt',
	one: 'Butt',
	many: 'None',
	'one-many': 'Butt',
	'zero-one': 'Circle',
	'zero-many': 'Circle'
}

/**
 * An element's line pattern and its ends and corners, as an item has them: the editor's own dashes, since the copy's
 * appearance ends each as the editor does (`annotations.ts`), a dot being next to no dash with round ends.
 */
function lineOf(el: DrawingElement, width: number): { dash?: number[]; square?: true } {
	const dash = dashArray(el.strokeStyle, width, el.strokeEdges)
	return { ...(dash ? { dash } : {}), ...(el.strokeEdges === 'square' ? { square: true as const } : {}) }
}

/** An element's one colour as the copy paints it: solid, its opacity (with the element's own) the item's. */
function faded(el: DrawingElement, stored: string, colour: (stored: string) => string): { colour: string; opacity: { opacity?: number } } {
	const { base, alpha } = parseColor(stored)
	if (alpha >= 100) return { colour: colour(stored), opacity: el.opacity !== undefined ? { opacity: el.opacity } : {} }
	return { colour: colour(base), opacity: { opacity: ((el.opacity ?? 1) * alpha) / 100 } }
}

/** Text with its coloured words' marks taken out (`formatting/extended.ts`), the innermost first. */
function withoutColours(text: string): string {
	const next = text.replace(/~=\{[^\s{}]+\}((?:(?!~=\{)[^])*?)=~/g, '$1')
	return next === text ? text : withoutColours(next)
}

/**
 * Markdown as the plain text a reader shows: emphasis and code marks, heading and quote marks, and the
 * link syntax (`[[Note|shown]]`, `[shown](url)`) taken away, and coloured words' marks (`~={red}words=~`). `{{variables}}` stay as typed: the caller's
 * `plainText` works them out.
 */
export function plainText(markdown: string): string {
	return withoutColours(markdown)
		.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2')
		.replace(/\[\[([^\]]*)\]\]/g, '$1')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/^\s{0,3}(#{1,6}|>)\s+/gm, '')
		.replace(/(\*\*|__|~~|==)(.+?)\1/g, '$2')
		.replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
		.replace(/`([^`]*)`/g, '$1')
}

/** A colour, or nothing for `none` or no colour. */
const paint = (value: string | undefined, colour: (stored: string) => string) => (value && value !== 'none' ? colour(value) : undefined)

/** What an element is called in a note. */
function describe(el: PlacedElement): string {
	const names: Record<string, string> = { stroke: (el as StrokeElement).highlighter ? 'highlighter stroke' : 'pen stroke', text: 'text box', image: 'picture', pdf: 'PDF region' }
	return `Page ${el.page}: a ${names[el.type] ?? el.type}`
}

/** A pen or highlighter stroke: its centre line for `/InkList`, its outline for the appearance. */
function strokeItem(el: StrokeElement & { page: PageNumber }, deps: DrawingItemDeps): ExportItem {
	const place = placer(el)
	const ink = faded(el, el.stroke ?? defaults.stroke, deps.colour)
	const placed = (outline: [number, number][][]) => outline.map((polygon) => polygon.map(([x, y]) => place(x, y)))
	const shades = deps.strokeShades?.(el)
	return {
		kind: 'ink',
		id: el.id,
		page: el.page,
		color: ink.colour,
		outline: placed(deps.strokeOutline(el)),
		...(shades ? { shades: shades.map((shade) => ({ outline: placed(shade.outline), opacity: shade.opacity })) } : {}),
		centre: [el.points.map((p) => place(p[0], p[1]))],
		width: el.size,
		...(el.highlighter ? { highlighter: true } : {}),
		...ink.opacity
	}
}

/**
 * A shape's outline and the item's opacity: none when it has no colour or no width (a sticky note's,
 * `drawings/sticky.ts`: a PDF's `0 w` would be the thinnest line).
 * @param filled - it has a fill too, which the outline's opacity would fade with it
 */
function outlineOf(el: DrawingElement, width: number, filled: boolean, deps: DrawingItemDeps): { stroke?: string; opacity?: number } {
	const stored = el.stroke ?? defaults.stroke
	const own = el.opacity !== undefined ? { opacity: el.opacity } : {}
	if (!stored || stored === 'none' || width <= 0) return own
	if (filled) return { stroke: deps.colour(stored), ...own }
	const ink = faded(el, stored, deps.colour)
	return { stroke: ink.colour, ...ink.opacity }
}

/** A line or arrow, through its points. */
function pathItem(el: PathElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): ExportItem {
	const place = placer(el)
	const width = el.strokeWidth ?? defaults.strokeWidth
	if (el.route && el.route !== 'straight') notes.push(`${describe(el)} is drawn straight between its points (its ${el.route} route isn't kept)`)
	const line = lineOf(el, width)
	if (el.closed) {
		// A closed line is a polygon, filled as a shape is (`drawings/polygon.ts`): never routed, no ends.
		const fill = paint(el.fill, deps.fillColour ?? deps.colour)
		const outline = outlineOf(el, width, !!fill, deps)
		return {
			kind: 'shape',
			id: el.id,
			page: el.page,
			shape: 'polygon',
			rect: boxOf(el),
			points: el.points.map(([x, y]) => place(x, y)),
			width,
			...outline,
			...(fill ? { fill } : {}),
			...line
		}
	}
	const ink = faded(el, el.stroke ?? defaults.stroke, deps.colour)
	return {
		kind: 'line',
		id: el.id,
		page: el.page,
		points: el.points.map(([x, y]) => place(x, y)),
		stroke: ink.colour,
		width,
		ends: [lineEnds[el.startHead ?? 'none'], lineEnds[el.endHead ?? (el.type === 'arrow' ? 'arrow' : 'none')]],
		...line,
		...ink.opacity
	}
}

/** The id of the item a shape's label becomes. */
export const labelId = (shape: string): string => `${shape}-label`

/** How an element written upright is turned where it's seen, for its item. */
const turnOf = (el: DrawingElement): { seenTurned?: number } => (el.angle ? { seenTurned: -el.angle } : {})

/** A text box, or a shape's label: plain text in the box (a label in its middle, upright). */
function textItem(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, label: boolean): ExportItem | undefined {
	const text = (deps.plainText ?? ((e: BoxElement) => plainText(e.text ?? '')))(el)
	if (!text.trim()) return undefined
	const fontSize = el.fontSize ?? defaultTextSize(el)
	let rect = boxOf(el)
	if (label) {
		// The label's lines as typed, centred up and down in the shape. (With more of them it grows from there: `annotations.ts`.)
		const height = Math.min(el.h, text.split('\n').length * fontSize * 1.25)
		const middle = el.y + el.h / 2
		rect = [el.x, middle - height / 2, el.x + el.w, middle + height / 2]
	}
	const fill = label ? undefined : paint(el.fill, deps.fillColour ?? deps.colour)
	// (A label without a colour of its own takes its line's, but not its opacity: `drawings/text-color.ts`.)
	const stored = textColorOf(el) ?? parseColor(el.stroke ?? defaults.stroke).base
	const ink = fill ? undefined : faded(el, stored, deps.colour)
	return {
		kind: 'text',
		id: label ? labelId(el.id) : el.id,
		page: el.page,
		rect,
		text,
		fontSize,
		color: ink?.colour ?? deps.colour(stored),
		align: el.align ?? (label ? 'center' : 'left'),
		// (A text box sized to its text: its lines as written, the box grown to hold them in the copy's font.)
		...(!label && isAutoSized(el) ? { unwrapped: true } : {}),
		...(label ? { label: true } : {}),
		...turnOf(el),
		...(fill ? { fill } : {}),
		...(ink ? ink.opacity : el.opacity !== undefined ? { opacity: el.opacity } : {})
	}
}

/**
 * An ellipse cut to a slice (`drawings/ellipse-arc.ts`) as a `curve` shape's fields, in user space: the wedge
 * through the centre, or with `arcOpen` only the curve, as cubic Béziers of at most a quarter turn each (the
 * standard `4/3·tan(θ/4)` handles), and points along it every 3° or closer for `/Vertices`.
 *
 * → KEY: a slice's angles are the ellipse's parametric angles clockwise from 3 o'clock as SEEN (y down). The
 *   element's frame here is y up (`core/coords.ts` only flips it), so the point at θ is (w/2·(1 + cos θ),
 *   h/2·(1 − sin θ)) from its bottom-left; `placer` then turns it. Both maps are affine, so they carry a Bézier's
 *   control points with it.
 */
function sliceOutline(el: BoxElement): { shape: 'curve'; curve: CurvedOutline; points: UserPoint[] } {
	const place = placer(el)
	const { from, sweep } = sliceOf(el)
	// A point of the unit circle (y down, as seen) in the element's frame, placed in user space.
	const at = (u: number, v: number) => place((el.w / 2) * (1 + u), (el.h / 2) * (1 - v))
	const rad = (degrees: number) => (degrees * Math.PI) / 180
	const onCurve = (degrees: number) => at(Math.cos(rad(degrees)), Math.sin(rad(degrees)))

	const count = Math.ceil(sweep / 90)
	const pieces: CurvedOutline['pieces'] = []
	for (let i = 0; i < count; i++) {
		const a = rad(from + (sweep * i) / count)
		const b = rad(from + (sweep * (i + 1)) / count)
		const k = (4 / 3) * Math.tan((b - a) / 4)
		pieces.push([at(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a)), at(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b)), at(Math.cos(b), Math.sin(b))])
	}
	const steps = Math.max(8, Math.ceil(sweep / 3))
	const along = Array.from({ length: steps + 1 }, (_, i) => onCurve(from + (sweep * i) / steps))

	if (el.arcOpen) return { shape: 'curve', curve: { start: onCurve(from), pieces, closed: false }, points: along }
	const middle = at(0, 0)
	return { shape: 'curve', curve: { start: middle, pieces: [[onCurve(from)], ...pieces], closed: true }, points: [middle, ...along] }
}

/** A rectangle, ellipse or diamond, turned by its angle, with its label. */
function shapeItems(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): DrawingItems {
	const width = el.strokeWidth ?? defaults.strokeWidth
	const fill = paint(el.fill, deps.fillColour ?? deps.colour)
	if (el.type === 'rectangle' && el.radius) notes.push(`${describe(el)} has square corners in the copy`)
	const shape: ExportItem = {
		kind: 'shape',
		id: el.id,
		page: el.page,
		shape: el.type as 'rectangle' | 'ellipse' | 'diamond',
		rect: boxOf(el),
		width,
		// (A slice of an ellipse: its own outline, turned already, `sliceOutline`.)
		...(isArc(el) ? sliceOutline(el) : el.angle ? { angle: -el.angle } : {}),
		...outlineOf(el, width, !!fill, deps),
		...(fill ? { fill } : {}),
		...lineOf(el, width)
	}
	const label = el.text ? textItem(el, deps, true) : undefined
	if (!label) return { items: [shape], notes }
	const labelNote = el.angle ? `${describe(el)}'s text is written upright` : undefined
	return { items: [shape, label], notes: labelNote ? [...notes, labelNote] : notes, ...(labelNote ? { labelNote } : {}) }
}

/** An image's picture: its file, or the part of it that shows. */
async function imageBytes(el: BoxElement, deps: DrawingItemDeps): Promise<Uint8Array | undefined> {
	if (!el.src) return undefined
	return isCropped(el) ? deps.croppedImage?.(el.src, cropOf(el)) : deps.imageBytes?.(el.src)
}

/** A picture: its file, or a picture the caller draws of an element the copy can't draw itself. */
async function pictureItem(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): Promise<ExportItem | undefined> {
	const bytes = el.type === 'image' ? await imageBytes(el, deps) : await deps.picture?.(el)
	if (!bytes) {
		const name = el.type === 'image' && el.src ? ` (${el.src.slice(el.src.lastIndexOf('/') + 1)})` : ''
		notes.push(leftOutNote(`${describe(el)}${name}`, el.type === 'image' ? "its file isn't in the vault, or can't be read" : "the copy can't draw it"))
		return undefined
	}
	if (el.angle) notes.push(`${describe(el)} is written upright`)
	return { kind: 'image', id: el.id, page: el.page, rect: boxOf(el), bytes, ...turnOf(el), ...(el.opacity !== undefined ? { opacity: el.opacity } : {}) }
}

/**
 * The export items one drawing element becomes (a shape with a label becomes two), in user space.
 *
 * @param el - an element from the companion note, in its page's user space
 */
export async function drawingItems(el: PlacedElement, deps: DrawingItemDeps): Promise<DrawingItems> {
	const notes: string[] = []
	const items: (ExportItem | undefined)[] = []
	if (el.type === 'stroke') items.push(strokeItem(el as StrokeElement & { page: PageNumber }, deps))
	else if (el.type === 'line' || el.type === 'arrow') items.push(pathItem(el as PathElement & { page: PageNumber }, deps, notes))
	else {
		const box = el as BoxElement & { page: PageNumber }
		if (box.type === 'rectangle' || box.type === 'ellipse' || box.type === 'diamond') return shapeItems(box, deps, notes)
		else if (box.type === 'text') {
			if (box.angle) notes.push(`${describe(box)} is written upright`)
			items.push(textItem(box, deps, false))
		} else items.push(await pictureItem(box, deps, notes))
	}
	return { items: items.filter((item): item is ExportItem => item !== undefined), notes }
}

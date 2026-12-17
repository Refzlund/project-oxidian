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
*/

import type { BoxElement, DrawingElement, HeadType, PathElement, StrokeElement, StrokeStyle } from '@oxidian/drawing/model'
import type { PageNumber, UserPoint, UserRect } from '../core/types'
import { isArc, sliceOf } from '../../drawings/ellipse-arc'
import { dashArray } from '../../drawings/line-style'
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
	/** A picture's file (`src`), as PNG or JPEG bytes; undefined when it can't be read. */
	imageBytes?: (src: string) => Promise<Uint8Array | undefined>
	/** A text box's or shape label's Markdown as plain text (variables worked out); `plainText` by default. */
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
}

/** The drawing editor's defaults for what an element leaves out. */
const defaults = { stroke: 'default', strokeWidth: 2, fontSize: 20 }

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
 * A line pattern as PDF dashes. The editor draws dots as dashes of 0.1 with round caps. Written with round caps
 * too (`roundCaps`: a slice's or a closed line's appearance, `annotations.ts`), a 0.1 dash draws that same dot;
 * with flat caps it would draw nothing, so a dot becomes a dash as long as the line is wide.
 */
function dashes(style: StrokeStyle | undefined, width: number, roundCaps = false): number[] | undefined {
	const pattern = dashArray(style, width) ?? undefined
	return roundCaps ? pattern : pattern?.map((d) => (d < 1 ? Math.max(1, width) : d))
}

/**
 * Markdown as the plain text a reader shows: emphasis and code marks, heading and quote marks, and the
 * link syntax (`[[Note|shown]]`, `[shown](url)`) taken away. `{{variables}}` stay as typed: the caller's
 * `plainText` works them out.
 */
export function plainText(markdown: string): string {
	return markdown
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
	return {
		kind: 'ink',
		id: el.id,
		page: el.page,
		color: deps.colour(el.stroke ?? defaults.stroke),
		outline: deps.strokeOutline(el).map((polygon) => polygon.map(([x, y]) => place(x, y))),
		centre: [el.points.map((p) => place(p[0], p[1]))],
		width: el.size,
		...(el.highlighter ? { highlighter: true } : {}),
		...(el.opacity !== undefined ? { opacity: el.opacity } : {})
	}
}

/** A line or arrow, through its points. */
function pathItem(el: PathElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): ExportItem {
	const place = placer(el)
	const width = el.strokeWidth ?? defaults.strokeWidth
	if (el.route && el.route !== 'straight') notes.push(`${describe(el)} is drawn straight between its points (its ${el.route} route isn't kept)`)
	const dash = dashes(el.strokeStyle, width, !!el.closed)
	if (el.closed) {
		// A closed line is a polygon, filled as a shape is (`drawings/polygon.ts`): never routed, no ends.
		const stroke = paint(el.stroke ?? defaults.stroke, deps.colour)
		const fill = paint(el.fill, deps.fillColour ?? deps.colour)
		return {
			kind: 'shape',
			id: el.id,
			page: el.page,
			shape: 'polygon',
			rect: boxOf(el),
			points: el.points.map(([x, y]) => place(x, y)),
			width,
			...(stroke && width > 0 ? { stroke } : {}),
			...(fill ? { fill } : {}),
			...(dash ? { dash } : {}),
			...(el.opacity !== undefined ? { opacity: el.opacity } : {})
		}
	}
	return {
		kind: 'line',
		id: el.id,
		page: el.page,
		points: el.points.map(([x, y]) => place(x, y)),
		stroke: deps.colour(el.stroke ?? defaults.stroke),
		width,
		ends: [lineEnds[el.startHead ?? 'none'], lineEnds[el.endHead ?? (el.type === 'arrow' ? 'arrow' : 'none')]],
		...(dash ? { dash } : {}),
		...(el.opacity !== undefined ? { opacity: el.opacity } : {})
	}
}

/** A text box, or a shape's label: plain text in the box (a label in its middle, upright). */
function textItem(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, label: boolean): ExportItem | undefined {
	const text = (deps.plainText ?? ((e: BoxElement) => plainText(e.text ?? '')))(el)
	if (!text.trim()) return undefined
	const fontSize = el.fontSize ?? defaults.fontSize
	let rect = boxOf(el)
	if (label) {
		// The label's lines, centred up and down in the shape (a text item starts at its top).
		const height = Math.min(el.h, text.split('\n').length * fontSize * 1.25)
		const middle = el.y + el.h / 2
		rect = [el.x, middle - height / 2, el.x + el.w, middle + height / 2]
	}
	const color = label ? deps.colour(el.textColor ?? el.stroke ?? defaults.stroke) : deps.colour(el.stroke ?? defaults.stroke)
	const fill = label ? undefined : paint(el.fill, deps.fillColour ?? deps.colour)
	return {
		kind: 'text',
		id: label ? `${el.id}-label` : el.id,
		page: el.page,
		rect,
		text,
		fontSize,
		color,
		align: el.align ?? (label ? 'center' : 'left'),
		// (A text box sized to its text: its lines as written, the box grown to hold them in the copy's font.)
		...(!label && isAutoSized(el) ? { unwrapped: true } : {}),
		...(fill ? { fill } : {}),
		...(el.opacity !== undefined ? { opacity: el.opacity } : {})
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
function shapeItems(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): ExportItem[] {
	const width = el.strokeWidth ?? defaults.strokeWidth
	const dash = dashes(el.strokeStyle, width, isArc(el))
	// (No width is no outline, a sticky note's (`drawings/sticky.ts`): a PDF's `0 w` would be the thinnest line.)
	const stroke = width > 0 ? paint(el.stroke ?? defaults.stroke, deps.colour) : undefined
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
		...(stroke ? { stroke } : {}),
		...(fill ? { fill } : {}),
		...(dash ? { dash } : {}),
		...(el.opacity !== undefined ? { opacity: el.opacity } : {})
	}
	const label = el.text ? textItem(el, deps, true) : undefined
	if (label && el.angle) notes.push(`${describe(el)}'s text is written upright`)
	return label ? [shape, label] : [shape]
}

/** A picture: its file, or a picture the caller draws of an element the copy can't draw itself. */
async function pictureItem(el: BoxElement & { page: PageNumber }, deps: DrawingItemDeps, notes: string[]): Promise<ExportItem | undefined> {
	const bytes = el.type === 'image' ? (el.src ? await deps.imageBytes?.(el.src) : undefined) : await deps.picture?.(el)
	if (!bytes) {
		notes.push(`${describe(el)} is left out: ${el.type === 'image' ? 'its file couldn\'t be read' : 'the copy can\'t draw it'}`)
		return undefined
	}
	if (el.angle) notes.push(`${describe(el)} is written upright`)
	return { kind: 'image', id: el.id, page: el.page, rect: boxOf(el), bytes, ...(el.opacity !== undefined ? { opacity: el.opacity } : {}) }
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
		if (box.type === 'rectangle' || box.type === 'ellipse' || box.type === 'diamond') items.push(...shapeItems(box, deps, notes))
		else if (box.type === 'text') {
			if (box.angle) notes.push(`${describe(box)} is written upright`)
			items.push(textItem(box, deps, false))
		} else items.push(await pictureItem(box, deps, notes))
	}
	return { items: items.filter((item): item is ExportItem => item !== undefined), notes }
}

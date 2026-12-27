import type { DrawingElement } from '@oxidian/drawing/model'
import type { PieceHolders } from '../../drawings/piece-element'
import { isPath, isPiece, isStroke, type PieceElement } from '@oxidian/drawing/model'
import { fillCss, strokeCss } from '../../../shared/colors'
import { highlightCss, type HighlightPaper } from '../../../shared/highlight-colors'
import { isCropped, wholePictureRect } from '../../drawings/crop'
import { arcPathD, isArc } from '../../drawings/ellipse-arc'
import { dashArray, edgeLook } from '../../drawings/line-style'
import { highlighterPaint } from '../../drawings/paper'
import { isInkPicture } from '../../drawings/ink-picture'
import { closedPathD } from '../../drawings/polygon'
import { strokePath } from '../../drawings/pen'
import { isLayered, paintInk } from '../../drawings/stroke-ink'
import { textLook } from '../../drawings/text-color'
import { fittedSize, isAutoSized } from '../../drawings/text-size'
import type { DisplayBox } from '../core/coords'
import type { TextElement } from '../text-values/shown'
import { plainText } from '../write/drawing-items'
import type { PageMarks } from './layers'

/*
	──────────────────────────────
	   A page's marks, as an SVG
	──────────────────────────────
	Draws `PageMarks` (`layers.ts`) over an embedded page: one SVG whose viewBox is the part of the page shown
	(display points), stretched over the picture, so marks stay sharp at any size.

	→ KEY: the SVG carries the paper's theme class (`oxidian-on-paper theme-light|dark`), so named colours and
	  the highlighter's blend follow the page's paper, as they do over the view's pages.
	→ KEY: covers are drawn in the colour of the paper they were made on, under the page's own filter, so in
	  Theme mode a white cover becomes the themed paper exactly as the page around it does.
	→ NOTE: an embed draws drawing elements simply: shapes and lines without routing, line ends as arrows,
	  text boxes as plain text (their values, but no Markdown). The view draws them in full.
*/

const svgNs = 'http://www.w3.org/2000/svg'

/** What the overlay needs besides the marks. */
export interface OverlayOptions {
	/** The part of the page shown (display points): the SVG's viewBox. */
	view: DisplayBox
	/** The page's size as shown (bookmark flags sit at its edge). */
	page: { w: number; h: number }
	/** `oxidian-on-paper theme-light` or `… theme-dark`. */
	paperClass: string
	/** The paper as highlights' palette has it (sepia apart from other light paper); the class's paper without it. */
	highlightPaper?: HighlightPaper
	/** The page's own filter (`url(#…)` or `none`), for covers. */
	filter: string
	/** Where an image element's vault file is shown from; null when it isn't in the vault. */
	imageUrl(src: string): string | null
	/** What a text box or shape label says, its `{{variables}}` and answers worked out; without it, its text as typed. */
	text?(el: TextElement): string
	/**
	 * Hears of each text box that shows a value, whose stored size may be another value's.
	 * @param shown - its text as laid out: as wide as the box, or as its longest line, and as tall as its lines
	 * @param fit - gives the box the size of the text; to be called once that is laid out, and when its size changes
	 */
	fits?(shown: HTMLElement, fit: () => void): void
	/**
	 * Draws a moved part of a page into the divs over its place (`embed/pieces.ts`; `group` holds the one that is
	 * blended). Without it, moved parts are left out (a picture made of the marks alone has none of the PDF).
	 */
	piece?(el: PieceElement, holders: PieceHolders & { group: SVGGElement }): void
	/** Whether a group for the comments system's pins is wanted (then the SVG is made even with no marks). */
	comments?: boolean
}

/** Sets SVG attributes, skipping undefined ones. */
function make<K extends keyof SVGElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string | number | undefined>, parent?: Element): SVGElementTagNameMap[K] {
	const el = doc.createElementNS(svgNs, tag)
	for (const [key, value] of Object.entries(attrs)) if (value !== undefined) el.setAttribute(key, String(value))
	parent?.appendChild(el)
	return el
}

/** The turn about an element's centre, as the editor draws it. */
const turn = (el: DrawingElement) => (el.angle ? `rotate(${el.angle} ${el.x + el.w / 2} ${el.y + el.h / 2})` : undefined)

/** A gentle wave along a line, for squiggly underlines. */
function wave(x: number, y: number, w: number, amplitude: number): string {
	const step = Math.max(2, amplitude * 2)
	let d = `M ${x} ${y}`
	for (let at = x, up = true; at < x + w; at += step, up = !up) d += ` Q ${at + step / 2} ${y + (up ? -amplitude : amplitude)} ${Math.min(at + step, x + w)} ${y}`
	return d
}

/** The paper an overlay's highlights are drawn for: as it's given, else the one its class names. */
const paperIn = (options: Pick<OverlayOptions, 'paperClass' | 'highlightPaper'>): HighlightPaper => options.highlightPaper ?? (/\btheme-dark\b/.test(options.paperClass) ? 'dark' : 'light')

/**
 * The place of a moved part of a page: two divs filling its box, one over the other, as the editor has them
 * (`drawings/DrawingPiece.svelte`): placed by transforms, which aren't rounded, and nothing isolating the blended one.
 */
function pieceHolders(doc: Document, el: PieceElement, parent: SVGGElement): PieceHolders & { group: SVGGElement } {
	const holder = (cls: string) => {
		const group = make(doc, 'g', { transform: turn(el), opacity: el.opacity }, parent)
		const at = make(doc, 'g', { transform: `translate(${el.x} ${el.y})` }, group)
		const object = make(doc, 'foreignObject', { x: 0, y: 0, width: Math.max(1, el.w), height: Math.max(1, el.h), overflow: 'visible' }, at)
		const div = doc.createElement('div')
		div.className = cls
		object.appendChild(div)
		return { group, div }
	}
	const paper = holder('oxidian-drawing-piece-paper')
	return { group: paper.group, paper: paper.div, over: holder('oxidian-drawing-piece-over').div }
}

/** One drawing element (display space). */
function drawElement(doc: Document, el: DrawingElement, parent: SVGGElement, options: OverlayOptions): void {
	if (isPiece(el)) {
		options.piece?.(el, pieceHolders(doc, el, parent))
		return
	}
	// (A highlighter's paint follows the paper, as in the view: its opacity is its fill's, `drawings/paper.ts`.)
	const highlighter = isStroke(el) && el.highlighter ? highlighterPaint(el, paperIn(options)) : null
	const g = make(doc, 'g', { transform: turn(el), opacity: highlighter?.opacity ?? (el.opacity as number | undefined) ?? undefined }, parent)
	const stroke = strokeCss(el.stroke)
	const width = el.strokeWidth ?? 2
	const edges = edgeLook(el)
	const ends = { 'stroke-linecap': edges.cap, 'stroke-linejoin': edges.join }
	const dashes = { 'stroke-dasharray': dashArray(el.strokeStyle, width, el.strokeEdges)?.join(' ') }
	if (isStroke(el)) {
		const points = el.points.map((p) => [el.x + p[0], el.y + p[1], ...p.slice(2)] as typeof p)
		if (isLayered(el)) paintInk(g, { ...el, points })
		else make(doc, 'path', { d: strokePath({ ...el, points }), fill: highlighter?.fill ?? stroke, 'fill-opacity': highlighter?.fillOpacity, class: el.highlighter ? 'is-highlighter' : undefined }, g)
		return
	}
	if (isPath(el) && el.closed) {
		// A closed line: a polygon, filled by the even-odd rule as the editor fills it (`drawings/polygon.ts`).
		const corners = el.points.map((p) => ({ x: el.x + p[0], y: el.y + p[1] }))
		make(doc, 'path', { d: closedPathD(corners), fill: fillCss(el.fill), 'fill-rule': 'evenodd', stroke, 'stroke-width': width, ...ends, ...dashes }, g)
		return
	}
	if (isPath(el)) {
		const points = el.points.map((p) => `${el.x + p[0]},${el.y + p[1]}`).join(' ')
		make(doc, 'polyline', { points, fill: 'none', stroke, 'stroke-width': width, ...ends, ...dashes }, g)
		if (el.type === 'arrow' && el.points.length > 1 && (el.endHead ?? 'arrow') !== 'none') {
			const [a, b] = el.points.slice(-2)
			const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
			const size = 8 + width * 2
			const tip = { x: el.x + b[0], y: el.y + b[1] }
			const side = (s: number) => `${tip.x - size * Math.cos(angle + s)},${tip.y - size * Math.sin(angle + s)}`
			make(doc, 'polyline', { points: `${side(0.5)} ${tip.x},${tip.y} ${side(-0.5)}`, fill: 'none', stroke, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g)
		}
		return
	}
	const box = { x: el.x, y: el.y, width: Math.max(0, el.w), height: Math.max(0, el.h) }
	const paint = { fill: fillCss(el.fill), stroke, 'stroke-width': width, 'stroke-linecap': edges.cap, ...dashes }
	switch (el.type) {
		case 'rectangle': {
			const corner = Math.min(Number(el.radius ?? 0), box.width / 2, box.height / 2)
			make(doc, 'rect', { ...box, rx: corner, ry: corner, ...paint }, g)
			break
		}
		case 'ellipse':
			// A slice: the editor's own outline (`drawings/ellipse-arc.ts`); an arc, only the curve, is never filled.
			if (isArc(el)) {
				const d = arcPathD(el.w, el.h, el.arcFrom ?? 0, el.arcSweep as number, !!el.arcOpen)
				make(doc, 'path', { d, transform: `translate(${el.x} ${el.y})`, ...paint, fill: el.arcOpen ? 'none' : paint.fill, ...ends }, g)
				break
			}
			make(doc, 'ellipse', { cx: el.x + el.w / 2, cy: el.y + el.h / 2, rx: box.width / 2, ry: box.height / 2, ...paint }, g)
			break
		case 'diamond':
			make(doc, 'polygon', { points: `${el.x + el.w / 2},${el.y} ${el.x + el.w},${el.y + el.h / 2} ${el.x + el.w / 2},${el.y + el.h} ${el.x},${el.y + el.h / 2}`, ...paint, ...ends }, g)
			break
		case 'image': {
			const url = typeof el.src === 'string' ? options.imageUrl(el.src) : null
			if (!url) break
			const look = { href: url, preserveAspectRatio: 'none', ...(isInkPicture(el) && { class: 'oxidian-ink-picture' }) }
			if (!isCropped(el)) {
				make(doc, 'image', { ...look, ...box }, g)
				break
			}
			// Cropped: the whole picture where it lies, seen through the box, as in the editor (a nested svg clips to itself).
			const whole = wholePictureRect(el)
			const part = make(doc, 'svg', box, g)
			make(doc, 'image', { ...look, x: whole.x - el.x, y: whole.y - el.y, width: whole.w, height: whole.h }, part)
			break
		}
		default:
			if (el.type !== 'text' && !el.text) {
				make(doc, 'rect', { ...box, ...paint }, g)
				break
			}
	}
	if (typeof el.text === 'string' && el.text.trim()) {
		// A text box sized to its text was measured as the editor renders it (Markdown, maths typeset, its font):
		// its source, shown here, is laid out a line per line, never wrapped or cut at that size.
		const unwrapped = isAutoSized(el)
		const shown = options.text?.(el) ?? el.text
		// One that shows a value may need more lines than its box was made for: it is as tall as they are, as in the view.
		// (A text without one may differ too, its Markdown marks taken away: its box is as the view measured it.)
		const valued = el.type === 'text' && shown !== el.text && shown !== plainText(el.text)
		const object = make(doc, 'foreignObject', { x: el.x, y: el.y, width: Math.max(1, box.width), height: Math.max(1, box.height), ...(unwrapped || valued ? { overflow: 'visible' } : {}) }, g)
		const div = doc.createElement('div')
		div.className = `oxidian-pdf-embed-text is-${el.align ?? (el.type === 'text' ? 'left' : 'center')}${unwrapped ? ' is-auto' : valued ? ' is-tall' : ''}`
		div.style.fontSize = `${el.fontSize ?? (el.type === 'text' ? 20 : 16)}px`
		const look = textLook(el)
		div.style.color = look.css
		if (look.opacity < 1) div.style.opacity = String(look.opacity)
		div.textContent = shown
		object.appendChild(div)
		if (valued) options.fits?.(div, () => fitToText(el, div, object, g))
	}
}

/**
 * Gives a text box the size of its text as laid out, as the view does (`fittedSize`): its top left stays where it is
 * unturned, and a turned one turns about its new middle. Does nothing while it isn't laid out (its embed is hidden).
 */
function fitToText(el: DrawingElement, shown: HTMLElement, object: SVGForeignObjectElement, group: SVGGElement): void {
	if (!shown.offsetHeight) return
	// (A pixel over its width, as the view has it: it is rounded, and the last letter mustn't be cut.)
	const fitted: DrawingElement = { ...el, ...fittedSize(el, { w: shown.offsetWidth + 1, h: shown.offsetHeight }) }
	object.setAttribute('width', String(Math.max(1, fitted.w)))
	object.setAttribute('height', String(Math.max(1, fitted.h)))
	const turned = turn(fitted)
	if (turned) group.setAttribute('transform', turned)
}

/**
 * Draws a page's marks into a new SVG laid over the picture (absolutely placed by CSS).
 * @returns the SVG, or null when there's nothing to draw
 */
export function drawMarks(doc: Document, marks: PageMarks, options: OverlayOptions): SVGSVGElement | null {
	if (!options.comments && !marks.highlights.length && !marks.covers.length && !marks.elements.length && !marks.bookmarks.length) return null
	const { view } = options
	const svg = make(doc, 'svg', { class: `oxidian-pdf-embed-marks ${options.paperClass}`, viewBox: `${view.x} ${view.y} ${view.w} ${view.h}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })

	if (marks.covers.length) {
		const covers = make(doc, 'g', { class: 'oxidian-pdf-embed-covers' }, svg)
		covers.style.filter = options.filter
		for (const cover of marks.covers) make(doc, 'rect', { x: cover.box.x, y: cover.box.y, width: cover.box.w, height: cover.box.h, fill: cover.paper }, covers)
	}

	const drawElements = (elements: readonly DrawingElement[]) => {
		if (!elements.length) return
		const group = make(doc, 'g', { class: 'oxidian-pdf-embed-elements' }, svg)
		for (const el of elements) drawElement(doc, el, group, options)
	}
	// (Highlights go over the parts of pages moved here, whose words they may be on: paper that isn't see-through would
	// hide them.)
	const over = marks.elements.findLastIndex(isPiece) + 1
	drawElements(marks.elements.slice(0, over))

	for (const mark of marks.highlights) {
		const { x, y, w, h } = mark.box
		const colour = strokeCss(mark.color)
		const thick = Math.max(0.75, h * 0.08)
		// (A highlight's box in its paper's highlight palette, as the view draws it: `shared/highlight-colors.ts`.)
		if (mark.style === 'highlight') make(doc, 'rect', { x, y, width: w, height: h, fill: highlightCss(mark.color, paperIn(options)), class: 'oxidian-pdf-embed-highlight' }, svg)
		else if (mark.style === 'underline') make(doc, 'line', { x1: x, y1: y + h, x2: x + w, y2: y + h, stroke: colour, 'stroke-width': thick }, svg)
		else if (mark.style === 'strike') make(doc, 'line', { x1: x, y1: y + h / 2, x2: x + w, y2: y + h / 2, stroke: colour, 'stroke-width': thick }, svg)
		else make(doc, 'path', { d: wave(x, y + h, w, Math.max(1, h * 0.12)), fill: 'none', stroke: colour, 'stroke-width': thick }, svg)
	}

	drawElements(marks.elements.slice(over))

	// A bookmark is a small flag inside the page's edge at its height (`BookmarkMark`), named on hover.
	for (const bookmark of marks.bookmarks) {
		const size = Math.max(8, Math.min(options.page.w, options.page.h) * 0.03)
		// Its top right corner, then a ribbon hanging down from it with a notch cut into its foot.
		const corner = bookmark.edge === 'right' ? { x: Math.min(options.page.w, view.x + view.w), y: bookmark.at } : { x: bookmark.at + size / 2, y: Math.max(0, view.y) }
		const d = `M ${corner.x} ${corner.y} h ${-size} v ${size * 1.4} l ${size / 2} ${-size * 0.4} l ${size / 2} ${size * 0.4} z`
		const flag = make(doc, 'path', { class: 'oxidian-pdf-embed-bookmark', d }, svg)
		make(doc, 'title', {}, flag).textContent = bookmark.name
	}
	if (options.comments) make(doc, 'g', { class: 'oxidian-pdf-embed-comments' }, svg)
	return svg
}

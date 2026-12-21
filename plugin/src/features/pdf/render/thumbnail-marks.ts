import { fillCss, strokeCss } from '../../../shared/colors'
import { highlightBlend, highlightCss, type HighlightPaper } from '../../../shared/highlight-colors'
import { edgeLook } from '../../drawings/line-style'
import type { DrawingElement } from '../../drawings/model'
import type { DisplayBox } from '../core/coords'
import type { MarkLine, PageMarkShape } from './page-marks'

/*
	A page's annotations drawn small, over its thumbnail in the sidebar: highlights as tinted boxes, underlines,
	strikethroughs and squiggles as their lines, cleared areas in their paper colour, areas marked for redaction
	as red outlines, ink as thin outlines (strokes and lines along their points, shapes and text boxes as their
	boxes). A thumbnail only has to show that something is there and where; the editor draws them properly.

	→ NOTE: a line is never thinner than one of the thumbnail's pixels, or a small thumbnail would lose it.
*/

/** A CSS colour (variables included) as the canvas can use it, read from the document's styles. */
function canvasColour(doc: Document, css: string, dark: boolean): string {
	const probe = doc.body.createSpan({ cls: ['oxidian-pdf-probe', 'oxidian-on-paper', dark ? 'theme-dark' : 'theme-light'] })
	probe.style.color = css
	const value = doc.defaultView?.getComputedStyle(probe).color ?? '#888'
	probe.remove()
	return value
}

/** One of the thumbnail's pixels, in the units the context draws in now. */
function onePixel(context: CanvasRenderingContext2D): number {
	const { a, b } = context.getTransform()
	return 1 / (Math.hypot(a, b) || 1)
}

/** An underline's, strikethrough's or squiggle's line along its text, in its colour and the paper's blend. */
function drawLine(context: CanvasRenderingContext2D, line: MarkLine, colour: string): void {
	context.strokeStyle = colour
	context.lineWidth = Math.max(line.width, onePixel(context))
	context.lineCap = context.lineJoin = 'round'
	context.stroke(new Path2D(line.d))
}

/** Areas marked for redaction: a red outline over a faint red fill (the content under them stays readable). */
function drawRedactions(context: CanvasRenderingContext2D, boxes: readonly DisplayBox[], red: string): void {
	context.save()
	context.strokeStyle = context.fillStyle = red
	context.lineWidth = onePixel(context)
	for (const { x, y, w, h } of boxes) {
		context.globalAlpha = 0.25
		context.fillRect(x, y, w, h)
		context.globalAlpha = 1
		context.strokeRect(x, y, w, h)
	}
	context.restore()
}

/**
 * Draws annotations over a thumbnail, in the page's display space (the context already scaled to it).
 * @param filter - the page's look (`url(#…)` or `none`), for cleared areas, which take it as the page does
 * @param paper - the paper under them (`render/paper.ts` `highlightPaperOf`): dark paper (Theme mode in a dark
 *   theme) takes the dark values of named colours, and each paper its own highlight palette
 * @param redactions - the boxes of the page's areas marked for redaction (`redactionMarks`)
 */
export function drawThumbnailMarks(context: CanvasRenderingContext2D, marks: readonly PageMarkShape[], ink: readonly DrawingElement[], filter: string, paper: HighlightPaper, redactions: readonly DisplayBox[] = []): void {
	const dark = paper === 'dark'
	const doc = context.canvas.ownerDocument
	const colours = new Map<string, string>()
	const colour = (css: string) => {
		let found = colours.get(css)
		if (!found) colours.set(css, (found = canvasColour(doc, css, dark)))
		return found
	}
	for (const mark of marks) {
		const { x, y, w, h } = mark.box
		context.save()
		if (mark.kind === 'cover') {
			context.filter = filter
			context.fillStyle = mark.paper
		} else if (mark.line) {
			context.globalCompositeOperation = dark ? 'screen' : 'multiply'
			drawLine(context, mark.line, colour(strokeCss(mark.color)))
			context.restore()
			continue
		} else {
			// A highlight as the view draws it: its paper's highlight palette and blend (`shared/highlight-colors.ts`).
			context.globalCompositeOperation = highlightBlend(paper)
			context.globalAlpha = dark ? 1 : 0.6
			context.fillStyle = colour(highlightCss(mark.color, paper))
		}
		context.fillRect(x, y, w, h)
		context.restore()
	}
	for (const el of ink) {
		context.save()
		context.translate(el.x + el.w / 2, el.y + el.h / 2)
		if (el.angle) context.rotate((el.angle * Math.PI) / 180)
		context.translate(-el.w / 2, -el.h / 2)
		context.strokeStyle = colour(strokeCss(typeof el.stroke === 'string' ? el.stroke : undefined))
		context.lineWidth = Math.max(1, Number((el as { strokeWidth?: unknown }).strokeWidth) || Number((el as { size?: unknown }).size) || 2)
		const edges = edgeLook(el)
		context.lineCap = edges.cap
		context.lineJoin = edges.join
		// (SVG's, which the editor draws with: the canvas's own, 10, would leave a spike on a sharp corner.)
		context.miterLimit = 4
		const points = Array.isArray(el.points) ? (el.points as number[][]) : null
		if (points?.length) {
			context.beginPath()
			points.forEach(([px, py], i) => (i ? context.lineTo(px, py) : context.moveTo(px, py)))
			context.stroke()
		} else {
			const fill = fillCss(typeof el.fill === 'string' ? el.fill : undefined)
			if (fill !== 'none') {
				context.fillStyle = colour(fill)
				context.fillRect(0, 0, el.w, el.h)
			}
			context.strokeRect(0, 0, el.w, el.h)
		}
		context.restore()
	}
	if (redactions.length) drawRedactions(context, redactions, colour('var(--color-red)'))
}

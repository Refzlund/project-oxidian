import { fillCss, strokeCss } from '../../../shared/colors'
import type { DrawingElement } from '../../drawings/model'
import type { PageMarkShape } from './page-marks'

/*
	A page's annotations drawn small, over its thumbnail in the sidebar: highlights as tinted boxes, cleared areas
	in their paper colour, ink as thin outlines (strokes and lines along their points, shapes and text boxes as
	their boxes). A thumbnail only has to show that something is there and where; the editor draws them properly.
*/

/** A CSS colour (variables included) as the canvas can use it, read from the document's styles. */
function canvasColour(doc: Document, css: string, dark: boolean): string {
	const probe = doc.body.createSpan({ cls: ['oxidian-pdf-probe', 'oxidian-on-paper', dark ? 'theme-dark' : 'theme-light'] })
	probe.style.color = css
	const value = doc.defaultView?.getComputedStyle(probe).color ?? '#888'
	probe.remove()
	return value
}

/**
 * Draws annotations over a thumbnail, in the page's display space (the context already scaled to it).
 * @param filter - the page's look (`url(#…)` or `none`), for cleared areas, which take it as the page does
 * @param dark - the paper is dark (Theme mode in a dark theme): named colours take dark values
 */
export function drawThumbnailMarks(context: CanvasRenderingContext2D, marks: readonly PageMarkShape[], ink: readonly DrawingElement[], filter: string, dark: boolean): void {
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
		} else {
			context.globalCompositeOperation = dark ? 'screen' : 'multiply'
			context.globalAlpha = 0.6
			context.fillStyle = colour(strokeCss(mark.color))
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
		context.lineJoin = context.lineCap = 'round'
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
}

import { inkPoint } from '../../drawings/ink'
import { isStroke, type DrawingElement, type StrokeElement } from '../../drawings/model'
import { toDisplay, toUser, type DisplayPoint, type Matrix } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { matchRects, type PageText } from '../render/page-text'
import { pageOfNew } from './canvas-elements'
import type { OpenedPdf } from './opened-pdf.svelte'
import { lineQuads } from './text-selection'

/*
	──────────────────────────────
	      Snap to text lines
	──────────────────────────────
	Design → Pen, highlighter, shapes and text: "with the highlighter pen held straight over text, the stroke
	snaps to the line's height". When a highlighter stroke ends roughly straight along a line of a page's text,
	it becomes a straight stroke through the middle of that line, as thick as the line (as a text highlight's
	box is: `render/page-text.ts` `matchRects`, merged per line). The `pdf.snapToLines` setting turns it off.

	→ KEY: decided in the page's user space, where text lines are level, so a page turned by its `/Rotate` or
	  the view snaps along its text too.
	→ KEY: it happens as the stroke is made (`DrawingHost.created`), which can't wait for a page's text: a page's
	  lines are read ahead when a highlighter press starts on it (`LineBoxes.warm`). A page not read yet keeps
	  the stroke as drawn.
*/

/** How far a stroke may wander from its own middle height, in shares of the line's height. */
const wander = 0.6
/** How far the stroke's middle may be from the line's middle, in shares of the line's height. */
const reach = 0.75
/** The shortest stroke that snaps, in line heights (a dab is left as it is). */
const shortest = 1.5
/** How much of the stroke must lie along the line (its length). */
const along = 0.5

/**
 * The text line a stroke was drawn along: the one whose middle is nearest the stroke's, when the stroke runs
 * mostly along it, is long enough and stays near its own middle height.
 * @param points - the stroke's points, in the page's user space
 * @param lines - the page's text lines (user space)
 * @returns null when it wasn't held straight over a line
 */
export function lineUnder(points: readonly UserPoint[], lines: readonly UserRect[]): UserRect | null {
	if (points.length < 2) return null
	const xs = points.map((p) => p.x)
	const ys = points.map((p) => p.y)
	const left = Math.min(...xs)
	const right = Math.max(...xs)
	const middle = ys.reduce((sum, y) => sum + y, 0) / ys.length

	let best: UserRect | null = null
	let nearest = Infinity
	for (const line of lines) {
		const height = line[3] - line[1]
		const distance = Math.abs(middle - (line[1] + line[3]) / 2)
		if (height <= 0 || distance > height * reach || right - left < height * shortest) continue
		const overlap = Math.min(right, line[2]) - Math.max(left, line[0])
		if (overlap < (right - left) * along || ys.some((y) => Math.abs(y - middle) > height * wander)) continue
		if (distance < nearest) {
			best = line
			nearest = distance
		}
	}
	return best
}

/**
 * A highlighter stroke snapped to the text line it was drawn along: straight through the line's middle, from
 * where it started to where it ended along the line, as thick as the line and even (no pressure or speed).
 * @param stroke - in world units, as the editor made it
 * @param origin - its page's top-left in the world (the page's slot)
 * @param matrix - its page's user-to-display matrix
 * @param lines - its page's text lines (user space)
 * @returns null when it wasn't held straight over a line (it stays as drawn)
 */
export function snappedStroke(stroke: StrokeElement, origin: DisplayPoint, matrix: Matrix, lines: readonly UserRect[]): StrokeElement | null {
	if (stroke.angle) return null
	const user = stroke.points.map(([px, py]) => toUser(matrix, { x: stroke.x + px - origin.x, y: stroke.y + py - origin.y }))
	const line = lineUnder(user, lines)
	if (!line) return null

	// Straight along the line, in the direction it was drawn.
	const middle = (line[1] + line[3]) / 2
	const xs = user.map((p) => p.x)
	const forward = user[user.length - 1].x >= user[0].x
	const [from, to] = forward ? [Math.min(...xs), Math.max(...xs)] : [Math.max(...xs), Math.min(...xs)]
	const ends = [from, to].map((x) => {
		const shown = toDisplay(matrix, { x, y: middle })
		return { x: origin.x + shown.x, y: origin.y + shown.y }
	})
	const x = Math.min(ends[0].x, ends[1].x)
	const y = Math.min(ends[0].y, ends[1].y)

	const snapped: StrokeElement = {
		...stroke,
		x,
		y,
		w: Math.abs(ends[1].x - ends[0].x),
		h: Math.abs(ends[1].y - ends[0].y),
		points: ends.map((p) => inkPoint(p.x - x, p.y - y, 0.5)),
		size: line[3] - line[1],
		widthBy: []
	}
	delete snapped.pressure
	return snapped
}

/** A page's text lines (user space): its runs' rectangles, merged per line. */
export function textLines(text: PageText): UserRect[] {
	return lineQuads(text.runs.flatMap((run) => (run.end > run.start ? matchRects(text, run.start, run.end) : [])))
}

/** Each open PDF's pages' text lines, read ahead so a stroke can snap the moment it's made. */
export class LineBoxes {
	#read = new WeakMap<OpenedPdf, Map<number, UserRect[] | 'reading'>>()

	/** A page's lines when they've been read; null otherwise (and they're read then, for the next stroke). */
	lines(opened: OpenedPdf, page: number): UserRect[] | null {
		const known = this.#pages(opened).get(page)
		if (known === undefined) this.warm(opened, page)
		return Array.isArray(known) ? known : null
	}

	/** Starts reading a page's lines, unless they're read or being read. */
	warm(opened: OpenedPdf, page: number): void {
		const pages = this.#pages(opened)
		if (pages.has(page) || page < 1 || page > opened.geometries.length) return
		pages.set(page, 'reading')
		opened.texts.text(page).then(
			(text) => pages.set(page, textLines(text)),
			(error: unknown) => {
				// (Recovered: strokes on this page stay as drawn, and the next press on it tries again.)
				pages.delete(page)
				console.error(`[Oxidian] PDFs: page ${page}'s text could not be read for snapping to its lines`, error)
			}
		)
	}

	/**
	 * A new element, snapped to the text line under it when it's a highlighter stroke held straight over one
	 * whose page's lines are read; else the element itself.
	 */
	snap(opened: OpenedPdf | null, el: DrawingElement): DrawingElement {
		if (!opened || !isStroke(el) || !el.highlighter) return el
		const page = pageOfNew(el, opened.arrangement.slots)
		const slot = page ? opened.arrangement.slots[page - 1]?.page : undefined
		const matrix = page ? opened.arrangement.matrices[page - 1] : undefined
		const lines = page && slot && matrix ? this.lines(opened, page) : null
		return (slot && matrix && lines && snappedStroke(el, slot, matrix, lines)) || el
	}

	#pages(opened: OpenedPdf): Map<number, UserRect[] | 'reading'> {
		let pages = this.#read.get(opened)
		if (!pages) this.#read.set(opened, (pages = new Map()))
		return pages
	}
}

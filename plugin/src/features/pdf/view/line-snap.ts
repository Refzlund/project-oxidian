import { inkPoint } from '../../drawings/ink'
import type { StrokeElement } from '../../drawings/model'
import type { PdfSettings } from '../../../settings/settings'
import { toDisplay, toUser, type DisplayPoint, type Matrix } from '../core/coords'
import type { UserPoint, UserRect } from '../core/types'
import { matchRects, type PageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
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

	→ KEY: decided in the page's user space, turned so the text's lines are level: each run's own direction
	  (`wayOf`) puts it with the page's other lines running that way (`textLines`). So a page turned by the
	  view, or by its `/Rotate` (often there because its text is drawn sideways: a landscape table, a scan
	  turned upright), snaps along its text.
	→ KEY: it happens as the pen lifts (`DrawingHost.drawn`, never for pastes, duplicates or inserts), which
	  can't wait for a page's text: a page's lines are read ahead when a highlighter press starts on it
	  (`LineBoxes.warm`). A page not read yet keeps the stroke as drawn.
*/

/** How far a stroke may wander from its own middle height, in shares of the line's height. */
const wander = 0.6
/** How far the stroke's middle may be from the line's middle, in shares of the line's height. */
const reach = 0.75
/** The shortest stroke that snaps, in line heights (a dab is left as it is). */
const shortest = 1.5
/** How much of the stroke must lie along the line (its length). */
const along = 0.5

/** Quarter turns anticlockwise from left to right: the way a run of text runs in user space (y up). */
type Way = 0 | 1 | 2 | 3

/** A page's text lines that run one way, in user space turned back by that way so they run left to right. */
export interface LinesOneWay {
	way: Way
	/** The lines' boxes, in the turned space (`level`). */
	lines: UserRect[]
}

/** The way a run of text runs: its baseline's direction (`transform`'s first column), to the nearest quarter turn. */
export function wayOf(item: Pick<TextItem, 'transform'>): Way {
	const [a, b] = item.transform
	return ((((Math.round(Math.atan2(b, a) / (Math.PI / 2)) % 4) + 4) % 4) as Way)
}

/** A user-space point turned back by a way (clockwise, `way` quarter turns), so text running that way runs left to right. */
export function level(way: Way, { x, y }: UserPoint): UserPoint {
	if (way === 1) return { x: y, y: -x }
	if (way === 2) return { x: -x, y: -y }
	if (way === 3) return { x: -y, y: x }
	return { x, y }
}

/** A point `level` turned, turned forward again into user space. */
const unlevel = (way: Way, point: UserPoint) => level(((4 - way) % 4) as Way, point)

/** A user-space rectangle turned back by a way (`level`): still upright, as it's turned by quarter turns. */
function levelRect(way: Way, [x1, y1, x2, y2]: UserRect): UserRect {
	const a = level(way, { x: x1, y: y1 })
	const b = level(way, { x: x2, y: y2 })
	return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)]
}

/**
 * The text line a stroke was drawn along: the one whose middle is nearest the stroke's, when the stroke runs
 * mostly along it, is long enough and stays near its own middle height.
 * @param points - the stroke's points, in the page's user space turned as `lines` are
 * @param lines - text lines running left to right (user space, turned: `level`)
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
 * @param ways - its page's text lines, by the way they run (`textLines`)
 * @returns null when it wasn't held straight over a line (it stays as drawn)
 */
export function snappedStroke(stroke: StrokeElement, origin: DisplayPoint, matrix: Matrix, ways: readonly LinesOneWay[]): StrokeElement | null {
	if (stroke.angle) return null
	const user = stroke.points.map(([px, py]) => toUser(matrix, { x: stroke.x + px - origin.x, y: stroke.y + py - origin.y }))
	// (Text running two ways a stroke could lie along both can't be: held straight along one line, it runs
	// across the other way's lines. The first way it lies along is its.)
	const under = ways
		.map(({ way, lines }) => {
			const levelled = user.map((p) => level(way, p))
			const line = lineUnder(levelled, lines)
			return line && { way, levelled, line }
		})
		.find((found) => found !== null)
	if (!under) return null
	const { way, levelled, line } = under

	// Straight along the line, in the direction it was drawn.
	const middle = (line[1] + line[3]) / 2
	const xs = levelled.map((p) => p.x)
	const forward = levelled[levelled.length - 1].x >= levelled[0].x
	const [from, to] = forward ? [Math.min(...xs), Math.max(...xs)] : [Math.max(...xs), Math.min(...xs)]
	const ends = [from, to].map((x) => {
		const shown = toDisplay(matrix, unlevel(way, { x, y: middle }))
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

/**
 * A page's text lines: its runs' rectangles merged per line, apart for each way the text runs (`wayOf`), each in
 * user space turned so its lines are level (`level`).
 */
export function textLines(text: PageText): LinesOneWay[] {
	const byWay = new Map<Way, UserRect[]>()
	for (const run of text.runs) {
		if (run.end <= run.start) continue
		const way = wayOf(run.item)
		const rects = byWay.get(way) ?? []
		byWay.set(way, rects)
		rects.push(...matchRects(text, run.start, run.end).map((rect) => levelRect(way, rect)))
	}
	return [...byWay].map(([way, rects]) => ({ way, lines: lineQuads(rects) }))
}

/**
 * A stroke the pen drew on a PDF (`DrawingHost.drawn`), as the PDF keeps it: snapped to the text line under it
 * (`LineBoxes.snap`) while *Snap the highlighter to text lines* is on; else as drawn.
 */
export function drawnStroke(settings: Pick<PdfSettings, 'snapToLines'>, boxes: LineBoxes, opened: OpenedPdf | null, stroke: StrokeElement): StrokeElement {
	return settings.snapToLines ? boxes.snap(opened, stroke) : stroke
}

/** Each open PDF's pages' text lines, read ahead so a stroke can snap the moment it's made. */
export class LineBoxes {
	#read = new WeakMap<OpenedPdf, Map<number, LinesOneWay[] | 'reading'>>()

	/** A page's lines when they've been read; null otherwise (and they're read then, for the next stroke). */
	lines(opened: OpenedPdf, page: number): LinesOneWay[] | null {
		const known = this.#pages(opened).get(page)
		if (known === undefined) this.warm(opened, page)
		return Array.isArray(known) ? known : null
	}

	/** Forgets a page's lines: its words were recognised, and they're read again for the next stroke. */
	forget(opened: OpenedPdf, page: number): void {
		this.#pages(opened).delete(page)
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
	 * A stroke drawn, snapped to the text line under it when it's a highlighter stroke held straight over one
	 * whose page's lines are read; else the stroke itself.
	 */
	snap(opened: OpenedPdf | null, el: StrokeElement): StrokeElement {
		if (!opened || !el.highlighter) return el
		const page = pageOfNew(el, opened.arrangement.slots)
		const slot = page ? opened.arrangement.slots[page - 1]?.page : undefined
		const matrix = page ? opened.arrangement.matrices[page - 1] : undefined
		const lines = page && slot && matrix ? this.lines(opened, page) : null
		return (slot && matrix && lines && snappedStroke(el, slot, matrix, lines)) || el
	}

	/** An open PDF's pages' lines, read or being read, by page number (made on first asking). */
	#pages(opened: OpenedPdf): Map<number, LinesOneWay[] | 'reading'> {
		let pages = this.#read.get(opened)
		if (!pages) this.#read.set(opened, (pages = new Map()))
		return pages
	}
}

import { describe, expect, test } from 'bun:test'
import type { StrokeElement } from '../../drawings/model'
import { displayMatrix } from '../core/coords'
import type { PageGeometry } from '../core/types'
import { pageText } from '../render/page-text'
import type { TextItem } from '../render/pdfjs-types'
import { drawnStroke, LineBoxes, lineUnder, snappedStroke, textLines, wayOf } from './line-snap'
import type { OpenedPdf } from './opened-pdf.svelte'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A horizontal run at (x, y), 12 pt type, 6 pt per character. */
const run = (str: string, x: number, y: number, hasEOL = false): TextItem => ({ str, dir: 'ltr', transform: [12, 0, 0, 12, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL })

/** A font whose glyphs reach a quarter of its size below the baseline and its whole size above (`runBox`). */
const styles = { f: { ascent: 1, descent: -0.25 } }

/** Two lines of 12 pt text: their boxes run from 3 pt below the baseline to the type's top (15 pt tall). */
const page = pageText({ items: [run('The importance of being', 72, 700), run(' earnest', 210, 700, true), run('is a test sentence.', 72, 680, true)], styles })
const ways = textLines(page)
const lines = ways[0].lines

/** A run drawn sideways, its baseline running up the page from (x, y): as a page turned by its `/Rotate 90` has it. */
const upRun = (str: string, x: number, y: number): TextItem => ({ str, dir: 'ltr', transform: [0, 12, -12, 0, x, y], width: str.length * 6, height: 12, fontName: 'f', hasEOL: true })

/** Three lines of sideways text (a landscape table, a scan turned upright), at user x 100, 120 and 140. */
const sideways = pageText({ items: [upRun('The first line of a landscape page', 100, 280), upRun('and the second line, as long as it', 120, 280), upRun('and a third line to close the page', 140, 280)], styles })

/** A highlighter stroke through world points, made as the editor makes one (points relative to its box). */
function stroke(points: [number, number][], extra: Partial<StrokeElement> = {}): StrokeElement {
	const x = Math.min(...points.map((p) => p[0]))
	const y = Math.min(...points.map((p) => p[1]))
	return {
		id: 's1',
		type: 'stroke',
		x,
		y,
		w: Math.max(...points.map((p) => p[0])) - x,
		h: Math.max(...points.map((p) => p[1])) - y,
		points: points.map(([px, py]) => [px - x, py - y, 0.7]),
		size: 16,
		stroke: 'yellow',
		highlighter: true,
		pressure: true,
		widthBy: ['pressure'],
		opacity: 0.35,
		...extra
	}
}

describe('text lines', () => {
	test('a page’s runs merge into one box per line, as tall as a text highlight', () => {
		expect(ways).toEqual([
			{
				way: 0,
				lines: [
					[72, 697, 258, 712],
					[72, 677, 186, 692]
				]
			}
		])
	})

	test('text drawn sideways: one line per run, in space turned so they run left to right', () => {
		expect(wayOf(upRun('x', 0, 0))).toBe(1)
		expect(wayOf({ transform: [-12, 0, 0, -12, 0, 0] })).toBe(2)
		expect(wayOf({ transform: [0, -12, 12, 0, 0, 0] })).toBe(3)
		// Turned back a quarter, user (x, y) is (y, −x): each run's box, 3 pt below its baseline to 12 above.
		expect(textLines(sideways)).toEqual([
			{
				way: 1,
				lines: [
					[280, -103, 484, -88],
					[280, -123, 484, -108],
					[280, -143, 484, -128]
				]
			}
		])
	})
})

describe('lineUnder', () => {
	const along = (y: number, wobble = 0, from = 80, to = 200): { x: number; y: number }[] => Array.from({ length: 13 }, (_, i) => ({ x: from + ((to - from) * i) / 12, y: y + (i % 2 ? wobble : -wobble) }))

	test('a stroke held roughly straight over a line is that line’s', () => {
		expect(lineUnder(along(704, 3), lines)).toEqual(lines[0])
		expect(lineUnder(along(685), lines)).toEqual(lines[1])
	})

	test('too wobbly, too short, off the text, or between lines: not snapped', () => {
		// Wobbling 10 pt each way on a 15 pt line.
		expect(lineUnder(along(704, 10), lines)).toBeNull()
		// 20 pt long: shorter than one and a half line heights.
		expect(lineUnder(along(704, 0, 80, 100), lines)).toBeNull()
		// Mostly right of the line's end (258).
		expect(lineUnder(along(704, 0, 240, 400), lines)).toBeNull()
		// Far below both lines.
		expect(lineUnder(along(600), lines)).toBeNull()
		expect(lineUnder([{ x: 80, y: 704 }], lines)).toBeNull()
	})

	test('of two lines near it, the one whose middle is nearest', () => {
		// The lines' middles are 704.5 and 684.5.
		expect(lineUnder(along(697), lines)).toEqual(lines[0])
		expect(lineUnder(along(692), lines)).toEqual(lines[1])
	})
})

describe('snappedStroke', () => {
	test('straight through the line’s middle, as thick as the line, even, in the direction drawn', () => {
		const matrix = displayMatrix(letter)
		// World = page 1's display space (its slot at the origin): user y 704 is shown at 792 − 704 = 88.
		const drawn = stroke([
			[200, 86],
			[150, 90],
			[90, 87]
		])
		const snapped = snappedStroke(drawn, { x: 0, y: 0 }, matrix, ways)!
		// The line's middle is user y 704.5: shown at 87.5.
		expect(snapped).toMatchObject({ id: 's1', x: 90, y: 87.5, w: 110, h: 0, size: 15, widthBy: [], highlighter: true, opacity: 0.35, stroke: 'yellow' })
		expect(snapped.points).toEqual([
			[110, 0, 0.5],
			[0, 0, 0.5]
		])
		expect(snapped.pressure).toBeUndefined()
	})

	test('on a page turned a quarter, along its text: upright on screen', () => {
		const turned: PageGeometry = { ...letter, rotate: 90 }
		const matrix = displayMatrix(turned)
		// Turned clockwise, user (x, y) is shown at (y, x) from the shown top-left: the line runs down the screen.
		const drawn = stroke([
			[703, 90],
			[705, 150],
			[704, 200]
		])
		const snapped = snappedStroke(drawn, { x: 0, y: 0 }, matrix, ways)!
		expect(snapped).toMatchObject({ x: 704.5, y: 90, w: 0, h: 110, size: 15 })
	})

	test('a stroke not over a line, or turned, stays as drawn', () => {
		const matrix = displayMatrix(letter)
		expect(snappedStroke(stroke([[90, 300], [200, 300]]), { x: 0, y: 0 }, matrix, ways)).toBeNull()
		expect(snappedStroke(stroke([[90, 88], [200, 88]], { angle: 10 }), { x: 0, y: 0 }, matrix, ways)).toBeNull()
	})

	test('on a page whose /Rotate turns sideways text upright: along its middle line, level on screen', () => {
		const turned: PageGeometry = { ...letter, rotate: 90 }
		const matrix = displayMatrix(turned)
		// User (x, y) is shown at (y, x): the middle line (user x 120, its box 108 to 123) runs across the screen
		// at 108 to 123 down, its middle at 115.5.
		const drawn = stroke([
			[300, 114],
			[360, 117],
			[420, 113]
		])
		const snapped = snappedStroke(drawn, { x: 0, y: 0 }, matrix, textLines(sideways))!
		expect(snapped).toMatchObject({ x: 300, y: 115.5, w: 120, h: 0, size: 15 })
		expect(snapped.points).toEqual([
			[0, 0, 0.5],
			[120, 0, 0.5]
		])
		// Drawn down the screen, across the lines: not along any of them.
		expect(snappedStroke(stroke([[350, 90], [352, 150], [351, 200]]), { x: 0, y: 0 }, matrix, textLines(sideways))).toBeNull()
	})
})

describe('LineBoxes', () => {
	/** One letter page whose slot is 20 pt in from the world's origin, its text read when asked. */
	function opened(reads: number[] = []) {
		return {
			geometries: [letter],
			arrangement: { slots: [{ page: { x: 20, y: 20, w: 612, h: 792 }, extent: { x: 20, y: 20, w: 612, h: 792 } }], matrices: [displayMatrix(letter)] },
			texts: {
				text: async (n: number) => {
					reads.push(n)
					return page
				}
			}
		} as unknown as OpenedPdf
	}
	const onLine = stroke([
		[110, 108],
		[220, 107]
	])

	test('a stroke on a page whose lines are read snaps; the first is read for the next one', async () => {
		const reads: number[] = []
		const pdf = opened(reads)
		const boxes = new LineBoxes()
		expect(boxes.snap(pdf, onLine)).toBe(onLine)
		await Promise.resolve()
		await Promise.resolve()
		const snapped = boxes.snap(pdf, onLine) as StrokeElement
		expect(snapped).toMatchObject({ y: 107.5, size: 15, h: 0 })
		// Read once.
		expect(reads).toEqual([1])
	})

	test('read ahead (a press), the first stroke snaps; anything but a highlighter stroke is left alone', async () => {
		const pdf = opened()
		const boxes = new LineBoxes()
		boxes.warm(pdf, 1)
		boxes.warm(pdf, 5)
		await Promise.resolve()
		await Promise.resolve()
		expect((boxes.snap(pdf, onLine) as StrokeElement).size).toBe(15)
		const pen = { ...onLine, highlighter: undefined }
		expect(boxes.snap(pdf, pen)).toBe(pen)
		expect(boxes.snap(null, onLine)).toBe(onLine)
	})

	test('a stroke drawn snaps only while *Snap the highlighter to text lines* is on', async () => {
		const pdf = opened()
		const boxes = new LineBoxes()
		boxes.warm(pdf, 1)
		await Promise.resolve()
		await Promise.resolve()
		expect(drawnStroke({ snapToLines: false }, boxes, pdf, onLine)).toBe(onLine)
		expect(drawnStroke({ snapToLines: true }, boxes, pdf, onLine)).toMatchObject({ y: 107.5, size: 15, h: 0 })
	})
})

import { describe, expect, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import type { PageSlot } from '../core/layout'
import type { Annotation, PageGeometry, RedactionAnnotation } from '../core/types'
import { areaAt, areaOnPage, coverAt, coversTouched, redactionLook, redactionsFromSelection } from './area-marks'
import type { PdfTextSelection } from './text-selection'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** Two letter pages in a column, 16 pt apart: page 1 at the world's origin, page 2 below it. */
const slot = (y: number, w = 612, h = 792): PageSlot => ({ page: { x: 0, y, w, h }, extent: { x: 0, y, w, h } })
const slots = [slot(0), slot(808)]
const matrices = [displayMatrix(letter), displayMatrix(letter)]

describe('areaOnPage', () => {
	test("a drag on a page is a rectangle in that page's user space, y up", () => {
		expect(areaOnPage({ x: 72, y: 92 }, { x: 300, y: 152 }, slots, matrices)).toEqual({ page: 1, rect: [72, 640, 300, 700] })
		// Dragged up and to the left: the same rectangle.
		expect(areaOnPage({ x: 300, y: 152 }, { x: 72, y: 92 }, slots, matrices)).toEqual({ page: 1, rect: [72, 640, 300, 700] })
	})

	test('it belongs to the page the drag started on and is clipped to it', () => {
		// From page 2 up across the gap into page 1: page 2's part only.
		expect(areaOnPage({ x: 100, y: 900 }, { x: 200, y: 700 }, slots, matrices)).toEqual({ page: 2, rect: [100, 700, 200, 792] })
		// Started in the gap, ended on page 2: page 2.
		expect(areaOnPage({ x: 100, y: 800 }, { x: 200, y: 900 }, slots, matrices)).toEqual({ page: 2, rect: [100, 700, 200, 792] })
	})

	test('beside every page, or nothing of it on its page: no area', () => {
		expect(areaOnPage({ x: 700, y: 10 }, { x: 800, y: 90 }, slots, matrices)).toBeNull()
		expect(areaOnPage({ x: 612, y: 10 }, { x: 640, y: 90 }, slots, matrices)).toBeNull()
	})

	test('on a page turned a quarter, the rectangle is in the page’s own (unturned) user space', () => {
		const turned: PageGeometry = { ...letter, rotate: 90 }
		// Shown 792 wide and 612 high.
		const area = areaOnPage({ x: 10, y: 20 }, { x: 110, y: 70 }, [slot(0, 792, 612)], [displayMatrix(turned)])
		// The shown top-left corner of a page turned clockwise is the user space's bottom-left (0, 0).
		expect(area).toEqual({ page: 1, rect: [20, 10, 70, 110] })
	})

	test('rounded to a hundredth of a point', () => {
		expect(areaOnPage({ x: 10.123456, y: 10 }, { x: 20.987654, y: 20 }, slots, matrices)?.rect).toEqual([10.12, 772, 20.99, 782])
	})
})

describe('areaAt', () => {
	const cover = (id: string, rect: [number, number, number, number], extra: Partial<Annotation> = {}) => ({ id, type: 'cover', page: 1, map: 0, rect, paper: '#ffffff', ...extra }) as Annotation
	const mark = (id: string, rects: [number, number, number, number][]) => ({ id, type: 'redaction', page: 1, map: 0, rects }) as Annotation

	test('the topmost of overlapping cleared areas; nothing outside them', () => {
		const annotations = [cover('c1', [0, 0, 100, 100]), cover('c2', [50, 50, 150, 150])]
		expect(areaAt(annotations, 1, { x: 60, y: 60 })?.id).toBe('c2')
		expect(areaAt(annotations, 1, { x: 10, y: 10 })?.id).toBe('c1')
		expect(areaAt(annotations, 1, { x: 200, y: 200 })).toBeNull()
		expect(areaAt(annotations, 2, { x: 10, y: 10 })).toBeNull()
	})

	test('a redaction mark over a cleared area is found first (it is drawn over it), any of its rectangles', () => {
		const annotations = [mark('r1', [[0, 0, 20, 20], [40, 40, 60, 60]]), cover('c1', [0, 0, 100, 100])]
		expect(areaAt(annotations, 1, { x: 50, y: 50 })?.id).toBe('r1')
		expect(areaAt(annotations, 1, { x: 30, y: 30 })?.id).toBe('c1')
	})

	test('ones that are not placed are not there', () => {
		const annotations = [cover('c1', [0, 0, 100, 100], { unplaced: 'not-found' })]
		expect(areaAt(annotations, 1, { x: 10, y: 10 })).toBeNull()
		expect(coverAt(annotations, 1, { x: 10, y: 10 })).toBeNull()
	})

	test('coverAt finds only cleared areas', () => {
		const annotations = [cover('c1', [0, 0, 100, 100]), mark('r1', [[0, 0, 20, 20]])]
		expect(coverAt(annotations, 1, { x: 10, y: 10 })?.id).toBe('c1')
	})
})

describe('coversTouched (Select’s marquee)', () => {
	const cover = (id: string, page: number, rect: [number, number, number, number], extra: Partial<Annotation> = {}) => ({ id, type: 'cover', page, map: 0, rect, paper: '#ffffff', ...extra }) as Annotation
	/** Page 1 at the world's origin and page 2 at y 1000, user space taken as world space (y down here). */
	const worldBox = (page: number, [left, bottom, right, top]: [number, number, number, number]) => (page > 2 ? null : { x: left, y: bottom + (page - 1) * 1000, w: right - left, h: top - bottom })

	test('what it touches, not only what is wholly in it, on any page; never a redaction mark or an unplaced area', () => {
		const annotations = [
			cover('inside', 1, [10, 10, 50, 50]),
			cover('crossed', 1, [90, 90, 200, 200]),
			cover('outside', 1, [300, 300, 400, 400]),
			cover('page 2', 2, [10, 10, 50, 50]),
			cover('unplaced', 1, [10, 10, 50, 50], { unplaced: 'not-found' }),
			cover('no page', 3, [10, 10, 50, 50]),
			{ id: 'redaction', type: 'redaction', page: 1, map: 0, rects: [[10, 10, 50, 50]] } as Annotation
		]
		const ids = (box: { x: number; y: number; w: number; h: number }) => coversTouched(annotations, box, worldBox).map((a) => a.id)
		expect(ids({ x: 0, y: 0, w: 100, h: 100 })).toEqual(['inside', 'crossed'])
		expect(ids({ x: 0, y: 0, w: 100, h: 1100 })).toEqual(['inside', 'crossed', 'page 2'])
		// (Touching an edge counts, as the editor's marquee counts it.)
		expect(ids({ x: 50, y: 50, w: 1, h: 1 })).toEqual(['inside'])
		expect(ids({ x: 500, y: 500, w: 10, h: 10 })).toEqual([])
	})
})

describe('redactionsFromSelection', () => {
	test('one mark per page part: its lines padded and joined, its words kept for the leak check', () => {
		const selection: PdfTextSelection = {
			text: 'Account 1234 and more',
			parts: [
				{ page: 2, quads: [[100, 700, 200, 710], [100, 688, 160, 698]], quote: { exact: 'Account 1234', prefix: '', suffix: ' and' } },
				{ page: 3, quads: [[72, 760, 120, 770]], quote: { exact: 'and more', prefix: '1234 ', suffix: '' } }
			]
		}
		let n = 0
		const marks = redactionsFromSelection(selection, 4, () => `r${++n}`)
		expect(marks.map((m) => [m.id, m.page, m.map, m.text, m.rects.length])).toEqual([
			['r1', 2, 4, 'Account 1234', 2],
			['r2', 3, 4, 'and more', 1]
		])
		// Padded a fifth of the line's height left and right, a fiftieth above and below.
		expect((marks[1] as RedactionAnnotation).rects[0]).toEqual([70, 759.8, 122, 770.2])
	})

	test("a selected part's whole-type lines are what it hides, not its marks' (an accent over a capital reaches past a mark)", () => {
		const selection: PdfTextSelection = {
			text: 'Åse',
			parts: [{ page: 1, quads: [[100, 697.93, 130, 707.18]], cover: [{ page: 1, rects: [[100, 697.5, 130, 710]], text: 'Åse' }], quote: { exact: 'Åse', prefix: '', suffix: '' } }]
		}
		const [mark] = redactionsFromSelection(selection, 0, () => 'r') as RedactionAnnotation[]
		// The cover, 12.5 tall, padded: 2.5 to each side, 0.25 above and below.
		expect(mark.rects[0]).toEqual([97.5, 697.25, 132.5, 710.25])
	})

	test('a part without lines makes no mark', () => {
		const selection: PdfTextSelection = { text: 'x', parts: [{ page: 1, quads: [], quote: { exact: 'x', prefix: '', suffix: '' } }] }
		expect(redactionsFromSelection(selection, 0, () => 'r')).toEqual([])
	})

	test('the marks get the look they are given; none given, the copy draws them black and unlabelled', () => {
		const selection: PdfTextSelection = { text: 'Jane', parts: [{ page: 1, quads: [[72, 700, 100, 710]], quote: { exact: 'Jane', prefix: '', suffix: '' } }] }
		const [plain] = redactionsFromSelection(selection, 0, () => 'r')
		expect(plain.color).toBeUndefined()
		expect(plain.label).toBeUndefined()
		const [chosen] = redactionsFromSelection(selection, 0, () => 'r', { color: '#b22222', label: 'Name' })
		expect([chosen.color, chosen.label]).toEqual(['#b22222', 'Name'])
	})
})

describe('redactionLook', () => {
	test('the colour always (a mark keeps it when the setting changes), the label only when there is one, trimmed', () => {
		expect(redactionLook({ redactColour: '#000000', redactLabel: '' })).toEqual({ color: '#000000' })
		expect(redactionLook({ redactColour: '#b22222', redactLabel: '  Redacted ' })).toEqual({ color: '#b22222', label: 'Redacted' })
		expect(redactionLook({ redactColour: '#ffffff', redactLabel: '   ' })).toEqual({ color: '#ffffff' })
	})
})

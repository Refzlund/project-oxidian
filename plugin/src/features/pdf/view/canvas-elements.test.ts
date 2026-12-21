import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '../../drawings/model'
import { applyMatrix, displayMatrix } from '../core/coords'
import type { Annotation, InkAnnotation, PageGeometry } from '../core/types'
import { arrange, inkOnCanvas, pageOfNew, samePages, storedFrom, type Shown } from './canvas-elements'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }
const pages = (n: number, geometry = letter) => Array.from({ length: n }, () => geometry)

/** A stroke in a page's user space: a 20×10 box with one point at each end. */
const stroke = (id: string, page: number, x: number, y: number): InkAnnotation => ({ id, type: 'stroke', page, map: 0, x, y, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] }) as InkAnnotation

/** The world box of page `n` in an arrangement. */
const pageBox = (arrangement: ReturnType<typeof arrange>, n: number) => arrangement.slots[n - 1].page

describe('writing beside a page stays with it', () => {
	test('a stroke drawn right of page 2 is stored in page 2’s user space, right of its box, and follows it into every layout', () => {
		const column = arrange(pages(3), 0, { mode: 'column' }, [])
		const p2 = pageBox(column, 2)
		// Drawn 40 pt right of page 2, 100 pt below its top (world space).
		const drawn = { id: 'n1', type: 'stroke', x: p2.x + p2.w + 40, y: p2.y + 100, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] } as DrawingElement
		expect(pageOfNew(drawn, column.slots)).toBe(2)
		const shown = new Map<string, Shown>()
		const [stored] = storedFrom([{ ...drawn, page: 2, map: 0 } as DrawingElement], [], shown, column, 0) as InkAnnotation[]
		expect(stored).toMatchObject({ page: 2, map: 0, x: 652, y: 682 })

		for (const mode of ['spread', 'spread-cover', 'row', 'grid'] as const) {
			const layout = arrange(pages(3), 0, { mode }, [stored])
			const [onCanvas] = inkOnCanvas([stored], layout).elements
			const box = pageBox(layout, 2)
			expect({ mode, dx: onCanvas.x - box.x, dy: onCanvas.y - box.y }).toEqual({ mode, dx: 652, dy: 100 })
		}
	})

	test('on a page turned a quarter, a note right of it on screen is stored above its top edge', () => {
		const turned = { ...letter, rotate: 90 as const }
		const layout = arrange([turned], 0, { mode: 'column' }, [])
		const box = pageBox(layout, 1)
		// Shown 792 wide and 612 high; a note 40 pt right of it, half-way down.
		const drawn = { id: 'n1', type: 'stroke', x: box.x + box.w + 40, y: box.y + 300, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]], page: 1, map: 0 } as unknown as DrawingElement
		const [stored] = storedFrom([drawn], [], new Map(), layout, 0) as InkAnnotation[]
		// Its centre in user space, from the matrix: above the top (y > 792), within the page's width.
		const centre = applyMatrix(displayMatrix(turned), { x: stored.x + stored.w / 2, y: stored.y + stored.h / 2 })
		expect(centre.x).toBeCloseTo(box.w + 40 + 10)
		expect(stored.y + stored.h / 2).toBeCloseTo(792 + 40 + 10)
		expect(stored.x + stored.w / 2).toBeGreaterThan(0)
		expect(stored.x + stored.w / 2).toBeLessThan(612)
	})
})

describe('the layout makes room', () => {
	test('writing below page 1 in a column pushes page 2 down; writing right of it moves nothing', () => {
		const plain = arrange(pages(2), 0, { mode: 'column' }, [])
		const right = arrange(pages(2), 0, { mode: 'column' }, [stroke('r', 1, 700, 400)])
		expect(samePages(plain.slots, right.slots)).toBe(true)
		expect(right.slots[0].extent.w).toBeGreaterThan(plain.slots[0].extent.w)

		const below = arrange(pages(2), 0, { mode: 'column' }, [stroke('b', 1, 300, -60)])
		expect(samePages(plain.slots, below.slots)).toBe(false)
		expect(pageBox(below, 2).y).toBeGreaterThan(pageBox(plain, 2).y)
		// Page 1 itself doesn't move.
		expect(pageBox(below, 1)).toEqual(pageBox(plain, 1))
	})

	test('in two pages side by side, writing right of the left page pushes the right page aside', () => {
		const plain = arrange(pages(2), 0, { mode: 'spread' }, [])
		const gutter = arrange(pages(2), 0, { mode: 'spread' }, [stroke('g', 1, 640, 400)])
		expect(pageBox(gutter, 1).x + pageBox(gutter, 1).w + 640 - 612 + 20).toBeLessThanOrEqual(pageBox(gutter, 2).x)
		expect(pageBox(gutter, 2).x - pageBox(gutter, 1).x).toBeGreaterThan(pageBox(plain, 2).x - pageBox(plain, 1).x)
	})

	test('room to write widens every slot without moving a column’s pages', () => {
		const plain = arrange(pages(2), 0, { mode: 'column' }, [])
		const room = arrange(pages(2), 0, { mode: 'column', roomToWrite: 0.5 }, [])
		expect(samePages(plain.slots, room.slots)).toBe(true)
		expect(room.slots[0].extent.w).toBeCloseTo(612 * 1.5)
	})
})

describe('the editor’s changes back to the note', () => {
	const layout = arrange(pages(3), 0, { mode: 'column' }, [])
	const highlight = { id: 'h1', type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [[0, 0, 1, 1]], quote: { exact: 'x', prefix: '', suffix: '' } } as Annotation

	test('an element handed back unchanged keeps its stored form exactly (no rounding drift)', () => {
		const odd = stroke('s1', 2, 100.123456, 200.987654)
		const { elements, shown } = inkOnCanvas([odd], layout)
		const [back] = storedFrom(elements, [odd], shown, layout, 0)
		expect(back).toBe(odd)
	})

	test('the PDF’s own kinds keep their lines; ink fills its places in the editor’s order; deleted ink goes', () => {
		const a = stroke('a', 1, 10, 10)
		const b = stroke('b', 1, 50, 50)
		const c = stroke('c', 2, 10, 10)
		const previous = [a, highlight, b, c]
		const { elements, shown } = inkOnCanvas(previous, layout)
		// Bring c to the front of a… (editor order: c, a), b deleted.
		const after = storedFrom([elements[2], elements[0]], previous, shown, layout, 0)
		expect(after.map((x) => x.id)).toEqual(['c', 'h1', 'a'])
		expect([...shown.keys()].sort()).toEqual(['a', 'c'])
	})

	test("ink on a page the PDF doesn't have isn't given to the editor, and is kept", () => {
		const far = stroke('far', 9, 10, 10)
		const { elements, shown } = inkOnCanvas([far, stroke('s', 1, 0, 0)], layout)
		expect(elements.map((e) => e.id)).toEqual(['s'])
		expect(storedFrom(elements, [far, stroke('s', 1, 0, 0)], shown, layout, 0).map((x) => x.id)).toEqual(['far', 's'])
	})

	test('a move that puts an element’s centre on another page moves it there; recolouring never does', () => {
		const s = stroke('s', 1, 300, 400)
		const { elements, shown } = inkOnCanvas([s], layout)
		const p3 = pageBox(layout, 3)
		const recoloured = { ...elements[0], stroke: 'red' }
		const [kept] = storedFrom([recoloured], [s], shown, layout, 4) as InkAnnotation[]
		expect(kept).toMatchObject({ page: 1, map: 0, stroke: 'red', x: 300, y: 400 })

		const moved = { ...recoloured, x: p3.x + 100, y: p3.y + 100 }
		const [there] = storedFrom([moved], [kept], shown, layout, 4) as InkAnnotation[]
		expect(there).toMatchObject({ page: 3, map: 4 })
		expect(there.x).toBeCloseTo(100)
	})

	test('one made on page 1, moved to page 3, deleted and brought back is on page 3', () => {
		// (As the editor makes one: stamped with the page it started on, which its copies keep.)
		const made = { ...inkOnCanvas([stroke('s', 1, 300, 400)], layout).elements[0], page: 1, map: 4 } as DrawingElement
		const shown = new Map<string, Shown>()
		const gone = new Map<string, Shown>()
		const p3 = pageBox(layout, 3)
		const moved = { ...made, x: p3.x + 100, y: p3.y + 100 }
		const after = (elements: DrawingElement[]) => storedFrom(elements, [], shown, layout, 4, gone) as InkAnnotation[]
		after([made])
		const [there] = after([moved])
		expect(there.page).toBe(3)
		expect(after([])).toEqual([])
		expect(after([moved])).toEqual([there])
		// Brought back where it was before the move (the steps undone further): page 1 again.
		after([])
		expect(after([made])[0].page).toBe(1)
	})
})

describe('only some pages shown (an embed edited in place)', () => {
	test('ink on pages not shown is not given to the editor, and is kept as it is when the editor changes the rest', () => {
		const annotations = [stroke('a', 1, 100, 100), stroke('b', 2, 100, 100), stroke('c', 3, 100, 100)]
		const layout = arrange(pages(3), 0, { mode: 'column', only: [2] }, annotations)
		const { elements, shown } = inkOnCanvas(annotations, layout)
		expect(elements.map((el) => el.id)).toEqual(['b'])

		// The editor deletes the one stroke it has and draws a new one beside page 2.
		const p2 = pageBox(layout, 2)
		const drawn = { id: 'n', type: 'stroke', x: p2.x + 50, y: p2.y + 50, w: 20, h: 10, points: [[0, 0, 0.5], [20, 10, 0.5]] } as DrawingElement
		const stored = storedFrom([drawn], annotations, shown, layout, 0)
		// (The new stroke takes the place of the one it replaced; the hidden pages' ink keeps its own.)
		expect(stored.map((a) => a.id)).toEqual(['a', 'n', 'c'])
		expect(stored[0]).toBe(annotations[0])
		expect(stored[2]).toBe(annotations[2])
		expect((stored[1] as InkAnnotation).page).toBe(2)
	})

	test('something new drawn anywhere belongs to a shown page, never a hidden one', () => {
		const layout = arrange(pages(3), 0, { mode: 'column', only: [3] }, [])
		const hidden = pageBox(layout, 1)
		const drawn = { id: 'n', type: 'stroke', x: hidden.x + 10, y: hidden.y + 10, w: 20, h: 10, points: [] } as unknown as DrawingElement
		expect(pageOfNew(drawn, layout.slots)).toBe(3)
	})
})

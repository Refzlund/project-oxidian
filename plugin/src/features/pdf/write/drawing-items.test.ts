import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
import { arcAngleAt, arcOutlinePoint, sliceOf } from '../../drawings/ellipse-arc'
import { absolutePoints, center, rotate } from '../../drawings/geometry'
import { applyMatrix, displayMatrix, elementToCanvas } from '../core/coords'
import type { UserPoint } from '../core/types'
import type { ExportItem } from './annotations'
import { drawingItems, placer, plainText, type DrawingItemDeps, type PlacedElement } from './drawing-items'

const deps: DrawingItemDeps = {
	colour: (stored) => (stored.startsWith('#') ? stored : `#${stored}`),
	strokeOutline: () => [
		[
			[0, 0],
			[10, 0],
			[10, 4]
		]
	],
	imageBytes: async () => new Uint8Array([0x89])
}

const round = (p: { x: number; y: number }) => ({ x: +p.x.toFixed(6), y: +p.y.toFixed(6) })

describe('placing an element in user space', () => {
	test('points are relative to the bottom-left corner, y up', () => {
		const place = placer({ id: 'a', type: 'line', x: 100, y: 200, w: 50, h: 20, points: [] } as unknown as DrawingElement)
		expect(round(place(0, 0))).toEqual({ x: 100, y: 200 })
		expect(round(place(50, 20))).toEqual({ x: 150, y: 220 })
	})

	test('angle turns clockwise as the page is seen, around the box middle', () => {
		// A 20 × 20 box at (0, 0): its middle is (10, 10). A quarter turn clockwise moves the right
		// middle (20, 10) to the bottom middle (10, 0), and the top middle (10, 20) to the right (20, 10).
		const place = placer({ id: 'a', type: 'rectangle', x: 0, y: 0, w: 20, h: 20, angle: 90 } as DrawingElement)
		expect(round(place(20, 10))).toEqual({ x: 10, y: 0 })
		expect(round(place(10, 20))).toEqual({ x: 20, y: 10 })
	})
})

describe('elements as items', () => {
	const at = <T extends object>(el: T) => ({ page: 2, map: 0, ...el }) as unknown as PlacedElement

	test('a stroke: its centre line and outline placed, its width, highlighter and opacity kept', async () => {
		const { items } = await drawingItems(at({ id: 'k', type: 'stroke', x: 10, y: 20, w: 30, h: 4, points: [[0, 2, 0.5], [30, 2, 0.5]], size: 3, stroke: 'red', highlighter: true, opacity: 0.35 }), deps)
		expect(items).toEqual([
			{
				kind: 'ink',
				id: 'k',
				page: 2,
				color: '#red',
				centre: [
					[
						{ x: 10, y: 22 },
						{ x: 40, y: 22 }
					]
				],
				outline: [
					[
						{ x: 10, y: 20 },
						{ x: 20, y: 20 },
						{ x: 20, y: 24 }
					]
				],
				width: 3,
				highlighter: true,
				opacity: 0.35
			}
		])
	})

	test('an arrow ends in an arrow unless told otherwise; a line in nothing; dots stay the editor\'s', async () => {
		const arrow = (await drawingItems(at({ id: 'a', type: 'arrow', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]] }), deps)).items[0]
		expect(arrow).toMatchObject({ kind: 'line', ends: ['None', 'OpenArrow'], width: 2, stroke: '#default' })
		const line = (await drawingItems(at({ id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], startHead: 'circle', strokeStyle: 'dotted', strokeWidth: 3 }), deps)).items[0]
		expect(line).toMatchObject({ ends: ['Circle', 'None'], dash: [0.1, 7.5] })
	})

	test('sizes, widths and edges of any kind come through as they are', async () => {
		const line = { id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], strokeWidth: 0.25, strokeEdges: 'square', strokeStyle: 'dotted' }
		expect((await drawingItems(at(line), deps)).items[0]).toMatchObject({ width: 0.25, square: true, dash: [0.35, 1] })
		expect((await drawingItems(at({ ...line, closed: true }), deps)).items[0]).toMatchObject({ kind: 'shape', width: 0.25, square: true })
		expect((await drawingItems(at({ ...line, type: 'diamond' }), deps)).items[0]).toMatchObject({ shape: 'diamond', square: true })
		expect((await drawingItems(at({ ...line, strokeEdges: undefined }), deps)).items[0]).not.toHaveProperty('square')
		expect((await drawingItems(at({ id: 't', type: 'text', x: 0, y: 0, w: 9, h: 9, text: 'a', fontSize: 10.5 }), deps)).items[0]).toMatchObject({ fontSize: 10.5 })
		// (A label without a size of its own is the editor's 16, a text box 20.)
		expect((await drawingItems(at({ id: 's', type: 'rectangle', x: 0, y: 0, w: 9, h: 9, text: 'a' }), deps)).items[1]).toMatchObject({ fontSize: 16 })
	})

	test('a faded colour is the item\'s opacity, so what is under it shows; a label doesn\'t take its line\'s', async () => {
		const line = { id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], stroke: 'red/40' }
		expect((await drawingItems(at(line), deps)).items[0]).toMatchObject({ stroke: '#red', opacity: 0.4 })
		expect((await drawingItems(at({ ...line, opacity: 0.5 }), deps)).items[0]).toMatchObject({ opacity: 0.2 })
		expect((await drawingItems(at({ id: 't', type: 'text', x: 0, y: 0, w: 9, h: 9, text: 'a', stroke: 'red/40' }), deps)).items[0]).toMatchObject({ color: '#red', opacity: 0.4 })
		const [shape, label] = (await drawingItems(at({ id: 's', type: 'rectangle', x: 0, y: 0, w: 9, h: 9, text: 'a', stroke: 'red/40' }), deps)).items
		expect(shape).toMatchObject({ stroke: '#red', opacity: 0.4 })
		expect(label).toMatchObject({ color: '#red' })
		expect(label).not.toHaveProperty('opacity')
		// Two paints in one item: each keeps its own, mixed with the paper by the caller's colours.
		const filled = (await drawingItems(at({ id: 's', type: 'rectangle', x: 0, y: 0, w: 9, h: 9, stroke: 'red/40', fill: 'blue' }), deps)).items[0]
		expect(filled).toMatchObject({ stroke: '#red/40', fill: '#blue' })
		expect(filled).not.toHaveProperty('opacity')
	})

	test('a bent line is written straight between its points, and said', async () => {
		const { notes } = await drawingItems(at({ id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], route: 'elbow' }), deps)
		expect(notes).toEqual(['Page 2: a line is drawn straight between its points (its elbow route isn\'t kept)'])
	})

	test('a shape keeps its box and turns the other way round (export angles are counter-clockwise); its label sits in its middle', async () => {
		const { items } = await drawingItems(at({ id: 's', type: 'ellipse', x: 0, y: 0, w: 100, h: 60, angle: 30, fill: 'none', text: 'Label', fontSize: 10 }), deps)
		expect(items[0]).toMatchObject({ kind: 'shape', shape: 'ellipse', rect: [0, 0, 100, 60], angle: -30, stroke: '#default' })
		expect(items[0]).not.toHaveProperty('fill')
		expect(items[1]).toMatchObject({ kind: 'text', id: 's-label', text: 'Label', align: 'center', rect: [0, 23.75, 100, 36.25] })
	})

	test('a text box: its Markdown as plain text, in its stroke colour', async () => {
		const { items } = await drawingItems(at({ id: 't', type: 'text', x: 5, y: 6, w: 50, h: 20, text: '# A **bold** [[Note|link]]', stroke: '#112233' }), deps)
		expect(items).toEqual([{ kind: 'text', id: 't', page: 2, rect: [5, 6, 55, 26], text: 'A bold link', fontSize: 20, color: '#112233', align: 'left' }])
	})

	test('a text box sized to its text is written unwrapped; a fixed one, and a shape’s label, wrap in their box', async () => {
		const text = { id: 't', type: 'text', x: 5, y: 6, w: 50, h: 20, text: 'Total cost', stroke: '#112233' }
		expect((await drawingItems(at({ ...text, autoSize: true }), deps)).items[0]).toMatchObject({ kind: 'text', unwrapped: true })
		expect((await drawingItems(at(text), deps)).items[0]).not.toHaveProperty('unwrapped')
		const shape = await drawingItems(at({ ...text, type: 'rectangle', autoSize: true }), deps)
		expect(shape.items.find((i) => i.kind === 'text')).not.toHaveProperty('unwrapped')
	})

	test('what is written upright says how it is turned where it is seen: counter-clockwise, the other way round than an element', async () => {
		const box = { x: 5, y: 6, w: 50, h: 20, text: 'Words', angle: 30 }
		for (const more of [{ type: 'text' }, { type: 'image', src: 'a.png' }]) expect((await drawingItems(at({ ...box, id: 'a', ...more }), deps)).items[0]).toHaveProperty('seenTurned', -30)
		expect((await drawingItems(at({ ...box, id: 'a', type: 'ellipse' }), deps)).items[1]).toMatchObject({ label: true, seenTurned: -30 })
	})

	test('something the copy can’t draw goes through the caller’s picture, or is left out with a note', async () => {
		const chart = at({ id: 'c', type: 'chart', x: 0, y: 0, w: 10, h: 10 })
		expect(await drawingItems(chart, deps)).toEqual({ items: [], notes: ["Page 2: a chart is left out: the copy can't draw it"] })
		const drawn = await drawingItems(chart, { ...deps, picture: async () => new Uint8Array([1]) })
		expect(drawn.items).toEqual([{ kind: 'image', id: 'c', page: 2, rect: [0, 0, 10, 10], bytes: new Uint8Array([1]) }])
	})
})

describe('a picture that shows a part of its file', () => {
	const image = (more: object) => ({ id: 'p', page: 2, map: 0, type: 'image', x: 10, y: 20, w: 30, h: 40, src: 'Scans/a.png', opacity: 0.5, angle: 30, ...more }) as unknown as PlacedElement
	const whole = async () => new Uint8Array([1])
	const never = async () => {
		throw new Error('This isn’t asked for')
	}

	test('has that part’s bytes, and its box, turn and opacity as any', async () => {
		const asked: unknown[] = []
		const deps_ = { ...deps, imageBytes: never, croppedImage: async (...args: unknown[]) => (asked.push(args), new Uint8Array([2])) }
		const { items } = await drawingItems(image({ crop: [0.25, 0, 0.5, 1] }), deps_)
		expect(asked).toEqual([['Scans/a.png', [0.25, 0, 0.5, 1]]])
		expect(items).toEqual([{ ...(await drawingItems(image({}), { ...deps, imageBytes: whole })).items[0], bytes: new Uint8Array([2]) } as ExportItem])
		// (A placed snippet as well.)
		expect((await drawingItems(image({ crop: [0, 0, 0.5, 1], snippet: 's' }), deps_)).items).toHaveLength(1)
	})

	test('is left out with a note when that part can’t be made', async () => {
		const note = 'Page 2: a picture (a.png) is left out: its file isn\'t in the vault, or can\'t be read'
		for (const croppedImage of [undefined, async () => undefined]) expect(await drawingItems(image({ crop: [0, 0, 0.5, 1] }), { ...deps, imageBytes: never, croppedImage })).toEqual({ items: [], notes: [note] })
	})

	test('a crop of the whole, or one that makes no sense, is the file as it is', async () => {
		for (const crop of [[0, 0, 1, 1], [0, 0, 0, 1], [0, 0, -1, 1], [0, 0, Number.NaN, 1], [0, 0, 1], 'half', null]) {
			expect((await drawingItems(image({ crop }), { ...deps, imageBytes: whole, croppedImage: never })).items).toMatchObject([{ bytes: new Uint8Array([1]) }])
		}
	})
})

describe('plain text', () => {
	test('Markdown marks go, the words stay', () => {
		expect(plainText('## Title\n> quoted *word* and `code`, ~~gone~~ ==marked== [site](https://x.y) [[A]] {{date}}')).toBe('Title\nquoted word and code, gone marked site A {{date}}')
		expect(plainText('~={red}Hello ~={large,bold}big=~ words=~, a =~ b')).toBe('Hello big words, a =~ b')
		expect(plainText('2 * 3 * 4 and snake_case_name')).toBe('2 * 3 * 4 and snake_case_name')
	})
})

/*
	Slices of ellipses, closed lines and sticky notes, graded against the editor's own geometry: each element
	is turned into the canvas element the editor draws (`elementToCanvas`, on a page shown a quarter turn
	round, so the y flip and the page's turn both count), and every point written is taken to the canvas too.
*/
describe('the drawing editor’s newer shapes, as the editor draws them', () => {
	const at = <T extends object>(el: T) => ({ page: 2, map: 0, ...el }) as unknown as PlacedElement
	const matrix = displayMatrix({ mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 90 })
	const onCanvas = (p: { x: number; y: number }) => applyMatrix(matrix, p)
	const near = (a: { x: number; y: number }, b: { x: number; y: number }) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(0.01)
	/** A cubic Bézier's point at `t`. */
	const bezier = (p0: UserPoint, [p1, p2, p3]: UserPoint[], t: number) => {
		const u = 1 - t
		const mix = (k: 'x' | 'y') => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]
		return { x: mix('x'), y: mix('y') }
	}

	/** Checks the curve pieces lie on the editor's outline of `canvasEl`, inside its slice, from its start to its end. */
	function onEditorsCurve(canvasEl: DrawingElement, start: UserPoint, pieces: UserPoint[][]) {
		const { from, sweep } = sliceOf(canvasEl)
		near(onCanvas(start), arcOutlinePoint(canvasEl, from))
		let previous = start
		for (const piece of pieces) {
			for (const t of [0.25, 0.5, 0.75, 1]) {
				const seen = onCanvas(bezier(previous, piece, t))
				const angle = arcAngleAt(canvasEl, seen)
				// (Within 0.05 units of the true ellipse: a quarter-turn Bézier is off by 0.03% of its radius at most.)
				expect(Math.hypot(...(['x', 'y'] as const).map((k) => seen[k] - arcOutlinePoint(canvasEl, angle)[k]))).toBeLessThan(0.05)
				expect((((angle - from) % 360) + 360) % 360).toBeLessThanOrEqual(sweep + 0.01)
			}
			previous = piece[2]
		}
		near(onCanvas(previous), arcOutlinePoint(canvasEl, from + sweep))
	}

	const slice = { id: 'w', type: 'ellipse', x: 100, y: 200, w: 120, h: 60, angle: 30, arcFrom: 300, arcSweep: 200, fill: '#ff0000' }

	test('a wedge: from the centre out to where it starts, round the editor’s curve, and back, filled', async () => {
		const { items, notes } = await drawingItems(at(slice), deps)
		expect(notes).toEqual([])
		const item = items[0] as ExportItem & { kind: 'shape' }
		expect(item).toMatchObject({ kind: 'shape', shape: 'curve', fill: '#ff0000', stroke: '#default' })
		// (The turn is in the outline: an angle as well would turn it twice.)
		expect(item).not.toHaveProperty('angle')
		const canvasEl = elementToCanvas(slice as DrawingElement, { x: 0, y: 0 }, matrix)
		const { start, pieces, closed } = item.curve!
		expect(closed).toBe(true)
		near(onCanvas(start), center(canvasEl))
		expect(pieces[0]).toHaveLength(1)
		onEditorsCurve(canvasEl, pieces[0][0], pieces.slice(1))
		// At most a quarter turn a curve: 200° is three.
		expect(pieces.slice(1).map((p) => p.length)).toEqual([3, 3, 3])
		// /Vertices: the centre, then along the curve.
		near(onCanvas(item.points![0]), center(canvasEl))
		near(onCanvas(item.points!.at(-1)!), arcOutlinePoint(canvasEl, 500))
	})

	test('an arc: only the curve, open', async () => {
		const open = { ...slice, arcOpen: true }
		const item = (await drawingItems(at(open), deps)).items[0] as ExportItem & { kind: 'shape' }
		const canvasEl = elementToCanvas(open as DrawingElement, { x: 0, y: 0 }, matrix)
		expect(item.curve!.closed).toBe(false)
		onEditorsCurve(canvasEl, item.curve!.start, item.curve!.pieces)
	})

	test('a whole ellipse stays an ellipse', async () => {
		const whole = { ...slice, arcSweep: 360 }
		expect((await drawingItems(at(whole), deps)).items[0]).toMatchObject({ shape: 'ellipse', angle: -30 })
	})

	test('a closed line: a polygon through the editor’s corners, filled, with no ends', async () => {
		const polygon = { id: 'p', type: 'line', x: 300, y: 100, w: 80, h: 60, angle: 20, closed: true, points: [[0, 0], [80, 0], [40, 60]], fill: '#0000ff' }
		const item = (await drawingItems(at(polygon), deps)).items[0] as ExportItem & { kind: 'shape' }
		expect(item).toMatchObject({ kind: 'shape', shape: 'polygon', fill: '#0000ff', stroke: '#default', width: 2 })
		expect(item).not.toHaveProperty('ends')
		const canvasEl = elementToCanvas(polygon as unknown as DrawingElement, { x: 0, y: 0 }, matrix)
		// The editor draws `closedPathD(absolutePoints)` turned about the box's middle (`transformOf`).
		const drawn = absolutePoints(canvasEl).map((p) => rotate(p, center(canvasEl), canvasEl.angle ?? 0))
		expect(item.points).toHaveLength(3)
		item.points!.forEach((p, i) => near(onCanvas(p), drawn[i]))
	})

	test('a sticky note: filled, with no outline at all (a PDF’s 0-width line is its thinnest, not none)', async () => {
		const sticky = { id: 'n', type: 'rectangle', sticky: true, x: 10, y: 10, w: 200, h: 200, fill: 'yellow', strokeWidth: 0, text: 'Remember', fontSize: 20, align: 'center', valign: 'middle' }
		const { items } = await drawingItems(at(sticky), deps)
		expect(items[0]).toMatchObject({ kind: 'shape', shape: 'rectangle', fill: '#yellow', width: 0 })
		expect(items[0]).not.toHaveProperty('stroke')
		expect(items[1]).toMatchObject({ kind: 'text', text: 'Remember', align: 'center' })
	})
})

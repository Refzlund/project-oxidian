import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '@oxidian/drawing/model'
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

	test('an arrow ends in an arrow unless told otherwise; a line in nothing; dots become short dashes', async () => {
		const arrow = (await drawingItems(at({ id: 'a', type: 'arrow', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]] }), deps)).items[0]
		expect(arrow).toMatchObject({ kind: 'line', ends: ['None', 'OpenArrow'], width: 2, stroke: '#default' })
		const line = (await drawingItems(at({ id: 'l', type: 'line', x: 0, y: 0, w: 10, h: 10, points: [[0, 0], [10, 10]], startHead: 'circle', strokeStyle: 'dotted', strokeWidth: 3 }), deps)).items[0]
		expect(line).toMatchObject({ ends: ['Circle', 'None'], dash: [3, 7.5] })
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

	test('something the copy can’t draw goes through the caller’s picture, or is left out with a note', async () => {
		const chart = at({ id: 'c', type: 'chart', x: 0, y: 0, w: 10, h: 10 })
		expect(await drawingItems(chart, deps)).toEqual({ items: [], notes: ["Page 2: a chart is left out: the copy can't draw it"] })
		const drawn = await drawingItems(chart, { ...deps, picture: async () => new Uint8Array([1]) })
		expect(drawn.items).toEqual([{ kind: 'image', id: 'c', page: 2, rect: [0, 0, 10, 10], bytes: new Uint8Array([1]) }])
	})
})

describe('plain text', () => {
	test('Markdown marks go, the words stay', () => {
		expect(plainText('## Title\n> quoted *word* and `code`, ~~gone~~ ==marked== [site](https://x.y) [[A]] {{date}}')).toBe('Title\nquoted word and code, gone marked site A {{date}}')
		expect(plainText('2 * 3 * 4 and snake_case_name')).toBe('2 * 3 * 4 and snake_case_name')
	})
})

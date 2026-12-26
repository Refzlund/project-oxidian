import { describe, expect, test } from 'bun:test'
import { grainKey, grainPicture, grainScale, grainValues, layerColor, paintInk, savedLayers, strokeLayers, type InkOf } from './stroke-ink'
import { useTestDom, window } from '../maths-editor/test-dom'

useTestDom()

const stroke = (over: Partial<InkOf> = {}): InkOf => ({ id: 's', points: Array.from({ length: 41 }, (_, i) => [i, 0, i / 40]), size: 4, pressure: true, widthBy: [], ...over })

describe('a stroke’s layers', () => {
	test('plain ink is one solid path; a pencil is a soft edge and a darker middle', () => {
		expect(strokeLayers(stroke()).map((l) => l.opacity)).toEqual([1])
		const [edge, middle] = strokeLayers(stroke({ brush: 'pencil' }))
		expect(edge.opacity).toBeLessThan(middle.opacity)
		expect(strokeLayers(stroke({ brush: 'pencil', highlighter: true }))).toHaveLength(1)
	})

	test('ink that fades: together the layers are as dark as the pressure there, darker all the way, and no more than full', () => {
		const layers = strokeLayers(stroke({ fadeBy: 'pressure' }))
		const from = (d: string) => Math.min(...(d.match(/-?[\d.]+(?=,)/g) ?? []).map(Number))
		/** How dark the ink is at x: what every layer reaching it adds up to. */
		const dark = (x: number) => 1 - layers.filter((l) => from(l.d) <= x).reduce((left, l) => left * (1 - l.opacity), 1)
		const seen = [1, 5, 10, 15, 20, 30].map(dark)
		for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
		expect(seen[0]).toBeLessThan(0.3)
		expect(seen.at(-1)).toBeCloseTo(1, 2)
		// Without pressure recorded, or in a highlighter, it stays solid.
		expect(strokeLayers(stroke({ fadeBy: 'pressure', pressure: false }))).toHaveLength(1)
		expect(strokeLayers(stroke({ fadeBy: 'pressure', highlighter: true }))).toHaveLength(1)
		// Where speed is what was recorded, there's no pressure to follow.
		expect(strokeLayers(stroke({ fadeBy: 'pressure', widthBy: ['speed'] }))).toHaveLength(1)
	})

	test('evenly pressed, ink that fades is one layer: plain ink where it’s pressed hard, so its edge is as plain ink’s', () => {
		const even = (pressure: number) => strokeLayers(stroke({ fadeBy: 'pressure', points: Array.from({ length: 41 }, (_, i) => [i, 0, pressure]) }))
		expect(even(0.8)).toHaveLength(1)
		expect(even(0.8)[0].opacity).toBe(1)
		expect(even(0.8)[0].d).toBe(strokeLayers(stroke({ points: Array.from({ length: 41 }, (_, i) => [i, 0, 0.8]) }))[0].d)
		expect(even(0.25)).toHaveLength(1)
		expect(even(0.25)[0].opacity).toBeCloseTo(0.5, 1)
	})

	test('a stroke being drawn has the layers it would have drawn at once, at every move of the pen', () => {
		const points = Array.from({ length: 120 }, (_, i) => [i * 3, 20 * Math.sin(i / 9), 0.3 + 0.25 * Math.sin(i / 7)] as [number, number, number])
		const look = { fadeBy: 'pressure', widthBy: ['pressure'] } as const
		for (let n = 5; n <= points.length; n += 5) {
			const live = strokeLayers(stroke({ ...look, widthBy: ['pressure'], id: 'live', points: points.slice(0, n) }), false)
			// (Another id: nothing kept from the moves before. Clean ink looks the same with any.)
			expect(live).toEqual(strokeLayers(stroke({ ...look, widthBy: ['pressure'], id: `fresh ${n}`, points: points.slice(0, n) }), false))
		}
	})

	test('a saved stroke’s layers are worked out once, moved and recoloured too, and again when its look or points change', () => {
		const saved = stroke({ brush: 'pencil', fadeBy: 'pressure' })
		const first = savedLayers(saved)
		expect(savedLayers({ ...saved })).toBe(first)
		expect(savedLayers({ ...saved, size: 5 })).not.toEqual(first)
		expect(savedLayers({ ...saved, fadeBy: undefined })).toHaveLength(2)
		expect(savedLayers({ ...saved, points: saved.points.slice(0, 20) })).not.toEqual(first)
	})

	test('a colour’s opacity is the layers’ together, not each one’s', () => {
		expect(layerColor('#ff0000/50')).toEqual({ fill: '#ff0000', opacity: 0.5 })
		expect(layerColor('#ff0000').opacity).toBeUndefined()
	})
})

describe('the paper’s grain', () => {
	test('its picture meets itself at the edges, as smoothly as inside', () => {
		const values = grainValues()
		const at = (x: number, y: number) => values[(y % 128) * 128 + (x % 128)]
		const step = (x: number) => Array.from({ length: 128 }, (_, y) => Math.abs(at(x, y) - at(x + 1, y))).reduce((a, b) => a + b) / 128
		const inside = Array.from({ length: 126 }, (_, x) => step(x))
		expect(step(127)).toBeLessThan(Math.max(...inside) * 1.1)
		expect(Math.min(...values)).toBeGreaterThanOrEqual(0.3)
		expect(grainPicture()).toStartWith('data:image/bmp;base64,Qk')
	})

	test('it is as large on screen wherever the stroke was drawn, in few steps', () => {
		for (const zoom of [0.1, 0.5, 1, 3.7, 40]) expect(grainScale({ grain: 1 / zoom, size: 4 }) * zoom / 20).toBeWithin(0.84, 1.19)
		expect(grainScale({ size: 4 })).toBe(20)
		expect(grainKey(grainScale({ grain: 1 / 4, size: 1 }))).toBe('m4')
	})

	test('strokes painted in one SVG share a mask; one in another has its own', () => {
		const doc = window.document as unknown as Document
		const svg = () => doc.body.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'svg')) as SVGSVGElement
		const group = (into: SVGSVGElement) => into.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'g')) as SVGGElement
		const [one, other] = [svg(), svg()]
		const pencil = stroke({ brush: 'pencil' })
		const masks = [one, one, other].map((into) => paintInk(group(into), pencil).getAttribute('mask'))
		expect(masks[0]).toBe(masks[1])
		expect(masks[2]).not.toBe(masks[0])
		expect(one.querySelectorAll('mask')).toHaveLength(1)
		expect(paintInk(group(one), stroke()).getAttribute('mask')).toBeNull()
	})
})

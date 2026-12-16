import { expect, test } from 'bun:test'
import type { PageGeometry } from '../core/types'
import { PageLayer } from './page-layer'

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A layer with one page placed at (100, 200), never mounted: only its geometry is asked. */
function layerWith(geometry: PageGeometry, viewTurn = 0): PageLayer {
	const layer = new PageLayer({} as never, {} as never, { mode: 'original', theme: { dark: false, background: [255, 255, 255], text: [0, 0, 0] }, keepPictures: false, mobile: false })
	const turned = (geometry.rotate + viewTurn) % 180 !== 0
	layer.setLayout([{ x: 100, y: 200, w: turned ? 792 : 612, h: turned ? 612 : 792 }], [viewTurn], [geometry])
	return layer
}

test('a height on an upright page is a place down it; with no left given, the left edge', () => {
	expect(layerWith(letter).worldPoint(1, null, 692)).toEqual({ x: 100, y: 300 })
	expect(layerWith(letter).worldPoint(1, 72, 692)).toEqual({ x: 172, y: 300 })
})

test('on a page turned a quarter, a height alone keeps the page’s top in view instead of its bottom or a corner', () => {
	// /Rotate 90: user heights run left to right on screen; the shown top comes from the user x, which isn't given.
	for (const turn of [{ rotate: 90 as const, view: 0 }, { rotate: 0 as const, view: 90 }, { rotate: 270 as const, view: 0 }]) {
		const point = layerWith({ ...letter, rotate: turn.rotate }, turn.view).worldPoint(1, null, 692)!
		expect({ turn, y: point.y }).toEqual({ turn, y: 200 })
		expect(point.x).not.toBe(100)
	}
	// With both given, the matrix places the point exactly.
	const both = layerWith({ ...letter, rotate: 90 }).worldPoint(1, 72, 692)!
	expect(both).toEqual({ x: 100 + 692, y: 200 + 72 })
})

test("every page's paper is given with its place, as the same array until the pages move", () => {
	const layer = layerWith(letter)
	const areas = layer.paperAreas()
	expect(areas).toEqual([{ x: 100, y: 200, w: 612, h: 792, paper: 'light' }])
	// The same array while nothing changed: the editor indexes it once (`drawings/paper-split.ts`).
	expect(layer.paperAreas()).toBe(areas)
	layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }, { x: 0, y: 812, w: 612, h: 792 }], [0, 0], [letter, letter])
	expect(layer.paperAreas().map((a) => [a.y, a.paper])).toEqual([[0, 'light'], [812, 'light']])
})

test("in Theme mode in a dark theme the pages' paper is dark, and in Sepia sepia", () => {
	const theme = { dark: true, background: [30, 30, 30] as [number, number, number], text: [220, 220, 220] as [number, number, number] }
	for (const [mode, paper] of [['theme', 'dark'], ['sepia', 'sepia'], ['original', 'light']] as const) {
		const layer = new PageLayer({} as never, {} as never, { mode, theme, keepPictures: false, mobile: false })
		layer.setLayout([{ x: 0, y: 0, w: 612, h: 792 }], [0], [letter])
		expect(layer.paperAreas()[0].paper).toBe(paper)
	}
})

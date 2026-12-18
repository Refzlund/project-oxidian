import { describe, expect, test } from 'bun:test'
import type { PeerFrame } from '../../shared/live-presence'
import type { Peer, Place } from '../../shared/live-view'
import type { BoxElement, DrawingElement } from './model'
import { drawingPlace, drawingPlaceOf, hereText, labelInk, onScreen, peerMarks, playedPeers } from './presence'

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 10, y: 20, w: 100, h: 50, ...over })
const peer = (place: Place | null, over: Partial<Peer> = {}): Peer => ({ id: 7, name: 'Basia', color: '#ffcc00', place, ...over })
const camera = { x: 100, y: 50, zoom: 2 }

describe('this person’s place', () => {
	test('is the pointer in world coordinates and the selection, sorted', () => {
		expect(drawingPlace({ x: 3, y: 4 }, new Set(['b', 'a']))).toEqual({ kind: 'drawing', x: 3, y: 4, selected: ['a', 'b'] })
	})

	test('off the canvas, the pointer is null', () => {
		expect(drawingPlace(null, [])).toEqual({ kind: 'drawing', x: null, y: null, selected: [] })
	})
})

describe('others’ places, drawn', () => {
	test('a pointer is at its world point through the camera', () => {
		expect(onScreen({ x: 10, y: 20 }, camera)).toEqual({ x: 120, y: 90 })
		const [mark] = peerMarks([peer({ kind: 'drawing', x: 10, y: 20, selected: [] })], camera, new Map())
		expect(mark.cursor).toEqual({ x: 120, y: 90 })
		// Panned and zoomed out: it stays on the same spot of the drawing.
		const [moved] = peerMarks([peer({ kind: 'drawing', x: 10, y: 20, selected: [] })], { x: -40, y: 0, zoom: 0.5 }, new Map())
		expect(moved.cursor).toEqual({ x: -35, y: 10 })
	})

	test('no cursor while their pointer is off the canvas', () => {
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: [] })], camera, new Map())
		expect(mark.cursor).toBeNull()
	})

	test('their selection is outlined, standing off it, through the camera; ids not in this drawing are left out', () => {
		const elements = new Map<string, DrawingElement>([['a', rect('a')]])
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: ['a', 'gone'] })], camera, elements)
		expect(mark.outlines).toEqual([{ id: 'a', x: 116, y: 86, w: 208, h: 108, angle: 0 }])
	})

	test('a turned shape is outlined turned', () => {
		const elements = new Map<string, DrawingElement>([['a', rect('a', { angle: 30 })]])
		const [mark] = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: ['a'] })], camera, elements)
		expect(mark.outlines[0]).toMatchObject({ x: 116, y: 86, angle: 30 })
	})

	test('a place that isn’t a drawing’s, or is malformed, draws nothing or no cursor', () => {
		expect(peerMarks([peer(null), peer({ kind: 'sheet', sheet: 's', ranges: [], row: 0, col: 0, editing: false })], camera, new Map())).toEqual([])
		const odd = { kind: 'drawing', x: 'NaN', y: Infinity, selected: [3, 'a'] } as unknown as Place
		expect(drawingPlaceOf(odd)).toEqual({ kind: 'drawing', x: null, y: null, selected: ['a'] })
	})

	test('an id sent more than once is outlined once (the outlines are keyed by id)', () => {
		const repeated = { kind: 'drawing', x: null, y: null, selected: ['a', 'b', 'a', 'a'] } as Place
		expect(drawingPlaceOf(repeated)?.selected).toEqual(['a', 'b'])
		const elements = new Map<string, DrawingElement>([['a', rect('a')]])
		expect(peerMarks([peer(repeated)], camera, elements)[0].outlines.map((o) => o.id)).toEqual(['a'])
	})

	test('the name tag’s text is readable on their colour', () => {
		expect(labelInk('#ffcc00')).toBe('#000000')
		expect(labelInk('#1e3a8a')).toBe('#ffffff')
		expect(peerMarks([peer({ kind: 'drawing', x: 0, y: 0, selected: [] }, { color: '#1e3a8a' })], camera, new Map())[0].ink).toBe('#ffffff')
	})

	test('a screen reader hears who is here', () => {
		const marks = peerMarks([peer({ kind: 'drawing', x: null, y: null, selected: [] }), peer({ kind: 'drawing', x: null, y: null, selected: [] }, { id: 8, name: 'Tom' })], camera, new Map())
		expect(hereText(marks)).toBe('Basia and Tom are here')
		expect(hereText(marks.slice(0, 1))).toBe('Basia is here')
		expect(hereText([])).toBe('')
	})
})

describe('the others, played back', () => {
	test('each pointer where their motion has it now; the place’s until motion comes; none off the canvas', () => {
		const at = { kind: 'drawing', x: 1, y: 2, selected: [] } as Place
		const frame = (place: Place | null, point: number[] | null): PeerFrame => ({ peer: peer(place), point, drafts: [] })
		expect(playedPeers([frame(at, [5, 6, 9, 9])])[0].place).toEqual({ kind: 'drawing', x: 5, y: 6, selected: [] })
		expect(playedPeers([frame(at, null)])[0].place).toEqual(at)
		const off = { kind: 'drawing', x: null, y: null, selected: [] } as Place
		expect(playedPeers([frame(off, [5, 6])])[0].place).toEqual(off)
	})
})

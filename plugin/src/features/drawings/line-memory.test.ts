import { describe, expect, test } from 'bun:test'
import { lineLookOf, loadLineLooks, saveLineLooks, touchedLine } from './line-memory'
import type { BoxElement, PathElement } from './model'

/** An arrow from (0, 0) to (100, 0), with `over`. */
const arrow = (id: string, over: Partial<PathElement> = {}): PathElement => ({ id, type: 'arrow', x: 0, y: 0, w: 100, h: 0, points: [[0, 0], [100, 0]], ...over })
const rect: BoxElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }

/** A local storage held in a map. */
function memoryStorage() {
	const map = new Map<string, string>()
	return { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), map }
}

describe('the last line’s look', () => {
	test('a line’s look is its style, not where it is or what it’s on', () => {
		const look = lineLookOf(arrow('a', { stroke: 'red', strokeWidth: 0.75, strokeEdges: 'square', endHead: 'triangle', route: 'elbow', start: { id: 'r' }, text: 'Label' }))
		expect(look).toEqual({ stroke: 'red', strokeWidth: 0.75, strokeEdges: 'square', endHead: 'triangle', route: 'elbow' })
	})

	test('a new line is the one touched', () => {
		const made = arrow('a', { stroke: 'blue' })
		expect(touchedLine([rect], [rect, made])).toBe(made)
	})

	test('a line restyled is; one only moved or re-routed is not', () => {
		const a = arrow('a')
		const b = arrow('b')
		expect(touchedLine([rect, a, b], [rect, { ...a, x: 40 }, b])).toBeNull()
		const restyled: PathElement = { ...b, strokeStyle: 'dashed' }
		expect(touchedLine([rect, a, b], [rect, { ...a, x: 40 }, restyled])).toBe(restyled)
	})

	test('closing a line into a polygon teaches nothing (it drops the ends and route the next arrow would keep)', () => {
		const a = arrow('a', { stroke: 'red', endHead: 'arrow', route: 'elbow' })
		const closed: PathElement = { ...a, closed: true, endHead: undefined, route: undefined }
		expect(touchedLine([rect, a], [rect, closed])).toBeNull()
	})

	test('several new lines at once (a pasted or inserted diagram) teach nothing; several restyled alike do', () => {
		expect(touchedLine([rect], [rect, arrow('a', { strokeStyle: 'dotted' }), arrow('b')])).toBeNull()
		expect(touchedLine([rect], [rect, arrow('a'), arrow('b')])).toBeNull()
		const a = arrow('a')
		const b = arrow('b')
		const redA: PathElement = { ...a, stroke: 'red' }
		const redB: PathElement = { ...b, stroke: 'red' }
		expect(touchedLine([a, b], [redA, redB])).toBe(redB)
		expect(touchedLine([a, b], [redA, { ...b, stroke: 'blue' }])).toBeNull()
	})

	test('shapes don’t count', () => {
		expect(touchedLine([rect], [{ ...rect, stroke: 'red' }])).toBeNull()
	})

	test('looks are kept and read back by kind; anything else stored is dropped', () => {
		const storage = memoryStorage()
		saveLineLooks(storage, { arrow: { stroke: 'red', endHead: 'arrow' }, line: { strokeWidth: 1 } })
		expect(loadLineLooks(storage)).toEqual({ arrow: { stroke: 'red', endHead: 'arrow' }, line: { strokeWidth: 1 } })
		storage.map.set('oxidian-drawing-line-looks', JSON.stringify({ arrow: { stroke: 'red', points: [[0, 0]], id: 'x' }, rect: {} }))
		expect(loadLineLooks(storage)).toEqual({ arrow: { stroke: 'red' } })
	})

	test('nothing kept, or something unreadable, is no look', () => {
		expect(loadLineLooks(undefined)).toEqual({})
		const storage = memoryStorage()
		expect(loadLineLooks(storage)).toEqual({})
		storage.map.set('oxidian-drawing-line-looks', '{not json')
		expect(loadLineLooks(storage)).toEqual({})
	})
})

import { describe, expect, test } from 'bun:test'
import { selectableIds, withoutHidden } from './host-hidden'
import type { DrawingElement } from './model'

/** A pen stroke, a rectangle and a text: the host below hides the stroke and the rectangle (a PDF's ink). */
const elements = [
	{ id: 's', type: 'stroke', x: 0, y: 0, points: [] },
	{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 },
	{ id: 't', type: 'text', x: 0, y: 0, text: 'kept' }
] as unknown as DrawingElement[]
const hidesShapes = (el: DrawingElement) => el.type !== 'text'

describe('Select all and the host’s select', () => {
	test('choose only what the host doesn’t hide', () => {
		expect([...selectableIds(elements, hidesShapes)]).toEqual(['t'])
		expect([...selectableIds(elements, hidesShapes, ['s', 't', 'gone'])]).toEqual(['t'])
	})

	test('without a test from the host, everything there is chosen (as before the hook)', () => {
		expect([...selectableIds(elements, undefined)]).toEqual(['s', 'r', 't'])
		expect([...selectableIds(elements, undefined, ['r', 'gone'])]).toEqual(['r'])
	})

	test('a comment pin is never chosen, by Select all or by the host, even where the host hides nothing', () => {
		const pin = { id: 'p', type: 'comment', x: 0, y: 0, w: 0, h: 0, thread: 'k3a9x2m1' } as unknown as DrawingElement
		const withPin = [...elements, pin]
		expect([...selectableIds(withPin, undefined)]).toEqual(['s', 'r', 't'])
		expect([...selectableIds(withPin, undefined, ['p', 't'])]).toEqual(['t'])
	})
})

describe('a selection when the host hides some of it', () => {
	test('loses what is hidden, and keeps the rest', () => {
		expect([...withoutHidden(new Set(['s', 't']), elements, hidesShapes)]).toEqual(['t'])
	})

	test('is the same set when nothing in it is hidden, so keeping it up to date wakes nothing', () => {
		const selected = new Set(['t'])
		expect(withoutHidden(selected, elements, hidesShapes)).toBe(selected)
		expect(withoutHidden(selected, elements, undefined)).toBe(selected)
	})
})

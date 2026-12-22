import { describe, expect, test } from 'bun:test'
import type { DrawingElement } from '../../drawings/model'
import type { Snippet } from './model'
import type { Box } from './place'
import { sign, type SignView } from './sign'

/** A PDF view that records what *Sign* asked of it, in order. */
function fakeView(area: Box | null, options: { failPlace?: boolean } = {}) {
	const calls: string[] = []
	const placed: DrawingElement[][] = []
	const view: SignView = {
		pickArea: async () => {
			calls.push('pickArea')
			return area
		},
		place: (elements) => {
			calls.push('place')
			if (options.failPlace) throw new Error('read-only')
			placed.push(elements)
		},
		done: async () => {
			calls.push('done')
		},
		back: () => calls.push('back')
	}
	return { view, calls, placed }
}

const stroke = { id: 's', type: 'stroke', x: 0, y: 0, w: 100, h: 40, points: [[0, 0, 0.5], [100, 40, 0.5]], size: 2 } as DrawingElement
const snippets: Snippet[] = [
	{ path: 'S/Stamp.md', name: 'Stamp', kind: 'text', elements: [{ id: 't', type: 'text', x: 0, y: 0, w: 60, h: 20, text: 'Paid', fontSize: 14 } as DrawingElement] },
	{ path: 'S/Signature.md', name: 'Signature', kind: 'drawn', elements: [stroke] }
]
const now = new Date(2026, 11, 12, 9, 5)

describe('sign', () => {
	test('places the signature and the date in the area picked, then goes back', async () => {
		const { view, calls, placed } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		expect(await sign(view, { snippets, text: { now } })).toBe('signed')
		expect(calls).toEqual(['pickArea', 'place', 'done', 'back'])
		expect(placed[0].map((el) => el.type)).toEqual(['stroke', 'text'])
		expect(placed[0][1].text).toBe('2026-12-12')
		expect(placed[0].every((el) => el.snippet === 'S/Signature.md')).toBe(true)
	})

	test('the signature chosen in the settings, and the date in the format asked for', async () => {
		const { view, placed } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		await sign(view, { snippets, preferred: 'S/Stamp.md', text: { now, locale: 'en' }, dateFormat: 'D MMM YYYY' })
		expect(placed[0].map((el) => el.text)).toEqual(['Paid', '12 Dec 2026'])
	})

	test('a text signature’s variables are worked out', async () => {
		const { view, placed } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		const typed: Snippet = { path: 'S/Signature.md', name: 'Signature', kind: 'text', elements: [{ id: 't', type: 'text', x: 0, y: 0, w: 60, h: 20, text: '{{author}}', fontSize: 14 } as DrawingElement] }
		await sign(view, { snippets: [typed], text: { now, properties: { author: 'Ann Smith' } } })
		expect(placed[0][0].text).toBe('Ann Smith')
	})

	test('without a signature it asks for one and carries on with it', async () => {
		const { view, calls, placed } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		const make = async () => {
			calls.push('make')
			return snippets[1]
		}
		expect(await sign(view, { snippets: [snippets[0]], make, text: { now } })).toBe('signed')
		expect(calls).toEqual(['make', 'pickArea', 'place', 'done', 'back'])
		expect(placed[0][0].snippet).toBe('S/Signature.md')
	})

	test('with none made either, it asks for no area', async () => {
		const { view, calls } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		expect(await sign(view, { snippets: [snippets[0]], make: async () => null, text: { now } })).toBe('no-signature')
		expect(calls).toEqual([])
	})

	test('the one picked from the menu, and no date when it’s turned off', async () => {
		const { view, placed } = fakeView({ x: 0, y: 0, w: 300, h: 60 })
		await sign(view, { snippets, using: snippets[0], text: { now }, dateFormat: null })
		expect(placed[0].map((el) => el.text)).toEqual(['Paid'])
	})

	test('a click signs there at the signature’s usual size, and leaves the zoom alone', async () => {
		const { view, calls, placed } = fakeView({ x: 200, y: 300, w: 0, h: 0 })
		expect(await sign(view, { snippets, text: { now } })).toBe('signed')
		expect(calls).toEqual(['pickArea', 'place', 'done'])
		const [ink, date] = placed[0]
		expect(ink.w).toBe(100)
		expect(ink.x + ink.w / 2).toBeCloseTo(200)
		expect(ink.y + ink.h / 2).toBeCloseTo(300)
		expect(date.x).toBeGreaterThan(ink.x + ink.w)
		expect(date.y + date.h / 2).toBeCloseTo(300)
	})

	test('no area picked: nothing is placed, and the view is left as the person left it', async () => {
		const { view, calls } = fakeView(null)
		expect(await sign(view, { snippets, text: { now } })).toBe('cancelled')
		expect(calls).toEqual(['pickArea'])
	})

	test('placing that fails still goes back, and the failure reaches the caller', async () => {
		const { view, calls } = fakeView({ x: 0, y: 0, w: 300, h: 60 }, { failPlace: true })
		await expect(sign(view, { snippets, text: { now } })).rejects.toThrow('read-only')
		expect(calls).toEqual(['pickArea', 'place', 'back'])
	})
})

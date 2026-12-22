import { describe, expect, test } from 'bun:test'
import { boundsOfAll } from '../../drawings/edit'
import type { DrawingElement } from '../../drawings/model'
import { defaultScale, dropSnippet, placeSnippet, signInArea, viewCentre, worldAt, type Box } from './place'

/** Random numbers that repeat run to run (a Park–Miller generator), for ids. */
function counting(seed = 7) {
	let state = seed
	return () => (state = (state * 16807) % 2147483647) / 2147483647
}

/** A signature: a stroke and an arrow from a box to it, grouped, 200 × 80 at (100, 50). */
function signature(): DrawingElement[] {
	return [
		{ id: 's', type: 'stroke', x: 100, y: 50, w: 200, h: 80, points: [[0, 0, 0.5], [200, 80, 0.7, 1]], size: 4, groups: ['g'] },
		{ id: 'b', type: 'rectangle', x: 160, y: 90, w: 40, h: 20, strokeWidth: 2, radius: 6, groups: ['g'], bind: { fill: 'colour' } },
		{ id: 'a', type: 'arrow', x: 140, y: 60, w: 60, h: 0, points: [[0, 0], [60, 0]], strokeWidth: 2, start: { id: 'b' }, end: { id: 's' }, groups: ['g'] }
	] as DrawingElement[]
}

const snippet = (elements: DrawingElement[]) => ({ path: 'Snippets/Signature.md', elements })

describe('placeSnippet', () => {
	const placed = placeSnippet(snippet(signature()), { x: 300, y: 400 }, 0.5, { random: counting() })
	const byType = (type: string) => placed.find((el) => el.type === type)!

	test('copies with new ids; groups and arrows’ ends follow the copies', () => {
		expect(placed.map((el) => el.id)).not.toContain('s')
		expect(new Set(placed.map((el) => el.id)).size).toBe(3)
		const group = byType('stroke').groups![0]
		expect(group).not.toBe('g')
		expect(placed.every((el) => el.groups?.[0] === group)).toBe(true)
		const arrow = byType('arrow') as DrawingElement & { start: { id: string }; end: { id: string } }
		expect(arrow.start.id).toBe(byType('rectangle').id)
		expect(arrow.end.id).toBe(byType('stroke').id)
	})

	test('every placed element names the snippet it came from (Save a copy reads it)', () => {
		expect(placed.map((el) => el.snippet)).toEqual(['Snippets/Signature.md', 'Snippets/Signature.md', 'Snippets/Signature.md'])
	})

	test('scaled: boxes, points and lengths, but not a stroke’s widths and corners', () => {
		const stroke = byType('stroke')
		expect([stroke.w, stroke.h, stroke.size]).toEqual([100, 40, 2])
		expect(stroke.points).toEqual([[0, 0, 0.5], [100, 40, 0.7, 1]])
		const box = byType('rectangle')
		expect([box.w, box.h, box.strokeWidth, box.radius]).toEqual([20, 10, 1, 3])
	})

	test('centred on the point, and the parts keep their places relative to each other', () => {
		// (The copied arrow is routed again from its box's edge, so the box isn't exactly the stroke's.)
		const box = boundsOfAll(placed)!
		expect(box.x + box.w / 2).toBeCloseTo(300)
		expect(box.y + box.h / 2).toBeCloseTo(400)
		expect(box.w).toBeCloseTo(100)
		expect([byType('rectangle').x - byType('stroke').x, byType('rectangle').y - byType('stroke').y]).toEqual([30, 20])
	})

	test('bound settings are dropped: the values they read are the snippet note’s', () => {
		expect(byType('rectangle').bind).toBeUndefined()
	})

	test('the snippet itself is left as it was', () => {
		const elements = signature()
		placeSnippet(snippet(elements), { x: 0, y: 0 }, 2)
		expect(elements).toEqual(signature())
	})

	test('texts are worked out when asked; an empty snippet places nothing', () => {
		const stamp = [{ id: 't', type: 'text', x: 0, y: 0, w: 50, h: 20, text: 'Paid {{date}}', fontSize: 20 }] as DrawingElement[]
		expect(placeSnippet(snippet(stamp), { x: 0, y: 0 }, 1, { text: (t) => t.replace('{{date}}', 'today') })[0].text).toBe('Paid today')
		expect(placeSnippet(snippet(stamp), { x: 0, y: 0 }, 1)[0].text).toBe('Paid {{date}}')
		expect(placeSnippet(snippet([]), { x: 0, y: 0 }, 1)).toEqual([])
	})
})

describe('defaultScale', () => {
	test('a drawn snippet shrinks into a signature’s room on the page', () => {
		// 200 × 80 into 144 × 56: the height decides.
		expect(defaultScale(snippet(signature()))).toBeCloseTo(56 / 80)
	})

	test('a small one is never enlarged', () => {
		const dot = [{ id: 'r', type: 'rectangle', x: 0, y: 0, w: 10, h: 10 }] as DrawingElement[]
		expect(defaultScale(snippet(dot))).toBe(1)
	})

	test('a text snippet’s largest text comes out at body size', () => {
		const stamp = [
			{ id: 't', type: 'text', x: 0, y: 0, w: 400, h: 40, text: 'RECEIVED', fontSize: 22 },
			{ id: 'u', type: 'text', x: 0, y: 40, w: 400, h: 20, text: '{{date}}', fontSize: 11 }
		] as DrawingElement[]
		expect(defaultScale(snippet(stamp))).toBeCloseTo(11 / 22)
	})

	test('dropSnippet places at that scale and works out the texts', () => {
		const stamp = [{ id: 't', type: 'text', x: 0, y: 0, w: 100, h: 28, text: 'On {{date}}', fontSize: 22 }] as DrawingElement[]
		const [placed] = dropSnippet(snippet(stamp), { x: 50, y: 50 }, (t) => t.replace('{{date}}', '1 May'))
		expect(placed).toMatchObject({ text: 'On 1 May', fontSize: 11, w: 50, h: 14, x: 25, y: 43, snippet: 'Snippets/Signature.md' })
	})
})

describe('pointer to world', () => {
	const camera = { x: 40, y: -20, zoom: 2 }
	const canvas = { left: 100, top: 50, width: 800, height: 600 }

	test('as the editor works it out: less the canvas’s corner and the camera, over the zoom', () => {
		expect(worldAt(camera, canvas, 340, 230)).toEqual({ x: 100, y: 100 })
	})

	test('the middle of the view', () => {
		expect(viewCentre(camera, canvas)).toEqual({ x: 180, y: 160 })
	})
})

describe('signInArea', () => {
	const sig = () => snippet(signature())

	test('the signature fills the area’s left part, the date beside it, all inside the area', () => {
		const area: Box = { x: 100, y: 700, w: 300, h: 60 }
		const placed = signInArea(sig(), '2026-12-12', area, { random: counting() })
		const date = placed.at(-1)!
		expect(date).toMatchObject({ type: 'text', text: '2026-12-12', snippet: 'Snippets/Signature.md' })
		const signed = boundsOfAll(placed.slice(0, -1))!
		expect(date.x).toBeGreaterThan(signed.x + signed.w)
		expect(date.y + date.h / 2).toBeCloseTo(area.y + area.h / 2)
		const all = boundsOfAll(placed)!
		expect(all.x).toBeGreaterThanOrEqual(area.x)
		expect(all.y).toBeGreaterThanOrEqual(area.y)
		expect(all.x + all.w).toBeLessThanOrEqual(area.x + area.w)
		expect(all.y + all.h).toBeLessThanOrEqual(area.y + area.h)
	})

	test('a narrower area gets a smaller date, still beside the signature', () => {
		const area: Box = { x: 0, y: 0, w: 195, h: 53 }
		const placed = signInArea(sig(), '2026-12-12', area)
		const date = placed.at(-1)!
		const signed = boundsOfAll(placed.slice(0, -1))!
		expect(date.x).toBeGreaterThan(signed.x + signed.w)
		expect(date.x + date.w).toBeLessThanOrEqual(area.w)
		expect(date.fontSize).toBeGreaterThanOrEqual(7)
	})

	test('what’s placed is one group, the date apart from it so it can be left out', () => {
		const loose = signature().map(({ groups: _, ...el }) => el as DrawingElement)
		const placed = signInArea(snippet(loose), 'today', { x: 0, y: 0, w: 300, h: 60 })
		const outer = placed.map((el) => el.groups?.at(-1))
		expect(outer[0]).toBeDefined()
		expect(new Set(outer.slice(0, 3)).size).toBe(1)
		expect(outer[3]).toBeUndefined()
	})

	test('with no room beside it, the date goes under the signature', () => {
		const area: Box = { x: 0, y: 0, w: 90, h: 120 }
		const placed = signInArea(sig(), 'Saturday 12 December 2026', area)
		const date = placed.at(-1)!
		const signed = boundsOfAll(placed.slice(0, -1))!
		expect(date.y).toBeGreaterThan(signed.y + signed.h)
		expect(date.x).toBeCloseTo(signed.x)
	})

	/** The signature (a picture of one) and the date of what's placed, and the signature's own proportions. */
	const parts = (area: Box, date = '2026-12-12', page?: Box) => {
		const picture = [{ id: 'p', type: 'image', x: 5, y: 7, w: 240, h: 90, src: 'a.png' } as DrawingElement]
		const placed = signInArea(snippet(picture), date, area, { page })
		const own = boundsOfAll(picture)!
		return { signed: boundsOfAll(date ? placed.slice(0, -1) : placed)!, date: date ? placed.at(-1)! : null, ratio: own.w / own.h }
	}

	test.each([0, 1, 3, 11])('dragged along a line, %d points high: as long as the line lets it, standing on it', (h) => {
		const line: Box = { x: 100, y: 500, w: 200, h }
		const { signed, date, ratio } = parts(line)
		expect(signed.w).toBeGreaterThan(100)
		expect(signed.w / signed.h).toBeCloseTo(ratio)
		expect(signed.y + signed.h).toBeCloseTo(500 + h)
		expect(signed.x).toBeCloseTo(100)
		expect(date!.y + date!.h).toBeCloseTo(500 + h)
		expect(date!.x).toBeGreaterThan(signed.x + signed.w)
		expect(date!.x + date!.w).toBeLessThanOrEqual(300 + 1e-6)
		// With no date it has the whole line, up to an inch above it.
		const alone = parts({ ...line, w: 150 }, '').signed
		expect(alone.w).toBeCloseTo(150)
		expect(parts({ ...line, w: 2000 }, '').signed.h).toBeCloseTo(72)
	})

	test.each([0, 5])('dragged straight down, %d points wide: as high as was dragged, in its own proportions', (w) => {
		const { signed, ratio } = parts({ x: 100, y: 300, w, h: 60 })
		expect(signed.h).toBeGreaterThan(40)
		expect(signed.w / signed.h).toBeCloseTo(ratio)
		expect(signed.y).toBeGreaterThanOrEqual(300)
		expect(signed.y + signed.h).toBeLessThanOrEqual(360)
		// (A long one doesn't send it off the page.)
		expect(parts({ x: 100, y: 0, w, h: 700 }).signed.w).toBeLessThanOrEqual(288)
	})

	/** How much the signature's width changes, at most, from one point of drift to the next. */
	const steepest = (areas: Box[]) => {
		const widths = areas.map((area) => parts(area).signed.w)
		return Math.max(...widths.slice(1).map((w, i) => Math.max(w / widths[i], widths[i] / w)))
	}
	const drifts = (most: number) => Array.from({ length: most + 1 }, (_, n) => n)

	test('a hand that drifts along the line signs at the same size: no jump from a line to a box', () => {
		// (The review's drag: 200 long, drifting 11 points and then 12.)
		const wide = parts({ x: 100, y: 500, w: 200, h: 11 }).signed.w
		for (const h of [12, 16, 24, 30]) expect(parts({ x: 100, y: 500 - h, w: 200, h }).signed.w).toBeCloseTo(wide)
		for (const w of [100, 200, 400]) expect(steepest(drifts(w).map((h) => ({ x: 100, y: 500, w, h })))).toBeLessThan(1.15)
	})

	test('nor for one dragged down that drifts sideways', () => {
		const wide = parts({ x: 100, y: 300, w: 11, h: 100 }).signed.w
		expect(parts({ x: 100, y: 300, w: 13, h: 100 }).signed.w).toBeGreaterThan(wide * 0.9)
		for (const h of [60, 100, 200]) expect(steepest(drifts(h).map((w) => ({ x: 100, y: 300, w, h })))).toBeLessThan(1.25)
	})

	test('it stays on the page: under its top edge, inside its right one', () => {
		const page: Box = { x: 50, y: 1000, w: 595, h: 842 }
		const inside = (area: Box, date?: string) => {
			const { signed, date: dated } = parts(area, date, page)
			for (const box of [signed, ...(dated ? [dated] : [])]) {
				expect(box.x).toBeGreaterThanOrEqual(page.x - 1e-6)
				expect(box.y).toBeGreaterThanOrEqual(page.y - 1e-6)
				expect(box.x + box.w).toBeLessThanOrEqual(page.x + page.w + 1e-6)
				expect(box.y + box.h).toBeLessThanOrEqual(page.y + page.h + 1e-6)
			}
			return signed
		}
		// Along a line 20 points under the top: smaller, and still standing on it.
		const low = inside({ x: 100, y: 1020, w: 200, h: 0 })
		expect(low.y + low.h).toBeCloseTo(1020)
		// Down near the right edge, and a click in the corner.
		expect(inside({ x: 620, y: 1300, w: 3, h: 60 }).h).toBeGreaterThan(40)
		inside({ x: 640, y: 1005, w: 0, h: 0 })
		inside({ x: 640, y: 1840, w: 0, h: 0 }, '')
	})

	test('a drag too small to be an area is a click there', () => {
		const { signed } = parts({ x: 100, y: 300, w: 4, h: 3 })
		expect(signed.w).toBeGreaterThan(60)
		expect(signed.x + signed.w / 2).toBeCloseTo(102)
	})

	test('with no date the signature has the whole area', () => {
		const signed = boundsOfAll(signInArea(sig(), '', { x: 0, y: 0, w: 100, h: 400 }))!
		expect(signed.w).toBeCloseTo(90)
	})

	test('every element is marked as the signature, and no date places only the signature', () => {
		expect(signInArea(sig(), '', { x: 0, y: 0, w: 300, h: 60 })).toHaveLength(3)
		expect(signInArea(sig(), 'today', { x: 0, y: 0, w: 300, h: 60 }).every((el) => el.snippet === 'Snippets/Signature.md')).toBe(true)
	})
})

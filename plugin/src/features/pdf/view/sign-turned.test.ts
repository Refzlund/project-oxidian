import { describe, expect, mock, test } from 'bun:test'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import type { DrawingElement } from '../../drawings/model'
import type { DisplayBox } from '../core/coords'
import type { InkAnnotation, PageGeometry } from '../core/types'
import { sign } from '../snippets/sign'
import { arrange, inkOnCanvas, pageOfNew, storedFrom } from './canvas-elements'
import type { PdfViewContext } from './extensions'

/*
	*Sign* on a page that's turned, from the area dragged on screen to the companion note and back: the signature
	stands on the line as the person sees the page, and stays on the page's box as it's shown.
*/

// (*Sign* hides its hint once an area is picked.)
mock.module('obsidian', () => ({ ...obsidianStandIns, Notice: class { hide() {} } }))
const { signView } = await import('./snippets-wiring')

const picture = { id: 'p', type: 'image', x: 0, y: 0, w: 240, h: 90, src: 'S/Signature.png' } as DrawingElement
const signature = { path: 'S/Signature.md', name: 'Signature', kind: 'image' as const, elements: [picture] }

/** Signs in `area` (from the page's top-left as shown) on page 2 of a PDF turned so; what's placed, stored and shown again. */
async function signed(geometry: PageGeometry, turn: number, area: DisplayBox) {
	const arrangement = arrange([geometry, geometry], turn, { mode: 'column' }, [])
	const page = arrangement.slots[1].page
	let placed: DrawingElement[] = []
	const ctx = {
		pdf: { arrangement },
		pickArea: async () => ({ ...area, x: page.x + area.x, y: page.y + area.y }),
		zoomBack: () => true,
		session: { insert: (elements: DrawingElement[]) => (placed = elements) }
	} as unknown as PdfViewContext
	await sign(signView(ctx), { snippets: [signature], text: { now: new Date(2026, 11, 22) } })

	const stamped = placed.map((el) => ({ ...el, page: pageOfNew(el, arrangement.slots), map: 0 }) as DrawingElement)
	const stored = storedFrom(stamped, [], new Map(), arrangement, 0) as InkAnnotation[]
	const [ink, date] = inkOnCanvas(stored, arrangement).elements.map((el) => ({ ...el, x: el.x - page.x, y: el.y - page.y }))
	return { page, stored, ink, date }
}

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

describe('signing on a turned page', () => {
	test.each([
		['turned by its own /Rotate', { ...letter, rotate: 90 as const }, 0],
		['turned in the view', letter, 270],
		['upside down', letter, 180]
	])('%s: it stands on the line dragged, upright as shown', async (_, geometry, turn) => {
		const { page, stored, ink, date } = await signed(geometry, turn, { x: 100, y: 400, w: 200, h: 16 })
		expect(stored.map((el) => el.page)).toEqual([2, 2])
		expect(ink.x).toBeCloseTo(100)
		expect(ink.y + ink.h).toBeCloseTo(416)
		expect(ink.w).toBeCloseTo(130)
		expect(((ink.angle ?? 0) % 360) + 0).toBeCloseTo(0)
		expect(date.y + date.h).toBeCloseTo(416)
		expect([page.w, page.h]).toEqual(turn === 180 ? [612, 792] : [792, 612])
	})

	test('near the top and right edges as they’re shown, it stays on the page', async () => {
		const top = await signed({ ...letter, rotate: 90 }, 0, { x: 500, y: 20, w: 250, h: 0 })
		expect(top.ink.y).toBeCloseTo(0)
		expect(top.ink.y + top.ink.h).toBeCloseTo(20)
		// (780 across is on this page only because it's turned: upright it's 612 wide.)
		const right = await signed({ ...letter, rotate: 90 }, 0, { x: 780, y: 300, w: 2, h: 60 })
		expect(right.date.x + right.date.w).toBeLessThanOrEqual(792 + 1e-6)
		expect(right.ink.x).toBeGreaterThan(450)
		expect(right.stored.every((el) => el.page === 2)).toBe(true)
	})
})

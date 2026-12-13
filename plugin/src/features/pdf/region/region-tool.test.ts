import { expect, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import type { PageGeometry } from '../core/types'
import type { PdfViewContext } from '../view/extensions'
import { RegionTool, regionKeys } from './region-tool'

/*
	The *Region* tool as a view runs it: dragged over a fake view's pages, its keys heard as the view hears them
	before the editor (`regionKeys`), and an embed's pages kept out of sight (`hidden`) never counted.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A slot of one letter page at world `y`; `hidden` as an embed edited in place places the pages it doesn't show. */
const slot = (y: number, hidden = false) => ({ page: { x: 0, y, w: 612, h: 792 }, extent: { x: 0, y, w: 612, h: 792 }, ...(hidden ? { hidden: true as const } : {}) })

/**
 * A view of `Paper.pdf` showing `slots` (page 1 first) to a 612 × 792 pane at 100%, nothing selected.
 * @returns the context, what it copied and the marquees it was shown (null: taken away)
 */
function viewOf(slots: ReturnType<typeof slot>[]) {
	const copied: { text: string; what: string }[] = []
	const marquees: unknown[] = []
	const ctx = {
		app: { vault: {}, metadataCache: { fileToLinktext: () => 'Paper.pdf' } },
		file: { name: 'Paper.pdf', basename: 'Paper', path: 'Paper.pdf' },
		pdf: {
			arrangement: { slots, matrices: slots.map(() => displayMatrix(letter)) },
			geometries: slots.map(() => letter),
			labels: null,
			layer: { setMarquee: (box: unknown) => marquees.push(box) }
		},
		session: { activeTool: 'pdf-region', camera: { x: 0, y: 0, zoom: 1 } },
		el: { clientWidth: 612, clientHeight: 792, ownerDocument: { getSelection: () => null }, contains: () => false },
		selection: () => null,
		worldBox: (page: number) => ({ x: 0, y: 0, w: page, h: page }),
		copy: (text: string, what: string) => copied.push({ text, what })
	} as unknown as PdfViewContext
	return { ctx, copied, marquees }
}

/** A key as the view hears it, outside any field. */
const key = (k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
	({ key: k, ctrlKey: !!mods.ctrl, metaKey: false, shiftKey: !!mods.shift, altKey: false, target: null }) as unknown as KeyboardEvent

const copyEmbedKey = key('C', { ctrl: true, shift: true })

/** Drags the tool from one world point to another. */
function drag(region: RegionTool, from: [number, number], to: [number, number]) {
	const e = {} as PointerEvent
	region.tool.down!({ x: from[0], y: from[1] }, e)
	region.tool.move!({ x: to[0], y: to[1] }, e)
	region.tool.up!({ x: to[0], y: to[1] }, e)
}

test('a drag copies its region and keeps it outlined for Copy embed; Escape lets go of it, once', () => {
	const { ctx, copied, marquees } = viewOf([slot(0)])
	const region = new RegionTool(ctx)
	const keys = regionKeys(region, false)
	drag(region, [72.6, 100], [199.2, 50.4])
	expect(copied.map((c) => c.text)).toEqual(['![[Paper.pdf#page=1&rect=72,692,200,742]]'])
	expect(marquees.at(-1)).not.toBeNull()

	// Copy embed: the region just drawn first.
	expect(keys(copyEmbedKey, true)).toBe(true)
	expect(copied.at(-1)).toEqual({ text: '![[Paper.pdf#page=1&rect=72,692,200,742]]', what: 'Region embed copied' })

	// Escape takes the outline away and stops there; with nothing left to let go of, the editor has it (Select, or Done).
	expect(keys(key('Escape'), false)).toBe(false)
	expect(keys(key('Escape'), true)).toBe(true)
	expect(marquees.at(-1)).toBeNull()
	expect(keys(key('Escape'), true)).toBe(false)

	// Without the region, Copy embed is the page in view.
	expect(keys(copyEmbedKey, true)).toBe(true)
	expect(copied.at(-1)).toEqual({ text: '![[Paper.pdf#page=1]]', what: 'Embed of page 1 copied' })
})

test("in an embed edited in place, the pages it doesn't show are never dragged on nor copied", () => {
	// Page 1 hidden where the pane looks (a real layout puts it out of sight), page 2 the embed's, below the pane.
	const { ctx, copied } = viewOf([slot(0, true), slot(900)])
	const region = new RegionTool(ctx)
	drag(region, [72, 100], [200, 50])
	expect(copied).toEqual([])
	expect(regionKeys(region, false)(copyEmbedKey, true)).toBe(true)
	expect(copied).toEqual([{ text: '![[Paper.pdf#page=2]]', what: 'Embed of page 2 copied' }])
})

test('the tool has a key of its own', () => {
	expect(new RegionTool({} as never).tool.key).toBe('s')
})

import { expect, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import type { PageGeometry } from '../core/types'
import type { PdfViewContext } from '../view/extensions'
import { toolbarWith } from '../../drawings/tools'
import { RegionTool, regionKeys, type RegionAction } from './region-tool'

/*
	The *Embed region* tool as a view runs it: dragged over a fake view's pages, its menu read from a stand-in
	(`ShowRegionMenu`), its keys heard as the view hears them before the editor (`regionKeys`), and an embed's
	pages kept out of sight (`hidden`) never counted.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A slot of one letter page at world `y`; `hidden` as an embed edited in place places the pages it doesn't show. */
const slot = (y: number, hidden = false) => ({ page: { x: 0, y, w: 612, h: 792 }, extent: { x: 0, y, w: 612, h: 792 }, ...(hidden ? { hidden: true as const } : {}) })

/** Every layer, as the `embedLayers` setting writes them by default. */
const allLayers = 'highlights,ink,shapes,text,comments,bookmarks,covers'

/**
 * A view of `Paper.pdf` showing `slots` (page 1 first) to a 612 × 792 pane at 100%, nothing selected.
 * @param regionLayers - the `embedLayers` setting for regions (every kind else shows every layer)
 * @returns the context, what it copied and the marquees it was shown (null: taken away)
 */
function viewOf(slots: ReturnType<typeof slot>[], regionLayers = allLayers) {
	const copied: { text: string; what: string }[] = []
	const marquees: unknown[] = []
	const ctx = {
		app: { vault: {}, metadataCache: { fileToLinktext: () => 'Paper.pdf' } },
		plugin: { settings: { data: { pdf: { embedLayers: { region: regionLayers, page: allLayers, range: allLayers, whole: allLayers } } } } },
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
		// (The letter page upright: user y up from the page's foot, world y down from its slot's top.)
		worldBox: (page: number, r: number[]) => ({ x: r[0], y: slots[page - 1].page.y + 792 - r[3], w: r[2] - r[0], h: r[3] - r[1] }),
		copy: (text: string, what: string) => copied.push({ text, what })
	} as unknown as PdfViewContext
	return { ctx, copied, marquees }
}

/** A key as the view hears it, outside any field. */
const key = (k: string, mods: { ctrl?: boolean; shift?: boolean } = {}) =>
	({ key: k, ctrlKey: !!mods.ctrl, metaKey: false, shiftKey: !!mods.shift, altKey: false, target: null }) as unknown as KeyboardEvent

const copyEmbedKey = key('C', { ctrl: true, shift: true })

/** Drags the tool from one world point to another (let go at client 300, 200). */
function drag(region: RegionTool, from: [number, number], to: [number, number]) {
	const e = { clientX: 300, clientY: 200 } as PointerEvent
	region.tool.down!({ x: from[0], y: from[1] }, e)
	region.tool.move!({ x: to[0], y: to[1] }, e)
	region.tool.up!({ x: to[0], y: to[1] }, e)
}

/** The tool of a view, with the menus it opened (their actions, and where). */
function toolOf(ctx: ReturnType<typeof viewOf>['ctx']) {
	const menus: { actions: readonly RegionAction[]; at: { x: number; y: number } }[] = []
	const region = new RegionTool(ctx, (actions, at) => menus.push({ actions, at }))
	/** Runs the item of the last menu with this title. */
	const pick = (title: string) => {
		const action = menus.at(-1)?.actions.find((a) => a.title === title)
		if (!action) throw new Error(`No "${title}" in the menu`)
		action.run()
	}
	return { region, menus, pick }
}

test('a drag outlines its region and opens its menu: the embed link with annotations, and without', () => {
	const { ctx, copied, marquees } = viewOf([slot(0)])
	const { region, menus, pick } = toolOf(ctx)
	const keys = regionKeys(region, false)
	drag(region, [72.6, 100], [199.2, 50.4])
	// Nothing is copied until an item is picked; the menu opens where the pointer let go.
	expect(copied).toEqual([])
	expect(marquees.at(-1)).not.toBeNull()
	expect(menus.at(-1)?.at).toEqual({ x: 300, y: 200 })
	expect(menus.at(-1)?.actions.map((a) => a.title)).toEqual(['Copy embed link', 'Copy embed link without annotations', 'Save as image (a PNG attachment)'])

	pick('Copy embed link')
	expect(copied.at(-1)).toEqual({ text: '![[Paper.pdf#page=1&rect=72,692,200,742]]', what: 'Region of page 1: embed link copied' })
	pick('Copy embed link without annotations')
	expect(copied.at(-1)).toEqual({ text: '![[Paper.pdf#page=1&rect=72,692,200,742&annotations=none]]', what: 'Region of page 1: embed link without annotations copied' })

	// Copy embed: the region just drawn first, its layers left to the setting.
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

test('with regions set to show no annotations by default, the link with annotations names every layer', () => {
	const { ctx, copied } = viewOf([slot(0)], 'none')
	const { region, pick } = toolOf(ctx)
	drag(region, [72.6, 100], [199.2, 50.4])
	pick('Copy embed link')
	expect(copied.at(-1)?.text).toBe(`![[Paper.pdf#page=1&rect=72,692,200,742&annotations=${allLayers}]]`)
	pick('Copy embed link without annotations')
	expect(copied.at(-1)?.text).toBe('![[Paper.pdf#page=1&rect=72,692,200,742]]')
})

test('a right-click on the region opens its menu again; elsewhere on a page, the page’s two embed links', () => {
	const { ctx, copied } = viewOf([slot(0), slot(900)])
	const { region, menus, pick } = toolOf(ctx)
	drag(region, [72, 100], [200, 50])
	const at = { clientX: 10, clientY: 20 }

	expect(region.contextMenu(at, { x: 100, y: 70 })).toBe(true)
	expect(menus.at(-1)?.at).toEqual({ x: 10, y: 20 })
	expect(menus.at(-1)?.actions).toHaveLength(3)

	// Page 2, outside the region.
	expect(region.contextMenu(at, { x: 300, y: 1200 })).toBe(true)
	expect(menus.at(-1)?.actions.map((a) => a.title)).toEqual(['Copy embed link', 'Copy embed link without annotations'])
	pick('Copy embed link')
	expect(copied.at(-1)).toEqual({ text: '![[Paper.pdf#page=2]]', what: 'Page 2: embed link copied' })
	pick('Copy embed link without annotations')
	expect(copied.at(-1)?.text).toBe('![[Paper.pdf#page=2&annotations=none]]')

	// Between the pages, and with another tool in use, the editor keeps its own menu.
	const shown = menus.length
	expect(region.contextMenu(at, { x: 300, y: 850 })).toBe(false)
	;(ctx.session as { activeTool: string }).activeTool = 'select'
	expect(region.contextMenu(at, { x: 100, y: 70 })).toBe(false)
	expect(menus).toHaveLength(shown)
})

test("in an embed edited in place, the pages it doesn't show are never dragged on nor copied", () => {
	// Page 1 hidden where the pane looks (a real layout puts it out of sight), page 2 the embed's, below the pane.
	const { ctx, copied } = viewOf([slot(0, true), slot(900)])
	const { region, menus } = toolOf(ctx)
	drag(region, [72, 100], [200, 50])
	expect(menus).toEqual([])
	expect(copied).toEqual([])
	expect(regionKeys(region, false)(copyEmbedKey, true)).toBe(true)
	expect(copied).toEqual([{ text: '![[Paper.pdf#page=2]]', what: 'Embed of page 2 copied' }])
})

test('the tool is a button of its own in the toolbar, as drawings’ Frame, with a key of its own', () => {
	const { tool } = new RegionTool({} as never)
	expect(tool.key).toBe('s')
	expect(tool.group).toBeUndefined()
	// The PDF view hides the editor's Frame (and others); the tool stands on its own, not in the pointer group.
	const slots = toolbarWith([tool], ['frame'])
	expect(slots).toContainEqual({ tool: 'pdf-region' })
	expect(slots.find((s) => 'group' in s && s.group === 'pointer')).toEqual({ group: 'pointer', label: 'Select and move', tools: ['select', 'hand'] })
})

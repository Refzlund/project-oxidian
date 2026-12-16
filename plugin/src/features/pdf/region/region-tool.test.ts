import { describe, expect, spyOn, test } from 'bun:test'
import { displayMatrix } from '../core/coords'
import type { PageGeometry } from '../core/types'
import type { PdfViewContext } from '../view/extensions'
import { toolbarWith } from '../../drawings/tools'
import { afterGesture, RegionTool, regionKeys, type RegionAction } from './region-tool'
import type { UserRect } from '../core/types'

/*
	The *Embed region* tool as a view runs it: dragged over a fake view's pages, its menu read from a stand-in
	(`ShowRegionMenu`), its keys heard as the view hears them before the editor (`regionKeys`), and an embed's
	pages kept out of sight (`hidden`) never counted. A page's pictures come from a stand-in
	`PageLayer.pictures` the tests settle when they like, and a tap's click from a stand-in window.
*/

const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A slot of one letter page at world `y`; `hidden` as an embed edited in place places the pages it doesn't show. */
const slot = (y: number, hidden = false) => ({ page: { x: 0, y, w: 612, h: 792 }, extent: { x: 0, y, w: 612, h: 792 }, ...(hidden ? { hidden: true as const } : {}) })

/** Every layer, as the `embedLayers` setting writes them by default. */
const allLayers = 'highlights,ink,shapes,text,comments,bookmarks,covers'

/** A stand-in window: the clicks listened for and the timers set, run when a test says. */
function fakeWindow() {
	const clicks = new Set<() => void>()
	const timers = new Map<number, () => void>()
	let last = 0
	const win = {
		addEventListener: (type: string, listener: () => void) => void (type === 'click' && clicks.add(listener)),
		removeEventListener: (_type: string, listener: () => void) => void clicks.delete(listener),
		setTimeout: (run: () => void) => (timers.set(++last, run), last),
		clearTimeout: (id: number) => void timers.delete(id)
	}
	return {
		win: win as unknown as Window,
		/** A click dispatched to the window (the one a tap ends with). */
		click: () => [...clicks].forEach((listener) => listener()),
		/** Every timer set runs out. */
		elapse: () => [...timers.keys()].forEach((id) => (timers.get(id)?.(), timers.delete(id))),
		listening: () => clicks.size
	}
}

/**
 * A view of `Paper.pdf` showing `slots` (page 1 first) to a 612 × 792 pane at 100%, nothing selected.
 * @param regionLayers - the `embedLayers` setting for regions (every kind else shows every layer)
 * @param pictures - what `PageLayer.pictures` gives for a page (each call)
 * @param win - the view's window (none: a stand-in document without one)
 * @returns the context, what it copied and the marquees it was shown (null: taken away)
 */
function viewOf(slots: ReturnType<typeof slot>[], { regionLayers = allLayers, pictures, win }: { regionLayers?: string; pictures?: (page: number) => Promise<UserRect[]>; win?: Window } = {}) {
	const copied: { text: string; what: string }[] = []
	const marquees: unknown[] = []
	const doc = { getSelection: () => null, defaultView: win ?? null }
	const ctx = {
		app: { vault: {}, metadataCache: { fileToLinktext: () => 'Paper.pdf' } },
		plugin: { settings: { data: { pdf: { embedLayers: { region: regionLayers, page: allLayers, range: allLayers, whole: allLayers } } } } },
		file: { name: 'Paper.pdf', basename: 'Paper', path: 'Paper.pdf' },
		pdf: {
			arrangement: { slots, matrices: slots.map(() => displayMatrix(letter)) },
			geometries: slots.map(() => letter),
			labels: null,
			layer: { setMarquee: (box: unknown) => marquees.push(box), pictures: pictures ?? (async () => []) }
		},
		session: { activeTool: 'pdf-region', camera: { x: 0, y: 0, zoom: 1 } },
		el: { clientWidth: 612, clientHeight: 792, ownerDocument: doc, contains: () => false },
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

/** Drags the tool from one world point to another (let go at client 300, 200), with a mouse unless said. */
function drag(region: RegionTool, from: [number, number], to: [number, number], pointerType = 'mouse') {
	const e = { clientX: 300, clientY: 200, pointerType } as PointerEvent
	region.tool.down!({ x: from[0], y: from[1] }, e)
	region.tool.move!({ x: to[0], y: to[1] }, e)
	region.tool.up!({ x: to[0], y: to[1] }, e)
}

/** Clicks the tool at a world point (let go at client 40, 50). */
function click(region: RegionTool, at: [number, number], pointerType = 'mouse') {
	const e = { clientX: 40, clientY: 50, pointerType } as PointerEvent
	region.tool.down!({ x: at[0], y: at[1] }, e)
	region.tool.up!({ x: at[0], y: at[1] }, e)
}

/** Lets pending promises settle (a click waiting for its page's pictures). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** A picture on page 1, in user space: world x 100–300, y 92–292 on the upright letter page. */
const picture: UserRect = [100, 500, 300, 700]

/**
 * The tool of a view, with the menus it opened (their actions, where, and in which document).
 * @param readWait - how long a click waits for a page's pictures (ms)
 */
function toolOf(ctx: ReturnType<typeof viewOf>['ctx'], readWait?: number) {
	const menus: { actions: readonly RegionAction[]; at: { x: number; y: number }; doc: Document }[] = []
	const region = new RegionTool(ctx, (actions, at, doc) => menus.push({ actions, at, doc }), readWait)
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
	expect(copied.at(-1)).toEqual({ text: `![[Paper.pdf#page=1&rect=72,692,200,742&annotations=${allLayers}]]`, what: 'Region of page 1: embed link copied' })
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

test('the two links pin their annotations, whatever the embed setting shows by default', () => {
	for (const regionLayers of [allLayers, 'highlights', 'none']) {
		const { ctx, copied } = viewOf([slot(0)], { regionLayers })
		const { region, pick } = toolOf(ctx)
		drag(region, [72.6, 100], [199.2, 50.4])
		pick('Copy embed link')
		expect(copied.at(-1)?.text).toBe(`![[Paper.pdf#page=1&rect=72,692,200,742&annotations=${allLayers}]]`)
		pick('Copy embed link without annotations')
		expect(copied.at(-1)?.text).toBe('![[Paper.pdf#page=1&rect=72,692,200,742&annotations=none]]')
	}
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
	expect(copied.at(-1)).toEqual({ text: `![[Paper.pdf#page=2&annotations=${allLayers}]]`, what: 'Page 2: embed link copied' })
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

describe('the menu keeps appearing', () => {
	test('a click on a picture opens its menu, in the view’s own document (a pop-out’s, not the main window’s)', async () => {
		const { ctx, copied } = viewOf([slot(0)], { pictures: async () => [picture] })
		const { region, menus, pick } = toolOf(ctx)
		click(region, [200, 200])
		await settle()
		expect(menus).toHaveLength(1)
		expect(menus[0].doc).toBe(ctx.el.ownerDocument)
		expect(menus[0].at).toEqual({ x: 40, y: 50 })
		pick('Copy embed link without annotations')
		expect(copied.at(-1)?.text).toBe('![[Paper.pdf#page=1&rect=100,500,300,700&annotations=none]]')
		// A drag's and a right-click's menus too.
		drag(region, [72, 100], [200, 50])
		expect(region.contextMenu({ clientX: 1, clientY: 2 }, { x: 300, y: 600 })).toBe(true)
		expect(menus.map((m) => m.doc === ctx.el.ownerDocument)).toEqual([true, true, true])
	})

	test('a read of a page’s pictures that never settles doesn’t hold later clicks: the next one reads again', async () => {
		let reads = 0
		const pictures = () => (++reads === 1 ? new Promise<UserRect[]>(() => {}) : Promise.resolve([picture]))
		const { ctx } = viewOf([slot(0)], { pictures })
		const { region, menus } = toolOf(ctx, 5)
		const warn = spyOn(console, 'warn').mockImplementation(() => {})
		try {
			click(region, [200, 200])
			await new Promise((resolve) => setTimeout(resolve, 20))
			expect(menus).toEqual([])
			expect(warn).toHaveBeenCalledTimes(1)
			click(region, [200, 200])
			await settle()
			expect(reads).toBe(2)
			expect(menus).toHaveLength(1)
		} finally {
			warn.mockRestore()
		}
	})

	test('a read that fails is read again on the next click (reported once); hovering doesn’t read it again', async () => {
		let reads = 0
		const pictures = () => (++reads <= 2 ? Promise.reject(new Error('page gone')) : Promise.resolve([picture]))
		const { ctx } = viewOf([slot(0)], { pictures })
		const { region, menus } = toolOf(ctx)
		const error = spyOn(console, 'error').mockImplementation(() => {})
		try {
			click(region, [200, 200])
			await settle()
			expect(menus).toEqual([])
			// Hovering the failed page reads nothing.
			expect(region.hover({ x: 200, y: 200 })).toBe(false)
			expect(reads).toBe(1)
			click(region, [200, 200])
			await settle()
			expect(reads).toBe(2)
			expect(error).toHaveBeenCalledTimes(1)
			click(region, [200, 200])
			await settle()
			expect(reads).toBe(3)
			expect(menus).toHaveLength(1)
			// Read now, and kept: hovering finds it without reading again.
			expect(region.hover({ x: 200, y: 200 })).toBe(true)
			expect(reads).toBe(3)
		} finally {
			error.mockRestore()
		}
	})

	test('a slower earlier click never overwrites the region drawn after it, nor opens a menu over it', async () => {
		let release: (pictures: UserRect[]) => void = () => {}
		const { ctx, copied, marquees } = viewOf([slot(0)], { pictures: () => new Promise((resolve) => (release = resolve)) })
		const { region, menus } = toolOf(ctx)
		click(region, [200, 200])
		drag(region, [72.6, 100], [199.2, 50.4])
		expect(menus).toHaveLength(1)
		const outline = marquees.at(-1)
		release([picture])
		await settle()
		expect(menus).toHaveLength(1)
		expect(marquees.at(-1)).toEqual(outline)
		expect(regionKeys(region, false)(copyEmbedKey, true)).toBe(true)
		expect(copied.at(-1)?.text).toBe('![[Paper.pdf#page=1&rect=72,692,200,742]]')
	})

	test('a click still reading when Escape is pressed or another tool picked opens nothing', async () => {
		for (const interrupt of [(region: RegionTool) => regionKeys(region, false)(key('Escape'), true), (region: RegionTool) => region.leave()]) {
			let release: (pictures: UserRect[]) => void = () => {}
			const { ctx } = viewOf([slot(0)], { pictures: () => new Promise((resolve) => (release = resolve)) })
			const { region, menus } = toolOf(ctx)
			click(region, [200, 200])
			interrupt(region)
			release([picture])
			await settle()
			expect(menus).toEqual([])
		}
	})

	test('a touch or pen tap’s menu opens with the tap’s click, so that click can’t close it at once', async () => {
		const touch = fakeWindow()
		const { ctx } = viewOf([slot(0)], { pictures: async () => [picture], win: touch.win })
		const { region, menus } = toolOf(ctx)
		drag(region, [72, 100], [200, 50], 'touch')
		expect(menus).toEqual([])
		touch.click()
		expect(menus).toHaveLength(1)
		expect(touch.listening()).toBe(0)

		// A pen's tap on a picture; a moved touch sends no click, so it opens after a moment anyway.
		click(region, [200, 200], 'pen')
		await settle()
		expect(menus).toHaveLength(1)
		touch.elapse()
		expect(menus).toHaveLength(2)
		expect(touch.listening()).toBe(0)

		// A press before the tap's click came: the waiting menu never opens.
		drag(region, [72, 100], [200, 50], 'touch')
		region.tool.down!({ x: 10, y: 10 }, {} as PointerEvent)
		touch.click()
		expect(menus).toHaveLength(2)
	})

	test('a mouse’s menu opens at once (its click came before the menu listens)', () => {
		const opened: string[] = []
		afterGesture({ pointerType: 'mouse' }, fakeWindow().win, () => opened.push('mouse'))
		afterGesture({}, fakeWindow().win, () => opened.push('unknown'))
		afterGesture({ pointerType: 'touch' }, null, () => opened.push('no window'))
		expect(opened).toEqual(['mouse', 'unknown', 'no window'])
	})
})

import { expect, test } from 'bun:test'
import { registerShortcuts, type DrawingCamera } from '../../drawings/session.svelte'
import { clashingIds, clashingKeys, tools } from '../../drawings/tools'
import { markTools, selectTextTool, ZoomArea } from './host-tools'
import { RegionTool } from '../region/region-tool'
import { pdfKeys, registerViewKeys } from './keys'

/** The Ctrl/Cmd keys `registerShortcuts` gives the editor, as `modifiers+key`. */
function shortcutKeys(): string[] {
	const taken: string[] = []
	const scope = { register: (modifiers: string[], key: string) => void taken.push(`${[...modifiers].sort().join('+')}+${key.toLowerCase()}`) }
	registerShortcuts(scope as never, { handleShortcut: null } as never)
	return taken
}

/** The view's host tools, as the view gives them to the editor. */
const hostTools = () => [selectTextTool, ...markTools, new ZoomArea({ marquee() {}, fit() {}, camera: () => ({ x: 0, y: 0, zoom: 1 }), setCamera() {}, canGoBack() {} }).tool, new RegionTool({} as never).tool]

test("the editor's keys are where the test looks for them", () => {
	// Lists read wrongly would make the checks below pass on nothing.
	expect(tools.map((t) => t.key)).toContain('v')
	expect(shortcutKeys()).toContain('Mod+z')
	expect(clashingKeys([{ id: 'probe', icon: '', label: 'Probe', key: 'p' }])).toEqual(['p'])
})

test("no bare PDF key or tool key picks one of the drawing editor's tools, or another PDF key", () => {
	const bare = pdfKeys.filter((k) => !k.modifiers.length).map((k) => ({ id: k.does, icon: '', label: k.does, key: k.key }))
	expect(bare.length).toBeGreaterThan(0)
	expect(clashingKeys([...bare, ...hostTools()])).toEqual([])
	expect(clashingIds(hostTools())).toEqual([])
})

test('Q stays free for the comment tool the comments system adds', () => {
	expect([...pdfKeys.map((k) => k.key), ...hostTools().map((t) => t.key)]).not.toContain('q')
})

test("no Ctrl/Cmd PDF key takes one of the editor's shortcuts, but those shared on purpose, which the editor has", () => {
	const shortcuts = new Set(shortcutKeys())
	for (const { modifiers, key, does, shared } of pdfKeys.filter((k) => k.modifiers.length)) {
		expect({ does, clash: shortcuts.has(`${[...modifiers].sort().join('+')}+${key}`) }).toEqual({ does, clash: !!shared })
	}
	// Copying an embed is one of them (design → Keys).
	expect(pdfKeys.find((k) => k.key === 'c' && k.modifiers.includes('Shift'))?.shared).toBe(true)
})

test('the view takes a shared key before the editor does', () => {
	const shared = pdfKeys.filter((k) => k.shared)
	expect(shared.map((k) => `${[...k.modifiers].sort().join('+')}+${k.key}`)).toEqual(['Mod+Shift+c'])

	// A scope asked as Obsidian asks one: the first handler registered for the key ends the search.
	const handlers: { combo: string; run: () => unknown }[] = []
	const scope = { register: (modifiers: string[], key: string, run: () => unknown) => void handlers.push({ combo: `${[...modifiers].sort().join('+')}+${key}`, run }) }
	const asked: string[] = []
	// (The view's own setup, as `PdfEditor` calls it.)
	registerViewKeys(scope as never, { handleShortcut: (key: string, shift: boolean) => (asked.push(`${shift ? 'Shift+' : ''}${key}`), true) } as never, {} as never)
	const first = handlers.find((h) => h.combo === 'Mod+Shift+c')!
	// True: Obsidian doesn't stop the key, so it reaches the view's element (`onKey`), where Copy embed hears it.
	expect(first.run()).toBe(true)
	expect(asked).toEqual([])
})

test('zoom to area fits the dragged rectangle, and Back returns to the zoom before it', () => {
	let camera: DrawingCamera = { x: 10, y: 20, zoom: 1 }
	const fitted: unknown[] = []
	const marquees: unknown[] = []
	let canGoBack = false
	const zoom = new ZoomArea({ marquee: (b) => marquees.push(b), fit: (b) => fitted.push(b), camera: () => camera, setCamera: (c) => (camera = c), canGoBack: (can) => (canGoBack = can) })
	const pointer = {} as PointerEvent
	zoom.tool.down!({ x: 100, y: 200 }, pointer)
	zoom.tool.move!({ x: 50, y: 260 }, pointer)
	zoom.tool.up!({ x: 40, y: 300 }, pointer)
	expect(marquees).toEqual([{ x: 50, y: 200, w: 50, h: 60 }, null])
	expect(fitted).toEqual([{ x: 40, y: 200, w: 60, h: 100 }])
	expect(canGoBack).toBe(true)
	camera = { x: -500, y: -900, zoom: 6 }
	expect(zoom.back()).toBe(true)
	expect(camera).toEqual({ x: 10, y: 20, zoom: 1 })
	expect(canGoBack).toBe(false)
	expect(zoom.back()).toBe(false)

	// A click is not an area: nothing to go back to.
	zoom.tool.down!({ x: 100, y: 100 }, pointer)
	zoom.tool.up!({ x: 102, y: 101 }, pointer)
	expect(fitted).toHaveLength(1)
	expect(zoom.canGoBack).toBe(false)
})

test('an area can be waited for (Sign): the next drag gives it after zooming; another tool gives up', async () => {
	let camera: DrawingCamera = { x: 0, y: 0, zoom: 1 }
	const zoom = new ZoomArea({ marquee() {}, fit() {}, camera: () => camera, setCamera: (c) => (camera = c), canGoBack() {} })
	const pointer = {} as PointerEvent
	const waiting = zoom.pick()
	zoom.tool.down!({ x: 10, y: 10 }, pointer)
	zoom.tool.up!({ x: 110, y: 60 }, pointer)
	expect(await waiting).toEqual({ x: 10, y: 10, w: 100, h: 50 })
	expect(zoom.canGoBack).toBe(true)
	const given = zoom.pick()
	zoom.cancelPick()
	expect(await given).toBeNull()
	// A click is no area: still waiting, until given up.
	const clicked = zoom.pick()
	zoom.tool.down!({ x: 10, y: 10 }, pointer)
	zoom.tool.up!({ x: 11, y: 11 }, pointer)
	zoom.cancelPick()
	expect(await clicked).toBeNull()
})

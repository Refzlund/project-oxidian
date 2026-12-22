import { expect, test } from 'bun:test'
import { join } from 'node:path'
import type { DrawingCamera } from '../../drawings/session.svelte'
import { clashingIds, clashingKeys, tools } from '../../drawings/tools'
import { RegionTool } from '../region/region-tool'
import { clearAreaExtension } from './clear-area'
import { markTools, selectTextTool, ZoomArea } from './host-tools'
import { bareKey, pdfKeys, registerViewKeys, type ViewActions } from './keys'
import { piecesExtension } from './pieces'
import { redactExtension } from './redact'

/** A key as Obsidian's `Scope` matches it: its modifiers, sorted, and the key in lower case. */
const comboOf = (modifiers: readonly string[], key: string) => `${[...modifiers].sort().join('+')}+${key.toLowerCase()}`

/**
 * The PDF view's scope as `registerViewKeys` fills it (the view's own setup, as `PdfEditor` calls it), and a
 * press as Obsidian makes one: the first handler registered for the key runs, and the search ends there.
 * `editorAsked` lists the keys the editor's handlers were asked about.
 */
function viewScope(actions: ViewActions | null = { find() {}, bookmark() {} }) {
	const handlers: { combo: string; run: () => unknown }[] = []
	const editorAsked: string[] = []
	const scope = { register: (modifiers: string[], key: string, run: () => unknown) => void handlers.push({ combo: comboOf(modifiers, key), run }) }
	const session = { handleShortcut: (key: string, shift: boolean) => (editorAsked.push(`${shift ? 'Shift+' : ''}${key}`), true) }
	registerViewKeys(scope as never, session as never, {} as never, actions)
	return { handlers, editorAsked, press: (combo: string) => handlers.find((h) => h.combo === combo)?.run() }
}

/** The keys the editor's handlers hold in the PDF view's scope (each one asks the editor when run), as `comboOf`. */
function editorKeys(): string[] {
	const { handlers, editorAsked } = viewScope()
	return handlers
		.filter((h) => {
			const before = editorAsked.length
			h.run()
			return editorAsked.length > before
		})
		.map((h) => h.combo)
}

/** The view's host tools, as the view gives them to the editor. */
const hostTools = () => [selectTextTool, ...markTools, new ZoomArea({ marquee() {}, fit() {}, camera: () => ({ x: 0, y: 0, zoom: 1 }), setCamera() {}, canGoBack() {} }).tool, new RegionTool({} as never).tool, ...[clearAreaExtension, redactExtension, piecesExtension].flatMap((extension) => extension.hostTools!({} as never))]

test("the editor's keys are where the test looks for them", () => {
	// Lists read wrongly would make the checks below pass on nothing.
	expect(tools.map((t) => t.key)).toContain('v')
	expect(editorKeys()).toContain('Mod+z')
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

test("no Ctrl/Cmd PDF key is one of the editor's in the PDF view, but those shared on purpose, which the editor has", () => {
	const editor = new Set(editorKeys())
	for (const { modifiers, key, does, shared } of pdfKeys.filter((k) => k.modifiers.length)) {
		expect({ does, clash: editor.has(comboOf(modifiers, key)) }).toEqual({ does, clash: !!shared })
	}
	// Copying an embed is one of them (design → Keys).
	expect(pdfKeys.find((k) => k.key === 'c' && k.modifiers.includes('Shift'))?.shared).toBe(true)
})

test("the editor's newer Ctrl/Cmd keys are in the PDF view (palette, grid, order, lock), but not its find", () => {
	const editor = editorKeys()
	expect(editor).toEqual(expect.arrayContaining(['Mod+/', 'Mod+Shift+p', "Mod+'", 'Mod+]', 'Mod+[', 'Mod+Shift+]', 'Mod+Shift+[', 'Mod+Shift+l']))
	// (Ctrl/Cmd+F is the view's Find: `registerViewKeys` gives the editor no `own.find`.)
	expect(editor).not.toContain('Mod+f')
})

test("Ctrl/Cmd+F opens the view's find and Ctrl/Cmd+Shift+B bookmarks, the editor never asked; an embed has neither", () => {
	const done: string[] = []
	const { press, editorAsked } = viewScope({ find: () => done.push('find'), bookmark: () => done.push('bookmark') })
	// False: Obsidian stops the key there (`preventDefault`), so the editor's own key handler never sees it.
	expect(press('Mod+f')).toBe(false)
	expect(press('Mod+Shift+b')).toBe(false)
	expect(done).toEqual(['find', 'bookmark'])
	expect(editorAsked).toEqual([])

	// An embed: no handler for Ctrl/Cmd+F at all, so Obsidian asks its own scope (the note's search).
	expect(viewScope(null).handlers.filter((h) => h.combo === 'Mod+f')).toEqual([])
})

test("the PDF view gives its find and bookmark to registerViewKeys, and registers no key of its own beside them (pdf-view.ts's source)", async () => {
	const source = (await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()).replace(/\r\n/g, '\n')
	expect(source).toContain('registerViewKeys(this.scope, this.#session, this.app.scope, embed ? null : { find: () => this.#controls.openFind(), bookmark: () => this.#sidebar?.source.addBookmark() })')
	// (A key registered after `registerViewKeys` comes after the editor's, which Obsidian asks first.)
	expect(source).not.toContain('this.scope.register(')
})

test("the editor's keys outside its shortcuts (Alt+Z, Alt+M, Alt+/, Shift+H, Shift+V) take none of the PDF view's", async () => {
	// The editor's own key handler, read where it is (`Drawing.svelte`'s `onKeyDown`): the Alt keys by their place
	// on the keyboard, and the flips. A new one there fails this, to be checked against the PDF view's keys.
	const source = await Bun.file(join(import.meta.dir, '../../drawings/Drawing.svelte')).text()
	expect([...new Set([...source.matchAll(/e\.code === '(\w+)'/g)].map((m) => m[1]))].sort()).toEqual(['KeyM', 'KeyZ', 'Slash'])
	expect(source).toContain("e.shiftKey && !mod && !e.altKey && (key === 'h' || key === 'v') && selected.size")

	// The PDF view has no Alt keys, and none of its bare keys (heard with Shift too, `bareKey`) is H or V.
	expect(pdfKeys.filter((k) => k.modifiers.includes('Alt'))).toEqual([])
	const bare = [...pdfKeys.filter((k) => !k.modifiers.length).map((k) => k.key), ...hostTools().map((t) => t.key?.toLowerCase())]
	for (const key of ['h', 'v', 'm', '/']) expect({ key, taken: bare.includes(key) }).toEqual({ key, taken: false })
	// (Bare Z is the view's Back; Alt+Z isn't it: `bareKey` passes any key with Alt.)
	expect(bareKeyHeard({ key: 'z', altKey: true })).toBe(false)
	expect(bareKeyHeard({ key: 'z' })).toBe(true)
})

test('the view takes a shared key before the editor does', () => {
	const shared = pdfKeys.filter((k) => k.shared)
	expect(shared.map((k) => comboOf(k.modifiers, k.key))).toEqual(['Mod+Shift+c'])
	const { press, editorAsked } = viewScope()
	// True: Obsidian doesn't stop the key, so it reaches the view's element (`onKey`), where Copy embed hears it.
	expect(press('Mod+Shift+c')).toBe(true)
	expect(editorAsked).toEqual([])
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
	// A click is a place with no size, and zooms to nothing.
	zoom.back()
	const clicked = zoom.pick()
	zoom.tool.down!({ x: 10, y: 10 }, pointer)
	zoom.tool.up!({ x: 11, y: 11 }, pointer)
	expect(await clicked).toEqual({ x: 11, y: 11, w: 0, h: 0 })
	expect(zoom.canGoBack).toBe(false)
})

/** Whether the view's bare-key test hears a key typed on the canvas (no field), with these modifiers. */
function bareKeyHeard(init: { key: string; altKey?: boolean }): boolean {
	const e = { ctrlKey: false, metaKey: false, altKey: false, target: null, ...init } as unknown as KeyboardEvent
	return bareKey(e, init.key)
}

import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	What `startMathsEditor` starts, part by part: each part's one line of wiring is graded here, since
	the feature's own tests set each part up themselves. On a runtime of its own, so the steps it adds to
	fields don't reach other tests' fields.
*/

useTestDom()
const obsidian = await import('obsidian')
const { Platform } = obsidian

/** Obsidian's `Scope`, as far as the fields' hold on hotkeys uses it: its parent and its keys. */
class StandInScope {
	keys: string[] = []
	constructor(readonly parent?: unknown) {}
	register(_modifiers: string[], key: string) {
		this.keys.push(key)
	}
}
const { StateField } = await import('@codemirror/state')
/** Obsidian's Live Preview flag, on in every editor that has it (the stand-in module's is no field at all). */
const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
mock.module('obsidian', () => ({ ...obsidian, Scope: StandInScope, editorLivePreviewField: livePreview }))
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { startMathsEditor } = await import('./index')
const { mathsEditorConfig } = await import('./live-preview')
const { loadMathRuntime } = await import('./mathlive-runtime')
const { paletteBarClass } = await import('./palette/palette-css')
const { keyboardLayouts } = await import('./phone-keyboard')
const { readingViewOrder } = await import('./reading-view')
const { importMathLive } = await import('./test-dom')
const { body, fieldsOf, keyInNote, obsidianMaths, testStyles } = await import('./test-editor')
type Extension = import('@codemirror/state').Extension

/** What a test started, taken down after it. */
const started: { dispose(): void }[] = []
/** The pointer queries the stand-in `matchMedia` matches (none: a desktop with a mouse); others are happy-dom's. */
const media = new Set<string>()
const matchMedia = window.matchMedia
;(window as unknown as { matchMedia: (query: string) => unknown }).matchMedia = (query) =>
	query.includes('pointer') ? { matches: media.has(query) } : matchMedia.call(window, query)
afterEach(() => {
	for (const thing of started.splice(0)) thing.dispose()
	Object.assign(Platform, { isMobile: undefined, isPhone: undefined })
	media.clear()
})
afterAll(() => {
	;(window as unknown as { matchMedia: typeof matchMedia }).matchMedia = matchMedia
})

/** A plugin stand-in recording what the editor registers, with the settings the editor reads. */
function fakePlugin() {
	const disposers: (() => void)[] = []
	const listeners = new Set<() => void>()
	const plugin = {
		settings: {
			data: { math: { conversionsOff: [] as string[], palette: true } },
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			}
		},
		register: mock((disposer: () => void) => disposers.push(disposer)),
		registerEditorExtension: mock((_extension: Extension) => {}),
		registerMarkdownPostProcessor: mock((_processor: (el: HTMLElement) => void, _sortOrder?: number) => {}),
		registerEvent: mock((_event: unknown) => {}),
		app: {
			workspace: { on: (name: string, handler: (...args: never[]) => void) => ({ name, handler }) },
			scope: { app: true },
			keymap: {
				scopes: [] as StandInScope[],
				pushScope(scope: StandInScope) {
					this.scopes.push(scope)
				},
				popScope(scope: StandInScope) {
					this.scopes.splice(this.scopes.indexOf(scope), 1)
				}
			}
		}
	}
	started.push({ dispose: () => disposers.forEach((disposer) => disposer()) })
	return { plugin, listeners }
}

/** Starts the editor on a runtime of its own; the popover is a stand-in. */
async function start() {
	const runtime = await loadMathRuntime(importMathLive, testStyles)
	started.push(runtime)
	const fake = fakePlugin()
	startMathsEditor(fake.plugin as never, runtime, () => () => {})
	return { ...fake, runtime }
}

/** A note in Live Preview with the editor's registered extensions, holding `doc` (the cursor at its end). */
function noteWith(extensions: Extension, doc: string) {
	const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [livePreview, obsidianMaths, extensions] }), parent: body() })
	started.push({ dispose: () => view.destroy() })
	return view
}

/** The keyboard policy of the field a started editor opens for a formula. */
async function fieldPolicy() {
	const { plugin } = await start()
	const [[extensions]] = plugin.registerEditorExtension.mock.calls
	const view = noteWith(extensions, 'Area $x$')
	keyInNote(view, 'ArrowLeft')
	return fieldsOf(view)[0].mathVirtualKeyboardPolicy
}

/** A field the started runtime makes, mounted. */
async function mountedField(runtime: Awaited<ReturnType<typeof start>>['runtime']) {
	const field = runtime.createField(window.document as unknown as Document, { display: false, phone: false })
	body().appendChild(field)
	started.push({ dispose: () => field.remove() })
	await settle()
	return field
}

describe('starting the maths editor', () => {
	test('every field gets the typing conversions (part 2) and copy and paste (part 6)', async () => {
		const { runtime } = await start()
		const field = await mountedField(runtime)
		field.setValue('x')
		// Part 2's: the caret stays up in a power (MathLive's own default is the other way).
		expect(field.smartSuperscript).toBe(false)
		// Part 6's: a copy is the note's own spelling.
		expect(field.onExport(field, 'x', [0, field.lastOffset])).toBe('$x$')
	})

	test('the conversions turned off are read as each field is made', async () => {
		const { plugin, runtime } = await start()
		plugin.settings.data.math.conversionsOff = ['>=']
		const field = await mountedField(runtime)
		expect(field.inlineShortcuts['>=']).toBeUndefined()
		expect(field.inlineShortcuts['<=']).toBe('\\le')
	})

	test('the editor, `$$` and the palette are registered for every editor (parts 1 and 4)', async () => {
		const { plugin, listeners } = await start()
		expect(plugin.registerEditorExtension).toHaveBeenCalledTimes(1)
		const [[extensions]] = plugin.registerEditorExtension.mock.calls
		const view = new EditorView({ state: EditorState.create({ extensions }), parent: body() })
		expect(view.state.facet(mathsEditorConfig)).not.toBeNull()
		expect(view.dom.querySelector(`.${paletteBarClass}`)).not.toBeNull()
		// The palette follows the settings.
		expect(listeners.size).toBe(1)
		view.destroy()
		expect(listeners.size).toBe(0)
	})

	test('the palette shows only with its setting on (opt-in), and follows it as it changes', async () => {
		const { plugin, listeners } = await start()
		plugin.settings.data.math.palette = false
		const [[extensions]] = plugin.registerEditorExtension.mock.calls
		const view = noteWith(extensions, 'Area ')
		const hidden = () => view.dom.querySelector(`.${paletteBarClass}`)!.classList.contains('is-hidden')
		expect(hidden()).toBe(true)
		plugin.settings.data.math.palette = true
		for (const listener of listeners) listener()
		expect(hidden()).toBe(false)
		plugin.settings.data.math.palette = false
		for (const listener of listeners) listener()
		expect(hidden()).toBe(true)
	})

	test('a field shows the maths keyboard on a phone and with a finger for a pointer; not with a mouse', async () => {
		expect(await fieldPolicy()).toBe('manual')
		// A touch screen used with a mouse (a laptop's).
		media.add('(any-pointer: coarse)')
		expect(await fieldPolicy()).toBe('manual')
		media.add('(pointer: coarse)')
		expect(await fieldPolicy()).toBe('auto')
		media.clear()
		// A phone, even with a mouse plugged in.
		Object.assign(Platform, { isPhone: true, isMobile: true })
		expect(await fieldPolicy()).toBe('auto')
	})

	test('a field holds the hotkeys that would change the note, in a scope under the app’s, given back on unload', async () => {
		const { plugin } = await start()
		const [[extensions]] = plugin.registerEditorExtension.mock.calls
		const config = EditorState.create({ extensions }).facet(mathsEditorConfig)!
		const { keymap } = plugin.app
		config.scope!.enter()
		expect(keymap.scopes.length).toBe(1)
		expect(keymap.scopes[0].parent).toBe(plugin.app.scope)
		expect(keymap.scopes[0].keys).toContain('b')
		for (const [disposer] of plugin.register.mock.calls) disposer()
		expect(keymap.scopes.length).toBe(0)
	})

	test('“Maths” is in the editor menu’s Insert where it would open a field, and inserts a formula', async () => {
		const { plugin } = await start()
		const [[event]] = plugin.registerEvent.mock.calls as unknown as [[{ name: string; handler: (menu: unknown, editor: unknown) => void }]]
		expect(event.name).toBe('editor-menu')
		const [[extensions]] = plugin.registerEditorExtension.mock.calls
		/** The items the menu got: their section and title, and their click. */
		const menuFor = (doc: string) => {
			const items: { section: string; title: string; click: () => void }[] = []
			const item = {
				setSection: (section: string) => ((current.section = section), item),
				setTitle: (title: string) => ((current.title = title), item),
				setIcon: () => item,
				onClick: (click: () => void) => ((current.click = click), item)
			}
			let current = { section: '', title: '', click: () => {} }
			const menu = { addItem: (build: (built: typeof item) => void) => (build(item), items.push(current), (current = { section: '', title: '', click: () => {} })) }
			const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [livePreview, obsidianMaths, extensions] }), parent: body() })
			started.push({ dispose: () => view.destroy() })
			event.handler(menu, { cm: view })
			return { items, view }
		}
		const { items, view } = menuFor('Area ')
		expect(items.map(({ section, title }) => [section, title])).toEqual([['selection.insert.advanced', 'Maths']])
		items[0].click()
		expect(view.state.doc.toString()).toBe('Area ${}$')
		// In a code block a field can't open: not offered.
		expect(menuFor('```\ncode ').items).toEqual([])
	})

	test('rendered Markdown’s maths (Reading view, embeds) is drawn by Oxidian, before Obsidian’s own', async () => {
		const { plugin } = await start()
		expect(plugin.registerMarkdownPostProcessor).toHaveBeenCalledTimes(1)
		const [[processor, sortOrder]] = plugin.registerMarkdownPostProcessor.mock.calls
		expect(sortOrder).toBe(readingViewOrder)
		const section = window.document.createElement('div') as unknown as HTMLElement
		section.innerHTML = '<span class="math math-inline">x^2</span>'
		processor(section)
		expect(section.querySelector('.math')!.classList.contains('is-loaded')).toBe(true)
	})

	test('the maths keyboard is set up only where it may show, and taken down on unload (part 5)', async () => {
		// The test window's, as `startMathsEditor` reads it (`window` is the test DOM's global).
		const keyboard = (globalThis.window as Window).mathVirtualKeyboard
		const ourId = keyboardLayouts().flatMap((layout) => (typeof layout === 'string' ? [] : [layout.id ?? '']))[0]
		/** Whether the keyboard has our layouts (MathLive spells its own `default` out as it reads them back). */
		const ours = () => JSON.stringify(keyboard.layouts).includes(ourId)
		keyboard.layouts = ['default']
		await start()
		expect(ours()).toBe(false)
		Object.assign(Platform, { isMobile: true })
		const { plugin } = await start()
		expect(ours()).toBe(true)
		const disposers = plugin.register.mock.calls.map(([disposer]) => disposer)
		for (const disposer of disposers) disposer()
		expect(ours()).toBe(false)
		// A touch screen that has a mouse now may lose it (a laptop folded into a tablet).
		Object.assign(Platform, { isMobile: undefined })
		media.add('(any-pointer: coarse)')
		await start()
		expect(ours()).toBe(true)
	})
})

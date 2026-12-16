import { afterAll, afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	What `startMathsEditor` starts, part by part: each part's one line of wiring is graded here, since
	the feature's own tests set each part up themselves; and `registerMathsEditor` following the setting
	as it changes. On runtimes of their own, so the steps they add to fields don't reach other tests' fields.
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
/** Obsidian's `MarkdownView`, as drawing Reading view again uses it: its mode, and its Reading view's redraw. */
class StandInMarkdownView {
	previewMode = { rerender: mock((_full?: boolean) => {}) }
	constructor(readonly mode: 'source' | 'preview') {}
	getMode() {
		return this.mode
	}
}
/** The notices shown, by their message. */
const notices: string[] = []
/** Obsidian's `Notice`, recording its message. */
class StandInNotice {
	constructor(message: string) {
		notices.push(message)
	}
}
mock.module('obsidian', () => ({ ...obsidian, Scope: StandInScope, editorLivePreviewField: livePreview, MarkdownView: StandInMarkdownView, Notice: StandInNotice }))
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { answersDrawnBy, registerMathsEditor, startMathsEditor } = await import('./index')
const { insertMaths } = await import('./insert-maths')
const { setAnswerContent } = await import('../variables/typeset')
const { startedMathsEditor } = await import('./started-editor')
const { mathsEditorConfig } = await import('./live-preview')
const { loadMathRuntime } = await import('./mathlive-runtime')
const { paletteBarClass } = await import('./palette/palette-css')
const { keyboardLayouts } = await import('./phone-keyboard')
const { readingViewOrder } = await import('./reading-view')
const { importMathLive } = await import('./test-dom')
const { body, fieldsOf, keyInNote, obsidianMaths, testStyles, typeInField, typeInNote } = await import('./test-editor')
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
	notices.length = 0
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
	/** The notes open: one in Reading view and one in Live Preview. */
	const leaves = [{ view: new StandInMarkdownView('preview') }, { view: new StandInMarkdownView('source') }]
	const plugin = {
		settings: {
			data: { math: { conversionsOff: [] as string[], timesSign: 'dot' as 'dot' | 'cross', fullSizeFractions: true, palette: true, editor: true } },
			onChange: (listener: () => void) => {
				listeners.add(listener)
				return () => listeners.delete(listener)
			}
		},
		register: mock((disposer: () => void) => disposers.push(disposer)),
		addCommand: mock((_command: unknown) => {}),
		registerEditorExtension: mock((_extension: Extension[]) => {}),
		registerMarkdownPostProcessor: mock((_processor: (el: HTMLElement) => void, _sortOrder?: number) => {}),
		registerEvent: mock((_event: unknown) => {}),
		app: {
			workspace: {
				on: (name: string, handler: (...args: never[]) => void) => ({ name, handler }),
				onLayoutReady: mock((ready: () => void) => ready()),
				updateOptions: mock(() => {}),
				getLeavesOfType: (type: string) => (type === 'markdown' ? leaves : [])
			},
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
	return { plugin, listeners, leaves }
}

/** Starts the editor on a runtime of its own; the popover is a stand-in. */
async function start() {
	const runtime = await loadMathRuntime(importMathLive, testStyles)
	started.push(runtime)
	const fake = fakePlugin()
	const extensions = startMathsEditor(fake.plugin as never, runtime, () => () => {})
	return { ...fake, runtime, extensions }
}

/** A note in Live Preview with the editor's registered extensions, holding `doc` (the cursor at its end). */
function noteWith(extensions: Extension, doc: string) {
	const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [livePreview, obsidianMaths, extensions] }), parent: body() })
	started.push({ dispose: () => view.destroy() })
	return view
}

/** The keyboard policy of the field a started editor opens for a formula. */
async function fieldPolicy() {
	const { extensions } = await start()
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

	test('the times sign chosen is read as each field is made', async () => {
		const { plugin, runtime } = await start()
		plugin.settings.data.math.timesSign = 'cross'
		const field = await mountedField(runtime)
		field.focus()
		await typeInField(field, '2*3')
		expect(field.getValue('latex')).toBe('2\\times3')
	})

	test('a fraction typed into a note’s formula is `\\dfrac` by default, `\\frac` with the setting off, read as each field is made', async () => {
		for (const [fullSize, command] of [
			[true, '\\dfrac'],
			[false, '\\frac']
		] as const) {
			const { plugin, extensions } = await start()
			plugin.settings.data.math.fullSizeFractions = fullSize
			const view = noteWith(extensions, 'Area ')
			for (const key of '$$') typeInNote(view, key)
			await typeInField(fieldsOf(view)[0], '1/2+x')
			expect([fullSize, view.state.doc.toString()]).toEqual([fullSize, `Area $${command}{1}{2+x}$`])
		}
	})

	test('a fraction typed into a spreadsheet cell’s formula is `\\frac` whatever the setting: a cell is a line high', async () => {
		const { cellMathsExtension, cellTextEditor } = await import('../sheets/cell-text-editor')
		/** A cell's editor (the cell's or the formula bar's: one kind, `FormulaInput.svelte`) holding `text`, on the page. */
		const cellEditor = (runtime: Awaited<ReturnType<typeof start>>['runtime'], text: string) => {
			const parent = window.document.createElement('div') as unknown as HTMLElement
			body().appendChild(parent)
			const host = { edited() {}, key() {}, brace: () => null, focused() {}, blurred() {}, commit() {}, cancel() {}, inField() {}, leftField() {} }
			const made = cellTextEditor(parent, { text, label: 'Edit B2', readOnly: false, host, maths: cellMathsExtension({ runtime, mathsKeyboard: () => false }) })
			started.push({ dispose: () => (made.destroy(), parent.remove()) })
			return made
		}
		for (const fullSize of [true, false]) {
			const { plugin, runtime } = await start()
			plugin.settings.data.math.fullSizeFractions = fullSize
			// `$$` typed into an empty cell starts a formula, its field open.
			const typed = cellEditor(runtime, '')
			for (const key of '$$') {
				const { from, to } = typed.view.state.selection.main
				const insert = () => typed.view.state.update({ changes: { from, to, insert: key }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
				if (!typed.view.state.facet(EditorView.inputHandler).some((handler) => handler(typed.view, from, to, key, insert))) typed.view.dispatch(insert())
			}
			await typeInField(fieldsOf(typed.view)[0], '1/2+x^1/2')
			expect([fullSize, typed.view.state.doc.toString()]).toEqual([fullSize, '$\\frac{1}{2+x^{\\frac12}}$'])
			// A cell holding one formula opens in its field.
			const opened = cellEditor(runtime, '$x$')
			expect(opened.openFormula(null)).toBe(true)
			await typeInField(fieldsOf(opened.view)[0], '+1/2')
			expect([fullSize, opened.view.state.doc.toString()]).toEqual([fullSize, '$x+\\frac12$'])
		}
		// A note's field beside it still makes the setting's size.
		const { runtime } = await start()
		const note = await mountedField(runtime)
		note.focus()
		await typeInField(note, '1/2')
		expect(note.getValue('latex')).toBe('\\dfrac12')
	})

	test('the editor, `$` and the palette are given for every editor (parts 1 and 4)', async () => {
		const { extensions, listeners } = await start()
		const view = new EditorView({ state: EditorState.create({ extensions }), parent: body() })
		expect(view.state.facet(mathsEditorConfig)).not.toBeNull()
		expect(view.dom.querySelector(`.${paletteBarClass}`)).not.toBeNull()
		// The palette follows the settings.
		expect(listeners.size).toBe(1)
		view.destroy()
		expect(listeners.size).toBe(0)
	})

	test('`$$` typed in a line, and an empty pair `$|$` another plugin writes around the cursor, each open a field', async () => {
		const { extensions } = await start()
		let view = noteWith(extensions, 'Area ')
		for (const key of '$$') typeInNote(view, key)
		expect([view.state.doc.toString(), fieldsOf(view).length]).toEqual(['Area ${}$', 1])
		view = noteWith(extensions, '- ')
		view.dispatch({ changes: { from: 2, insert: '$$' }, selection: { anchor: 3 }, userEvent: 'EasyTyping.change' })
		await settle(0)
		expect([view.state.doc.toString(), fieldsOf(view).length]).toEqual(['- ${}$', 1])
	})

	test('a formula started (`$$`, "Insert maths") ends sync’s undo step first, through the plugin’s sync bindings', async () => {
		const { plugin, extensions } = await start()
		const ended: unknown[] = []
		// Sync, as the plugin holds it once started (read as each formula starts).
		Object.assign(plugin, { sync: { bindings: { startUndoStep: (view: unknown) => ended.push(view) } } })
		const typed = noteWith(extensions, 'Area ')
		for (const key of '$$') typeInNote(typed, key)
		expect(typed.state.doc.toString()).toBe('Area ${}$')
		// (Another note's field taking the focus closes this one's empty formula: read the first note before.)
		const inserted = noteWith(extensions, 'Area ')
		insertMaths(inserted)
		expect(inserted.state.doc.toString()).toBe('Area ${}$')
		expect([ended.length, ended[0] === typed, ended[1] === inserted]).toEqual([2, true, true])
	})

	test('the palette shows only with its setting on (opt-in), and follows it as it changes', async () => {
		const { plugin, listeners, extensions } = await start()
		plugin.settings.data.math.palette = false
		// (Shown only while maths is written: the formula's field open.)
		const view = noteWith(extensions, 'Area $x$')
		keyInNote(view, 'ArrowLeft')
		await settle()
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
		const { plugin, extensions } = await start()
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
		const { plugin, extensions } = await start()
		const [[event]] = plugin.registerEvent.mock.calls as unknown as [[{ name: string; handler: (menu: unknown, editor: unknown) => void }]]
		expect(event.name).toBe('editor-menu')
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
		// With the setting turned off, Obsidian draws it.
		plugin.settings.data.math.editor = false
		section.innerHTML = '<span class="math math-inline">x^2</span>'
		processor(section)
		expect(section.querySelector('.math')!.classList.contains('is-loaded')).toBe(false)
	})

	test('the maths keyboard is set up only where it may show, and taken down on unload (part 5)', async () => {
		// The test window's, as `startMathsEditor` reads it (`window` is the test DOM's global).
		const keyboard = (globalThis.window as Window).mathVirtualKeyboard
		const ourId = keyboardLayouts('dfrac').flatMap((layout) => (typeof layout === 'string' ? [] : [layout.id ?? '']))[0]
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

/**
 * Registers the editor as Oxidian does, with the setting as given and a loader that counts its loads (and
 * fails when asked to). `settled()` waits until the setting has been followed.
 */
function register(editor: boolean, options: { fails?: boolean; layoutLater?: boolean } = {}) {
	const fake = fakePlugin()
	fake.plugin.settings.data.math.editor = editor
	/** The layout-ready callbacks held back until `layoutReady()` (with `layoutLater`). */
	const held: (() => void)[] = []
	if (options.layoutLater) fake.plugin.app.workspace.onLayoutReady.mockImplementation((ready: () => void) => held.push(ready))
	let loads = 0
	let loading: Promise<unknown> = Promise.resolve()
	/** The runtimes loaded. */
	const runtimes: { dispose(): void }[] = []
	const load = () => {
		loads++
		loading = (async () => {
			if (options.fails) throw new Error('no MathLive')
			const runtime = await loadMathRuntime(importMathLive, testStyles)
			started.push(runtime)
			runtimes.push(runtime)
			return { runtime, openPopover: () => () => {} }
		})()
		return loading as ReturnType<Parameters<typeof registerMathsEditor>[1] & {}>
	}
	registerMathsEditor(fake.plugin as never, load)
	const [[given]] = fake.plugin.registerEditorExtension.mock.calls
	const settled = async () => {
		// A tick first: the loader is called once the workspace is ready, after registering returns.
		await settle(0)
		await loading.catch(() => {})
		await settle()
	}
	/** The workspace becomes ready (with `layoutLater`), and waits until the setting has been followed. */
	const layoutReady = async () => {
		for (const ready of held.splice(0)) ready()
		await settled()
	}
	/** Turns the setting to `on` as the settings page does, and waits until it has been followed. */
	const turn = async (on: boolean) => {
		fake.plugin.settings.data.math.editor = on
		for (const listener of [...fake.listeners]) listener()
		await settled()
	}
	/** Whether an editor loading what was given would have the maths editor. */
	const hasEditor = () => EditorState.create({ extensions: given }).facet(mathsEditorConfig) !== null
	const { updateOptions } = fake.plugin.app.workspace
	const redraws = () => fake.leaves.map((leaf) => leaf.view.previewMode.rerender.mock.calls.length)
	return { ...fake, given, hasEditor, loads: () => loads, runtimes, settled, layoutReady, turn, updateOptions, redraws }
}

describe('the setting, followed as it changes', () => {
	test('off at start-up: nothing loads; turned on, MathLive loads and every editor gets the editor', async () => {
		const editor = register(false)
		await editor.settled()
		expect(editor.loads()).toBe(0)
		expect(editor.plugin.app.workspace.onLayoutReady).not.toHaveBeenCalled()
		expect(editor.given).toEqual([])
		await editor.turn(true)
		expect(editor.loads()).toBe(1)
		expect(editor.hasEditor()).toBe(true)
		expect(editor.updateOptions).toHaveBeenCalledTimes(1)
		// The note in Reading view is drawn again (by Oxidian now); Live Preview's follows the extensions.
		expect(editor.redraws()).toEqual([1, 0])
		expect(editor.leaves[0].view.previewMode.rerender.mock.calls[0]).toEqual([true])
	})

	test('on at start-up, the editor starts once the workspace is ready, and Reading view is drawn again', async () => {
		const editor = register(true)
		await editor.settled()
		expect(editor.plugin.app.workspace.onLayoutReady).toHaveBeenCalledTimes(1)
		expect(editor.hasEditor()).toBe(true)
		expect(editor.updateOptions).toHaveBeenCalledTimes(1)
		// Drawn by Obsidian while MathLive loaded: drawn again, by Oxidian.
		expect(editor.redraws()).toEqual([1, 0])
	})

	test('turned off, editors drop it and Reading view is drawn again; on again, without loading twice', async () => {
		const editor = register(true)
		await editor.settled()
		await editor.turn(false)
		expect(editor.given).toEqual([])
		expect(editor.updateOptions).toHaveBeenCalledTimes(2)
		expect(editor.redraws()).toEqual([2, 0])
		await editor.turn(true)
		expect(editor.loads()).toBe(1)
		expect(editor.hasEditor()).toBe(true)
		expect(editor.updateOptions).toHaveBeenCalledTimes(3)
		expect(editor.redraws()).toEqual([3, 0])
	})

	test('MathLive waits for the workspace to be ready', async () => {
		const editor = register(true, { layoutLater: true })
		await editor.settled()
		expect(editor.loads()).toBe(0)
		await editor.layoutReady()
		expect(editor.loads()).toBe(1)
		expect(editor.hasEditor()).toBe(true)
	})

	test('unloading stops following the setting and takes MathLive’s stylesheets down', async () => {
		const editor = register(true)
		await editor.settled()
		const dispose = spyOn(editor.runtimes[0], 'dispose')
		const follows = editor.listeners.size
		for (const [disposer] of editor.plugin.register.mock.calls) disposer()
		expect(editor.listeners.size).toBe(follows - 1)
		expect(dispose).toHaveBeenCalledTimes(1)
	})

	test('fields outside notes (a sheet’s cell) get the started editor while the setting is on, and nothing after', async () => {
		const editor = register(false)
		await editor.settled()
		expect(startedMathsEditor()).toBeNull()
		await editor.turn(true)
		expect(startedMathsEditor()?.runtime === editor.runtimes[0]).toBe(true)
		expect(startedMathsEditor()?.mathsKeyboard()).toBe(false)
		// The palette for them (a sheet view's maths cell: `sheets/math-cell.ts`), following its own setting.
		const palette = startedMathsEditor()?.palette
		expect(palette?.runtime === editor.runtimes[0]).toBe(true)
		editor.plugin.settings.data.math.palette = true
		expect(palette?.enabled()).toBe(true)
		editor.plugin.settings.data.math.palette = false
		expect(palette?.enabled()).toBe(false)
		// Its Fraction is made at the size typed fractions are, read at each pick.
		expect(palette?.fractionSize()).toBe('dfrac')
		editor.plugin.settings.data.math.fullSizeFractions = false
		expect(palette?.fractionSize()).toBe('frac')
		editor.plugin.settings.data.math.fullSizeFractions = true
		const followed = mock(() => {})
		const stop = palette!.onSettingsChange(followed)
		for (const listener of [...editor.listeners]) listener()
		expect(followed).toHaveBeenCalled()
		stop()
		await editor.turn(false)
		expect(startedMathsEditor()).toBeNull()
		await editor.turn(true)
		expect(startedMathsEditor()?.runtime === editor.runtimes[0]).toBe(true)
		for (const [disposer] of editor.plugin.register.mock.calls) disposer()
		expect(startedMathsEditor()).toBeNull()
	})

	test('typeset answers are drawn by MathLive while the setting is on, by MathJax again once it is off or unloaded', async () => {
		/** Whether an answer of ½ is drawn by MathLive now (its static markup); else it is left to MathJax. */
		const drawnBy = () => {
			const el = window.document.createElement('span') as unknown as HTMLElement
			setAnswerContent(el, ' 1/2', ' ', '\\frac{1}{2}')
			// (Obsidian's MathJax draws nothing on this test page.)
			return el.querySelector('.ML__latex') ? 'MathLive' : 'MathJax'
		}
		const editor = register(false)
		await editor.settled()
		expect(drawnBy()).toBe('MathJax')
		await editor.turn(true)
		expect(drawnBy()).toBe('MathLive')
		await editor.turn(false)
		expect(drawnBy()).toBe('MathJax')
		await editor.turn(true)
		for (const [disposer] of editor.plugin.register.mock.calls) disposer()
		expect(drawnBy()).toBe('MathJax')
	})

	test('a formula MathLive can’t draw is left to MathJax: the drawer gives nothing for it', async () => {
		const mathlive = await importMathLive()
		const failing = await loadMathRuntime(async () => ({ ...mathlive, convertLatexToMarkup: () => { throw new Error('cannot draw') } }), testStyles)
		started.push(failing)
		const consoleError = console.error
		console.error = () => {}
		try {
			expect(answersDrawnBy(failing)(window.document as unknown as Document, 'x^2')).toBeNull()
		} finally {
			console.error = consoleError
		}
		const own = await loadMathRuntime(importMathLive, testStyles)
		started.push(own)
		expect(answersDrawnBy(own)(window.document as unknown as Document, 'x^2')?.querySelector('.ML__latex')).not.toBeNull()
	})

	test('a change to another setting changes nothing', async () => {
		const editor = register(true)
		await editor.settled()
		await editor.turn(true)
		expect(editor.updateOptions).toHaveBeenCalledTimes(1)
		expect(editor.redraws()).toEqual([1, 0])
	})

	test('a failed start is tried again when the setting is next turned on, not on every other change', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const options = { fails: true }
			const editor = register(true, options)
			await editor.settled()
			await editor.turn(true)
			expect(editor.loads()).toBe(1)
			options.fails = false
			await editor.turn(false)
			await editor.turn(true)
			expect(editor.loads()).toBe(2)
			expect(editor.hasEditor()).toBe(true)
		} finally {
			logged.mockRestore()
		}
	})

	test('turned off while MathLive loads: editors get nothing', async () => {
		const editor = register(true)
		editor.plugin.settings.data.math.editor = false
		for (const listener of [...editor.listeners]) listener()
		await editor.settled()
		expect(editor.loads()).toBe(1)
		expect(editor.given).toEqual([])
		expect(editor.updateOptions).not.toHaveBeenCalled()
	})

	test('a failed start is reported, and notes keep Obsidian’s maths', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		try {
			const editor = register(true, { fails: true })
			await editor.settled()
			expect(editor.given).toEqual([])
			expect(notices).toEqual(['Oxidian: the maths editor could not start (see the console). Notes keep Obsidian’s own maths.'])
			expect(logged).toHaveBeenCalledTimes(1)
		} finally {
			logged.mockRestore()
		}
	})
})

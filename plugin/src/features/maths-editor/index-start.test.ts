import { afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	What `startMathsEditor` starts, part by part: each part's one line of wiring is graded here, since
	the feature's own tests set each part up themselves. On a runtime of its own, so the steps it adds to
	fields don't reach other tests' fields.
*/

useTestDom()
const { Platform } = await import('obsidian')
const { EditorState } = await import('@codemirror/state')
const { EditorView } = await import('@codemirror/view')
const { startMathsEditor } = await import('./index')
const { mathsEditorConfig } = await import('./live-preview')
const { loadMathRuntime } = await import('./mathlive-runtime')
const { paletteBarClass } = await import('./palette/palette-css')
const { keyboardLayouts } = await import('./phone-keyboard')
const { readingViewOrder } = await import('./reading-view')
const { importMathLive } = await import('./test-dom')
const { body, testStyles } = await import('./test-editor')
type Extension = import('@codemirror/state').Extension

/** What a test started, taken down after it. */
const started: { dispose(): void }[] = []
afterEach(() => {
	for (const thing of started.splice(0)) thing.dispose()
	Object.assign(Platform, { isMobile: undefined })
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
		registerMarkdownPostProcessor: mock((_processor: (el: HTMLElement) => void, _sortOrder?: number) => {})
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
	})
})

import { describe, expect, mock, test } from 'bun:test'
import { Glob } from 'bun'
import { Window } from 'happy-dom'

/*
	With its setting off, the maths editor must cost nothing: no layout-ready callback (where MathLive is
	loaded), no editor extension, and nothing of MathLive's on the page. A window of its own, so MathLive
	loaded by the other test files (on their window) can't hide anything here. Following the setting as it
	changes is graded in `index-start.test.ts`, which loads MathLive.
*/

const window = new Window()
Object.assign(globalThis, { window, document: window.document, customElements: window.customElements })
const { registerMathsEditor } = await import('./index')

/** A plugin stand-in recording what the feature asks of Obsidian. */
function fakePlugin(editor: boolean) {
	return {
		settings: { data: { math: { editor } }, onChange: mock(() => () => {}) },
		addCommand: mock(() => {}),
		register: mock(() => {}),
		registerEditorExtension: mock(() => {}),
		app: { workspace: { onLayoutReady: mock(() => {}) } }
	}
}

describe('the maths editor with its setting off', () => {
	test('loads nothing, gives editors nothing, and puts nothing of MathLive on the page', () => {
		const plugin = fakePlugin(false)
		registerMathsEditor(plugin as never)
		expect(plugin.app.workspace.onLayoutReady).not.toHaveBeenCalled()
		// The list editors load, empty until the setting is turned on; and the setting is followed.
		expect(plugin.registerEditorExtension.mock.calls as unknown[]).toEqual([[[]]])
		expect(plugin.settings.onChange).toHaveBeenCalledTimes(1)
		expect(window.customElements.get('math-field')).toBeUndefined()
		expect((window as unknown as Record<symbol, unknown>)[Symbol.for('io.cortexjs.mathlive')]).toBeUndefined()
		expect('mathVirtualKeyboard' in window).toBe(false)
	})

	test('with it on, MathLive waits for the workspace to be ready', () => {
		const plugin = fakePlugin(true)
		registerMathsEditor(plugin as never)
		expect(plugin.app.workspace.onLayoutReady).toHaveBeenCalledTimes(1)
		expect(plugin.addCommand).toHaveBeenCalledTimes(1)
		// The callback hasn't run: still nothing of MathLive's.
		expect(window.customElements.get('math-field')).toBeUndefined()
	})

	test('“Insert maths” isn’t offered in an editor without the maths editor (MathLive not loaded yet, or failed to)', async () => {
		const { EditorState } = await import('@codemirror/state')
		const plugin = fakePlugin(true)
		registerMathsEditor(plugin as never)
		const [[command]] = plugin.addCommand.mock.calls as unknown as [[{ editorCheckCallback: (checking: boolean, editor: unknown) => boolean }]]
		const editor = { cm: { state: EditorState.create({ doc: 'Area ' }) } }
		expect(command.editorCheckCallback(true, editor)).toBe(false)
	})

	test('MathLive and its stylesheets are imported by value only in index.ts’s loader (`import(…)`)', async () => {
		const offenders: string[] = []
		for (const file of new Glob('*.ts').scanSync(import.meta.dir)) {
			if (file.endsWith('.test.ts') || file === 'test-dom.ts') continue
			const source = await Bun.file(`${import.meta.dir}/${file}`).text()
			for (const line of source.split('\n')) {
				const valueImport = /^import (?!type )[^'"]*from '(mathlive|virtual:mathlive-css)'/.test(line)
				const dynamicImport = /(?<!typeof )import\('(mathlive|virtual:mathlive-css)'\)/.test(line)
				if (valueImport || (dynamicImport && file !== 'index.ts')) offenders.push(`${file}: ${line.trim()}`)
			}
		}
		expect(offenders).toEqual([])
	})
})

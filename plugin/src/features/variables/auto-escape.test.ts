import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { defaultSettings } from '../../settings/settings'

// Obsidian's Live Preview flag, always on. (Bun shares module mocks between test files.)
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { FakeView, editorState, written } = await import('../formatting/test-editor')
const { toggleFormat } = await import('../formatting/commands')
const { formattingExtension } = await import('../formatting/live-preview')
const { autoEscapeDollar } = await import('./auto-escape')

const plugin = { settings: { data: { variables: { enabled: true, autoEscape: true }, wysiwyg: { enabled: true } } } }
const options = { wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles }
const view = (doc: string) =>
	new FakeView(editorState(doc, [livePreview, formattingExtension(options), autoEscapeDollar(plugin as never)]))

/** Types each character as the editor would: input handlers first, then a plain insertion. */
const type = (v: InstanceType<typeof FakeView>, text: string) => {
	for (const c of text) {
		const { from, to } = v.state.selection.main
		const handled = v.state
			.facet(EditorView.inputHandler)
			.some((h) => h(v as unknown as EditorView, from, to, c, () => v.state.update({})))
		if (!handled) v.dispatch({ changes: { from, to, insert: c }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
	}
}

describe('auto-escaping $', () => {
	test('typed after **', () => {
		const v = view('a\n|')
		type(v, '**$x = 1')
		expect(written(v.state)).toBe('a\n**\\$x = 1|')
	})

	test('typed first after turning bold on with nothing selected', () => {
		const v = view('a\n|')
		toggleFormat(v as unknown as EditorView, 'bold')
		type(v, '$')
		expect(written(v.state)).toBe('a\n**\\$|**')
	})

	test('a whole assignment typed after turning bold on stays one bold stretch', () => {
		const v = view('a\n|')
		toggleFormat(v as unknown as EditorView, 'bold')
		type(v, '$income = 150')
		expect(written(v.state)).toBe('a\n**\\$income = 150|**')
		type(v, ' * 3.5')
		expect(written(v.state)).toBe('a\n**\\$income = 150 * 3.5|**')
	})

	test('not with inline code turned on with nothing selected', () => {
		const v = view('a\n|')
		toggleFormat(v as unknown as EditorView, 'code')
		type(v, '$')
		expect(written(v.state)).toBe('a\n`$|`')
	})

	test('not in plain text', () => {
		const v = view('a\n|')
		type(v, '$x')
		expect(written(v.state)).toBe('a\n$x|')
	})

	test("a plain assignment's variables after a bracket or operator, never its first $ or maths", () => {
		const v = view('a\n|')
		type(v, '$avg = AVERAGE($a,$b)+$c')
		expect(written(v.state)).toBe('a\n$avg = AVERAGE(\\$a,\\$b)+\\$c|')
		const maths = view('a\n|')
		type(maths, '$E = mc^2$')
		expect(written(maths.state)).toBe('a\n$E = mc^2$|')
	})

	test('every line of a run of plain assignments after the first, so Reading view pairs no $ across lines', () => {
		const v = view('|')
		type(v, '$a = 1\n$b = 2\n$c = $a + $b')
		expect(written(v.state)).toBe('$a = 1\n\\$b = 2\n\\$c = $a + $b|')
	})
})

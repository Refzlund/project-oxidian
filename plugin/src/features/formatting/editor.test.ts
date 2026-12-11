import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { defaultSettings, type TextStylesSettings, type WysiwygSettings } from '../../settings/settings'

// Obsidian's Live Preview flag, always on.
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
// Bun shares module mocks between test files, so this also offers what other tests' code imports.
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { FakeView, editorState, written } = await import('./test-editor')
const { formattingOf } = await import('./spans')
const { applyColor, toggleFormat } = await import('./commands')
const { deleteBeyondMarkers, formattingExtension, hiddenMarkers, leftOverPrefix } = await import('./live-preview')
const { calloutsIn } = await import('./callouts')
const { formatState } = await import('./format-bar')

let wysiwyg: WysiwygSettings = { ...defaultSettings.wysiwyg }
const textStyles: TextStylesSettings = { ...defaultSettings.textStyles }
const options = { wysiwyg: () => wysiwyg, textStyles: () => textStyles }

const extensions = () => [livePreview, formattingExtension(options)]
const view = (doc: string, raw = false) => new FakeView(editorState(doc, extensions(), raw))
const asView = (v: InstanceType<typeof FakeView>) => v as unknown as EditorView

describe('reading formatting from the syntax tree', () => {
	test('bold, italic and code stretches with their markers', () => {
		const state = editorState('a **b** *c* `d` e')
		const f = formattingOf(state, 0, state.doc.length)
		expect(f.native.bold).toEqual([{ from: 2, openTo: 4, closeFrom: 5, to: 7 }])
		expect(f.native.italic).toEqual([{ from: 8, openTo: 9, closeFrom: 10, to: 11 }])
		expect(f.native.code).toEqual([{ from: 12, openTo: 13, closeFrom: 14, to: 15 }])
	})

	test('text styles, but not inside code', () => {
		const state = editorState('~={red}a=~ `~={blue}b=~`')
		expect(formattingOf(state, 0, state.doc.length).styled.map((s) => s.spec)).toEqual(['red'])
	})
})

describe('the toggles', () => {
	test('bold on a selection, then off part of it', () => {
		const v = view('one [two three]')
		toggleFormat(asView(v), 'bold')
		expect(written(v.state)).toBe('one **[two three]**')
		v.dispatch({ selection: { anchor: 6, head: 9 } })
		toggleFormat(asView(v), 'bold')
		expect(written(v.state)).toBe('one [two] **three**')
	})

	test('bold on and off again over a whole list, everything selected (as a drawing formats a text)', () => {
		const v = view('[List\n- Item A\n- Item B]')
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('**List**\n- **Item A**\n- **Item B**')
		v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } })
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('List\n- Item A\n- Item B')
	})

	const type = (v: InstanceType<typeof FakeView>, text: string) => {
		const at = v.state.selection.main.head
		v.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
	}

	test('no selection: what is typed next is formatted, nothing is written before', () => {
		const v = view('one |two')
		toggleFormat(asView(v), 'bold')
		expect(written(v.state)).toBe('one |two')
		type(v, 'x')
		expect(written(v.state)).toBe('one **x|**two')
		type(v, 'y')
		expect(written(v.state)).toBe('one **xy|**two')
		expect(formattingOf(v.state, 0, v.state.doc.length).native.bold.length).toBe(1)
	})

	test('on an empty line too (an empty pair there would be a horizontal rule or a code block)', () => {
		const v = view('a\n|')
		toggleFormat(asView(v), 'strikethrough')
		type(v, 'x')
		expect(written(v.state)).toBe('a\n~~x|~~')
	})

	test('several at once, and a second press turns one back off', () => {
		const v = view('a |b')
		toggleFormat(asView(v), 'bold')
		toggleFormat(asView(v), 'italic')
		toggleFormat(asView(v), 'underline')
		toggleFormat(asView(v), 'underline')
		type(v, 'x')
		expect(written(v.state)).toBe('a ***x|***b')
	})

	test('moving the cursor forgets it', () => {
		const v = view('a |b')
		toggleFormat(asView(v), 'bold')
		v.dispatch({ selection: { anchor: 0 } })
		v.dispatch({ selection: { anchor: 2 } })
		type(v, 'x')
		expect(written(v.state)).toBe('a x|b')
	})

	test('a colour for what is typed next replaces one chosen before', () => {
		const v = view('a |b')
		applyColor(asView(v), 'red')
		applyColor(asView(v), 'blue')
		type(v, 'x')
		expect(written(v.state)).toBe('a ~={blue}x|=~b')
	})

	test('with the cursor in coloured text, a colour recolours it, and Default makes it plain', () => {
		const v = view('a ~={orange}Colou|red text=~ b')
		applyColor(asView(v), 'green')
		expect(written(v.state)).toBe('a ~={green}Colou|red text=~ b')
		applyColor(asView(v), null)
		expect(written(v.state)).toBe('a Colou|red text b')
	})

	test('recolouring: the innermost colour, an underline kept, the edges left for typing', () => {
		const recolour = (doc: string, color: string | null) => {
			const v = view(doc)
			applyColor(asView(v), color)
			return written(v.state)
		}
		expect(recolour('~={red}a ~={blue}b|b=~ c=~', 'green')).toBe('~={red}a ~={green}b|b=~ c=~')
		expect(recolour('x ~={red}a ~={blue}b=~ c|c=~', 'green')).toBe('x ~={green}a ~={blue}b=~ c|c=~')
		expect(recolour('~={red,underline}Te|xt=~', 'green')).toBe('~={green,underline}Te|xt=~')
		expect(recolour('~={red,underline}Te|xt=~', null)).toBe('~={underline}Te|xt=~')
		expect(recolour('~={#ff0000}he|x=~', 'green')).toBe('~={green}he|x=~')
		// Right after typing in red, blue is for what's typed next (and the bar shows blue).
		const v = view('a ~={red}typed|=~ b')
		applyColor(asView(v), 'blue')
		expect(formatState(v.state).color).toBe('blue')
		type(v, 'X')
		expect(written(v.state)).toBe('a ~={red}typed~={blue}X|=~=~ b')
	})

	test('several lines: each line, after list marks', () => {
		const v = view('- [one\n- two]')
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('- **one**\n- **two**')
		v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } })
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('- one\n- two')
	})

	test('underline and colours', () => {
		const v = view('a [b] c')
		toggleFormat(asView(v), 'underline')
		expect(written(v.state)).toBe('a ~={underline}[b]=~ c')
		applyColor(asView(v), 'red')
		expect(written(v.state)).toBe('a ~={underline}~={red}[b]=~=~ c')
		applyColor(asView(v), null)
		expect(written(v.state)).toBe('a ~={underline}[b]=~ c')
	})
})

describe('hidden markers', () => {
	test('only the chosen kinds; headings shown by default', () => {
		wysiwyg = { ...defaultSettings.wysiwyg }
		const state = editorState('# H **b** `c`', extensions())
		expect(hiddenMarkers(state, 0, state.doc.length, options).ranges).toEqual([
			[4, 6],
			[7, 9]
		])
		wysiwyg = { ...defaultSettings.wysiwyg, headings: true, code: true }
		expect(hiddenMarkers(state, 0, state.doc.length, options).ranges).toEqual([
			[0, 2],
			[4, 6],
			[7, 9],
			[10, 11],
			[12, 13]
		])
		wysiwyg = { ...defaultSettings.wysiwyg, enabled: false }
		expect(hiddenMarkers(state, 0, state.doc.length, options).ranges).toEqual([])
		wysiwyg = { ...defaultSettings.wysiwyg }
	})

	test('Backspace after hidden markers deletes the character before them', () => {
		const v = view('a **bc**| d')
		expect(deleteBeyondMarkers(options, false)(asView(v))).toBe(true)
		expect(written(v.state)).toBe('a **b|** d')
	})

	test('Delete before hidden markers deletes the character after them', () => {
		const v = view('a |**bc** d')
		expect(deleteBeyondMarkers(options, true)(asView(v))).toBe(true)
		expect(written(v.state)).toBe('a **|c** d')
	})

	test('emptying formatted text removes its markers, but typing there continues the formatting', () => {
		const v = view('a **b**| d')
		deleteBeyondMarkers(options, false)(asView(v))
		expect(written(v.state)).toBe('a | d')
		v.dispatch({ changes: { from: 2, insert: 'z' }, selection: { anchor: 3 }, userEvent: 'input.type' })
		expect(written(v.state)).toBe('a **z|** d')
	})

	test('away from markers, the keys do what they always do', () => {
		const v = view('a **bc** d|')
		expect(deleteBeyondMarkers(options, false)(asView(v))).toBe(false)
	})

	test('deleting a selection that holds one marker keeps it', () => {
		const state = editorState('**bold** text', extensions())
		const after = state.update({ changes: { from: 2, to: 10 }, userEvent: 'delete.selection' }).state
		expect(after.doc.toString()).toBe('ext')
		const typed = state.update({ changes: { from: 4, to: 11, insert: 'X' }, userEvent: 'input.type' }).state
		expect(typed.doc.toString()).toBe('**boX**xt')
	})

	test('a selection holding a whole formatted stretch deletes it all', () => {
		const state = editorState('a **bold** text', extensions())
		const after = state.update({ changes: { from: 1, to: 10 }, userEvent: 'delete.selection' }).state
		expect(after.doc.toString()).toBe('a text')
	})
})

describe('callouts and quotes', () => {
	const doc = 'a\n> [!Tip]+ Title\n> body\n> more\nafter'

	test('a callout: its type, lines and hidden marks', () => {
		const state = editorState(doc, [], true)
		expect(calloutsIn(state, 0, state.doc.length)).toEqual([
			{ type: 'tip', firstLine: 2, lastLine: 4, header: [2, 12], untitled: false, prefixes: [[18, 20], [25, 27]] }
		])
		expect(calloutsIn(editorState('> [!note]\n> x', [], true), 0, 5)[0].untitled).toBe(true)
		// Found from a range that starts inside it.
		expect(calloutsIn(state, 22, 23).map((c) => c.firstLine)).toEqual([2])
	})

	test("the cursor never stops before a line's hidden marks", () => {
		const v = view(doc, true)
		v.dispatch({ selection: { anchor: 18 } })
		expect(v.state.selection.main.head).toBe(20)
		v.dispatch({ selection: { anchor: 2 } })
		expect(v.state.selection.main.head).toBe(12)
	})

	test('Home at the start of a line stays there; ← goes on to the line above', () => {
		const v = view(doc, true)
		v.dispatch({ selection: { anchor: 20 } })
		v.dispatch({ selection: { anchor: 18 } })
		expect(v.state.selection.main.head).toBe(20)
		expect(leftOverPrefix(options)(asView(v))).toBe(true)
		expect(v.state.selection.main.head).toBe(17)
	})

	test('Backspace at the start of a line in a callout joins it to the line above', () => {
		const v = view('> [!tip] T\n> one\n> |two')
		expect(deleteBeyondMarkers(options, false)(asView(v))).toBe(true)
		expect(written(v.state)).toBe('> [!tip] T\n> one|two')
	})

	test("Backspace at the start of a callout's title does nothing", () => {
		const v = view('> [!tip] |T')
		expect(deleteBeyondMarkers(options, false)(asView(v))).toBe(true)
		expect(written(v.state)).toBe('> [!tip] |T')
	})

	test('quote marks stay in place but faded; Backspace joins quote lines', () => {
		const state = editorState('> one\n> two', extensions())
		const hidden = hiddenMarkers(state, 0, state.doc.length, options)
		expect(hidden.faded).toEqual([
			[0, 2],
			[6, 8]
		])
		expect(hidden.ranges).toEqual([])
		const v = view('> one\n> |two')
		deleteBeyondMarkers(options, false)(asView(v))
		expect(written(v.state)).toBe('> one|two')
	})

	test('turned off, callouts and quotes are left to Obsidian', () => {
		wysiwyg = { ...defaultSettings.wysiwyg, callouts: false, quotes: false }
		const state = editorState(doc, extensions(), true)
		const hidden = hiddenMarkers(state, 0, state.doc.length, options)
		expect(hidden.callouts).toEqual([])
		expect(hidden.faded).toEqual([])
		wysiwyg = { ...defaultSettings.wysiwyg }
	})
})

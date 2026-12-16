import { describe, expect, mock, test } from 'bun:test'
import { EditorSelection, EditorState, StateField } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { defaultSettings, type TextStylesSettings, type WysiwygSettings } from '../../settings/settings'

// Obsidian's Live Preview flag, always on (as in editor.test.ts: Bun shares module mocks between files).
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	Modal: class {},
	Notice: class {},
	TFile: class {},
	TFolder: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { FakeView, editorState, written } = await import('./test-editor')
const { formattingOf } = await import('./spans')
const { applyColor, applyHighlight, toggleFormat } = await import('./commands')
const { deleteBeyondMarkers, formattingExtension, hiddenMarkers } = await import('./live-preview')
const { hiddenSection, markNotation, placeOf, rememberCopied } = await import('./format-section')
const { Window } = await import('happy-dom')
const { EditorView: CodeMirrorView } = await import('@codemirror/view')
const { formatState } = await import('./format-bar')
const { convertOpenNote, removeUnstyledMarks, unstyledMarks } = await import('./section-commands')
const { deleteCharForward, history, moveLineDown, undo } = await import('@codemirror/commands')

const wysiwyg: WysiwygSettings = { ...defaultSettings.wysiwyg }
const textStyles: TextStylesSettings = { ...defaultSettings.textStyles }
const options = { wysiwyg: () => wysiwyg, textStyles: () => textStyles }

const extensions = (notation: 'marks' | 'legacy' = 'marks') => [livePreview, markNotation.of(notation), formattingExtension(options)]
const view = (doc: string, notation: 'marks' | 'legacy' = 'marks') => new FakeView(editorState(doc, extensions(notation)))
const asView = (v: InstanceType<typeof FakeView>) => v as unknown as EditorView
const section = (...rules: string[]) => `\n\n<!-- oxidian-format\n${rules.join('\n')}\n-->`

/** Types `text` at the cursor, as the keyboard does. */
function type(v: InstanceType<typeof FakeView>, text: string) {
	const at = v.state.selection.main.head
	v.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' })
}

describe('text colour as marks', () => {
	test('a selection gets a mark, and the section its rule, in one edit', () => {
		const v = view('a [red] b')
		applyColor(asView(v), 'red')
		expect(written(v.state)).toBe('a <o-1>[red]</o-1> b' + section('o-1: red'))
	})

	test('the same colour reuses its mark; another colour gets the next number', () => {
		const v = view('a <o-1>red</o-1> [b] c' + section('o-1: red'))
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a <o-1>red</o-1> <o-1>b</o-1> c' + section('o-1: red'))
		v.dispatch({ selection: { anchor: v.state.doc.toString().indexOf(' c') + 1, head: v.state.doc.toString().indexOf(' c') + 2 } })
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toBe('a <o-1>red</o-1> <o-1>b</o-1> <o-2>c</o-2>' + section('o-1: red', 'o-2: blue'))
	})

	test('recolouring a selection replaces its mark; the unused rule goes', () => {
		const v = view('a [<o-1>red</o-1>] b' + section('o-1: red'))
		applyColor(asView(v), 'green')
		expect(v.state.doc.toString()).toBe('a <o-2>red</o-2> b' + section('o-2: green'))
	})

	test('removing the last colour removes the section too', () => {
		const v = view('a [<o-1>red</o-1>] b' + section('o-1: red'))
		applyColor(asView(v), null)
		expect(v.state.doc.toString()).toBe('a red b')
	})

	test('at a cursor inside a mark, that mark is recoloured, keeping its other styles', () => {
		const v = view('a <o-1>r|ed</o-1> b' + section('o-1: red; underline'))
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toBe('a <o-2>red</o-2> b' + section('o-2: blue; underline'))
		const u = view('a <o-1>r|ed</o-1> b' + section('o-1: red; underline'))
		applyColor(asView(u), null)
		expect(u.state.doc.toString()).toBe('a <o-2>red</o-2> b' + section('o-2: underline'))
	})

	test('an older ~={red} stretch under the cursor becomes a mark', () => {
		const v = view('a ~={red}r|ed=~ b')
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toBe('a <o-1>red</o-1> b' + section('o-1: blue'))
	})

	test("at a cursor elsewhere, what's typed next gets the colour; its rule is written with it", () => {
		const v = view('a | b')
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a  b')
		expect(formatState(v.state).color).toBe('red')
		type(v, 'x')
		expect(written(v.state)).toBe('a <o-1>x|</o-1> b' + section('o-1: red'))
		type(v, 'y')
		expect(v.state.doc.toString()).toBe('a <o-1>xy</o-1> b' + section('o-1: red'))
	})

	test('in an editor that cannot hold a section, the older syntax is written', () => {
		const v = view('a [red] b', 'legacy')
		applyColor(asView(v), 'red')
		expect(written(v.state)).toBe('a ~={red}[red]=~ b')
	})
})

describe('underline and highlight as marks', () => {
	test('underline toggles on and off; its rule comes and goes', () => {
		const v = view('a [word] b')
		toggleFormat(asView(v), 'underline')
		expect(written(v.state)).toBe('a <o-1>[word]</o-1> b' + section('o-1: underline'))
		expect(formatState(v.state).underline).toBe(true)
		toggleFormat(asView(v), 'underline')
		expect(written(v.state)).toBe('a [word] b')
	})

	test('a highlight is a mark; an existing ==highlight== is removed by the same toggle', () => {
		const v = view('a [word] b')
		toggleFormat(asView(v), 'highlight')
		expect(written(v.state)).toBe('a <o-1>[word]</o-1> b' + section('o-1: highlight'))
		expect(formatState(v.state).highlight).toBe(true)
		const old = view('a [==word==] b')
		toggleFormat(asView(old), 'highlight')
		expect(old.state.doc.toString()).toBe('a word b')
	})

	test('joining a highlight mark with an ==old== one writes one mark, not mixed markers', () => {
		const v = view('==ab==[cd]')
		toggleFormat(asView(v), 'highlight')
		expect(v.state.doc.toString()).toBe('<o-1>abcd</o-1>' + section('o-1: highlight'))
	})

	test('a highlight colour, and recolouring the one under the cursor (an ==🔴old== one too)', () => {
		const v = view('a [word] b')
		applyHighlight(asView(v), 'yellow')
		expect(v.state.doc.toString()).toBe('a <o-1>word</o-1> b' + section('o-1: highlight yellow'))
		expect(formatState(v.state)).toMatchObject({ highlight: true, highlightColor: 'yellow' })
		const old = view('a ==🔴wo|rd== b')
		applyHighlight(asView(old), 'blue')
		expect(old.state.doc.toString()).toBe('a <o-1>word</o-1> b' + section('o-1: highlight blue'))
	})

	test('removing a highlight from a selection removes marks and ==old== ones alike', () => {
		const v = view('[<o-1>a</o-1> ==b==]' + section('o-1: highlight'))
		applyHighlight(asView(v), null)
		expect(v.state.doc.toString()).toBe('a b')
	})
})

describe('reading marks in the editor', () => {
	test('formattingOf gives marks their section style, beside ~={…} stretches', () => {
		const state = editorState('<o-1>a</o-1> ~={blue}b=~ `<o-1>c</o-1>`' + section('o-1: red; underline'), extensions())
		const { styled } = formattingOf(state, 0, state.doc.line(1).to)
		expect(styled.map((s) => [s.from, s.style])).toEqual([
			[0, { color: 'red', underline: 'underline' }],
			[13, { color: 'blue' }]
		])
	})

	test('Live Preview hides the tags', () => {
		const state = editorState('x <o-1>a</o-1>' + section('o-1: red'), extensions())
		expect(hiddenMarkers(state, 0, state.doc.line(1).to, options).ranges).toEqual([
			[2, 7],
			[8, 14]
		])
	})
})

describe('the section in Live Preview', () => {
	test('is hidden from the end of the text; a cursor sent into it stops before it', () => {
		const doc = 'text' + section('o-1: red')
		const v = view(doc)
		expect(hiddenSection(v.state)).toEqual([4, doc.length])
		v.dispatch({ selection: { anchor: doc.length } })
		expect(v.state.selection.main.head).toBe(4)
	})

	test('a new line typed at the end stays visible', () => {
		const doc = 'text|' + section('o-1: red')
		const v = view(doc)
		v.dispatch({ changes: { from: 4, insert: '\n' }, selection: { anchor: 5 }, userEvent: 'input' })
		expect(v.state.selection.main.head).toBe(5)
		expect(hiddenSection(v.state)![0]).toBe(5)
	})

	test("another plugin's named edit can't reach it (Easy Typing spacing a pasted table's rules); its edit above still happens", () => {
		const doc = 'a2b' + section('o-1: fill #3b82f6; merge 2x1')
		const v = view(doc)
		const at = doc.indexOf('3b82f6')
		v.dispatch({ changes: [{ from: 1, insert: ' ' }, { from: at + 1, insert: ' ' }], userEvent: 'EasyTyping.change' })
		expect(v.state.doc.toString()).toBe('a 2b' + section('o-1: fill #3b82f6; merge 2x1'))
	})

	test("the file read again from disk, edits without a name, and Oxidian's own rule writes still reach it", () => {
		const doc = 'a' + section('o-1: merge 2 x 1')
		const at = doc.indexOf(' x 1')
		for (const userEvent of ['set', undefined, 'oxidian.format-rules', 'oxidian-convert']) {
			const v = view(doc)
			v.dispatch({ changes: { from: at, to: at + 4, insert: 'x1' }, userEvent })
			expect(v.state.doc.toString()).toBe('a' + section('o-1: merge 2x1'))
		}
	})

	test("another plugin's rewrite of the whole note goes through whole (clipped, the note would get two sections)", () => {
		const doc = 'hello world' + section('o-1: red')
		const next = 'Hello world.' + section('o-1: red')
		const v = view(doc)
		v.dispatch({ changes: { from: 0, to: doc.length, insert: next }, userEvent: 'some-plugin.format' })
		expect(v.state.doc.toString()).toBe(next)
		// A person's deletion running into it is still stopped where the text ends.
		const p = view(doc)
		p.dispatch({ changes: { from: 5, to: doc.length }, userEvent: 'delete.selection' })
		expect(p.state.doc.toString()).toBe('hello' + section('o-1: red'))
	})

	test("not hidden when there's text after it", () => {
		expect(hiddenSection(view('a' + section('o-1: red') + '\nmore').state)).toBeNull()
	})
})

describe('copying between notes', () => {
	test('pasted marks get the numbers this note uses for their styles', () => {
		const from = view('[<o-1>a</o-1> <o-2>b</o-2>]' + section('o-1: red', 'o-2: blue'))
		const { from: a, to: b } = from.state.selection.main
		rememberCopied(from.state.sliceDoc(a, b), from.state)
		const to = view('<o-1>x</o-1> |' + section('o-1: blue'))
		const pasted = '<o-1>a</o-1> <o-2>b</o-2>'
		const at = to.state.selection.main.head
		to.dispatch({ changes: { from: at, insert: pasted }, selection: { anchor: at + pasted.length }, userEvent: 'input.paste' })
		expect(to.state.doc.toString()).toBe('<o-1>x</o-1> <o-2>a</o-2> <o-1>b</o-1>' + section('o-1: blue', 'o-2: red'))
	})
})

describe('commands', () => {
	test('moving older formatting into the section', () => {
		const v = view('a ~={red}b=~ ==c==|')
		expect(convertOpenNote(asView(v)).converted).toBe(2)
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1> <o-2>c</o-2>' + section('o-1: red', 'o-2: highlight'))
	})

	test('marks without a style are found and their tags removed', () => {
		const v = view('a <o-1>b</o-1> <o-7>c</o-7>|' + section('o-1: red'))
		expect(unstyledMarks(asView(v)).length).toBe(1)
		expect(removeUnstyledMarks(asView(v))).toBe(1)
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1> c' + section('o-1: red'))
	})
})

describe("the hidden section can't be damaged by edits", () => {
	test('Delete at the end of the text deletes nothing (not the whole section)', () => {
		const doc = 'a <o-1>x</o-1> b|' + section('o-1: red')
		const v = view(doc)
		deleteCharForward(asView(v))
		expect(v.state.doc.toString()).toBe(doc.replace('|', ''))
	})

	test('a selection to the end stops where the text ends; deleting it keeps the section', () => {
		const v = view('a <o-1>x</o-1> b\n\n|last paragraph' + section('o-1: red'))
		const end = v.state.doc.length
		v.dispatch({ selection: { anchor: v.state.selection.main.from, head: end } })
		expect(v.state.selection.main.head).toBe(v.state.doc.toString().indexOf('\n\n<!--'))
		const { from, to } = v.state.selection.main
		v.dispatch({ changes: { from, to }, userEvent: 'delete.selection' })
		expect(v.state.doc.toString()).toBe('a <o-1>x</o-1> b\n\n' + section('o-1: red'))
	})

	test('formatting over a selection that reaches the section leaves the section alone', () => {
		const v = view('[a b' + section('o-1: highlight yellow') + ']')
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('<o-2>a b</o-2>' + section('o-2: red', 'o-1: highlight yellow').replace('o-2: red\no-1: highlight yellow', 'o-1: highlight yellow\no-2: red'))
		const w = view('[a b' + section('o-1: red') + ']')
		toggleFormat(asView(w), 'bold')
		expect(w.state.doc.toString()).toBe('**a b**' + section('o-1: red'))
	})

	test('text after the section survives a formatting edit', () => {
		const v = view('a <o-1>x</o-1> [b]' + section('o-1: red') + '\n\n## Appendix\nkeep me\n<!--\ntodo\n-->')
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toBe('a <o-1>x</o-1> <o-2>b</o-2>' + section('o-1: red', 'o-2: blue') + '\n\n## Appendix\nkeep me\n<!--\ntodo\n-->')
	})

	test('a section example in a code block is left alone; the real section goes at the end', () => {
		const example = '```markdown\n<!-- oxidian-format\no-2: highlight yellow\n-->\n```'
		const v = view(example + '\n\nA [word] here.')
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toBe(example + '\n\nA <o-1>word</o-1> here.' + section('o-1: blue'))
	})

	test('a rule written by hand, with no mark yet, is kept by a formatting edit elsewhere', () => {
		const v = view('a [b] c' + section('o-1: red', 'o-5: blue'))
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('a **b** c' + section('o-1: red', 'o-5: blue'))
	})
})

describe('marks stay well nested', () => {
	test('colouring across the end of bold splits the mark', () => {
		const v = view('**ab[cd** ef] g')
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('**ab<o-1>cd</o-1>**<o-1> ef</o-1> g' + section('o-1: red'))
	})

	test('colouring across another mark splits it, and the selection stays on the same words', () => {
		const v = view('<o-2>ab[cd</o-2>ef]' + section('o-2: underline'))
		applyColor(asView(v), 'red')
		const doc = v.state.doc.toString()
		expect(doc.startsWith('<o-2>ab</o-2><o-3><o-2>cd</o-2>ef</o-3>')).toBe(true)
		const { from, to } = v.state.selection.main
		expect(v.state.sliceDoc(from, to).replace(/<\/?o-\d+>/g, '')).toBe('cdef')
	})

	test('bold across a mark edge splits the mark', () => {
		const v = view('<o-1>ab [cd</o-1> ef]' + section('o-1: red'))
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('<o-1>ab </o-1>**<o-1>cd</o-1> ef**' + section('o-1: red'))
	})
})

describe('one undo step', () => {
	test('undo takes back the mark and its rule together; the section goes with the last mark', () => {
		const v = new FakeView(editorState('a [b] c', [...extensions(), history()]))
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1> c' + section('o-1: red'))
		undo({ state: v.state, dispatch: (tr) => v.dispatch(tr) })
		expect(v.state.doc.toString()).toBe('a b c')
	})
})

describe('copying a whole line', () => {
	test('a line copied with nothing selected is renumbered when pasted', () => {
		const from = view('<o-1>a</o-1>|' + section('o-1: red'))
		rememberCopied('<o-1>a</o-1>', from.state)
		const to = view('x <o-1>y</o-1>\n|' + section('o-1: blue'))
		const at = to.state.selection.main.head
		to.dispatch({ changes: { from: at, insert: '<o-1>a</o-1>\n' }, userEvent: 'input.paste' })
		expect(to.state.doc.toString()).toBe('x <o-1>y</o-1>\n<o-2>a</o-2>\n' + section('o-1: blue', 'o-2: red'))
	})

	/** What the editor puts on the clipboard for `text`: every clipboard filter it has, in turn. */
	const copiedThroughFilters = (state: InstanceType<typeof FakeView>['state'], text: string) =>
		state.facet(CodeMirrorView.clipboardOutputFilter).reduce((t, filter) => filter(t, state), text)

	test('copied and cut text reaches the clipboard unchanged, a section example in it too', () => {
		const example = 'x <o-1>y</o-1>\n\n<!-- oxidian-format\no-1: red\n-->'
		const v = view('```markdown\n' + example + '\n```\nText <o-1>z</o-1>|' + section('o-1: blue'))
		expect(copiedThroughFilters(v.state, example)).toBe(example)
	})

	test("pasting a whole copied note leaves its section behind, but only when the copy took in the note's real section", () => {
		const note = 'a <o-1>b</o-1>' + section('o-1: red')
		// (Source mode, without Live Preview: the section isn't hidden, so a selection can take it in.)
		const source = new FakeView(editorState(note, [markNotation.of('marks'), formattingExtension(options)], true))
		source.dispatch({ selection: { anchor: 0, head: note.length } })
		expect(source.state.selection.main.head).toBe(note.length)
		const all = source.state.sliceDoc(0, note.length)
		expect(copiedThroughFilters(source.state, all)).toBe(all)
		const to = view('x|' + section('o-1: blue'))
		to.dispatch({ changes: { from: 1, insert: all }, userEvent: 'input.paste' })
		expect(to.state.doc.toString()).toBe('xa <o-2>b</o-2>' + section('o-1: blue', 'o-2: red'))
	})
})

describe('which editors write marks', () => {
	const window = new Window()
	const doc = window.document
	/** An editor element inside a container with `cls`. */
	const editorIn = (cls: string | null) => {
		const outer = doc.createElement('div')
		if (cls) outer.className = cls
		const dom = doc.createElement('div')
		dom.className = 'cm-editor'
		outer.append(dom)
		return dom as unknown as Element
	}
	const editor = {}
	const noteInfo = { file: { extension: 'md' }, editor: { cm: editor } }

	test("a note's own editor", () => {
		expect(placeOf(editorIn('markdown-source-view'), noteInfo, editor)).toBe('note')
	})

	test('a table cell borrows its note', () => {
		expect(placeOf(editorIn('table-cell-wrapper'), noteInfo, editor)).toBe('cell')
	})

	test("drawings' text, canvas cards and other editors keep the older syntax", () => {
		for (const cls of ['oxidian-drawing-editor', 'oxidian-drawing-view', 'oxidian-drawing-inline', 'oxidian-drawing-embed', 'oxidian-drawing-md']) {
			expect(placeOf(editorIn(cls), noteInfo, editor)).toBe('other')
		}
		expect(placeOf(editorIn(null), { file: { extension: 'canvas' }, editor: { cm: editor } }, editor)).toBe('other')
		// An editor that isn't the one Obsidian names for the note (a plugin's own, inside a note's view).
		expect(placeOf(editorIn(null), noteInfo, {})).toBe('other')
		expect(placeOf(editorIn(null), null, editor)).toBe('other')
		expect(placeOf(undefined, noteInfo, editor)).toBe('other')
	})
})

describe("a text box in a PDF embed edited in place (its editor's file is the PDF's companion note)", () => {
	const window = new Window()
	const doc = window.document
	/** An element with `cls` in `parent`. */
	const div = (parent: { append(node: unknown): void }, cls: string) => {
		const el = doc.createElement('div')
		el.className = cls
		parent.append(el)
		return el
	}

	test("isn't the note's editor: it keeps the older syntax, and no comment thread starts on the note", () => {
		// (The note showing `![[paper.pdf]]`, the embed (`pdf-embed.ts`), the PDF editor mounted in it
		// (`pdf-view.ts`: no drawing view's class there), the drawing editor's root and the box being typed in.)
		const note = div(doc.body, 'markdown-source-view')
		const embed = div(div(div(note, 'cm-editor'), 'internal-embed'), 'oxidian-pdf-embed is-editing')
		const pdf = div(div(embed, 'oxidian-pdf-embed-editor oxidian-pdf-view oxidian-pdf-embed-view'), 'oxidian-pdf-editor')
		const box = div(div(div(pdf, 'oxidian-drawing-editor is-tool-select'), 'oxidian-drawing-md-editor'), 'cm-editor')
		const editor = {}
		const companion = { file: { extension: 'md' }, editor: { cm: editor } }
		expect(placeOf(box as unknown as Element, companion, editor)).toBe('other')
		// (Without the drawing root's class, this is what the embed looked like: a note.)
		const bare = div(div(div(pdf, 'not-a-drawing'), 'oxidian-drawing-md-editor'), 'cm-editor')
		expect(placeOf(bare as unknown as Element, companion, editor)).toBe('note')
	})
})

describe('round 2', () => {
	test('a selected ==highlight== recoloured becomes one mark', () => {
		const v = view('a ==[hi]== b')
		applyHighlight(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a <o-1>hi</o-1> b' + section('o-1: highlight red'))
		const w = view('a ==🔴[hi]== b')
		applyHighlight(asView(w), true)
		expect(w.state.doc.toString()).toBe('a <o-1>hi</o-1> b' + section('o-1: highlight'))
	})

	test('text after the section can still be formatted', () => {
		const v = view('top <o-1>x</o-1>' + section('o-1: red') + '\n- 10:32 [new] idea')
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('top <o-1>x</o-1>' + section('o-1: red') + '\n- 10:32 **new** idea')
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString()).toContain('\n- 10:32 **<o-2>new</o-2>** idea')
	})

	test('several cursors on a line with crossing marks: nested once, nothing duplicated', () => {
		const doc = '<o-1>ab<o-2>cd</o-1>ef</o-2> x y z w' + section('o-1: red', 'o-2: underline')
		const v = new FakeView(editorState(doc, [...extensions(), EditorState.allowMultipleSelections.of(true)], true))
		const y = doc.indexOf(' y') + 1
		const w = doc.indexOf(' w') + 1
		v.dispatch({ selection: EditorSelection.create([EditorSelection.range(y, y + 1), EditorSelection.range(w, w + 1)]) })
		applyColor(asView(v), 'blue')
		const line = v.state.doc.line(1).text
		expect(line.replace(/<\/?o-\d+>/g, '')).toBe('abcdef x y z w')
		expect(line).toContain('<o-3>y</o-3> z <o-3>w</o-3>')
	})

	test('undo also brings back a section the edit removed', () => {
		const v = new FakeView(editorState('a [<o-1>b</o-1>] c' + section('o-1: red'), [...extensions(), history()]))
		applyColor(asView(v), null)
		expect(v.state.doc.toString()).toBe('a b c')
		undo({ state: v.state, dispatch: (tr) => v.dispatch(tr) })
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1> c' + section('o-1: red'))
	})

	test('below an unclosed code block no section is added (rather than one more each time)', () => {
		const v = view('[one] two\n\n```\nunfinished code')
		applyColor(asView(v), 'red')
		applyColor(asView(v), 'blue')
		expect(v.state.doc.toString().match(/oxidian-format/g)).toBeNull()
	})

	test('Move line down on the last line of text does nothing to the section', () => {
		const doc = 'first\nlast|' + section('o-1: red')
		const v = view('<o-1>x</o-1> ' + doc)
		moveLineDown({ state: v.state, dispatch: (tr) => v.dispatch(tr) })
		expect(v.state.doc.toString()).toBe('<o-1>x</o-1> ' + doc.replace('|', ''))
	})

	test('typing in a note that is only a section keeps the section on its own line', () => {
		const v = view('|<!-- oxidian-format\no-1: red\n-->')
		v.dispatch({ changes: { from: 0, insert: 'h' }, selection: { anchor: 1 }, userEvent: 'input.type' })
		expect(v.state.doc.toString()).toBe('h\n\n<!-- oxidian-format\no-1: red\n-->')
		expect(v.state.selection.main.head).toBe(1)
	})
})

describe('blank lines at the end of a note stay', () => {
	test('visible in Live Preview, wherever the cursor is', () => {
		const doc = 'text\n\n|' + '\n\n<!-- oxidian-format\no-1: red\n-->'
		const v = view(doc)
		// Visible: `text`, and the two blank lines after it (the cursor isn't on them).
		v.dispatch({ selection: { anchor: 0 } })
		expect(v.state.sliceDoc(0, hiddenSection(v.state)![0])).toBe('text\n\n')
	})

	test('when Oxidian adds the section, and when it removes it', () => {
		const v = view('a [b]\n\n\n')
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1>\n\n\n' + section('o-1: red'))
		v.dispatch({ selection: { anchor: 2, head: 14 } })
		applyColor(asView(v), null)
		expect(v.state.doc.toString()).toBe('a b\n\n\n')
	})
})

describe('Enter inside styled text', () => {
	const enter = (doc: string, at: number, notation: 'marks' | 'legacy' = 'marks') => {
		const v = view(doc, notation)
		v.dispatch({ changes: { from: at, insert: '\n' }, selection: { anchor: at + 1 }, userEvent: 'input' })
		return v
	}

	test('in the middle of a mark, both lines keep the style', () => {
		const doc = 'x <o-1>ab</o-1> y' + section('o-1: red')
		const v = enter(doc, 8)
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\n<o-1>b</o-1> y' + section('o-1: red'))
		expect(v.state.selection.main.head).toBe('x <o-1>a</o-1>\n<o-1>'.length)
	})

	test('nested marks close innermost first and reopen outermost first', () => {
		const doc = '<o-1><o-2>ab</o-2></o-1>' + section('o-1: red', 'o-2: underline')
		const v = enter(doc, 11)
		expect(v.state.doc.toString()).toBe('<o-1><o-2>a</o-2></o-1>\n<o-1><o-2>b</o-2></o-1>' + section('o-1: red', 'o-2: underline'))
	})

	test("at a mark's end, the break goes after its closing tag", () => {
		const doc = 'x <o-1>ab</o-1> y' + section('o-1: red')
		const v = enter(doc, 9)
		expect(v.state.doc.toString()).toBe('x <o-1>ab</o-1>\n y' + section('o-1: red'))
		expect(v.state.selection.main.head).toBe('x <o-1>ab</o-1>\n'.length)
	})

	test("at a mark's start, the break goes before its opening tag", () => {
		const doc = 'x <o-1>ab</o-1> y' + section('o-1: red')
		const v = enter(doc, 7)
		expect(v.state.doc.toString()).toBe('x \n<o-1>ab</o-1> y' + section('o-1: red'))
	})

	test('the older ~={…} syntax is split the same way', () => {
		const v = enter('~={red}ab=~', 8, 'legacy')
		expect(v.state.doc.toString()).toBe('~={red}a=~\n~={red}b=~')
	})

	test('a break outside any mark is left alone', () => {
		const doc = 'x <o-1>ab</o-1> y' + section('o-1: red')
		const v = enter(doc, 1)
		expect(v.state.doc.toString()).toBe('x\n <o-1>ab</o-1> y' + section('o-1: red'))
	})
})

describe('Enter inside styled text: edges inside other styles, selections, paste', () => {
	const press = (doc: string, anchor: number, head = anchor, userEvent = 'input') => {
		const v = view(doc)
		v.dispatch({ changes: { from: anchor, to: head, insert: '\n' }, selection: { anchor: anchor + 1 }, userEvent })
		return v
	}
	const rules = section('o-1: red', 'o-2: highlight')

	test('at the end of a word with two styles, the break goes after both', () => {
		const doc = 'see <o-2><o-1>word</o-1></o-2> now' + rules
		const v = press(doc, 'see <o-2><o-1>word'.length)
		expect(v.state.doc.toString()).toBe('see <o-2><o-1>word</o-1></o-2>\n now' + rules)
		expect(v.state.selection.main.head).toBe('see <o-2><o-1>word</o-1></o-2>\n'.length)
	})

	test('at the start of a word with two styles, the break goes before both', () => {
		const doc = 'see <o-2><o-1>word</o-1></o-2> now' + rules
		const v = press(doc, 'see <o-2><o-1>'.length)
		expect(v.state.doc.toString()).toBe('see \n<o-2><o-1>word</o-1></o-2> now' + rules)
	})

	test("at the end of a mark inside another, only the outer one continues", () => {
		const doc = '<o-1>a<o-2>b</o-2>c</o-1>' + rules
		const v = press(doc, '<o-1>a<o-2>b'.length)
		expect(v.state.doc.toString()).toBe('<o-1>a<o-2>b</o-2></o-1>\n<o-1>c</o-1>' + rules)
		expect(v.state.selection.main.head).toBe('<o-1>a<o-2>b</o-2></o-1>\n<o-1>'.length)
	})

	test('a selection inside a mark is replaced, and both lines keep the style', () => {
		const doc = 'x <o-1>abc</o-1> y' + rules
		const v = press(doc, 'x <o-1>a'.length, 'x <o-1>ab'.length)
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\n<o-1>c</o-1> y' + rules)
		expect(v.state.selection.main.head).toBe('x <o-1>a</o-1>\n<o-1>'.length)
	})

	test("a selection up to a mark's end puts the break after it", () => {
		const doc = 'x <o-1>abc</o-1> y' + rules
		const v = press(doc, 'x <o-1>a'.length, 'x <o-1>abc'.length)
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\n y' + rules)
	})

	test("a selection over a mark's end keeps its closing marker, and the break goes after it", () => {
		const doc = 'x <o-1>abc</o-1> y' + rules
		const v = press(doc, 'x <o-1>a'.length, 'x <o-1>abc</o-1> '.length)
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\ny' + rules)
	})

	test("a selection of a mark's whole text takes its markers too", () => {
		const doc = 'x <o-1>abc</o-1> y' + rules
		const v = press(doc, 'x <o-1>'.length, 'x <o-1>abc'.length)
		expect(v.state.doc.toString()).toBe('x \n y' + rules)
	})

	test('lines pasted inside a mark leave it closed on the first line and open again on the last', () => {
		const doc = 'x <o-1>ab</o-1> y' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 8, insert: 'one\ntwo' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>one\ntwo<o-1>b</o-1> y' + rules)
	})

	test('pasted marks are renumbered for this note before the mark around them is split', () => {
		const from = view('<o-1>r</o-1>\nz' + section('o-1: red'))
		rememberCopied('<o-1>r</o-1>\nz', from.state)
		const doc = 'x <o-1>ab</o-1> y' + section('o-1: blue')
		const v = view(doc)
		v.dispatch({ changes: { from: 8, insert: '<o-1>r</o-1>\nz' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1><o-2>r</o-2>\nz<o-1>b</o-1> y' + section('o-1: blue', 'o-2: red'))
	})

	// Obsidian's own Enter in a list replaces the character before the cursor with it, the break and the prefix.
	const obsidianEnter = (doc: string, at: number, prefix: string) => {
		const v = view(doc)
		v.dispatch({ changes: { from: at - 1, to: at, insert: doc[at - 1] + '\n' + prefix }, selection: { anchor: at + 1 + prefix.length }, userEvent: 'input' })
		return v
	}

	test("Obsidian's Enter at the end of a styled word in a list keeps the whole word styled", () => {
		const doc = '- see <o-1>red</o-1>' + rules
		const v = obsidianEnter(doc, '- see <o-1>red'.length, '- ')
		expect(v.state.doc.toString()).toBe('- see <o-1>red</o-1>\n- ' + rules)
		expect(v.state.selection.main.head).toBe('- see <o-1>red</o-1>\n- '.length)
	})

	test("Obsidian's Enter in the middle of a styled word in a list keeps both halves styled", () => {
		const doc = '- see <o-1>red</o-1>' + rules
		const v = obsidianEnter(doc, '- see <o-1>re'.length, '- ')
		expect(v.state.doc.toString()).toBe('- see <o-1>re</o-1>\n- <o-1>d</o-1>' + rules)
	})

	test('at the end of bold inside a mark, the break goes after both', () => {
		const doc = 'x <o-1>**ab**</o-1> y' + rules
		const v = press(doc, 'x <o-1>**ab'.length)
		expect(v.state.doc.toString()).toBe('x <o-1>**ab**</o-1>\n y' + rules)
	})

	test("Obsidian's Shift+Enter in a list (its character-before replacement, with no event label) keeps both halves styled", () => {
		const doc = '- see <o-1>red</o-1>' + rules
		const v = view(doc)
		const at = '- see <o-1>re'.length
		v.dispatch({ changes: { from: at - 1, to: at, insert: 'e\n  ' }, selection: { anchor: at + 3 } })
		expect(v.state.doc.toString()).toBe('- see <o-1>re</o-1>\n  <o-1>d</o-1>' + rules)
	})

	test("Obsidian's Shift+Enter over a selection inside a mark keeps both halves styled", () => {
		const doc = 'x <o-1>abc</o-1> y' + rules
		const v = view(doc)
		const from = 'x <o-1>a'.length
		v.dispatch({ changes: { from, to: from + 1, insert: '\n' }, selection: { anchor: from + 1 } })
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\n<o-1>c</o-1> y' + rules)
	})

	test("Obsidian's Shift+Enter over a selection across a mark's end keeps the closing tag", () => {
		const doc = 'x <o-1>abc</o-1> yz' + rules
		const v = view(doc)
		const from = 'x <o-1>a'.length
		const to = 'x <o-1>abc</o-1> y'.length
		v.dispatch({ changes: { from, to, insert: '\n' }, selection: { anchor: from + 1 } })
		expect(v.state.doc.toString()).toBe('x <o-1>a</o-1>\nz' + rules)
	})

	test("a labelled change that is only a line break isn't taken for Shift+Enter (another plugin's, say)", () => {
		const doc = 'x <o-1>ab</o-1> y' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 8, insert: '\n' }, selection: { anchor: 9 }, userEvent: 'other.plugin' })
		expect(v.state.doc.toString()).toBe('x <o-1>a\nb</o-1> y' + rules)
	})

	test("Obsidian's Shift+Enter in a quote keeps both halves styled", () => {
		const doc = '> see <o-1>red</o-1>' + rules
		const v = view(doc)
		const at = '> see <o-1>re'.length
		v.dispatch({ changes: { from: at - 1, to: at, insert: 'e\n> ' }, selection: { anchor: at + 3 } })
		expect(v.state.doc.toString()).toBe('> see <o-1>re</o-1>\n> <o-1>d</o-1>' + rules)
	})

	test('lines pasted over a selected styled line are pasted as given (not trimmed like a typed Enter)', () => {
		const doc = '<o-1>red car</o-1>' + section('o-1: red')
		const v = view(doc)
		v.dispatch({ changes: { from: 0, to: '<o-1>red car</o-1>'.length, insert: '<o-1>blue</o-1>\n<o-1>sky</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('<o-1>blue</o-1>\n<o-1>sky</o-1>' + section('o-1: red'))
	})

	test("an unlabelled line break that doesn't leave the cursor after it isn't taken for Shift+Enter", () => {
		const doc = '- see <o-1>red</o-1>' + rules
		const v = view(doc)
		const at = '- see <o-1>re'.length
		v.dispatch({ changes: { from: at - 1, to: at, insert: 'e\n  ' }, selection: { anchor: 0 } })
		expect(v.state.doc.toString()).toBe('- see <o-1>re\n  d</o-1>' + rules)
	})

	test("Obsidian's Enter between two styled words in a list (deleting the space after) keeps the bullet", () => {
		const doc = '- <o-1>red car</o-1>' + rules
		const v = view(doc)
		const at = '- <o-1>red'.length
		// (Its two changes, the character before and the space after, as CodeMirror merges them.)
		v.dispatch({ changes: { from: at - 1, to: at + 1, insert: 'd\n- ' }, selection: { anchor: at + 3 }, userEvent: 'input' })
		expect(v.state.doc.toString()).toBe('- <o-1>red</o-1>\n- <o-1>car</o-1>' + rules)
	})

	test('at the end of italic, strikethrough or a highlight inside a mark, the break goes after both', () => {
		for (const marker of ['*', '~~', '==']) {
			const doc = `x <o-1>${marker}ab${marker}</o-1> y` + rules
			const v = press(doc, `x <o-1>${marker}ab`.length)
			expect(v.state.doc.toString()).toBe(`x <o-1>${marker}ab${marker}</o-1>\n y` + rules)
		}
	})

	test("another plugin's unlabelled change isn't touched", () => {
		const doc = 'x <o-1>ab</o-1> y' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 8, insert: '\nz' } })
		expect(v.state.doc.toString()).toBe('x <o-1>a\nzb</o-1> y' + rules)
	})

	test('an image caption is left to the image bar', () => {
		const doc = '<o-1>ab</o-1>' + section('o-1: caption')
		const v = press(doc, '<o-1>a'.length)
		expect(v.state.doc.toString()).toBe('<o-1>a\nb</o-1>' + section('o-1: caption'))
	})
})

describe('the section while a code block at the end of the note is still open', () => {
	test('a new style goes into the section the editor already knows', () => {
		const v = view('a <o-1>x</o-1> word' + section('o-1: red'))
		// A code block started at the end of the text, not closed yet.
		v.dispatch({ changes: { from: 'a <o-1>x</o-1> word'.length, insert: '\n\n```\nlet x' }, userEvent: 'input.type' })
		const doc = v.state.doc.toString()
		v.dispatch({ selection: { anchor: doc.indexOf('word'), head: doc.indexOf('word') + 4 } })
		applyColor(asView(v), 'blue')
		const text = v.state.doc.toString()
		expect(text).toContain('<o-2>word</o-2>')
		expect(text.endsWith('<!-- oxidian-format\no-1: red\no-2: blue\n-->')).toBe(true)
		// And the editor still draws both meanwhile.
		const line = v.state.doc.line(1)
		expect(formattingOf(v.state, line.from, line.to).styled.map((s) => s.style.color)).toEqual(['red', 'blue'])
	})

	test('with no section yet, the style is refused rather than shown and lost', () => {
		const doc = 'one two\n\n```\nunfinished code'
		const v = view(doc)
		v.dispatch({ selection: { anchor: 0, head: 3 } })
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe(doc)
	})
})

describe('cutting through the section and pasting back', () => {
	test('marks left behind keep their rules', () => {
		const doc = 'A <o-1>a</o-1>\n\nB <o-2>b</o-2>' + section('o-1: red', 'o-2: blue')
		// (Source mode: the section isn't hidden, so a selection can take it in.)
		const v = new FakeView(editorState(doc, [markNotation.of('marks'), formattingExtension(options)], true))
		const cutFrom = doc.indexOf('B')
		v.dispatch({ selection: { anchor: cutFrom, head: doc.length } })
		const cut = v.state.sliceDoc(cutFrom, doc.length)
		rememberCopied(cut, v.state)
		v.dispatch({ changes: { from: cutFrom, to: doc.length }, userEvent: 'delete.cut' })
		v.dispatch({ changes: { from: 0, insert: cut }, userEvent: 'input.paste' })
		const text = v.state.doc.toString()
		const styles = formattingOf(v.state, 0, v.state.doc.length).styled.map((s) => s.style.color)
		expect(styles.sort()).toEqual(['blue', 'red'])
		// Saved in the text, not only waiting in the editor.
		expect(text.endsWith('<!-- oxidian-format\no-1: red\no-2: blue\n-->')).toBe(true)
		expect(text.match(/oxidian-format/g)).toHaveLength(1)
	})

	test('the section is cut out where it was copied, even after a code fence in the copy', () => {
		const doc = '```\nexample\n<!-- oxidian-format\no-9: red\n-->\n```\n\nB <o-1>b</o-1>' + section('o-1: blue')
		const from = new FakeView(editorState(doc, [markNotation.of('marks'), formattingExtension(options)], true))
		const start = doc.indexOf('example')
		from.dispatch({ selection: { anchor: start, head: doc.length } })
		rememberCopied(from.state.sliceDoc(start, doc.length), from.state)
		const to = view('Z')
		to.dispatch({ changes: { from: 1, insert: from.state.sliceDoc(start, doc.length) }, userEvent: 'input.paste' })
		const text = to.state.doc.toString()
		expect(text).toContain('o-9: red')
		expect(text).toContain('<o-1>b</o-1>')
		expect(text.match(/o-1: blue/g)).toHaveLength(1)
	})
})

describe('nesting never changes text inside code or comments', () => {
	const run = (doc: string, word: string, kind: 'code' | 'bold') => {
		const v = new FakeView(editorState(doc, extensions(), true))
		const at = doc.indexOf(word)
		v.dispatch({ selection: { anchor: at, head: at + word.length } })
		toggleFormat(asView(v), kind)
		return v.state.doc.line(1).text
	}

	test('an empty mark written as an example in a code span stays when other text becomes code', () => {
		expect(run('An empty mark `<o-1></o-1>` is dropped; make this code.' + section('o-1: red'), 'this', 'code')).toBe(
			'An empty mark `<o-1></o-1>` is dropped; make `this` code.'
		)
	})

	test('tags written in code spans are not taken for marks crossing bold', () => {
		expect(run('**Open with `<o-1>`** and close with `</o-1>`, then this.' + section('o-1: red'), 'this', 'code')).toBe(
			'**Open with `<o-1>`** and close with `</o-1>`, then `this`.'
		)
	})

	test('recolouring a line leaves marks and highlights written inside a %% comment', () => {
		for (const [doc, act] of [
			['a %%<o-1>x</o-1>%% b' + section('o-1: red'), (v: EditorView) => applyColor(v, 'blue')],
			['a %%==x==%% b', (v: EditorView) => applyHighlight(v, 'red')]
		] as const) {
			const v = new FakeView(editorState(doc, extensions(), true))
			v.dispatch({ selection: { anchor: 0, head: v.state.doc.line(1).to } })
			act(asView(v))
			const line = v.state.doc.line(1).text
			expect(line.slice(line.indexOf('%%'), line.lastIndexOf('%%') + 2)).toBe(doc.slice(2, doc.indexOf('%% b') + 2))
		}
	})

	test('an empty mark in a %% comment stays', () => {
		const doc = 'Draft %%<o-1></o-1>%% and this.' + section('o-1: red')
		const v = new FakeView(editorState(doc, extensions(), true))
		v.dispatch({ selection: { anchor: doc.indexOf('this'), head: doc.indexOf('this') + 4 } })
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.line(1).text).toBe('Draft %%<o-1></o-1>%% and **this**.')
	})
})

describe('highlight colour over part of a ==highlight== that crosses a mark', () => {
	test('the marks nest with the highlight that is left', () => {
		const doc = '==hello <o-2>wor</o-2>ld==' + section('o-2: underline')
		const v = new FakeView(editorState(doc, extensions(), true))
		v.dispatch({ selection: { anchor: doc.indexOf('llo'), head: doc.indexOf('wor') + 1 } })
		applyHighlight(asView(v), 'red')
		const line = v.state.doc.line(1).text
		// Every mark closes before a `==` it opened outside of: no mark crosses the highlight.
		const marks = formattingOf(v.state, 0, line.length).styled
		const highlights = formattingOf(v.state, 0, line.length).native.highlight
		for (const m of marks) for (const h of highlights) {
			const crosses = (m.from < h.from && h.from < m.to && m.to < h.to) || (h.from < m.from && m.from < h.to && h.to < m.to)
			expect(crosses).toBe(false)
		}
		expect(line.replace(/<\/?o-\d+>|==/g, '')).toBe('hello world')
	})
})

describe('blank lines kept above the section while typing', () => {
	test('typing above the section keeps the blank line the note ends with visible', () => {
		const v = view('|text\n\n' + section('o-1: red'))
		v.dispatch({ changes: { from: 0, insert: 'X' }, selection: { anchor: 1 }, userEvent: 'input.type' })
		v.dispatch({ selection: { anchor: 0 } })
		expect(v.state.sliceDoc(0, hiddenSection(v.state)![0])).toBe('Xtext\n\n')
	})
})

describe('dropping below the note text', () => {
	test('text dropped over the hidden section lands where the note text ends, not after the section', () => {
		const doc = 'a <o-1>b</o-1>\n\nend' + section('o-1: red')
		const v = view(doc)
		v.dispatch({ changes: { from: doc.length, insert: 'x' }, userEvent: 'input.drop' })
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1>\n\nendx' + section('o-1: red'))
	})

	test('a moved selection dropped there moves to the end of the note text, with no copy left', () => {
		const doc = 'top\n\nmove me\n\nend' + section('o-1: red')
		const v = view(doc)
		const from = doc.indexOf('move me')
		v.dispatch({ changes: [{ from, to: from + 'move me'.length }, { from: doc.length, insert: 'move me' }], userEvent: 'move.drop' })
		expect(v.state.doc.toString()).toBe('top\n\n\n\nendmove me' + section('o-1: red'))
		expect(written(v.state)).toBe('top\n\n\n\nend[move me]' + section('o-1: red'))
	})

	test('styled text dropped there from another note keeps its style (its rule is added)', () => {
		const from = view('<o-1>a</o-1>' + section('o-1: red'))
		rememberCopied('<o-1>a</o-1>', from.state)
		const doc = 'b <o-1>c</o-1>' + section('o-1: blue')
		const v = view(doc)
		v.dispatch({ changes: { from: doc.length, insert: '<o-1>a</o-1>' }, userEvent: 'input.drop' })
		expect(v.state.doc.toString()).toBe('b <o-1>c</o-1><o-2>a</o-2>' + section('o-1: blue', 'o-2: red'))
		expect(written(v.state)).toBe('b <o-1>c</o-1>[<o-2>a</o-2>]' + section('o-1: blue', 'o-2: red'))
	})

	test('a drop below a note that is only its section goes above it, on its own line', () => {
		const doc = '<!-- oxidian-format\no-1: red\n-->'
		const v = view('|' + doc)
		v.dispatch({ changes: { from: doc.length, insert: 'x' }, userEvent: 'input.drop' })
		expect(v.state.doc.toString()).toBe('x\n\n' + doc)
	})
})

describe('marks stay whole through drags, cuts and pastes', () => {
	const rules = section('o-1: red', 'o-7: image')

	test('a drag of part of a mark (its text and closing tag) leaves both places with whole marks', () => {
		const doc = 'top\n\n<o-7>![[pic.gif]]</o-7>\n<o-1>cap</o-1>\n\nend' + rules
		// (Raw: the test helper reads `[` and `]` as a selection's ends.)
		const v = new FakeView(editorState(doc, extensions(), true))
		// From just inside `<o-7>` to the end of the caption, dropped at the start of "end".
		const from = doc.indexOf('![[')
		const to = doc.indexOf('</o-1>') + 6
		const at = doc.indexOf('end')
		v.dispatch({ changes: [{ from, to }, { from: at, insert: doc.slice(from, to) }], userEvent: 'move.drop' })
		expect(v.state.doc.toString()).toBe('top\n\n\n\n<o-7>![[pic.gif]]</o-7>\n<o-1>cap</o-1>end' + rules)
	})

	test('cutting from inside a mark to past it closes the mark where the cut was', () => {
		const doc = 'a <o-1>bcd</o-1> efg' + rules
		const v = view(doc)
		const from = doc.indexOf('c')
		v.dispatch({ changes: { from, to: doc.indexOf('f') }, userEvent: 'delete.cut' })
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1>fg' + rules)
	})

	test('pasting text holding only a closing tag opens it where the paste starts', () => {
		const doc = 'a b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 2, insert: 'xy</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a <o-1>xy</o-1>b' + rules)
	})

	test('the cursor after a mended paste stays after the pasted text', () => {
		const doc = 'a b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 2, insert: 'xy</o-1>' }, selection: { anchor: 10 }, userEvent: 'input.paste' })
		expect(written(v.state)).toBe('a <o-1>xy</o-1>|b' + rules)
	})

	test('a styled piece dragged to another line: both pieces whole, the dropped text selected forwards', () => {
		const doc = 'x <o-1>abcd</o-1> y\nz' + rules
		const v = new FakeView(editorState(doc, extensions(), true))
		const from = doc.indexOf('cd')
		const to = doc.indexOf(' y')
		const piece = doc.slice(from, to)
		v.dispatch({
			changes: [{ from, to }, { from: doc.indexOf('\nz') + 2, insert: piece }],
			selection: { anchor: doc.indexOf('\nz') + 2 - piece.length, head: doc.indexOf('\nz') + 2 },
			userEvent: 'move.drop'
		})
		expect(v.state.doc.toString()).toBe('x <o-1>ab</o-1> y\nz<o-1>cd</o-1>' + rules)
		const { anchor, head } = v.state.selection.main
		expect(anchor).toBeLessThan(head)
		expect(v.state.sliceDoc(anchor, head)).toContain('cd')
	})

	test('text dropped from elsewhere holding a lone tag is mended too', () => {
		const doc = 'a b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 2, insert: '<o-1>xy' }, userEvent: 'input.drop' })
		expect(v.state.doc.toString()).toBe('a <o-1>xy</o-1>b' + rules)
	})

	test('deleting a selection from before a mark into it opens it again where the deletion was', () => {
		const doc = 'ab <o-1>cde</o-1> f' + rules
		// (Source mode: in Live Preview the hidden tags are kept by the deletion itself.)
		const v = new FakeView(editorState(doc, [markNotation.of('marks'), formattingExtension(options)], true))
		v.dispatch({ changes: { from: 1, to: doc.indexOf('d') }, userEvent: 'delete.selection' })
		expect(v.state.doc.toString()).toBe('a<o-1>de</o-1> f' + rules)
	})

	test('a tag written by hand stays alone when text is pasted beside it', () => {
		const doc = 'a <o-1>b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 'a <o-1>b'.length, insert: 'word' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a <o-1>bword' + rules)
	})

	test('tags pasted inside code are text, and so are lines in the section', () => {
		const doc = 'a `` b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 3, insert: '</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a `</o-1>` b' + rules)
	})

	test('a lone tag pasted into a code block or into the section (Source mode) is left as text', () => {
		const source = [markNotation.of('marks'), formattingExtension(options)]
		const code = 'a\n```\nx\n```' + rules
		const v = new FakeView(editorState(code, source, true))
		v.dispatch({ changes: { from: code.indexOf('x') + 1, insert: '</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a\n```\nx</o-1>\n```' + rules)
		const doc = 'a' + rules
		const w = new FakeView(editorState(doc, source, true))
		const at = doc.indexOf('o-1: red') + 'o-1: red'.length
		w.dispatch({ changes: { from: at, insert: ' </o-1>' }, userEvent: 'input.paste' })
		expect(w.state.doc.toString()).toBe(doc.slice(0, at) + ' </o-1>' + doc.slice(at))
	})

	test("the end of a mark copied from another note keeps that note's style when pasted", () => {
		const from = view('<o-1>abcd</o-1>' + section('o-1: red'))
		rememberCopied('cd</o-1>', from.state)
		const doc = 'x <o-1>y</o-1> ' + section('o-1: blue')
		const v = view(doc)
		v.dispatch({ changes: { from: 'x <o-1>y</o-1> '.length, insert: 'cd</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('x <o-1>y</o-1> <o-2>cd</o-2>' + section('o-1: blue', 'o-2: red'))
	})

	test('a lone tag in lines pasted inside a mark nests with the tags that split the mark', () => {
		const rules2 = section('o-1: red', 'o-2: blue')
		const doc = 'a <o-1>bc de</o-1> f' + rules2
		const at = 'a <o-1>bc'.length
		const v = view(doc)
		v.dispatch({ changes: { from: at, insert: 'yz</o-2> tail\nnext' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a <o-1>bc</o-1><o-2>yz</o-2> tail\nnext<o-1> de</o-1> f' + rules2)
		const w = view(doc)
		w.dispatch({ changes: { from: at, insert: 'first\nlast <o-2>blue' }, userEvent: 'input.paste' })
		expect(w.state.doc.toString()).toBe('a <o-1>bc</o-1>first\nlast <o-2>blue</o-2><o-1> de</o-1> f' + rules2)
	})

	test('cutting from inside a mark to past it in Source mode closes the mark where the cut was', () => {
		const doc = 'a <o-1>bcd</o-1> efg' + rules
		const v = new FakeView(editorState(doc, [markNotation.of('marks'), formattingExtension(options)], true))
		v.dispatch({ changes: { from: doc.indexOf('cd'), to: doc.indexOf('f') }, userEvent: 'delete.cut' })
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1>fg' + rules)
	})

	test('a tag written as code on the line does not hide a lone tag the paste made', () => {
		const doc = '`<o-1>` a b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: doc.indexOf('b'), insert: 'xy</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('`<o-1>` a <o-1>xy</o-1>b' + rules)
	})

	test('a %% in a code block above does not stop marks below being kept whole', () => {
		const doc = '```\n%%bash\n```\n\na b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: doc.indexOf('a b') + 2, insert: 'xy</o-1>' }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('```\n%%bash\n```\n\na <o-1>xy</o-1>b' + rules)
	})

	test('typing a tag by hand is left alone', () => {
		const doc = 'a b' + rules
		const v = view(doc)
		v.dispatch({ changes: { from: 2, insert: '<o-1>' }, userEvent: 'input.type' })
		expect(v.state.doc.toString()).toBe('a <o-1>b' + rules)
	})
})

describe('pasting spreadsheet cells', async () => {
	const { pasteTable } = await import('./table-paste')
	const { toHtmlTable } = await import('../sheets/clipboard')
	const { quoteWords } = await import('../sheets/quote-words')
	const { isSpreadsheetHtml } = await import('./spreadsheet-table')
	const parser = new new Window().DOMParser() as unknown as import('../sheets/clipboard').HtmlParser
	const sheets = (rows: string[]) => `<google-sheets-html-origin><table>${rows.map((r) => `<tr>${r}</tr>`).join('')}</table>`
	const html = sheets(['<td>Item</td><td>Cost</td>', '<td style="background-color:#ffff00">Rent</td><td style="color:#ff0000">x</td>'])

	test('the table goes on its own lines, with its rules in the section; a style the note has reuses its mark', () => {
		const v = view('Intro|\nafter' + section('o-1: #ff0000'))
		expect(pasteTable(asView(v), html, parser)).toBe(true)
		expect(written(v.state)).toBe(
			'Intro\n\n| Item | Cost |\n| --- | --- |\n| <o-2>Rent</o-2> | <o-1>x</o-1> |\n|\nafter' + section('o-1: #ff0000', 'o-2: fill #ffff00')
		)
	})

	test('it replaces the selection, and one undo takes the table and its rules away', () => {
		const v = new FakeView(editorState('[old]', [...extensions(), history()]))
		pasteTable(asView(v), html, parser)
		// (At the note's end the cursor goes below a blank line: on the line right under the table, typing would add a row.)
		expect(written(v.state)).toBe('| Item | Cost |\n| --- | --- |\n| <o-1>Rent</o-1> | <o-2>x</o-2> |\n\n|' + section('o-1: fill #ffff00', 'o-2: #ff0000'))
		undo({ state: v.state, dispatch: (tr) => v.dispatch(tr) })
		expect(v.state.doc.toString()).toBe('old')
	})

	test('pasted on the line under a paragraph, a blank line is put between them', () => {
		const v = view('Intro\n|')
		pasteTable(asView(v), html, parser)
		expect(v.state.doc.toString().startsWith('Intro\n\n| Item | Cost |')).toBe(true)
	})

	test('with a blank line below, the cursor goes onto it, off the table', () => {
		const v = view('|\n\nnext')
		pasteTable(asView(v), html, parser)
		expect(written(v.state).split('<!--')[0]).toBe('| Item | Cost |\n| --- | --- |\n| <o-1>Rent</o-1> | <o-2>x</o-2> |\n|\nnext\n\n')
	})

	test('inside a code block, and where only the older syntax can be written, the paste is left to Obsidian', () => {
		const code = view('```\n|\n```')
		expect(pasteTable(asView(code), html, parser)).toBe(false)
		expect(code.state.doc.toString()).toBe('```\n\n```')
		const legacy = view('|', 'legacy')
		expect(pasteTable(asView(legacy), html, parser)).toBe(false)
	})

	describe('an Oxidian sheet’s copy holding a quote cell is taken wherever it lands', () => {
		// A quote cell holds its words in their stored form (`sheets/quote-words.ts`).
		const words = quoteWords('Results <img src="https://example.invalid/t.png"> shown')
		// As a sheet copies a quote cell with its page beside it (`toHtmlTable`).
		const quoteHtml = toHtmlTable([[words, '3']], [], [[{ quote: true }, { value: 3 }]])
		/** The tags a note's text opens as raw HTML, read as CommonMark reads them (nothing is rendered). */
		const liveTags = (markdown: string) => [...markdown.matchAll(/(?<!\\)((?:\\\\)*)<([A-Za-z/!?][^\s>]*)/g)].map((m) => m[2]).filter((tag) => tag !== '!--')

		test('with text styles off: a table without marks, the words escaped', () => {
			const v = view('Intro\n|')
			expect(pasteTable(asView(v), quoteHtml, parser, false)).toBe(true)
			const doc = v.state.doc.toString()
			expect(doc).toContain('| 3 |')
			expect(doc).not.toContain('<o-')
			expect(liveTags(doc)).toEqual([])
		})

		test('where only the older syntax can be written, the same', () => {
			const v = view('|', 'legacy')
			expect(pasteTable(asView(v), quoteHtml, parser)).toBe(true)
			expect(liveTags(v.state.doc.toString())).toEqual([])
		})

		test('on a list item’s or a callout’s line (Markdown text, so styled as anywhere), the words escaped', () => {
			for (const doc of ['- item |', '> [!note] Title\n> |']) {
				const v = view(doc)
				expect(pasteTable(asView(v), quoteHtml, parser)).toBe(true)
				expect({ doc, live: liveTags(v.state.doc.toString()) }).toEqual({ doc, live: [] })
			}
		})

		test('inside a code block: tab-separated text, the words escaped so no fence or tag can close it', () => {
			const v = view('```\n|\n```')
			expect(pasteTable(asView(v), quoteHtml, parser)).toBe(true)
			expect(v.state.doc.toString()).toBe('```\nResults &lt;img src&#61;"https://example.invalid/t.png"> shown\t3\n```')
		})

		test('in a Live Preview table cell’s editor: one cell’s text, rows joined by <br>, no line break or bare |', () => {
			const v = view('|', 'legacy')
			Object.assign(v, { dom: { closest: (selector: string) => (selector === '.table-cell-wrapper' ? {} : null) } })
			const html = toHtmlTable([[words, '3'], ['a | b', '4']], [], [[{ quote: true }]])
			expect(pasteTable(asView(v), html, parser)).toBe(true)
			expect(v.state.doc.toString()).toBe('Results &lt;img src&#61;"https://example.invalid/t.png"> shown\t3<br>a \\| b\t4')
		})

		test('text styles off, the paste event is still taken (`registerTablePaste`)', async () => {
			const { registerTablePaste } = await import('./table-paste')
			let onPaste: ((event: ClipboardEvent, editor: unknown) => void) | null = null
			const plugin = { registerEvent() {}, app: { workspace: { on: (_name: string, handler: typeof onPaste) => (onPaste = handler) } } }
			registerTablePaste(plugin as never, () => false)
			const v = view('|')
			let prevented = false
			const event = { defaultPrevented: false, preventDefault: () => (prevented = true), clipboardData: { getData: () => quoteHtml } }
			// (No `DOMParser` in bun: the handler reads with the global one, as Obsidian's window has.)
			const global = globalThis as { DOMParser?: unknown }
			const before = global.DOMParser
			global.DOMParser = new Window().DOMParser
			try {
				onPaste!(event as unknown as ClipboardEvent, { cm: v })
			} finally {
				global.DOMParser = before
			}
			expect(prevented).toBe(true)
			expect(liveTags(v.state.doc.toString())).toEqual([])
			expect(v.state.doc.toString()).toContain('| 3 |')
		})

		test('a copy without a quote cell is still left to Obsidian there, a backslash in it or not', () => {
			expect(pasteTable(asView(view('|')), html, parser, false)).toBe(false)
			expect(pasteTable(asView(view('```\n|\n```')), html, parser)).toBe(false)
			expect(pasteTable(asView(view('|')), toHtmlTable([['C:\\$Recycle.Bin', '3']], [], [[undefined, { value: 3 }]]), parser, false)).toBe(false)
			// The table's marker without a quote cell (not a copy Oxidian makes) is left too.
			expect(pasteTable(asView(view('|')), toHtmlTable([['plain', '3']]).replace('<table', '<table data-oxidian-sheet'), parser, false)).toBe(false)
			// Not an Oxidian sheet's: the quote marker counts only with the table's.
			expect(pasteTable(asView(view('|')), quoteHtml.replace(' data-oxidian-sheet', '').replace('<table', '<google-sheets-html-origin><table'), parser, false)).toBe(false)
		})

		test('a quote cell copied alone: only the table\'s `data-oxidian-sheet` makes it spreadsheet HTML, and it is taken', () => {
			const alone = toHtmlTable([[words]], [], [[{ quote: true }]])
			expect([alone.includes('data-oxidian-cell'), isSpreadsheetHtml(alone)]).toEqual([false, true])
			const v = view('|')
			expect(pasteTable(asView(v), alone, parser, false)).toBe(true)
			expect(liveTags(v.state.doc.toString())).toEqual([])
		})
	})

})

describe('an editor whose text keeps its own rules (a drawing text box)', async () => {
	const { StyleWriter } = await import('./format-section')
	test('writes marks with their rules into its own text, though it isn’t a note', () => {
		const v = view('[x]', 'legacy')
		expect(new StyleWriter(asView(v)).marks).toBe(false)
		const writer = new StyleWriter(asView(v), true, true)
		expect(writer.marks).toBe(true)
		const [open, close] = writer.markersFor({ cell: { fill: 'yellow' } })
		v.dispatch({ changes: { from: 0, to: 1, insert: `${open}x${close}` }, effects: writer.effects() })
		expect(v.state.doc.toString()).toBe('<o-1>x</o-1>' + section('o-1: fill yellow'))
	})
})

/*
	──────────────────────────────
	   Comment anchors and the stretch of sections
	──────────────────────────────
*/

describe('comment anchors (`oc-` tags) in the editor', async () => {
	const { selectAll } = await import('@codemirror/commands')
	const A = 'k3a9x2m1'
	const o = `<oc-${A}>`
	const c = `</oc-${A}>`

	/** A view whose WYSIWYG and text-style settings are its own (the shared ones above stay as they are). */
	const viewWith = (doc: string, wys: Partial<WysiwygSettings>, styles: Partial<TextStylesSettings> = {}) => {
		const own = { wysiwyg: () => ({ ...defaultSettings.wysiwyg, ...wys }), textStyles: () => ({ ...defaultSettings.textStyles, ...styles }) }
		return { v: new FakeView(editorState(doc, [livePreview, markNotation.of('marks'), formattingExtension(own)], true)), own }
	}

	test('hidden in Live Preview with every setting on, with text styles off, and with WYSIWYG off', () => {
		const doc = `x ${o}a${c}`
		for (const [wys, styles] of [[{}, {}], [{ textStyles: false }, { enabled: false }], [{ enabled: false }, {}]] as const) {
			const { v, own } = viewWith(doc, wys, styles)
			expect(hiddenMarkers(v.state, 0, doc.length, own).ranges).toEqual([
				[2, 2 + o.length],
				[3 + o.length, doc.length]
			])
		}
	})

	test("never in `styled` (so the format bar and 'Remove marks without a style' never see one)", () => {
		const v = view(`${o}a <o-9>b</o-9>${c}|` + section('o-1: red'))
		const f = formattingOf(v.state, 0, v.state.doc.line(1).to)
		expect(f.styled.map((s) => s.spec)).toEqual(['o-9'])
		expect(f.anchors.map((s) => s.spec)).toEqual([`oc-${A}`])
		expect(unstyledMarks(asView(v)).map((m) => v.state.sliceDoc(m.from, m.openTo))).toEqual(['<o-9>'])
		expect(removeUnstyledMarks(asView(v))).toBe(1)
		expect(v.state.doc.line(1).text).toBe(`${o}a b${c}`)
	})

	test('Enter inside commented text closes the anchor before the break and reopens it after, same name', () => {
		const doc = `x ${o}ab${c} y`
		const v = view(doc)
		const at = doc.indexOf('b')
		v.dispatch({ changes: { from: at, insert: '\n' }, selection: { anchor: at + 1 }, userEvent: 'input' })
		expect(v.state.doc.toString()).toBe(`x ${o}a${c}\n${o}b${c} y`)
	})

	test('Enter with WYSIWYG off still keeps both lines anchored', () => {
		const doc = `${o}ab${c}`
		const { v } = viewWith(doc, { enabled: false })
		v.dispatch({ changes: { from: o.length + 1, insert: '\n' }, selection: { anchor: o.length + 2 }, userEvent: 'input' })
		expect(v.state.doc.toString()).toBe(`${o}a${c}\n${o}b${c}`)
	})

	test('Backspace just after a hidden closing tag deletes the visible letter, not the tag (WYSIWYG off too)', () => {
		for (const wys of [{}, { enabled: false }]) {
			const doc = `x ${o}ab${c} y`
			const { v, own } = viewWith(doc, wys)
			v.dispatch({ selection: { anchor: doc.indexOf(' y') } })
			deleteBeyondMarkers(own, false)(asView(v))
			expect(v.state.doc.toString()).toBe(`x ${o}a${c} y`)
		}
	})

	test('a selection deleted across the end of commented text keeps the anchor on what is left', () => {
		const doc = `x ${o}abc${c} yz`
		const v = view(doc)
		// (From the `c` of `abc`: `indexOf('c')` would find the tag's own.)
		const from = doc.indexOf('c' + c)
		v.dispatch({ changes: { from, to: doc.indexOf('z') }, userEvent: 'delete.selection' })
		expect(v.state.doc.toString()).toBe(`x ${o}ab${c}z`)
	})

	test('cutting from inside commented text to past it closes the anchor where the cut was', () => {
		const doc = `a ${o}bcd${c} efg`
		const v = new FakeView(editorState(doc, extensions(), true))
		v.dispatch({ changes: { from: doc.indexOf('cd'), to: doc.indexOf('f') }, userEvent: 'delete.cut' })
		expect(v.state.doc.toString()).toBe(`a ${o}b${c}fg`)
	})

	test('pasting a cut holding only an anchor’s closing tag opens it where the paste starts', async () => {
		// (Only a cut's first paste keeps anchors: any other paste arrives without them, see note-clipboard.ts.)
		const { clipboardStarting, clipboardText, resetClipboard } = await import('../comments/hosts/note-clipboard')
		clipboardStarting('cut')
		clipboardText(`xy${c}`, `${o}wxy${c}`)
		const v = view('a b')
		v.dispatch({ changes: { from: 2, insert: `xy${c}` }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe(`a ${o}xy${c}b`)
		resetClipboard()
	})

	test('pasting text holding an anchor’s tag that no cut put there drops the tag', () => {
		const v = view('a b')
		v.dispatch({ changes: { from: 2, insert: `xy${c}` }, userEvent: 'input.paste' })
		expect(v.state.doc.toString()).toBe('a xyb')
	})

	test('bold across the end of commented text splits the anchor, each piece keeping its name', () => {
		const doc = `${o}ab[cd${c} ef]`
		const v = view(doc)
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe(`${o}ab${c}**${o}cd${c} ef**`)
	})

	test('a colour over commented text gets its own mark; the anchor never joins style matching', () => {
		const v = view(`${o}[ab]${c}`)
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe(`${o}<o-1>ab</o-1>${c}` + section('o-1: red'))
		// The whole line recoloured: one new mark (around the anchor, the line's whole text), the anchor kept.
		v.dispatch({ selection: { anchor: 0, head: v.state.doc.line(1).to } })
		applyColor(asView(v), 'blue')
		expect(v.state.doc.line(1).text).toBe(`<o-2>${o}ab${c}</o-2>`)
	})

	test('Select all over commented text takes in the tags', () => {
		const doc = `${o}ab${c}`
		const v = view(doc)
		selectAll({ state: v.state, dispatch: (tr) => v.dispatch(tr) })
		expect(v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to)).toBe(doc)
	})
})

describe('the stretch of Oxidian sections that ends a note', async () => {
	const { cursorDocEnd, selectAll } = await import('@codemirror/commands')
	const { setHiding } = await import('./format-section')
	const { newSectionEdit } = await import('@oxidian/comments/section')
	const T = '{"id":"k3a9x2m1","type":"thread","by":"p","name":"A","at":"1"}'
	const comments = `\n\n<!-- oxidian-comments\n${T}\n-->`
	const format = section('o-1: red')
	const tails = { 'format alone': format, 'comments alone': comments, 'comments, then format': comments + format, 'format, then comments': format + comments }
	const run = (command: typeof selectAll, v: InstanceType<typeof FakeView>) => command({ state: v.state, dispatch: (tr) => v.dispatch(tr) })

	for (const [name, tail] of Object.entries(tails)) {
		describe(name, () => {
			test('hidden from the end of the text to the end of the note', () => {
				const doc = 'a <o-1>b</o-1>' + tail
				expect(hiddenSection(view(doc).state)).toEqual([doc.indexOf('\n\n<!--'), doc.length])
			})

			test('Ctrl+End and Select all stop where the text ends', () => {
				const text = 'a <o-1>b</o-1>'
				const v = view('|' + text + tail)
				run(cursorDocEnd, v)
				expect(v.state.selection.main.head).toBe(text.length)
				run(selectAll, v)
				expect([v.state.selection.main.from, v.state.selection.main.to]).toEqual([0, text.length])
			})

			test('Delete at the end of the text, and a deleted selection to the end, leave it whole', () => {
				const doc = 'a <o-1>b</o-1>|' + tail
				const v = view(doc)
				deleteCharForward(asView(v))
				expect(v.state.doc.toString()).toBe(doc.replace('|', ''))
				v.dispatch({ changes: { from: 0, to: v.state.doc.length }, userEvent: 'delete.selection' })
				expect(v.state.doc.toString()).toBe(tail)
			})

			test('a comment write (`oxidian.comments.add`) reaches it; typing does not', () => {
				const doc = 'a' + tail
				const close = doc.lastIndexOf('-->')
				const typed = view(doc)
				typed.dispatch({ changes: { from: close, insert: 'x\n' }, userEvent: 'input.type' })
				expect(typed.state.doc.toString()).toBe(doc)
				const written = view(doc)
				written.dispatch({ changes: { from: close, insert: 'x\n' }, userEvent: 'oxidian.comments.add' })
				expect(written.state.doc.toString()).toBe(doc.slice(0, close) + 'x\n' + doc.slice(close))
			})
		})
	}

	test('with text styles off, a format section alone shows; any stretch holding comments stays hidden', () => {
		for (const [name, tail] of Object.entries(tails)) {
			const v = view('a' + tail)
			v.dispatch({ effects: setHiding.of(false) })
			expect([name, hiddenSection(v.state) !== null]).toEqual([name, tail.includes('oxidian-comments')])
		}
	})

	test('a section followed by text is not part of it', () => {
		expect(hiddenSection(view('a' + comments + '\nmore').state)).toBeNull()
		expect(hiddenSection(view('a' + comments + '\nmore' + format).state)).toEqual([('a' + comments + '\nmore').length, ('a' + comments + '\nmore' + format).length])
	})

	test('the format section removed while a comments section is added (two devices, one edit): the comments section is hidden alone', () => {
		const doc = 'a' + format
		const v = view(doc)
		const thread = { id: 'k3a9x2m1', type: 'thread' as const, by: 'p', name: 'A', at: '1' }
		const added = newSectionEdit(doc, [thread])
		const removed = { from: 1, to: doc.length, insert: '' }
		v.dispatch({ changes: [added, removed].sort((x, y) => x.from - y.from || x.to - y.to), userEvent: 'set' })
		// (The removal takes the format section's blank line; the new section's own line break keeps it off `a`'s line.)
		expect(v.state.doc.toString()).toBe(`a\n<!-- oxidian-comments\n${T}\n-->\n`)
		expect(hiddenSection(v.state)).toEqual([1, v.state.doc.length])
	})

	test('the last mark uncoloured removes the format section; the comments before it stay hidden', () => {
		const v = view('a [<o-1>b</o-1>]' + comments + format)
		applyColor(asView(v), null)
		expect(v.state.doc.toString()).toBe('a b' + comments)
		expect(hiddenSection(v.state)).toEqual([3, v.state.doc.length])
	})

	test('a format section added to a note ending with comments goes after them, hidden with them', () => {
		const v = view('a [b]' + comments)
		applyColor(asView(v), 'red')
		expect(v.state.doc.toString()).toBe('a <o-1>b</o-1>' + comments + format)
		expect(hiddenSection(v.state)).toEqual(['a <o-1>b</o-1>'.length, v.state.doc.length])
	})

	test('a code fence still open above it keeps it hidden meanwhile', () => {
		const v = view('a' + comments)
		v.dispatch({ changes: { from: 1, insert: '\n\n```\nlet x' }, userEvent: 'input.type' })
		expect(hiddenSection(v.state)).toEqual([v.state.doc.toString().indexOf('\n\n<!--'), v.state.doc.length])
	})

	test('typed at the start of a note that is only its sections, text keeps them on their own lines', () => {
		const tail = comments.slice(2) + format
		const v = view('|' + tail)
		v.dispatch({ changes: { from: 0, insert: 'x' }, selection: { anchor: 1 }, userEvent: 'input.type' })
		expect(v.state.doc.toString()).toBe('x\n\n' + tail)
		expect(hiddenSection(v.state)).toEqual([1, v.state.doc.length])
	})
})

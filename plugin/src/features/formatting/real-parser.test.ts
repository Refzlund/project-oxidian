import { describe, expect, mock, test } from 'bun:test'
import { EditorSelection, EditorState, StateField } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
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

const { hasRealParser, realEditorState } = await import('./real-parser')
const { FakeView, written } = await import('./test-editor')
const { formattingOf } = await import('./spans')
const { toggleFormat } = await import('./commands')
const { deleteBeyondMarkers, formattingExtension, hiddenMarkers } = await import('./live-preview')

const options = { wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles }
const view = (doc: string) => new FakeView(realEditorState(doc, [livePreview, formattingExtension(options), EditorState.allowMultipleSelections.of(true)]))
const asView = (v: InstanceType<typeof FakeView>) => v as unknown as EditorView
const type = (v: InstanceType<typeof FakeView>, text: string) => {
	for (const c of text) {
		const { from, to } = v.state.selection.main
		v.dispatch({ changes: { from, to, insert: c }, selection: { anchor: from + 1 }, userEvent: 'input.type' })
	}
}
const bold = (state: ReturnType<typeof realEditorState>) => formattingOf(state, 0, state.doc.length).native.bold

describe.skipIf(!hasRealParser)("with Obsidian's own Markdown parser", () => {
	test('a run of stars that closes italic and opens bold', () => {
		const state = realEditorState('*italic***bold**')
		const f = formattingOf(state, 0, state.doc.length)
		expect(f.native.italic).toEqual([{ from: 0, openTo: 1, closeFrom: 7, to: 8 }])
		expect(f.native.bold).toEqual([{ from: 8, openTo: 10, closeFrom: 14, to: 16 }])
		const s2 = realEditorState('***x***')
		expect(formattingOf(s2, 0, 7).native.italic).toEqual([{ from: 0, openTo: 1, closeFrom: 6, to: 7 }])
		expect(formattingOf(s2, 0, 7).native.bold).toEqual([{ from: 1, openTo: 3, closeFrom: 4, to: 6 }])
	})

	test('removing italic from part of it keeps the bold after it', () => {
		const v = view('*ita[lic]***bold**')
		toggleFormat(asView(v), 'italic')
		expect(v.state.doc.toString()).toBe('*ita*lic**bold**')
		expect(bold(v.state).length).toBe(1)
	})

	test('a stray star after bold stays visible text', () => {
		const state = realEditorState('**bold***')
		expect(bold(state)).toEqual([{ from: 0, openTo: 2, closeFrom: 6, to: 8 }])
		const v = view('**bo|ld***')
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('bold*')
	})

	test('bold over two lines of a paragraph', () => {
		const state = realEditorState('**multi\nline**', livePreview)
		expect(bold(state)).toEqual([{ from: 0, openTo: 2, closeFrom: 12, to: 14 }])
		expect(hiddenMarkers(state, 8, 14, options).ranges).toEqual([
			[0, 2],
			[12, 14]
		])
		const v = view('**multi\nli|ne**')
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('**multi**\nline')
	})

	test('typing over a selection that crosses a hidden mark', () => {
		const v = view('x **bo[ld** te]xt')
		type(v, 'Quick')
		expect(written(v.state)).toBe('x **boQuick|**xt')
	})

	test('deleting the selected text of bold, then typing, keeps it bold', () => {
		const v = view('a **[bold]** c')
		v.dispatch({ changes: { from: 4, to: 8 }, userEvent: 'delete.selection' })
		expect(written(v.state)).toBe('a | c')
		type(v, 'x')
		expect(written(v.state)).toBe('a **x|** c')
	})

	test('Ctrl+Backspace after a bold word deletes the word, not its marks', () => {
		const v = view('a **bold**| c')
		deleteBeyondMarkers(options, false, true)(asView(v))
		expect(written(v.state)).toBe('a | c')
		type(v, 'x')
		expect(written(v.state)).toBe('a **x|** c')
	})

	test('Backspace with several cursors', () => {
		const v = view('**ab** x **cd**')
		v.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(6), EditorSelection.cursor(15)]) })
		deleteBeyondMarkers(options, false)(asView(v))
		expect(v.state.doc.toString()).toBe('**a** x **c**')
	})

	test('spaces typed with bold pending stay outside it', () => {
		const v = view('hello|')
		toggleFormat(asView(v), 'bold')
		type(v, ' world')
		expect(written(v.state)).toBe('hello **world|**')
		expect(bold(v.state).length).toBe(1)
	})

	test('a space typed at the end of bold text goes after its marks, and typing on stays in the same bold', () => {
		const v = view('**word|**')
		type(v, ' ')
		expect(written(v.state)).toBe('**word** |')
		type(v, 'x y')
		expect(written(v.state)).toBe('**word x y|**')
		expect(bold(v.state).length).toBe(1)
	})

	test('typing a bold assignment after Ctrl+B, and adding to its end', () => {
		const v = view('|')
		toggleFormat(asView(v), 'bold')
		type(v, '$income = 150')
		expect(written(v.state)).toBe('**$income = 150|**')
		// The bold never breaks on the way: `150 *` + `**` would read as `***`.
		for (const c of ' * 3.5') {
			type(v, c)
			expect(bold(v.state).length).toBe(1)
		}
		expect(written(v.state)).toBe('**$income = 150 * 3.5|**')
	})

	test("with Obsidian's auto-pairing, which types `*` as `**` with the cursor between them", () => {
		const v = view('|')
		toggleFormat(asView(v), 'bold')
		type(v, '$income = 150 ')
		const at = v.state.selection.main.head
		v.dispatch({ changes: { from: at, insert: '**' }, selection: { anchor: at + 1 }, userEvent: 'input.type' })
		expect(bold(v.state).length).toBe(1)
		type(v, ' 3')
		expect(written(v.state)).toBe('**$income = 150 * 3|**')
		expect(bold(v.state).length).toBe(1)
	})

	test('adding to bold text with the cursor after its hidden closing marks (End, a click)', () => {
		const v = view('**$income = 150**|')
		type(v, ' * 3.5')
		expect(written(v.state)).toBe('**$income = 150 * 3.5|**')
		const path = view('**Path:**|')
		type(path, ' C:\\x')
		expect(written(path.state)).toBe('**Path: C:\\x|**')
		const nested = view('***word***|')
		type(nested, ' x')
		expect(written(nested.state)).toBe('***word x|***')
	})

	test('a space after closing marks typed by hand stays outside the formatting', () => {
		const v = view('**word|')
		type(v, '** x')
		expect(written(v.state)).toBe('**word** x|')
		expect(bold(v.state).length).toBe(1)
	})

	test('Ctrl+B at the end of bold: just typed, it stops bold; clicked there, it removes it', () => {
		const typed = view('a **wor|** b')
		type(typed, 'd')
		toggleFormat(asView(typed), 'bold')
		type(typed, 'x')
		expect(written(typed.state)).toBe('a **word**x| b')
		const clicked = view('a **word|** b')
		toggleFormat(asView(clicked), 'bold')
		expect(written(clicked.state)).toBe('a word| b')
	})

	test('callouts and quotes', async () => {
		const { calloutsIn, quoteMarks } = await import('./callouts')
		const state = realEditorState('> [!tip]- Title\n> body\n> > nested\n\n> quote\n```\n> [!note] code\n```|')
		expect(calloutsIn(state, 0, state.doc.length)).toEqual([
			{ type: 'tip', firstLine: 1, lastLine: 3, header: [0, 10], untitled: false, prefixes: [[16, 18], [23, 25]] }
		])
		expect(quoteMarks(state, 35, 42)).toEqual([[35, 37]])
	})

	test('a line without `>` continuing a quote belongs to it, and to a callout', async () => {
		const { calloutsIn, isLazyQuoteLine } = await import('./callouts')
		const state = realEditorState('> [!tip] T\n> one\nlazy\n> two\n\nafter\n> quote\nmore\n\n```\n> code\nnot\n```', [], true)
		const lazy = (n: number) => isLazyQuoteLine(state, state.doc.line(n))
		expect([3, 8].map(lazy)).toEqual([true, true])
		expect([2, 5, 6, 12].map(lazy)).toEqual([false, false, false, false])
		expect(calloutsIn(state, state.doc.line(3).from, state.doc.line(3).from)).toEqual([
			{ type: 'tip', firstLine: 1, lastLine: 4, header: [0, 9], untitled: false, prefixes: [[11, 13], [17, 17], [22, 24]] }
		])
		// Markdown ends the quote after an empty `>` line, a heading, or a code block in it.
		const ended = (doc: string) => {
			const s = realEditorState(doc, [], true)
			return isLazyQuoteLine(s, s.doc.line(s.doc.lines))
		}
		expect(['> a\n>\nb', '> a\n> \nb', '> # H\nb', '> ```\n> code\nb', '> ```\n> code\n> ```\nb'].map(ended)).toEqual([false, false, false, false, false])
		expect(['> - item\nb', '> > nested\nb', '> a\nb\nc', '> ```\n> x\n> ```\n> text\nb', '> ```js``` inline\nb'].map(ended)).toEqual([true, true, true, true, true])
		// A callout header right under a lazy line continues that quote instead of starting a callout.
		const after = realEditorState('> quote\nlazy\n> [!tip] T', [], true)
		expect(calloutsIn(after, 0, after.doc.length)).toEqual([])
	})

	test("the formatting bar shows what's on at the selection or cursor", async () => {
		const { formatState } = await import('./format-bar')
		const at = (doc: string) => formatState(realEditorState(doc))
		expect(at('a **b|old** c')).toMatchObject({ bold: true, italic: false, heading: 0 })
		expect(at('a **[bold]** c')).toMatchObject({ bold: true })
		expect(at('a **bo[ld** c]')).toMatchObject({ bold: false })
		// Selected with its (hidden) marks, as a triple click does.
		expect(at('a [**bold**] c')).toMatchObject({ bold: true })
		expect(at('~={orange,underline}co|lour=~')).toMatchObject({ color: 'orange', underline: true, doubleUnderline: false })
		expect(at('==🔵blu|e==')).toMatchObject({ highlight: true, highlightColor: 'blue' })
		expect(at('==pl|ain==')).toMatchObject({ highlight: true, highlightColor: null })
		expect(at('## Ti|tle')).toMatchObject({ heading: 2 })
		expect(at('- it|em')).toMatchObject({ bulletList: true, task: false })
		expect(at('- [ ] ta|sk')).toMatchObject({ bulletList: false, task: true })
		expect(at('1. it|em')).toMatchObject({ numberedList: true })
		expect(at('> quo|te')).toMatchObject({ quote: true, callout: null })
		expect(formatState(realEditorState('> [!tip] T\n> bo|dy'))).toMatchObject({ quote: false, callout: 'tip' })
		expect(at('a `co|de` b')).toMatchObject({ code: true })
		// (Maths and %% comments aren't parsed by this harness's mode; in Obsidian their text gets the
		// `math` / `comment` classes the bar looks for.)
	})

	test('typing a title straight after an untitled callout header puts a space first', () => {
		const v = view('> [!NOTE]\n> body|')
		v.dispatch({ selection: { anchor: 9 } })
		type(v, 'Hi')
		expect(written(v.state)).toBe('> [!NOTE] Hi|\n> body')
	})

	test('Delete at the end of a callout line joins the next one, taking its hidden "> " along', () => {
		const v = view('> [!note] Title|\n> body')
		deleteBeyondMarkers(options, true)(asView(v))
		expect(written(v.state)).toBe('> [!note] Title|body')
		const q = view('> one|\n> two')
		deleteBeyondMarkers(options, true)(asView(q))
		expect(written(q.state)).toBe('> one|two')
	})

	test('select all and bold leaves the callout header alone', () => {
		const v = view('> [!note] Title\n> body|')
		v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } })
		toggleFormat(asView(v), 'bold')
		expect(v.state.doc.toString()).toBe('> [!note] **Title**\n> **body**')
	})

	test('Ctrl+B twice while typing at the end of bold: off, then on again', () => {
		const v = view('a **wor|** b')
		type(v, 'd')
		toggleFormat(asView(v), 'bold')
		toggleFormat(asView(v), 'bold')
		type(v, 'x')
		expect(written(v.state)).toBe('a **wordx|** b')
	})

	test("a selection inside a callout's header shows the header", () => {
		const v = view('> [!NOTE]\n> x|')
		expect(hiddenMarkers(v.state, 0, 9, options).ranges).toEqual([[0, 9]])
		v.dispatch({ selection: { anchor: 4, head: 8 } })
		expect(v.state.selection.main.from).toBe(4)
		expect(hiddenMarkers(v.state, 0, 9, options).ranges).toEqual([])
	})

	test('pasting a title after an untitled callout header puts a space first too', () => {
		const v = view('> [!NOTE]|')
		v.dispatch({ changes: { from: 9, insert: 'Hello' }, selection: { anchor: 14 }, userEvent: 'input.paste' })
		expect(written(v.state)).toBe('> [!NOTE] Hello|')
	})

	test("only a quote's first line starts a callout, as in Obsidian", async () => {
		const { calloutsIn } = await import('./callouts')
		const one = realEditorState('> [!note] A\n> [!tip] B|')
		expect(calloutsIn(one, 0, one.doc.length).map((c) => [c.type, c.firstLine, c.lastLine])).toEqual([['note', 1, 2]])
		const none = realEditorState('> quote\n> [!info] C|')
		expect(calloutsIn(none, 0, none.doc.length)).toEqual([])
	})

	test('a click in a rendered callout maps to the same place in its source', async () => {
		const { calloutsIn } = await import('./callouts')
		const { positionForRendered, visiblePositions } = await import('./callout-click')
		const state = realEditorState('> [!note] Title\n> Some **bold** text\n> - item two|')
		const c = calloutsIn(state, 0, 0)[0]
		const at = (pos: number | null) => (pos === null ? null : state.doc.sliceString(0, pos) + '|' + state.doc.sliceString(pos))
		const title = visiblePositions(state, 1, 1, () => c.header[1])
		expect(at(positionForRendered(state.doc, title, 'Ti'))).toBe('> [!note] Ti|tle\n> Some **bold** text\n> - item two')
		const body = visiblePositions(state, 2, 3, (n) => c.prefixes[n - 2][1])
		expect(at(positionForRendered(state.doc, body, 'Some bo'))).toBe('> [!note] Title\n> Some **bo|ld** text\n> - item two')
		expect(at(positionForRendered(state.doc, body, 'Some bold text\nitem t'))).toBe('> [!note] Title\n> Some **bold** text\n> - item t|wo')
		expect(at(positionForRendered(state.doc, body, ''))).toBe('> [!note] Title\n> |Some **bold** text\n> - item two')
	})

	test('a click after links, embeds, tables and line breaks in a callout', async () => {
		const { positionForRendered, visiblePositions } = await import('./callout-click')
		const cases: [string, string, string][] = [
			['> [[Some long note]] and here', 'Some long note and ', '> [[Some long note]] and |here'],
			['> [[Some long note|it]] and here', 'it and ', '> [[Some long note|it]] and |here'],
			['> [site](https://example.com/page) and here', 'site and ', '> [site](https://example.com/page) and |here'],
			['> ![[pic.png]] caption here', 'caption ', '> ![[pic.png]] caption |here'],
			['> 1\\* star then here', '1* star then ', '> 1\\* star then |here'],
			['> | a | b |\n> | - | - |\n> | c | d |', 'a b c ', '> | a | b |\n> | - | - |\n> | c | |d |'],
			['> first para\n>\n> second para', 'first para\n', '> first para\n>\n> |second para'],
			['> - one\n> - two\n> - three', 'one two ', '> - one\n> - two\n> - |three'],
			['> `[[x]]` then here', '[[x]] then ', '> `[[x]]` then |here'],
			['> if a < b and c > d then here', 'if a < b and c > d then ', '> if a < b and c > d then |here'],
			['> text[^1] and here', 'text1 and ', '> text[^1] and |here']
		]
		for (const [doc, prefix, expected] of cases) {
			const state = realEditorState(doc, [], true)
			const lines = state.doc.lines
			const visible = visiblePositions(state, 1, lines, (n) => state.doc.line(n).from + (/^\s*>\s?/.exec(state.doc.line(n).text)?.[0].length ?? 0))
			const pos = positionForRendered(state.doc, visible, prefix)!
			expect(state.doc.sliceString(0, pos) + '|' + state.doc.sliceString(pos)).toBe(expected)
		}
	})
})
import { afterAll, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'

/*
	Typeset answers in Live Preview ([[Answers as rendered maths]]), in a real CodeMirror editor on
	happy-dom's DOM: the answer widget draws a fraction as maths, and the second way to write an answer
	(Alt-click, or the command "Insert answer as LaTeX") writes `$…$` where Tab writes note text.
*/

// A real editor needs a DOM: happy-dom's, as globals, before CodeMirror's view is loaded.
const window = new Window()
Object.assign(globalThis, {
	window,
	document: window.document,
	navigator: window.navigator,
	MutationObserver: window.MutationObserver,
	getComputedStyle: window.getComputedStyle.bind(window),
	requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
	cancelAnimationFrame: clearTimeout
})
await import('../../testing/obsidian-dom')
const { EditorView, runScopeHandlers } = await import('@codemirror/view')
const { EditorSelection, EditorState, StateField } = await import('@codemirror/state')
const { forceParsing, StreamLanguage } = await import('@codemirror/language')
const { tags } = await import('@lezer/highlight')

/** A language whose every token is an `inlineCode` node: the editor reads the whole note as code. */
const allCode = StreamLanguage.define({
	token(stream) {
		stream.next()
		return 'inlineCode'
	},
	tokenTable: { inlineCode: tags.monospace }
})

// Live Preview is on in these editors: Obsidian's field says so (the stand-in module's is a placeholder).
const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorLivePreviewField: livePreview }))

const { evaluateNote } = await import('./evaluate')
const { insertAnswerAsLatex, refreshVariables, variablesLivePreview } = await import('./live-preview')
const { setAnswerFractions } = await import('./typeset')
// MathJax stands in loaded (its global set), and is gone again after these tests.
;(globalThis as { MathJax?: unknown }).MathJax = { tex2chtml: () => null }
afterAll(() => {
	delete (globalThis as { MathJax?: unknown }).MathJax
})

/**
 * An editor holding `doc` in Live Preview, the cursor at its end, answers typeset as `mode` says.
 * @param settings - the settings it reads, to change one later
 */
function editor(
	doc: string,
	mode: 'needed' | 'never' = 'needed',
	settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: mode },
	language: ReturnType<typeof StreamLanguage.define> | null = null
) {
	const on = settings
	const plugin = { settings: { data: { variables: on, math: on, wysiwyg: { enabled: false } } }, register: () => {} }
	const service = { evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }) }
	const state = EditorState.create({
		doc,
		selection: EditorSelection.cursor(doc.length),
		extensions: [livePreview, variablesLivePreview(plugin as never, service as never), ...(language ? [language] : [])]
	})
	return new EditorView({ state, parent: window.document.body as unknown as HTMLElement })
}

/** The answer widget's element in an editor. */
const answerIn = (view: InstanceType<typeof EditorView>) => view.contentDOM.querySelector('.oxidian-answer') as HTMLElement | null

describe('Live Preview: typeset answers', () => {
	test('a fraction is drawn as maths after its spacing; a plain number stays text', () => {
		const half = editor('EXACTLY(1/3 + 1/6) =')
		expect(answerIn(half)?.innerHTML).toBe(' <span class="math math-inline">\\dfrac{1}{2}</span>')
		const four = editor('2 + 2 =')
		expect(answerIn(four)?.innerHTML).toBe(' 4')
		expect(answerIn(editor('EXACTLY(1/3 + 1/6) =', 'never'))?.innerHTML).toBe(' 1/2')
	})

	test('changing the setting draws the same answer again, typeset', () => {
		const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' as 'needed' | 'never' }
		const view = editor('EXACTLY(1/3 + 1/6) =', 'never', settings)
		expect(answerIn(view)?.innerHTML).toBe(' 1/2')
		settings.typesetAnswers = 'needed'
		view.dispatch({ effects: refreshVariables.of(null) })
		expect(answerIn(view)?.innerHTML).toBe(' <span class="math math-inline">\\dfrac{1}{2}</span>')
	})

	test('a click writes the note’s own text, an Alt-click writes LaTeX', () => {
		const clicked = editor('EXACTLY(1/3 + 1/6) =')
		answerIn(clicked)?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }) as unknown as Event)
		expect(clicked.state.doc.toString()).toBe('EXACTLY(1/3 + 1/6) = 1/2')
		const altClicked = editor('EXACTLY(1/3 + 1/6) =')
		answerIn(altClicked)?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, altKey: true }) as unknown as Event)
		expect(altClicked.state.doc.toString()).toBe('EXACTLY(1/3 + 1/6) = $\\dfrac{1}{2}$')
	})

	test('drawn and written as LaTeX at the size the settings choose for answers, drawn again as it changes', () => {
		try {
			const view = editor('EXACTLY(1/3 + 1/6) =')
			setAnswerFractions('frac')
			view.dispatch({ effects: refreshVariables.of(null) })
			expect(answerIn(view)?.innerHTML).toBe(' <span class="math math-inline">\\frac{1}{2}</span>')
			answerIn(view)?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, altKey: true }) as unknown as Event)
			expect(view.state.doc.toString()).toBe('EXACTLY(1/3 + 1/6) = $\\frac{1}{2}$')
			const command = editor('EXACTLY(1/4) =')
			expect(insertAnswerAsLatex(command, false)).toBe(true)
			expect(command.state.doc.toString()).toBe('EXACTLY(1/4) = $\\frac{1}{4}$')
		} finally {
			setAnswerFractions('dfrac')
		}
	})

	test('"Insert answer as LaTeX" writes the answer after the cursor’s =, and is offered only there', () => {
		const view = editor('2 + 2 =')
		expect(insertAnswerAsLatex(view, true)).toBe(true)
		expect(view.state.doc.toString()).toBe('2 + 2 =')
		expect(insertAnswerAsLatex(view, false)).toBe(true)
		expect(view.state.doc.toString()).toBe('2 + 2 = $4$')
		// Written, the calculation asks for nothing more, so the command isn't offered again.
		expect(insertAnswerAsLatex(view, true)).toBe(false)
		expect(insertAnswerAsLatex(editor('Just text'), true)).toBe(false)
	})

	test('the hover offers Alt-click where it writes LaTeX', () => {
		expect(answerIn(editor('2 + 2 ='))?.getAttribute('aria-label')).toBe('Click or press Tab to insert; Alt-click to insert as LaTeX; right-click for more')
	})

	test('where the editor reads code, nothing is typeset or written as LaTeX', () => {
		// Bold, so a code token starts right at the answer's place, as a code block covers its line's end.
		const view = editor('**EXACTLY(1/3 + 1/6) =**', 'needed', undefined, allCode)
		// The language parses after the first draw: parse it all, and draw again.
		forceParsing(view, view.state.doc.length)
		view.dispatch({ effects: refreshVariables.of(null), selection: { anchor: '**EXACTLY(1/3 + 1/6) ='.length } })
		expect(answerIn(view)?.innerHTML).toBe(' 1/2')
		expect(answerIn(view)?.getAttribute('aria-label')).toBe('Click or press Tab to insert; right-click for more')
		expect(insertAnswerAsLatex(view, true)).toBe(false)
		answerIn(view)?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, altKey: true }) as unknown as Event)
		expect(view.state.doc.toString()).toBe('**EXACTLY(1/3 + 1/6) = 1/2**')
	})
})

describe('Live Preview: a formula asking with its own =, and calculations that failed', () => {
	/** Presses Tab in the editor, as a key the editor's keymaps hear. */
	const tab = (view: InstanceType<typeof EditorView>) =>
		runScopeHandlers(view, new window.KeyboardEvent('keydown', { key: 'Tab' }) as unknown as KeyboardEvent, 'editor')

	test('Tab and a click write the answer after the formula and move the = out', () => {
		const tabbed = editor('$\\frac12=$', 'never')
		expect(answerIn(tabbed)?.textContent).toBe(' 0.5')
		expect(tab(tabbed)).toBe(true)
		expect(tabbed.state.doc.toString()).toBe('$\\frac12$ = 0.5')
		expect(tabbed.state.selection.main.head).toBe('$\\frac12$ = 0.5'.length)
		const clicked = editor('Half: $1/2=$', 'never')
		answerIn(clicked)?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }) as unknown as Event)
		expect(clicked.state.doc.toString()).toBe('Half: $1/2$ = 0.5')
		// The cursor may still be inside the maths, after its `=`, as the editor's paired `$` leaves it.
		const inside = editor('$\\frac12=$', 'never')
		inside.dispatch({ selection: { anchor: '$\\frac12='.length } })
		expect(tab(inside)).toBe(true)
		expect(inside.state.doc.toString()).toBe('$\\frac12$ = 0.5')
		// As LaTeX too.
		const latex = editor('$\\frac12=$')
		expect(insertAnswerAsLatex(latex, false)).toBe(true)
		expect(latex.state.doc.toString()).toBe("$\\frac12$ = $0.5$")
	})

	test('a failed calculation shows a muted ?, its reason on hover, which Tab and a click never write', () => {
		const view = editor('2 * $E =')
		const marker = view.contentDOM.querySelector('.oxidian-answer--notice') as HTMLElement | null
		expect(marker?.textContent).toBe(' ?')
		expect(marker?.getAttribute('aria-label')).toBe('$E is not assigned above this line')
		marker?.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }) as unknown as Event)
		expect(tab(view)).toBe(false)
		expect(view.state.doc.toString()).toBe('2 * $E =')
	})

	test('typeset maths ending in =, and prose ending in =, show nothing', () => {
		for (const doc of ['$f(x)=$', '$E=mc^2$', 'The meeting is at noon =']) expect([doc, editor(doc).contentDOM.querySelector('.oxidian-answer')]).toEqual([doc, null])
	})
})

import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	Calculations and rendered answers in the editor (Maths editor in notes, part 3): a note's maths field
	and the answer Variables shows after the formula's `=`, together in one Live Preview editor, as in
	Obsidian. The answer is [[Calculate LaTeX formulas]]' (`calculateLatex`, through the note's scan); the
	editor's part is that typing in a field reaches it, that it is drawn like the formula, and that a word
	typed in the field reads the note's variable.
*/

useTestDom()
// Obsidian's DOM helpers (`createSpan`), which the answer's widget is drawn with.
await import('../../testing/obsidian-dom')
const { StateField } = await import('@codemirror/state')
// Live Preview is on in these editors: Obsidian's field says so (the stand-in module's is a placeholder).
const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorLivePreviewField: livePreview }))

const { evaluateNote } = await import('../variables/evaluate')
const { variablesLivePreview } = await import('../variables/live-preview')
const { setAnswerDrawer } = await import('../variables/typeset')
const { answersDrawnBy, namesAbove } = await import('./index')
const { configureTyping } = await import('./conversions')
const { refreshVariables } = await import('../variables/live-preview')
const { editor, fieldsOf, hostsOf, keyInField, keyInNote, runtime, typeInField } = await import('./test-editor')
const { fieldIn } = await import('./field-widget')
const { floatingClass } = await import('./floating-field')
type View = import('./test-editor').View
type Field = import('./test-editor').Field

// MathJax stands in loaded (its global set): typesetting waits for it.
;(globalThis as { MathJax?: unknown }).MathJax = { tex2chtml: () => null }
afterAll(() => {
	delete (globalThis as { MathJax?: unknown }).MathJax
})

/** The editors a test made, destroyed after it; the answer drawer, cleared. */
const made: View[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
	setAnswerDrawer(null)
})

// Fields made by the test runtime convert words to the names Variables reads above their formula, as the
// started editor's do (`index.ts`).
const stopNaming = runtime.configureField((field) => configureTyping(field, new Set(), () => namesAbove(field)))
afterAll(() => stopNaming())

/** Variables' settings in the notes made: values and answers in Live Preview. */
const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'needed' as const }
afterEach(() => {
	settings.livePreview = true
})

/** A note in Live Preview with the maths editor and Variables' values and answers, the cursor at `|`. */
function note(marked: string): View {
	const plugin = { settings: { data: { variables: settings, math: settings, wysiwyg: { enabled: false } } }, register: () => {} }
	const service = { evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) => evaluateNote(noteScan, { external: () => ({ error: 'none' }), isThisNote: () => false }) }
	const view = editor(marked, { before: [livePreview, variablesLivePreview(plugin as never, service as never)] })
	made.push(view)
	return view
}

/** The answer shown after a formula's `=`: its text, or null when none is shown. */
const answerIn = (view: View) => view.contentDOM.querySelector<HTMLElement>('.oxidian-answer')

describe('a formula’s answer, with the formula edited in a field', () => {
	test('the answer is shown after the formula, outside its field’s element', async () => {
		const view = note('$\\frac{1}{2} + 2$| =')
		expect(answerIn(view)?.textContent).toBe(' 2.5')
		keyInNote(view, 'ArrowLeft')
		const [host] = hostsOf(view)
		expect(fieldsOf(view).length).toBe(1)
		expect(host.contains(answerIn(view))).toBe(false)
		// It follows the formula's element in the line.
		expect(host.compareDocumentPosition(answerIn(view)!) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
	})

	test('typing in the field changes the answer as each key lands', async () => {
		const view = note('$\\frac{1}{2}$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], '+3')
		expect(view.state.doc.toString()).toBe('$\\frac{1}{2}+3$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 3.5')
	})

	test('Tab after the `=` writes the answer, after the field is left', async () => {
		const view = note('$2^{3}$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], '+1')
		await keyInField(fieldsOf(view)[0], 'ArrowRight')
		view.dispatch({ selection: { anchor: view.state.doc.length } })
		keyInNote(view, 'Tab')
		// (An edit writes the formula as MathLive does: `2^3`.)
		expect(view.state.doc.toString()).toBe('$2^3+1$ = 9')
	})

	test('a word typed in the field that a variable above is named reads that variable', async () => {
		const view = note('$budget = 5\n\n$2$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n$2\\mathit{budget}$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 10')
	})

	test('in a callout, whose formula is edited in a floating field, a typed word reads the variable above too', async () => {
		const view = note('$budget = 5\n\n> [!note] Cost\n> Twice the budget: $2$| =\n\nAfter')
		view.focus()
		hostsOf(view)[0].dispatchEvent(new window.MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true, clientX: 1, clientY: 1 }) as unknown as Event)
		const popover = window.document.body.querySelector(`.${floatingClass}`) as unknown as HTMLElement | null
		expect(!!popover && !view.dom.contains(popover)).toBe(true)
		await typeInField(fieldIn(popover!)! as Field, 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n> [!note] Cost\n> Twice the budget: $2\\mathit{budget}$ =\n\nAfter')
	})

	test('typing on after a name, or a second name beside it, still reads each variable', async () => {
		const view = note('$rate = 3\n\n$budget = 5\n\n$2$| =')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget(1+1)')
		expect(view.state.doc.toString()).toBe('$rate = 3\n\n$budget = 5\n\n$2\\mathit{budget}\\left(1+1\\right)$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 20')
		await typeInField(fieldsOf(view)[0], 'rate budget ')
		expect(view.state.doc.toString()).toBe('$rate = 3\n\n$budget = 5\n\n$2\\mathit{budget}\\left(1+1\\right)\\mathit{rate}\\,\\mathit{budget}$ =')
		await settle()
		expect(answerIn(view)?.textContent).toBe(' 300')
	})

	test('nor once the note shows neither values nor answers (Variables reads none then)', async () => {
		const view = note('$budget = 5\n\n$2$| =')
		settings.livePreview = false
		view.dispatch({ effects: refreshVariables.of(null) })
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$budget = 5\n\n$2budget$ =')
	})

	test('a word no variable above is named stays letters', async () => {
		const view = note('$2$| =\n\n$budget = 5')
		keyInNote(view, 'ArrowLeft')
		await typeInField(fieldsOf(view)[0], 'budget ')
		expect(view.state.doc.toString()).toBe('$2budget$ =\n\n$budget = 5')
	})

	test('a typeset answer is drawn like the formula, by MathLive, while the editor draws answers', async () => {
		setAnswerDrawer(answersDrawnBy(runtime))
		const view = note('$\\operatorname{EXACTLY}(\\frac{1}{3})$ =')
		expect(answerIn(view)?.querySelector('.ML__latex')).not.toBeNull()
	})

	test('a typeset answer is drawn for the editor’s own document (a pop-out window’s, there)', async () => {
		// The stand-in `createSpan` makes its element in a page of its own, as Obsidian's makes it in the main window.
		const documents: Document[] = []
		const drawer = answersDrawnBy(runtime)
		setAnswerDrawer((doc, latex) => {
			documents.push(doc)
			return drawer(doc, latex)
		})
		const view = note('$\\operatorname{EXACTLY}(\\frac{1}{3})$ =')
		expect(documents.length > 0 && documents.every((doc) => doc === view.dom.ownerDocument)).toBe(true)
	})
})

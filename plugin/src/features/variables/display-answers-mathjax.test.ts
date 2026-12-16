import { afterEach, describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	A `$$` block's answer in Live Preview with the maths editor off (`live-preview.ts`, "A display formula's
	answer"): Obsidian's MathJax draws the block, and the answer goes inside its drawing, after the maths,
	wherever the cursor is. While the editor has the focus and the cursor touches the block, Obsidian shows its
	source instead, and the answer follows the source's `=` as text. Focus alone moves it between the two.
*/

useTestDom()
await import('../../testing/obsidian-dom')
const { StateEffect, StateField } = await import('@codemirror/state')
const { Decoration, EditorView, WidgetType } = await import('@codemirror/view')
type State = import('@codemirror/state').EditorState
type DecorationSet = import('@codemirror/view').DecorationSet
type Widget = import('@codemirror/view').WidgetType
type View = InstanceType<typeof EditorView>

const livePreview = StateField.define<boolean>({ create: () => true, update: (on) => on })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorLivePreviewField: livePreview }))

const { evaluateNote } = await import('./evaluate')
const { refreshVariables, variablesLivePreview } = await import('./live-preview')

/**
 * A stand-in for Obsidian 1.15.1's maths widget (read in its app.js: `initDOM`, `render`, `Zp.toDOM`): a plain
 * `.math` when CodeMirror puts it on the page, which a promise later empties itself, draws its maths and only then
 * is a `.math-block` (a block's, or display maths within a line); its element made once per widget.
 */
class MathJaxStandIn extends WidgetType {
	#element: HTMLElement | null = null
	constructor(
		readonly latex: string,
		readonly inLine = false
	) {
		super()
	}
	eq(other: Widget) {
		return other instanceof MathJaxStandIn && other.latex === this.latex && other.inLine === this.inLine
	}
	toDOM() {
		if (this.#element) return this.#element
		const el = window.document.createElement(this.inLine ? 'span' : 'div') as unknown as HTMLElement
		el.className = 'math'
		Promise.resolve().then(() => {
			el.classList.add('math-block', 'cm-embed-block')
			const drawn = window.document.createElement('mjx-container') as unknown as HTMLElement
			drawn.textContent = this.latex
			el.replaceChildren(drawn)
		})
		this.#element = el
		return el
	}
}

/**
 * Whether the editor has the focus, as Obsidian's maths field learns it: from a transaction of its own, after
 * CodeMirror's update for the focus change (`focus` below dispatches it, as Obsidian does).
 */
const setFocused = StateEffect.define<boolean>()
const focused = StateField.define<boolean>({
	create: () => false,
	update: (on, tr) => tr.effects.reduce((value, effect) => (effect.is(setFocused) ? effect.value : value), on)
})

/**
 * Obsidian 1.15.1's maths in Live Preview, for `$$` blocks on lines of their own (see `maths-editor.test.ts`'s
 * stand-in, read in its app.js): a block replaced by its drawing; but one the selection touches while the editor
 * has the focus keeps its text, its drawing after it as a preview.
 */
const obsidianMathJax = StateField.define<DecorationSet>({
	create: (state) => mathJaxDecorations(state),
	update: (_decorations, tr) => mathJaxDecorations(tr.state),
	provide: (field) => EditorView.decorations.from(field)
})

/** The stand-in's decorations for a state (see `obsidianMathJax`). */
function mathJaxDecorations(state: State): DecorationSet {
	const ranges = []
	const text = state.doc.toString()
	// Display maths after text on its line: drawn within the line, a block of its own only by its look.
	for (const match of text.matchAll(/(?<=\S[^\n$]*)\$\$[^\n$]+\$\$/g)) {
		const widget = new MathJaxStandIn(match[0].slice(2, -2).trim(), true)
		ranges.push(Decoration.replace({ widget }).range(match.index, match.index + match[0].length))
	}
	for (const match of text.matchAll(/^\$\$\n[\s\S]*?\n\$\$$/gm)) {
		const from = match.index
		const to = from + match[0].length
		const widget = new MathJaxStandIn(match[0].slice(2, -2).trim())
		const touched = state.field(focused) && state.selection.ranges.some((range) => range.from <= to && range.to >= from)
		if (!touched) ranges.push(Decoration.replace({ widget, block: true, ...(to === state.doc.length ? { inclusiveEnd: false } : {}) }).range(from, to))
		else ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(to))
	}
	return Decoration.set(ranges, true)
}

/** What the notes' references read: `{{Budget$total}}`, changed by a test to stand for another note's edit. */
let total = 10
const settings = { enabled: true, readingView: true, livePreview: true, typesetAnswers: 'never' as const }
const plugin = { settings: { data: { variables: settings, math: settings, wysiwyg: { enabled: false } } }, register: () => {} }
const service = {
	evaluate: (noteScan: Parameters<typeof evaluateNote>[0]) =>
		evaluateNote(noteScan, { external: () => ({ value: total }), isThisNote: () => false })
}

const made: View[] = []
afterEach(() => {
	for (const view of made.splice(0)) view.destroy()
	total = 10
})

/** A note in Live Preview with Obsidian's maths and answers (no maths editor), the cursor at `at`. */
function note(text: string, at = text.length): View {
	const view = new EditorView({
		doc: text,
		selection: { anchor: at },
		extensions: [livePreview, focused, obsidianMathJax, variablesLivePreview(plugin as never, service as never)],
		parent: window.document.body as unknown as HTMLElement
	})
	made.push(view)
	return view
}

/** Each answer drawn, by its text, and whether it is inside a block's drawing or in the note's text. */
const answers = (view: View) =>
	[...view.contentDOM.querySelectorAll('.oxidian-answer')].map((el) => `${el.textContent?.trim()} ${el.closest('.math-block') ? 'in the drawing' : 'in the text'}`)

/**
 * Moves the focus into the editor or out of it, as a click does, in the two steps Obsidian 1.15.1 takes them
 * (measured over CDP, with the maths editor off): CodeMirror's update for the focus change, which carries
 * nothing else, then Obsidian's transaction switching its drawing, which carries only its effect.
 * @returns the answers as drawn between the two: the focus alone decides them there
 * → GOTCHA: in Obsidian neither update reports a viewport change, so a plugin that rebuilds only on the second's
 *   flags never moves the answer. happy-dom reports one on the second (a block's drawing changes the visible
 *   ranges, laid out without sizes), which would hide that: only the answers between the two show it.
 */
async function focus(view: View, on: boolean): Promise<string[]> {
	if (on) view.contentDOM.focus()
	else view.contentDOM.blur()
	// (CodeMirror reports a focus change a few milliseconds later.)
	await settle(30)
	const between = answers(view)
	view.dispatch({ effects: setFocused.of(on) })
	await settle()
	return between
}

const block = 'Sum\n\n$$\n1 + 2 \\cdot 3 =\n$$\n\nafter'
/** Inside the block, on its `=` line. */
const inBlock = block.indexOf('=')

describe('a `$$` block’s answer with Obsidian’s maths drawing (the maths editor off)', () => {
	test('inside the drawing after its maths, once Obsidian has drawn it', async () => {
		const view = note(block)
		await settle()
		expect(answers(view)).toEqual(['7 in the drawing'])
		// Drawn after Obsidian's own maths, which emptied the drawing first.
		const drawing = view.contentDOM.querySelector('.math-block')!
		expect([...drawing.children].map((child) => child.localName)).toEqual(['mjx-container', 'span'])
	})

	test('a block arriving with the caret elsewhere (sync, another pane): in its drawing once Obsidian has drawn it', async () => {
		const view = note('Intro\n\nafter', 0)
		await settle()
		// Nothing follows the change: no selection, no edit, no focus.
		view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n$$\n4 + 5 =\n$$\n\nend' } })
		await settle()
		expect(answers(view)).toEqual(['9 in the drawing'])
	})

	test('display maths after text on its line is drawn within the line: its answer follows it in the text', async () => {
		const view = note('Sum: $$1 + 1 =$$\n\nafter')
		await settle()
		expect(view.contentDOM.querySelector('.cm-line .math-block')).not.toBeNull()
		expect(answers(view)).toEqual(['2 in the text'])
	})

	test('with the cursor in the block while the editor has the focus, after its source’s =', async () => {
		const view = note(block, inBlock)
		await focus(view, true)
		expect(answers(view)).toEqual(['7 in the text'])
	})

	test('when the focus leaves with the cursor in the block, back inside the drawing; and out again when it returns', async () => {
		const view = note(block, inBlock)
		await focus(view, true)
		expect(answers(view)).toEqual(['7 in the text'])

		// The focus alone takes it out of the text (the source is still shown there, until Obsidian draws the block).
		expect(await focus(view, false)).toEqual([])
		expect(answers(view)).toEqual(['7 in the drawing'])

		// Back without the cursor moving (switching panes, a tab's header): the focus alone takes it out of the
		// drawing (the text it goes to is shown once Obsidian switches the block back).
		expect(await focus(view, true)).toEqual([])
		expect(answers(view)).toEqual(['7 in the text'])
	})

	test('an answer that changes without the note changing (another note’s value) is drawn again in the drawing', async () => {
		const view = note('$$\n\\{\\{Budget\\$total\\}\\} + 1 =\n$$\n\nafter')
		await settle()
		expect(answers(view)).toEqual(['11 in the drawing'])
		total = 20
		view.dispatch({ effects: refreshVariables.of(null) })
		await settle()
		expect(answers(view)).toEqual(['21 in the drawing'])
	})
})

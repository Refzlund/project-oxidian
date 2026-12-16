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

/** A stand-in for Obsidian's MathJax drawing of one block: drawn a promise after it is made, emptying itself first. */
class MathJaxStandIn extends WidgetType {
	constructor(readonly latex: string) {
		super()
	}
	eq(other: Widget) {
		return other instanceof MathJaxStandIn && other.latex === this.latex
	}
	toDOM() {
		const el = window.document.createElement('div') as unknown as HTMLElement
		el.className = 'math math-block cm-embed-block'
		Promise.resolve().then(() => {
			const drawn = window.document.createElement('mjx-container') as unknown as HTMLElement
			drawn.textContent = this.latex
			el.replaceChildren(drawn)
		})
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

import { describe, expect, mock, test } from 'bun:test'
import { StateField } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

// Obsidian's Live Preview flag, always on. (Bun shares module mocks between test files.)
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	editorLivePreviewField: livePreview,
	editorInfoField: livePreview,
	setIcon: () => {},
	Menu: class {},
	getLinkpath: (linktext: string) => linktext.split(/[#^|]/)[0].trim()
}))

const { editorState } = await import('../formatting/test-editor')
const { escapeDecorations, isVisible } = await import('./live-preview')

/** Enough of a view for escapeDecorations: the whole note is visible. */
const viewOf = (doc: string) => {
	const state = editorState(doc, [livePreview], true)
	return { state, visibleRanges: [{ from: 0, to: state.doc.length }] } as unknown as EditorView
}
const ranges = (list: { from: number; to: number }[]) => list.map((r) => [r.from, r.to])

describe('hiding the \\ of \\$ with rendered editing', () => {
	test('before a variable, also before its name is typed; \\$ is one unit for the cursor', () => {
		const { hidden, atomic } = escapeDecorations(viewOf('**\\$income = 150** and **\\$**'))
		expect(ranges(hidden)).toEqual([
			[2, 3],
			[25, 26]
		])
		expect(ranges(atomic)).toEqual([
			[2, 4],
			[25, 27]
		])
	})

	test('not an escaped backslash, and not in code', () => {
		expect(escapeDecorations(viewOf('\\\\$x `\\$y`')).hidden).toEqual([])
	})
})

describe('what of the note is drawn (`isVisible`), in a viewport of 0–100 whose one visible range is 30–60', () => {
	/**
	 * A view whose visible ranges leave out 0–30 and 60–100, as CodeMirror's leave out a replacement of 20 characters
	 * or more (a formula drawn as maths) at the viewport's start and at its end.
	 */
	const view = { viewport: { from: 0, to: 100 }, visibleRanges: [{ from: 30, to: 60 }] } as unknown as EditorView
	const drawn = (from: number, to = from) => isVisible(view, from, to)

	test('a place in the visible range, or at its edge, is drawn', () => {
		expect([drawn(45), drawn(30), drawn(60)]).toEqual([true, true, true])
	})

	test('a place at an edge of the viewport is drawn, though no visible range reaches it: the answer right after a long formula ending the note', () => {
		expect([drawn(100), drawn(0)]).toEqual([true, true])
	})

	test('a place or stretch wholly inside what the visible ranges leave out is not, nor one outside the viewport', () => {
		expect([drawn(10), drawn(80), drawn(5, 20), drawn(70, 90), drawn(101), drawn(120, 130)]).toEqual([false, false, false, false, false, false])
	})

	test('a stretch reaching an edge of the viewport or a visible range is: a `$$` block that is the whole note, and its answer', () => {
		expect([drawn(0, 20), drawn(70, 100), drawn(10, 30), drawn(0, 100)]).toEqual([true, true, true, true])
	})
})

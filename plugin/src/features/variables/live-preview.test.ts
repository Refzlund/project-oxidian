import { describe, expect, mock, test } from 'bun:test'
import { EditorState, StateField } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

// Obsidian's Live Preview flag, always on. (Bun shares module mocks between test files.)
const livePreview = StateField.define<boolean>({ create: () => true, update: (v) => v })
mock.module('obsidian', () => ({
	...obsidianStandIns,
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

describe('what of the note is drawn (`isVisible`): in the viewport, and hidden by no replacement from the editor’s state', () => {
	/** A widget standing in for a replacement's drawing (a fold's marker, a callout, a formula). */
	class Drawing extends WidgetType {
		toDOM() {
			return document.createElement('span')
		}
	}

	/**
	 * The note `aaaa⏎bbbb⏎cccc⏎dddd` (lines at 0–4, 5–9, 10–14, 15–19), with replacements from its state and marks,
	 * seen through a viewport of 0–19 unless given.
	 */
	function drawnIn(
		replacements: [number, number][],
		options: { blocks?: [number, number][]; marks?: [number, number][]; viewport?: { from: number; to: number } } = {}
	) {
		const ranges = [
			...replacements.map(([from, to]) => Decoration.replace({ widget: new Drawing() }).range(from, to)),
			...(options.blocks ?? []).map(([from, to]) => Decoration.replace({ widget: new Drawing(), block: true }).range(from, to)),
			...(options.marks ?? []).map(([from, to]) => Decoration.mark({ class: 'mark' }).range(from, to))
		]
		const decorations = StateField.define({
			create: () => Decoration.set(ranges, true),
			update: (value) => value,
			provide: (field) => EditorView.decorations.from(field)
		})
		const state = EditorState.create({ doc: 'aaaa\nbbbb\ncccc\ndddd', extensions: [decorations] })
		const view = { state, viewport: options.viewport ?? { from: 0, to: 19 } }
		return (from: number, to = from) => isVisible(view, from, to)
	}

	test('the place right after a drawing on its own line is drawn, as at its start, and the drawing’s own stretch: a formula and its answer', () => {
		const drawn = drawnIn([[5, 9]])
		expect([drawn(9), drawn(5), drawn(5, 9)]).toEqual([true, true, true])
	})

	test('what lies strictly inside a replacement is not', () => {
		const drawn = drawnIn([[5, 9]])
		expect([drawn(7), drawn(6, 8)]).toEqual([false, false])
	})

	test('the end of a replacement begun on an earlier line is not: a folded section’s or a callout’s last line, the note’s end included', () => {
		const drawn = drawnIn([[4, 19]])
		expect([drawn(19), drawn(14), drawn(12, 19)]).toEqual([false, false, false])
	})

	test('the place where a replacement begins is: the end of a heading whose section is folded', () => {
		const drawn = drawnIn([[4, 14]])
		expect([drawn(4), drawn(15)]).toEqual([true, true])
	})

	test('a stretch ending where a drawing ends, begun after it on the drawing’s own first line, is: an indented block and its answer', () => {
		expect(drawnIn([[10, 19]])(12, 19)).toBe(true)
	})

	test('a block hides the place at its end even on its own line, but not the stretch it draws: a one-line callout, a display block', () => {
		const drawn = drawnIn([], { blocks: [[5, 9]] })
		expect([drawn(9), drawn(5, 9), drawn(5)]).toEqual([false, true, true])
	})

	test('a mark hides nothing', () => {
		expect(drawnIn([], { marks: [[5, 9]] })(7)).toBe(true)
	})

	test('nothing outside the viewport is drawn', () => {
		const drawn = drawnIn([], { viewport: { from: 0, to: 9 } })
		expect([drawn(9), drawn(10), drawn(15, 19)]).toEqual([true, false, false])
	})
})

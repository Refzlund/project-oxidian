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
const { escapeDecorations } = await import('./live-preview')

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

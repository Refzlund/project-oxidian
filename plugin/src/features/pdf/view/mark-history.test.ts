import { expect, test } from 'bun:test'
import { History, type HostStep } from '../../drawings/edit'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion, HighlightAnnotation } from '../core/types'
import { markSelection } from './highlights'
import { changeMarks, markChanges, withStep, type MarkStore } from './mark-history'
import type { PdfTextSelection } from './text-selection'

/*
	Undo of the PDF's own marks (`mark-history.ts`): each change made in the view is one step of the editor's
	history, taken back and done again in one order with ink. The store is a stand-in holding the companion; the
	history is the editor's own (`History`), as `DrawingSession.recordStep` feeds it.
*/

const quote = { exact: 'Contrast', prefix: '', suffix: '' }
const contrast: PdfTextSelection = { parts: [{ page: 2, selection: [4, 0, 4, 8], quads: [[72, 600, 130, 612]], quote }], text: 'Contrast' }

/** A companion store as the view's, holding a companion; `refuse` makes it turn changes away. */
function store(companion: Companion = emptyCompanion()): MarkStore & { companion: Companion; refuse: boolean } {
	return {
		companion,
		refuse: false,
		change(edit) {
			if (this.refuse) return false
			this.companion = edit(this.companion)
			return true
		}
	}
}

/** The editor's history, and a session handing it the steps, as `Drawing.svelte` does. */
function editor() {
	const history = new History<string>()
	return { history, session: { recordStep: (step: HostStep) => history.pushStep(step) } }
}

let n = 0
const ids = () => `m${++n}`

const highlights = (s: MarkStore) => s.companion.annotations as HighlightAnnotation[]

test('Ctrl+Z takes back an underline just made, and Ctrl+Shift+Z puts it back', () => {
	const s = store()
	const { history, session } = editor()
	changeMarks(s, session, (c) => markSelection(c, contrast, 'red', 'underline', ids).companion)
	expect(highlights(s)).toHaveLength(1)
	expect(history.undo('ink')).toBe('ink')
	expect(highlights(s)).toEqual([])
	expect(history.redo('ink')).toBe('ink')
	expect(highlights(s)).toMatchObject([{ style: 'underline', color: 'red', quote }])
})

test('a recolour, a restyle and a deletion each take back to what was there, in order', () => {
	const s = store()
	const { history, session } = editor()
	changeMarks(s, session, (c) => markSelection(c, contrast, 'yellow', 'highlight', ids).companion)
	const id = highlights(s)[0].id
	const set = (patch: Partial<HighlightAnnotation>) => (c: Companion) => ({ ...c, annotations: c.annotations.map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a)) })
	changeMarks(s, session, set({ color: 'green' }))
	changeMarks(s, session, set({ style: 'strike' }))
	changeMarks(s, session, (c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== id) }))
	expect(highlights(s)).toEqual([])
	history.undo('ink')
	expect(highlights(s)).toMatchObject([{ id, color: 'green', style: 'strike' }])
	history.undo('ink')
	expect(highlights(s)[0]).toMatchObject({ color: 'green' })
	expect(highlights(s)[0].style).toBeUndefined()
	history.undo('ink')
	expect(highlights(s)[0]).toMatchObject({ color: 'yellow' })
	history.undo('ink')
	expect(highlights(s)).toEqual([])
	expect(history.canUndo).toBe(false)
})

test('a mark and ink share one order: ink, an underline, ink are taken back last first', () => {
	const s = store()
	const { history, session } = editor()
	history.push('no ink')
	changeMarks(s, session, (c) => markSelection(c, contrast, 'red', 'underline', ids).companion)
	history.push('one stroke')
	expect(history.undo('two strokes')).toBe('one stroke')
	expect(highlights(s)).toHaveLength(1)
	expect(history.undo('one stroke')).toBe('one stroke')
	expect(highlights(s)).toEqual([])
	expect(history.undo('one stroke')).toBe('no ink')
})

test('a deleted mark comes back where it stood among the others (what was on top stays on top)', () => {
	const a: Annotation = { id: 'a', type: 'cover', page: 1, map: 0, rect: [0, 0, 1, 1], paper: '#fff' } as Annotation
	const b: Annotation = { id: 'b', type: 'cover', page: 1, map: 0, rect: [0, 0, 2, 2], paper: '#fff' } as Annotation
	const c: Annotation = { id: 'c', type: 'cover', page: 1, map: 0, rect: [0, 0, 3, 3], paper: '#fff' } as Annotation
	const changes = markChanges([a, b, c], [a, c])
	expect(changes).toEqual([{ id: 'b', before: b, after: null, at: 1 }])
	expect(withStep([a, c], changes, 'undo')?.map((x) => x.id)).toEqual(['a', 'b', 'c'])
	expect(withStep([a, b, c], changes, 'redo')?.map((x) => x.id)).toEqual(['a', 'c'])
})

test('a mark changed or deleted elsewhere since is never put back over that change: the step is passed over', () => {
	const s = store()
	const { history, session } = editor()
	history.push('before')
	changeMarks(s, session, (c) => markSelection(c, contrast, 'red', 'underline', ids).companion)
	// Another pane recolours it (not through this view's history).
	s.companion = { ...s.companion, annotations: s.companion.annotations.map((a) => ({ ...a, color: 'blue' }) as Annotation) }
	expect(history.undo('after')).toBe('before')
	expect(highlights(s)).toMatchObject([{ color: 'blue' }])
	// The same mark, as the note writes it, still is as the step left it.
	expect(withStep([{ ...highlights(s)[0] }], markChanges([], [highlights(s)[0]]), 'undo')).toEqual([])
})

test('a change the store turns away records no step; a change that changes nothing records none either', () => {
	const s = store()
	const { history, session } = editor()
	s.refuse = true
	expect(changeMarks(s, session, (c) => markSelection(c, contrast, 'red', 'underline', ids).companion)).toBe(false)
	s.refuse = false
	expect(changeMarks(s, session, (c) => c)).toBe(true)
	expect(history.canUndo).toBe(false)
	// And with no editor shown (no `recordStep`), the change is still made.
	expect(changeMarks(s, { recordStep: null }, (c) => markSelection(c, contrast, 'red', 'underline', ids).companion)).toBe(true)
	expect(highlights(s)).toHaveLength(1)
})

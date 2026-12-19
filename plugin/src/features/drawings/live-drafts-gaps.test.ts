import { describe, expect, test } from 'bun:test'
import type { Draft } from '../../shared/live-view'
import type { DraftFrame } from '../../shared/live-presence'
import { drawingDraftOf, elementsDraft, previewOf, withPreviews, type Preview } from './live-drafts'
import type { BoxElement, DrawingElement, StrokeElement } from './model'

/*
	A drawing's drafts as they arrive: behaviour the mutation run on `live/drawings` (116b55ce) found no test of.
	Each case fails when its mutant (named in the case) is put back. `live-drafts.test.ts` holds the rest.
*/

const rect = (id: string, over: Partial<BoxElement> = {}): BoxElement => ({ id, type: 'rectangle', x: 0, y: 0, w: 100, h: 50, ...over })
/** A draft as received, around `body`. */
const draft = (body: unknown, t = 0, state: Draft['state'] = 'held', seq = 1): Draft => ({ kind: 'drawing', seq, t, at: t, state, body })
/** A frame showing `a`. */
const frame = (a: Draft, lingering = false): DraftFrame => ({ seq: a.seq, draft: a, next: null, f: 0, newest: a, lingering })

describe('what another’s preview may load', () => {
	test('a PDF part the note has, pointed at another file by its `link` (same id, same `src`), is a placeholder (M38)', () => {
		const part = { ...rect('d'), type: 'pdf', link: '[[A.pdf#page=1]]' } as DrawingElement
		const doc = [part]
		const pointed = { ...part, w: 300, link: '[[Secret.pdf#page=1]]' } as DrawingElement
		const p = previewOf(frame(draft(elementsDraft('resize', doc, [pointed])!)), null, [], doc)!
		const shown = withPreviews(doc, [p], new Set())!.elements
		expect(shown[0]).toMatchObject({ id: 'd', type: 'rectangle', w: 300 })
		expect(JSON.stringify(shown)).not.toContain('Secret.pdf')
		// (The same part resized, its link the note's own, is drawn as itself.)
		const resized = previewOf(frame(draft(elementsDraft('resize', doc, [{ ...part, w: 300 }])!)), null, [], doc)!
		expect(withPreviews(doc, [resized], new Set())!.elements[0]).toMatchObject({ type: 'pdf', link: '[[A.pdf#page=1]]', w: 300 })
	})
})

describe('another device’s element, checked before it’s drawn', () => {
	const stroke: StrokeElement = { id: 's', type: 'stroke', x: 0, y: 0, w: 4, h: 1, size: 4, points: [[0, 0, 0.5, 0], [4, 0, 0.5, 0]] }

	test('a stroke’s `widthBy` (read as a list of names while drawn) is checked (M40)', () => {
		expect(drawingDraftOf({ g: 'stroke', put: [{ ...stroke, widthBy: ['speed'] }], gone: [] })).not.toBeNull()
		for (const widthBy of [5, [3], 'speed', null])
			expect({ widthBy, read: drawingDraftOf({ g: 'stroke', put: [{ ...stroke, widthBy }], gone: [] }) }).toEqual({ widthBy, read: null })
	})

	test('a mind map idea’s `mind` and a chart’s `chart` (read as objects while drawn) are checked (M41)', () => {
		const idea = { ...rect('i'), mind: { parent: 'root' } }
		const chart = { ...rect('c'), type: 'chart', chart: { kind: 'bar' } }
		expect(drawingDraftOf({ g: 'resize', put: [idea, chart], gone: [] })).not.toBeNull()
		for (const bad of [{ mind: null }, { mind: 'x' }, { mind: [] }, { chart: [] }, { chart: 3 }, { chart: null }])
			expect({ bad, read: drawingDraftOf({ g: 'resize', put: [{ ...rect('a'), ...bad }], gone: [] }) }).toEqual({ bad, read: null })
	})
})

describe('another’s move while this person drags', () => {
	test('a move whose anchor is in hand here shows nothing, not the rest moved by a wrong offset (M42)', () => {
		const doc = [rect('a', { x: 0, y: 0 }), rect('b', { x: 200, y: 0 })]
		// They drag {a, b} by (30, 5), anchored on a; this person is dragging a themselves, to (500, 500) here.
		const theirs: Preview = { kind: 'move', ids: new Set(['a', 'b']), anchor: 'a', x: 30, y: 5 }
		const here = doc.map((el) => (el.id === 'a' ? { ...el, x: 500, y: 500 } : el))
		expect(withPreviews(here, [theirs], new Set(['a']))).toBeNull()
		// (The premise: with a not in hand, b moves by their offset.)
		expect(withPreviews(doc, [theirs], new Set())!.elements.find((el) => el.id === 'b')).toMatchObject({ x: 230, y: 5 })
	})
})

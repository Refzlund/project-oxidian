import { describe, expect, test } from 'bun:test'
import type { Draft } from '../../shared/live-view'
import type { DraftFrame, PeerFrame } from '../../shared/live-presence'
import { DraftHandoff, drawingDraftOf, elementsDraft, previewOf, previewsOf, withPreviews, type Preview } from './live-drafts'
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

	test('a chart in another’s draft, its data another note’s, is a placeholder: it reads nothing', () => {
		const budget = { type: 'column', title: 'Spending', data: { range: '{{Budget:Sheet1!A1:B4}}' } }
		const secret = { type: 'column', title: 'Spending', data: { range: '{{Secret:Sheet1!A1:B4}}' } }
		const chart = (id: string, definition: unknown, over: Partial<BoxElement> = {}) => ({ ...rect(id, over), type: 'chart', chart: definition }) as DrawingElement
		const doc = [chart('c', budget)]
		// A new chart, and the note's chart pointed at another note: neither keeps its definition, so neither is read.
		const p = previewOf(frame(draft({ g: 'resize', put: [chart('n', secret, { x: 300 }), chart('c', secret, { w: 300 })], gone: [] })), null, [], doc)!
		const shown = withPreviews(doc, [p], new Set())!.elements
		expect(shown.map((el) => [el.id, el.type])).toEqual([
			['c', 'rectangle'],
			['n', 'rectangle']
		])
		expect(shown.find((el) => el.id === 'c')).toMatchObject({ w: 300, strokeStyle: 'dashed' })
		expect(JSON.stringify(shown)).not.toContain('Secret')
		// (The note's chart resized, its definition the note's own, is drawn as itself: what it reads is already shown.)
		const resized = previewOf(frame(draft(elementsDraft('resize', doc, [chart('c', { ...budget }, { w: 300 })])!)), null, [], doc)!
		expect(withPreviews(doc, [resized], new Set())!.elements[0]).toMatchObject({ type: 'chart', chart: budget, w: 300 })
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

describe('drafts of another kind on the same note', () => {
	test('show nothing and settle nothing, even one whose body would read as a drawing’s (M43)', () => {
		const doc = [rect('a'), rect('b', { x: 200 })]
		const body = elementsDraft('resize', doc, [rect('a', { w: 300 }), doc[1]])!
		const peer = { id: 4, name: 'Basia', color: '#ff0000', place: null }
		const of = (kind: string, state: Draft['state'], lingering: boolean): PeerFrame => {
			const d: Draft = { kind, seq: 1, t: 0, at: 0, state, body }
			return { peer, point: null, drafts: [frame(d, lingering)] }
		}
		const settled: number[] = []
		const settle = (_: number, seq: number) => settled.push(seq)
		// (The premise: as a drawing's, the same frames preview, and the dropped one, its change already here, settles.)
		expect(previewsOf([of('drawing', 'held', false)], doc, new DraftHandoff(), settle)).toHaveLength(1)
		previewsOf([of('drawing', 'dropped', true)], [rect('a', { w: 300 }), doc[1]], new DraftHandoff(), settle)
		expect(settled).toEqual([1])
		settled.length = 0
		// A PDF's draft on the same awareness, read in a drawing's own (world) space.
		expect(previewsOf([of('pdf', 'held', false)], doc, new DraftHandoff(), settle)).toEqual([])
		expect(previewsOf([of('pdf', 'dropped', true)], [rect('a', { w: 300 }), doc[1]], new DraftHandoff(), settle)).toEqual([])
		expect(settled).toEqual([])
	})
})

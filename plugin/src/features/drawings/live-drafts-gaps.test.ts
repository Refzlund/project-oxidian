import { describe, expect, test } from 'bun:test'
import type { Draft } from '../../shared/live-view'
import type { DraftFrame } from '../../shared/live-presence'
import { elementsDraft, previewOf, withPreviews } from './live-drafts'
import type { BoxElement, DrawingElement } from './model'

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

import { describe, expect, test } from 'bun:test'
import { emptyCompanion } from '../core/companion'
import type { Annotation, Companion } from '../core/types'
import { problemActions, putBack, takenFrom, type ProblemStore } from './sidebar-problems'
import type { ProblemNote } from './sidebar/source'

/*
	The Notes tab's *Couldn't place* and *Check this* actions, over a fake store: *Delete* can be undone, and a
	refused change is said with the view's notice.
*/

const highlight = (id: string, extra: Partial<Annotation> = {}) => ({ id, type: 'highlight', page: 1, map: 0, color: 'yellow', quads: [], ...extra }) as unknown as Annotation

/** A problem note for an annotation, as the Notes tab hands it to an action. */
const noteFor = (id: string, reason: ProblemNote['reason'] = 'not-found'): ProblemNote => ({ id, kind: 'highlight', page: 1, top: 0, text: 'words', origin: 'oxidian', target: { page: 1, id }, reason, searchable: true })

/** A store over a companion, refusing every change while `readOnly`, and the host the actions report to. */
function setUp(companion: Companion, options: { readOnly?: boolean } = {}) {
	let current = companion
	const store = {
		get companion() {
			return current
		},
		readOnly: options.readOnly ?? false,
		change(edit: (c: Companion) => Companion) {
			if (store.readOnly) return false
			current = edit(current)
			return true
		},
		remove(id: string) {
			return store.change((c) => ({ ...c, annotations: c.annotations.filter((a) => a.id !== id), unplaced: (c.unplaced ?? []).filter((a) => a.id !== id) }))
		},
		confirmPlaced(id: string) {
			return store.change((c) => ({ ...c, annotations: c.annotations.map((a) => (a.id === id ? ({ ...a, placed: undefined } as Annotation) : a)) }))
		},
		placeOneAgain: async () => 'refused' as const
	}
	const said: string[] = []
	let refusals = 0
	const undos: { message: string; undo: () => void }[] = []
	const actions = problemActions({
		store: () => store as unknown as ProblemStore,
		pageCount: () => 3,
		labels: () => null,
		goTo: () => {},
		goToTarget: () => {},
		say: (message) => said.push(message),
		refused: () => refusals++,
		offerUndo: (message, undo) => undos.push({ message, undo })
	})
	return { store, actions, said, undos, refusals: () => refusals, companion: () => current }
}

describe('Delete', () => {
	test('a note that couldn’t be placed is deleted, and Undo puts it back where it was', () => {
		const lost = highlight('lost', { unplaced: 'not-found' } as Partial<Annotation>)
		const { actions, undos, companion } = setUp({ ...emptyCompanion(), annotations: [highlight('a')], unplaced: [highlight('x'), lost, highlight('y')] })
		actions.remove(noteFor('lost'))
		expect(companion().unplaced!.map((a) => a.id)).toEqual(['x', 'y'])
		expect(undos.map((u) => u.message)).toEqual(['Highlight deleted.'])
		undos[0].undo()
		expect(companion().unplaced!.map((a) => a.id)).toEqual(['x', 'lost', 'y'])
		expect(companion().unplaced![1]).toEqual(lost)
		// Twice is once.
		undos[0].undo()
		expect(companion().unplaced!.map((a) => a.id)).toEqual(['x', 'lost', 'y'])
	})

	test('a note under Check this (on a page) goes back among the placed annotations', () => {
		const { actions, undos, companion } = setUp({ ...emptyCompanion(), annotations: [highlight('a'), highlight('check'), highlight('b')] })
		actions.remove(noteFor('check', 'check'))
		expect(companion().annotations.map((a) => a.id)).toEqual(['a', 'b'])
		undos[0].undo()
		expect(companion().annotations.map((a) => a.id)).toEqual(['a', 'check', 'b'])
	})

	test('refused (the note waits for its PDF): nothing is deleted, the view’s notice says why, no Undo is offered', () => {
		const { actions, undos, refusals, companion } = setUp({ ...emptyCompanion(), annotations: [highlight('a')] }, { readOnly: true })
		actions.remove(noteFor('a', 'check'))
		expect([companion().annotations.length, refusals(), undos.length]).toEqual([1, 1, 0])
	})

	test('an Undo refused (the note began waiting for its PDF since) is said too', () => {
		const { store, actions, undos, refusals } = setUp({ ...emptyCompanion(), annotations: [highlight('a')] })
		actions.remove(noteFor('a', 'check'))
		store.readOnly = true
		undos[0].undo()
		expect(refusals()).toBe(1)
	})
})

describe('It’s right', () => {
	test('confirms the note where it is', () => {
		const { actions, refusals, companion } = setUp({ ...emptyCompanion(), annotations: [highlight('a', { placed: 'check' } as Partial<Annotation>)] })
		actions.confirm(noteFor('a', 'check'))
		expect([(companion().annotations[0] as { placed?: string }).placed, refusals()]).toEqual([undefined, 0])
	})

	test('refused (the note waits for its PDF): the view’s notice says why', () => {
		const { actions, refusals } = setUp({ ...emptyCompanion(), annotations: [highlight('a')] }, { readOnly: true })
		actions.confirm(noteFor('a', 'check'))
		expect(refusals()).toBe(1)
	})
})

describe('putting an annotation back', () => {
	test('at its place, or at the end when its list got shorter since', () => {
		const companion = { ...emptyCompanion(), annotations: [highlight('a'), highlight('b'), highlight('c')] }
		const taken = takenFrom(companion, 'c')!
		expect(taken).toMatchObject({ list: 'annotations', index: 2 })
		expect(putBack({ ...companion, annotations: [highlight('a')] }, taken).annotations.map((a) => a.id)).toEqual(['a', 'c'])
		expect(takenFrom(companion, 'missing')).toBeNull()
	})
})

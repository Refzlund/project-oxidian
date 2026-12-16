import type { HostStepOutcome } from '../../drawings/edit'
import type { DrawingSession } from '../../drawings/session.svelte'
import { annotationLine } from '../core/companion'
import type { Annotation, Companion } from '../core/types'

/*
	──────────────────────────────
	   Undo of the PDF's own marks
	──────────────────────────────
	Highlights, underlines, strikethroughs and squiggles, their colour and style changes and their deletion, and
	cleared areas and redaction marks made or deleted, are the PDF's own kinds in the companion note, not the
	drawing editor's elements. Each change to them made in the view is one step of the editor's undo history
	(`DrawingSession.recordStep`), so Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl/Cmd+Y and the Undo and Redo buttons take
	them back and do them again in one order with ink.

	→ KEY: a step puts back exactly the annotations it changed, and only while each is still as the step left it,
	  compared as the note writes it (`annotationLine`). One changed or deleted since (another pane, another
	  device, the note edited) makes the step stale: it is dropped, and the undo goes on to the step before it,
	  rather than putting back a mark over someone's later change.
	→ GOTCHA: compared as written, never as held. The note rounds coordinates to 1/100 pt, and a change to the
	  note from elsewhere (a bookmark added on the phone) replaces every annotation with the copy read back from
	  it (`store/outside.ts`): compared exactly, every mark's step went stale at once, and Ctrl+Z undid an older,
	  unrelated stroke instead.
	→ NOTE: while the note turns changes away (it waits for its PDF), an undo or redo is refused, not dropped:
	  the step stays, to be tried again.
	→ GOTCHA: a step acts only on the store it was made in, and only while that is still the PDF's store now
	  (asked for when it is undone, never held as the only answer). The pane reloads the PDF after any in-place
	  page tool (Organise, delete, rotate, crop) or a changed PDF from sync: that closes the store and opens a
	  new one, while the editor keeps its undo history (same path). A step of the closed store is stale, never
	  refused: kept, it sat on top of the history for good, said "wait for the new version" falsely, and every
	  later Ctrl+Z stopped on it.
	→ NOTE: comment pins have their own undo (`comments/hosts/pdf-pin-history.ts`), asked before this history.
	→ NOTE: a change finished later, after something it waits for (a cleared area moved takes the paper's colour
	  once it's sampled), joins the step it finishes (`finishStep`) rather than making one of its own: a second
	  step would make Ctrl+Z undo half of one move.
*/

/** One annotation a step changed: as it was before (null: the step made it) and after (null: it deleted it). */
export interface MarkChange {
	id: string
	before: Annotation | null
	after: Annotation | null
	/** Where it stood among the annotations: before the change when it was deleted, after it otherwise. */
	at: number
}

/**
 * @description The annotations a change made, changed and deleted, by id: what a step puts back. Empty when the
 *   two lists hold the same annotations (the same objects).
 * @param before - the companion's annotations before the change
 * @param after - after it
 */
export function markChanges(before: readonly Annotation[], after: readonly Annotation[]): MarkChange[] {
	const was = new Map(before.map((a, i) => [a.id, { a, i }]))
	const now = new Map(after.map((a, i) => [a.id, { a, i }]))
	const changes: MarkChange[] = []
	for (const [id, { a, i }] of was) {
		const next = now.get(id)
		if (!next) changes.push({ id, before: a, after: null, at: i })
		else if (next.a !== a) changes.push({ id, before: a, after: next.a, at: next.i })
	}
	for (const [id, { a, i }] of now) if (!was.has(id)) changes.push({ id, before: null, after: a, at: i })
	return changes
}

/**
 * @description The annotations with a step taken back (`undo`: each as it was before) or done again (`redo`: as
 *   it was after). Deleted ones come back where they stood, so what was drawn on top is on top again.
 * @returns null when an annotation isn't as the step left it any more (see the file's notes)
 */
export function withStep(annotations: readonly Annotation[], changes: readonly MarkChange[], direction: 'undo' | 'redo'): Annotation[] | null {
	const from = (c: MarkChange) => (direction === 'undo' ? c.after : c.before)
	const to = (c: MarkChange) => (direction === 'undo' ? c.before : c.after)
	const byId = new Map(annotations.map((a) => [a.id, a]))
	for (const change of changes) {
		const expected = from(change)
		const current = byId.get(change.id)
		if (expected ? !current || annotationLine(current) !== annotationLine(expected) : current) return null
	}
	const replaced = new Map(changes.filter((c) => from(c) && to(c)).map((c) => [c.id, to(c)!]))
	const gone = new Set(changes.filter((c) => !to(c)).map((c) => c.id))
	const next = annotations.filter((a) => !gone.has(a.id)).map((a) => replaced.get(a.id) ?? a)
	// (In the order they stood, so each lands where it was among those already back.)
	const back = changes.filter((c) => !from(c)).sort((a, b) => a.at - b.at)
	for (const change of back) next.splice(Math.min(change.at, next.length), 0, to(change)!)
	return next
}

/** What `changeMarks` changes: the companion store's part it needs. */
export interface MarkStore {
	readonly companion: Companion
	/** Let go of (the PDF closed or reloaded): it takes no change ever again. */
	readonly closed?: boolean
	change(edit: (companion: Companion) => Companion): boolean
}

/**
 * Changes the companion's marks (see the file's notes) as one step of the editor's undo history.
 * @param current - the PDF's store now (the view's open PDF's); asked again when the step is undone or redone
 * @param session - the editor's: its `recordStep` takes the step (none while the editor isn't shown)
 * @param edit - returns the new companion from the current one (never mutate it)
 * @param refused - says so when an undo or redo of the step is turned away by the note for now (it waits for its PDF)
 * @param recorded - given the step's changes when one is recorded, for a change finished later (`finishStep`)
 * @returns false when there's no store, or it refused the change itself (no step is recorded then)
 */
export function changeMarks(current: () => MarkStore | null | undefined, session: Pick<DrawingSession, 'recordStep'>, edit: (companion: Companion) => Companion, refused?: () => void, recorded?: (changes: MarkChange[]) => void): boolean {
	const store = current()
	if (!store) return false
	const before = store.companion.annotations
	if (!store.change(edit)) return false
	const changes = markChanges(before, store.companion.annotations)
	const travel = (direction: 'undo' | 'redo') => {
		const outcome = travelled(store, current(), changes, direction)
		if (outcome === 'refused') refused?.()
		return outcome
	}
	if (changes.length) {
		session.recordStep?.({ undo: () => travel('undo'), redo: () => travel('redo') })
		recorded?.(changes)
	}
	return true
}

/**
 * @description Finishes an annotation a step changed, as part of that step (see the file's notes): it is
 *   replaced in the note, and the step's undo and redo then take it from, and back to, the finished one.
 * @param changes - the step's changes (`changeMarks`'s `recorded`)
 * @param finished - the annotation as finished, with the id of one the step changed
 * @returns false, changing nothing, when the annotation isn't as the step left it now (undone, changed
 *   elsewhere, deleted), or the note refused it
 */
export function finishStep(store: MarkStore, changes: MarkChange[], finished: Annotation): boolean {
	const change = changes.find((c) => c.id === finished.id)
	const now = store.companion.annotations.find((a) => a.id === finished.id)
	if (store.closed || !change?.after || !now || annotationLine(now) !== annotationLine(change.after)) return false
	const accepted = store.change((companion) => ({ ...companion, annotations: companion.annotations.map((a) => (a.id === finished.id ? finished : a)) }))
	if (accepted) change.after = finished
	return accepted
}

/**
 * Takes a step back or does it again in the store (see the file's notes and `HostStepOutcome`).
 * @param store - the store the step was made in
 * @param now - the PDF's store now: the step is stale unless it is still `store`, open
 */
function travelled(store: MarkStore, now: MarkStore | null | undefined, changes: readonly MarkChange[], direction: 'undo' | 'redo'): HostStepOutcome {
	if (now !== store || store.closed) return 'stale'
	let applied = false
	const accepted = store.change((companion) => {
		const annotations = withStep(companion.annotations, changes, direction)
		if (!annotations) return companion
		applied = true
		return { ...companion, annotations }
	})
	if (!accepted) return 'refused'
	return applied ? 'done' : 'stale'
}

import type { Annotation, CommentAnnotation } from '../../pdf/core/types'

/*
	──────────────────────────────
	   Undo of PDF comment pins
	──────────────────────────────
	A PDF's comment pins are the PDF feature's own kind (`core/types.ts`), so the drawing editor over the pages
	never holds them and its undo never reaches them. This is their undo: each thread made or deleted in the view
	(the pin and the thread's lines together) is one step, taken back by Ctrl/Cmd+Z and done again by
	Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y (`pdf-host.ts`), the thread's lines following the pin as in a drawing
	(`drawings/thread-undo.ts`). Replies, resolves, reopens and edits are never steps.

	→ KEY: a step can be taken back only while it is the last change to the PDF's annotations: any other change
	  (ink drawn, a highlight made, the note changed on another device) forgets every step (`forget`), as a change
	  from outside clears a drawing's undo. So Ctrl+Z never takes back a pin from under a later edit, and never
	  skips over one.
*/

/** A thread made (`add`) or deleted (`remove`) with its pin, in the view. */
export interface PinStep {
	kind: 'add' | 'remove'
	/** The pin as it was written (made), or as it was before it went (deleted). */
	pin: CommentAnnotation
	/**
	 * Highlights with no colour that went with it: made from the selection it was put on, or taken away with it
	 * because no other pin was on them. They come and go with the pin.
	 */
	with: Annotation[]
}

/** The steps of one view's PDF (see the file's notes). */
export class PinHistory {
	#done: PinStep[] = []
	#undone: PinStep[] = []

	/** A thread was made or deleted here: a new step, and nothing left to redo. */
	record(step: PinStep): void {
		this.#done.push(step)
		this.#undone = []
	}

	/** Another change came between (see the file's notes): no step can be taken back or done again any more. */
	forget(): void {
		this.#done = []
		this.#undone = []
	}

	get canUndo(): boolean {
		return this.#done.length > 0
	}

	get canRedo(): boolean {
		return this.#undone.length > 0
	}

	/** The step to take back, moved to the redo list; null when there is none. */
	undo(): PinStep | null {
		const step = this.#done.pop() ?? null
		if (step) this.#undone.push(step)
		return step
	}

	/** The step to do again, moved back to the undo list; null when there is none. */
	redo(): PinStep | null {
		const step = this.#undone.pop() ?? null
		if (step) this.#done.push(step)
		return step
	}
}

/**
 * @description Whether undoing (or redoing) a step brings its pin back, rather than taking it away: undoing
 *   Delete thread and redoing a new comment bring it back; undoing a new comment and redoing Delete thread take
 *   it away.
 */
export const bringsBack = (step: PinStep, direction: 'undo' | 'redo'): boolean => (step.kind === 'add') === (direction === 'redo')

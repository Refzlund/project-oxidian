/*
	──────────────────────────────
	   A view that can't save
	──────────────────────────────
	A spreadsheet, drawing or PDF that can't take in or write its note (an error of ours) goes on being typed in as if
	nothing were wrong. After five seconds of it the person is told, once, with what helps; as soon as it works again the
	notice goes by itself.

	→ KEY: what the notice advises has to be true. Closing and opening again is enough: a view opened anew reads the note as
	  the others have it. What was typed since the error isn't in it, so it has to be copied first.
	→ NOTE: an error of a moment is met without a word: everything missed is handed over again (`LiveText`).
*/

import { Notice } from 'obsidian'

/** How long a view may fail before the person is told (ms). */
export const toldAfter = 5000

/**
 * What Copy offers in a notice that a note closed without the latest changes: the note's whole text with them in.
 * @param behind - the view couldn't take in what others changed, so the text may lack it: said, as pasted over the note it
 *   would undo their changes for everybody
 */
export const copyOffer = (behind: boolean): string => `Copy gives the note’s text with them in${behind ? ', but it may lack what others changed since' : ''}.`

/**
 * What is said of something edited in the middle of a note that went without its latest changes.
 * @param what - what it is
 * @param note - the note it stands in, or an embed's own
 * @param copy - whether it is offered to copy: as its whole block, which pasted into a note is that thing again
 */
export const lostInNote = (what: 'drawing' | 'spreadsheet', note: string, copy: boolean): string => `Oxidian: the ${what} you were editing in “${note}” couldn’t be saved, so your latest changes aren’t in the note.${copy ? ` Copy gives the ${what} with them in, to paste into a note.` : ''}`

/**
 * What is said where another version of a block stands in the note than that of the person editing it here (by "elsewhere":
 * somebody else, a program, or the same person in another pane).
 * @param note - the note's name, as it may be closed by then
 * @param clash - the two are joined, and the other stands only where both changed the same thing
 * @param copy - whether theirs is offered to copy, as its whole block
 */
export const otherStands = (what: 'drawing' | 'spreadsheet', note: string, clash: boolean, copy: boolean): string =>
	`Oxidian: the ${what} in “${note}” was changed elsewhere while you were editing it${clash ? '. Where you both changed the same thing, the other version is in the note.' : ', so that version is in the note.'}${copy ? ' Copy gives yours.' : ''}`

/** What is said where it isn’t sure any more which of the note’s blocks is the one that was edited here: hers went into none. */
export const whichIsnt = (what: 'drawing' | 'spreadsheet', note: string, copy: boolean): string =>
	`Oxidian: “${note}” was changed elsewhere, and it’s no longer clear which ${what} in it you were editing. So your latest changes aren’t in the note.${copy ? ' Copy gives yours.' : ''}`

/** What the person has done in the view, for the notice: what they are to copy. */
export type Done = 'typed' | 'drawn' | 'changed'

/** What fails: the live binding, or the view's own file. */
type Part = 'live' | 'file'

/** One view's failing, and the notice of it. */
export class NotSaved {
	#failing = new Set<Part>()
	/** Runs from the first failure until it is over: so it is told once. */
	#timer: ReturnType<typeof setTimeout> | null = null
	#notice: Notice | null = null

	/**
	 * @param name - what the view shows, as the person knows it, asked when it is told
	 * @param done - what the person does there
	 * @param again - tries once more, before it is told; what it throws is reported where it happens
	 */
	constructor(
		private readonly name: () => string,
		private readonly done: Done,
		private readonly again: () => Promise<unknown>
	) {}

	/** `part` failed (true), or worked (false). Both working, the notice goes. */
	tell(part: Part, failing: boolean): void {
		if (failing) this.#failing.add(part)
		else this.#failing.delete(part)
		if (!this.#failing.size) this.end()
		else this.#timer ??= setTimeout(() => void this.#say(), toldAfter)
	}

	/** Whether the live binding fails now: what is done here reaches nobody. */
	get unsent(): boolean {
		return this.#failing.has('live')
	}

	/** Whether anything of it fails now. */
	get failing(): boolean {
		return this.#failing.size > 0
	}

	async #say(): Promise<void> {
		const timer = this.#timer
		await this.again().catch(() => undefined)
		if (!this.#failing.size || this.#timer !== timer) return
		// (0: until dismissed, or until it works again.)
		this.#notice = new Notice(`Oxidian: ${this.name()} can't be saved right now. Copy what you've ${this.done} since, then close it and open it again.`, 0)
	}

	/** It works again, or the note is let go. */
	end(): void {
		if (this.#timer !== null) clearTimeout(this.#timer)
		this.#timer = null
		this.#failing.clear()
		this.#notice?.hide()
		this.#notice = null
	}
}

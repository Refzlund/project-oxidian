/*
	──────────────────────────────
	   Someone typing: what shows
	──────────────────────────────
	Everyone else's typing drafts, played back (`PeerPlayback`), as the texts to show over cells here: each where it
	certainly belongs (`typing-place.ts`), or not at all. Display only: nothing here changes the spreadsheet.

	→ KEY: an edit placed once is followed here through every change to the sheet shown, so it stays put while the two
	  devices' sheets differ for a moment. A packet counted in the grid shown now is taken at its word over that: the
	  typist's own editor is where the text will be written.
	→ KEY: a committed text stays until its change is here. The drop's mark tells exactly (`LiveLink.covers`), a commit
	  that lost a race or changed nothing included. Without a mark, the cell holding something else than when the edit was
	  placed, or the text itself, tells. Failing both, playback lets go of it after `dropLingerMs`. Either way the cell
	  itself changing hides it at once (`placeAfter`), so it never covers what was written.
*/

import type { CellPosition } from './address'
import type { DraftFrame, PeerFrame } from '../../shared/live-presence'
import type { DraftMark } from '../../shared/live-view'
import type { Spreadsheet } from './model'
import { typingDraftOf, gridHash, type TypingDraft } from './typing-draft'
import { inputAt, placeAfter, SheetVersions } from './typing-place'

/** A text someone else is typing, over the cell it is typed in. */
export interface TypingPreview {
	/** Unique among the previews: the person and the edit. */
	key: string
	name: string
	color: string
	sheet: string
	row: number
	col: number
	/** The text so far; empty when `long`. Drawn as its end (`typedEnd`). */
	text: string
	/** Too long to be sent: only that they are typing shows. */
	long: boolean
}

/**
 * @description What is drawn of a text being typed: its last line, as the end is where the typing is (the cell and the
 * formula bar keep the end of that in view), or that they are typing when it is too long to be sent.
 */
export function typedEnd({ text, long }: { text: string; long: boolean }): string {
	return long ? 'typing…' : text.slice(text.lastIndexOf('\n') + 1)
}

/** One edit of someone else's, as it is followed here. */
interface Followed {
	/** Its cell in the sheet shown now; null while that isn't certain. */
	at: CellPosition | null
	/** The draft last looked up. */
	draft: TypingDraft
	/** What the cell held when the edit was first placed; null before. */
	held: string | null
}

/** What `TypingPreviews.show` asks of the binding. */
export interface TypingLink {
	/** Whether this device shows everything a drop's mark names (`LiveLink.covers`). */
	covers?: (mark: DraftMark) => boolean | null
	/** The change a dropped draft ended in is here (`PeerPlayback.settle`). */
	settle: (peer: number, seq: number) => void
}

/** Everyone else's typing over the spreadsheet shown here. */
export class TypingPreviews {
	readonly #versions: SheetVersions
	/** By person and edit (`peer:seq`). */
	readonly #edits = new Map<string, Followed>()

	/** @param shown - the spreadsheet shown now */
	constructor(shown: Spreadsheet) {
		this.#versions = new SheetVersions(shown)
	}

	/** @description Another version of the spreadsheet is shown from `now` on: every edit is followed into it. */
	replaced(after: Spreadsheet, now: number): void {
		const before = this.#versions.shown
		this.#versions.replaced(after, now)
		for (const edit of this.#edits.values()) {
			if (edit.at) edit.at = placeAfter(before, after, edit.draft.sheet, edit.at)
			this.#look(edit, edit.at === null)
		}
	}

	/** @description Lets go of versions of the sheet no packet on its way can still be counted in. */
	forget(now: number): void {
		this.#versions.forget(now)
	}

	/**
	 * @description The texts to show now.
	 * @param frames - everyone else, as played back now
	 * @sideeffect settles dropped drafts whose change is here
	 */
	show(frames: readonly PeerFrame[], link: TypingLink): TypingPreview[] {
		const out: TypingPreview[] = []
		const there = new Set<string>()
		for (const { peer, drafts } of frames) {
			for (const frame of drafts) {
				const key = `${peer.id}:${frame.seq}`
				const edit = this.#edit(key, frame)
				if (!edit) continue
				there.add(key)
				if (frame.lingering && frame.draft === frame.newest && this.#arrived(edit, frame, link)) {
					link.settle(peer.id, frame.seq)
					continue
				}
				const shown = frame.draft && typingDraftOf(frame.draft.body)
				if (shown && edit.at) out.push({ key, name: peer.name, color: peer.color, sheet: edit.draft.sheet, row: edit.at.row, col: edit.at.col, text: shown.text, long: !!shown.long })
			}
		}
		for (const key of this.#edits.keys()) if (!there.has(key)) this.#edits.delete(key)
		return out
	}

	/** The edit `frame` is of, looked up again when its newest draft says another place or grid; null for no typing draft. */
	#edit(key: string, frame: DraftFrame): Followed | null {
		if (frame.newest.kind !== 'sheet') return null
		const draft = typingDraftOf(frame.newest.body)
		if (!draft) return null
		let edit = this.#edits.get(key)
		if (!edit) this.#edits.set(key, (edit = { at: null, draft, held: null }))
		else if (edit.draft.sheet === draft.sheet && edit.draft.row === draft.row && edit.draft.col === draft.col && edit.draft.on === draft.on) return edit
		// (Another tab: the place followed was the old one's.)
		if (edit.draft.sheet !== draft.sheet) edit.at = null
		edit.draft = draft
		this.#look(edit, true)
		return edit
	}

	/**
	 * Takes an edit's place from its draft, where a version of the sheet kept here has the grid it is counted in; else
	 * leaves it where it was followed to.
	 * @param all - look in every version kept, not only the one shown
	 */
	#look(edit: Followed, all: boolean): void {
		const { sheet, row, col, on } = edit.draft
		const shown = this.#versions.shown
		if (all || gridHash(shown, sheet) === on) edit.at = this.#versions.place(sheet, on, { row, col }) ?? edit.at
		if (edit.at && edit.held === null) edit.held = inputAt(shown, sheet, edit.at)
	}

	/** Whether the change a dropped edit ended in is in the sheet shown here (see the section note). */
	#arrived(edit: Followed, frame: DraftFrame, link: TypingLink): boolean {
		const mark = frame.newest.mark
		const covered = mark ? (link.covers?.(mark) ?? null) : null
		if (covered !== null) return covered
		if (!edit.at) return false
		const now = inputAt(this.#versions.shown, edit.draft.sheet, edit.at)
		return now !== edit.held || (!edit.draft.long && now === edit.draft.text)
	}
}

/*
	──────────────────────────────
	        Format painter
	──────────────────────────────
	Excel's Format Painter and Sheets' "Paint format": the selection's look (style, number format and
	the Markdown emphasis round its inputs) is picked up, and the next selection made with the mouse or
	a finger is painted with it, its contents unchanged. Picked up to keep (a double-click on the
	button), every selection is painted until Escape or the button again.

	→ KEY: painting is "Paste formatting only" of the picked-up cells (`paintLooks`), so the two can
	  never paint differently; a one-cell look fills the whole selection.
	→ NOTE: the painter belongs to a session but lives here (a WeakMap), so the session knows nothing of it.
*/

import type { CellRange } from './address'
import { mergesOf } from './edit'
import { copyCells, paintLooks, type CopiedCells } from './copy'
import type { SheetSession } from './session.svelte'

/** Whether the painter is on: off, for the next selection, or for every selection until stopped. */
export type PainterMode = 'off' | 'once' | 'keep'

/** One session's format painter. */
export class FormatPainter {
	mode: PainterMode = $state('off')
	/** The cells whose look is painted, picked up when the painter was turned on. */
	#source: CopiedCells | null = null

	/**
	 * Picks up the look of the session's current range and turns the painter on.
	 * @param keep - Paint every selection until stopped (a double-click), not only the next.
	 */
	pickUp(session: SheetSession, keep: boolean) {
		const range = session.range
		this.#source = copyCells(session.spreadsheet, session.sheetId, range, mergesOf(session.sheet), () => '')
		this.mode = keep ? 'keep' : 'once'
	}

	/**
	 * A selection was just made: paints it with the picked-up look (one undo step), and turns the painter
	 * off unless it keeps painting.
	 * @returns Whether anything was painted.
	 */
	paint(session: SheetSession): boolean {
		const source = this.#source
		if (this.mode === 'off' || !source) return false
		if (this.mode === 'once') this.stop()
		const target: CellRange = session.range
		const { sheetId } = session
		return session.apply((s) => paintLooks(s, source, sheetId, target))
	}

	/**
	 * Turns the painter off (Escape, or the button again).
	 * @returns Whether it was on.
	 */
	stop(): boolean {
		const was = this.mode !== 'off'
		this.mode = 'off'
		this.#source = null
		return was
	}
}

/** Each session's painter. */
const painters = new WeakMap<SheetSession, FormatPainter>()

/** The session's format painter, made the first time it is asked for. */
export function painterOf(session: SheetSession): FormatPainter {
	let painter = painters.get(session)
	if (!painter) painters.set(session, (painter = new FormatPainter()))
	return painter
}

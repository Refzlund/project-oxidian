/*
	──────────────────────────────
	   Fill options and Flash Fill's preview
	──────────────────────────────
	What the grid shows for the fill handle and Flash Fill beyond the cells: the Fill options button after a
	drag (`fill-options.ts`), and Flash Fill's faint preview under a second example being typed
	(`flash-fill-wiring.ts`). One per session: the grid's input sets the drag, the panes draw both
	(`Pane.svelte`), and Enter or Tab while typing accepts the preview (`accepted`, from `grid-input.ts`).

	→ KEY: the preview leaves out hidden rows (filtered or hidden by hand): it shows, counts and accepts the
	  same cells.
	→ NOTE: the block around the cell is kept while only the typing changes (`#blockAt`): finding it reads
	  the whole block, and the preview is worked out again on every key.
*/

import { canRefill, refill, type DragFill } from './fill-options'
import type { FillMode } from './fill-series'
import { quoteFlashWrites, sessionGrid } from './flash-fill-command'
import { flashBlock, flashFillPreview, writeFlashFill, type FlashBlock, type FlashWrites } from './flash-fill-wiring'
import { isFormulaText } from './formula-editing'
import type { Spreadsheet } from './model'
import type { SheetSession } from './session.svelte'

/** Flash Fill's preview: the values it would write into a column's empty cells. */
export interface FlashPreview extends FlashWrites {
	sheetId: string
	col: number
}

/** The block found around a cell, and what it was found from. */
interface FoundBlock {
	/** `session.version`, which goes up with every change to the spreadsheet and every recalculation. */
	version: number
	sheetId: string
	row: number
	col: number
	block: FlashBlock | null
}

/** The fill handle's and Flash Fill's state shown over a sheet. */
export class FillUi {
	/** The last drag of the fill handle; its options show while it still applies (`canRefill`). */
	drag: DragFill | null = $state.raw(null)

	/** The last block found for the preview (not state: a cache the preview reads through `#blockAt`). */
	#found: FoundBlock | null = null

	constructor(private readonly session: SheetSession) {}

	/** The drag whose Fill options button shows, if any. */
	get shownDrag(): DragFill | null {
		const drag = this.drag
		void this.session.spreadsheet
		void this.session.editing
		return drag && canRefill(this.session, drag) ? drag : null
	}

	/** Fills the drag again another way (a Fill options choice). */
	choose(mode: FillMode | 'flash') {
		const drag = this.drag
		if (drag) this.drag = refill(this.session, drag, mode)
	}

	/**
	 * Flash Fill's preview while an example is typed in a cell (not a formula) of a column beside data that
	 * already holds another example, with the setting on; null otherwise or when nothing fits.
	 */
	readonly preview: FlashPreview | null = $derived.by(() => {
		const session = this.session
		const editing = session.editing
		if (!editing || !session.options.fill.flashFillPreview || editing.sheetId !== session.sheetId) return null
		const text = editing.text
		// (What commits as a formula isn't the text previewed from; a second line is a note, not an example.
		// Empty text, or no other example yet, the engine refuses itself.)
		if (text.includes('\n') || isFormulaText(text)) return null
		const block = this.#blockAt(editing.row, editing.col)
		const found = block && flashFillPreview(block, editing.row, text)
		const writes = found?.writes.filter((write) => !session.isRowHidden(write.row)) ?? []
		if (!found || !writes.length) return null
		return { writes: quoteFlashWrites(session, block, writes, editing.row), describe: found.describe, sheetId: session.sheetId, col: block.col }
	})

	/**
	 * What Enter or Tab finishing an example adds to it: the preview's values, into the same undo step
	 * (`commitEdit`'s `also`). None with Shift (which moves back without filling) or no preview.
	 */
	accepted(shift: boolean): ((spreadsheet: Spreadsheet) => Spreadsheet) | undefined {
		const preview = this.preview
		if (!preview || shift) return undefined
		return (spreadsheet) => writeFlashFill(spreadsheet, preview.sheetId, preview.col, preview.writes)
	}

	/** The block around a cell (`flashBlock`), found again only when the sheet, its values or the cell changed. */
	#blockAt(row: number, col: number): FlashBlock | null {
		const { version, sheetId } = this.session
		const last = this.#found
		const same = last && last.version === version && last.sheetId === sheetId && last.row === row && last.col === col
		if (same) return last.block
		const block = flashBlock(sessionGrid(this.session), { row, col })
		this.#found = { version, sheetId, row, col, block }
		return block
	}
}

/** Each session's fill state, made when first asked for. */
const states = new WeakMap<SheetSession, FillUi>()

/** The session's fill state (`FillUi`), shared by its grid's input and panes. */
export function fillUiFor(session: SheetSession): FillUi {
	let state = states.get(session)
	if (!state) states.set(session, (state = new FillUi(session)))
	return state
}

/*
	──────────────────────────────
	   Other people in the sheet
	──────────────────────────────
	Where this person is in the spreadsheet, as shared with everyone who has the note open (`Place`,
	`shared/live-view.ts`), and how other people's places are drawn, Google Sheets' way: a frame in their
	colour round each range they selected, a stronger one round their active cell with their name on a tag
	at its top-right corner, and a dot on the tab of a sheet they are on when it isn't the one shown. Pure:
	`peers.svelte.ts` keeps the peers up to date, `grid-view.svelte.ts` places the marks, the panes draw them.

	→ KEY: a place arrives from other devices, so it is checked before anything is drawn from it
	  (`sheetPlaceOf`); a malformed one is not drawn, rather than trusted.
	→ NOTE: places are sent as rows and columns, never pixels: each device draws them in its own layout
	  (its own column widths while resizing, its own hidden rows), so the frame is always round the same cells.
*/

import { maxCols, maxRows, type CellPosition, type CellRange } from './address'
import type { Rect } from './display'
import type { EditState } from './session.svelte'
import type { Selection } from './selection'
import type { Peer, Place } from '../../shared/live-view'
import { isDarkPaper } from '../pdf/core/paper'

/** Where someone is in a spreadsheet: the `sheet` kind of `Place`. */
export type SheetPlace = Extract<Place, { kind: 'sheet' }>

/**
 * At most this many ranges are sent or drawn per person: a Ctrl+click run over many cells still shows its
 * latest ones (the current range is the last), and a peer can't make every device draw thousands of frames.
 */
export const maxPlaceRanges = 20

/** A name tag's height in pixels (the panes' CSS draws it this tall), for deciding whether it fits above its cell. */
export const tagHeight = 16

/** What this person's place is worked out from: the session's tab, selection and cell being typed in. */
export interface PlaceSource {
	sheetId: string
	selection: Selection
	editing: Pick<EditState, 'sheetId' | 'row' | 'col'> | null
}

/**
 * @description This person's place in the spreadsheet, to share with everyone who has the note open.
 * While a formula picks cells on another tab, the place stays on the cell being typed in (on its own tab),
 * since that is where the change will land.
 * @param source - the session's tab shown, selection and edit
 * @example placeOf({ sheetId: 's1', selection: selectionOf('B2'), editing: null })
 * // → { kind: 'sheet', sheet: 's1', ranges: [{ r1: 1, c1: 1, r2: 1, c2: 1 }], row: 1, col: 1, editing: false }
 */
export function placeOf(source: PlaceSource): SheetPlace {
	const { sheetId, selection, editing } = source
	if (editing && editing.sheetId !== sheetId) {
		const { row, col } = editing
		return { kind: 'sheet', sheet: editing.sheetId, ranges: [{ r1: row, c1: col, r2: row, c2: col }], row, col, editing: true }
	}
	return {
		kind: 'sheet',
		sheet: sheetId,
		ranges: selection.ranges.slice(-maxPlaceRanges).map((range) => ({ r1: range.start.row, c1: range.start.col, r2: range.end.row, c2: range.end.col })),
		row: selection.active.row,
		col: selection.active.col,
		editing: !!editing
	}
}

/** A whole number in [0, limit), or null. */
function indexIn(value: unknown, limit: number): number | null {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < limit ? value : null
}

/**
 * @description A place received from another device, checked: the `sheet` kind with a sheet id, an active
 * cell inside the largest grid, and its ranges (at most `maxPlaceRanges`, the latest kept) each inside it with
 * their corners put in order. Ranges that don't check out are left out; a place without a valid sheet or active
 * cell is null, and nothing is drawn for it.
 * @param place - whatever the peer's awareness state holds in its place field
 */
export function sheetPlaceOf(place: unknown): SheetPlace | null {
	if (!place || typeof place !== 'object') return null
	const raw = place as Record<string, unknown>
	if (raw.kind !== 'sheet' || typeof raw.sheet !== 'string' || !raw.sheet) return null
	const row = indexIn(raw.row, maxRows)
	const col = indexIn(raw.col, maxCols)
	if (row === null || col === null) return null
	const ranges: SheetPlace['ranges'] = []
	for (const entry of Array.isArray(raw.ranges) ? raw.ranges.slice(-maxPlaceRanges) : []) {
		const range = (entry ?? {}) as Record<string, unknown>
		const r1 = indexIn(range.r1, maxRows)
		const r2 = indexIn(range.r2, maxRows)
		const c1 = indexIn(range.c1, maxCols)
		const c2 = indexIn(range.c2, maxCols)
		if (r1 === null || r2 === null || c1 === null || c2 === null) continue
		ranges.push({ r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) })
	}
	return { kind: 'sheet', sheet: raw.sheet, ranges, row, col, editing: raw.editing === true }
}

/** What placing a peer's marks needs from the grid shown (`GridView`), in the panes' coordinates. */
export interface PeerGrid {
	/** Where a range is drawn (a hidden row or column adds nothing to it). */
	rectOf(range: CellRange): Rect
	/** The cells a cell covers: its merge, or the cell alone. */
	extentOf(at: CellPosition): CellRange
	/**
	 * The highest y at which something over row `row` can be seen: below the column letters, and for a row that
	 * scrolls, below the frozen rows too, at the current scroll position.
	 */
	visibleTop(row: number): number
}

/** One other person's marks on the tab shown, placed in the panes' coordinates. */
export interface PeerMark {
	/** Unique among the marks: the peer's awareness id. */
	key: string
	name: string
	/** Their colour, `#rrggbb`: the frames, and the tag's background. */
	color: string
	/** The tag's text colour: black or white, whichever reads better on `color`. */
	ink: string
	/** Their selected ranges (the one that is just their active cell left out: `active` frames it). */
	ranges: Rect[]
	/** Their active cell (or its merge), or null when it is out of sight (a hidden row or column). */
	active: Rect | null
	/** Where the name tag's top-right corner goes: above the active cell, or just inside it when there's no room above. */
	tag: { right: number; top: number } | null
	/** They are typing in their active cell. */
	editing: boolean
}

/** Whether a rectangle has an area to draw. */
const visible = (rect: Rect) => rect.width > 0 && rect.height > 0

/** Whether two rectangles are the same. */
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

/**
 * @description Where to draw everyone who is on sheet `sheetId`: their ranges' frames, their active cell's
 * frame and their name tag, in the grid's coordinates. Peers elsewhere (another tab, no place, a malformed
 * one) get no mark; ranges out of sight (hidden rows or columns, past the grid's end) are left out.
 * @param peers - everyone else in the note (`peersOf`)
 * @param sheetId - the tab shown
 * @param grid - the grid's coordinate helpers
 */
export function peerMarks(peers: readonly Peer[], sheetId: string, grid: PeerGrid): PeerMark[] {
	const marks: PeerMark[] = []
	for (const peer of peers) {
		const place = sheetPlaceOf(peer.place)
		if (!place || place.sheet !== sheetId) continue

		const activeRect = grid.rectOf(grid.extentOf({ row: place.row, col: place.col }))
		const active = visible(activeRect) ? activeRect : null
		const ranges = place.ranges
			.map((range) => grid.rectOf({ start: { row: range.r1, col: range.c1 }, end: { row: range.r2, col: range.c2 } }))
			.filter((rect) => visible(rect) && !(active && sameRect(rect, active)))

		// Above the cell, as in Sheets; just inside its top edge when above would be under the column letters or frozen rows.
		const fitsAbove = active && active.y - tagHeight >= grid.visibleTop(place.row)
		const tag = active ? { right: active.x + active.width, top: fitsAbove ? active.y - tagHeight : active.y } : null

		marks.push({ key: String(peer.id), name: peer.name, color: peer.color, ink: isDarkPaper(peer.color) ? '#ffffff' : '#000000', ranges, active, tag, editing: place.editing })
	}
	return marks
}

/** Someone on a tab other than the one shown, as its tab's dot shows them. */
export interface TabPeer {
	key: string
	name: string
	color: string
}

/**
 * @description The people on each tab other than the one shown, by sheet id, for the dots on the tabs.
 * Peers without a valid place are on no tab.
 * @param peers - everyone else in the note (`peersOf`)
 * @param shownSheet - the tab shown, whose peers are drawn on the grid instead
 */
export function tabPeers(peers: readonly Peer[], shownSheet: string): Map<string, TabPeer[]> {
	const bySheet = new Map<string, TabPeer[]>()
	for (const peer of peers) {
		const place = sheetPlaceOf(peer.place)
		if (!place || place.sheet === shownSheet) continue
		const list = bySheet.get(place.sheet) ?? []
		list.push({ key: String(peer.id), name: peer.name, color: peer.color })
		bySheet.set(place.sheet, list)
	}
	return bySheet
}

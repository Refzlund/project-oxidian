import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { parseRange, type CellRange } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Axis, headerHeight, rowHeaderWidth } from './layout'
import { maxPlaceRanges, peerMarks, placeOf, sheetPlaceOf, tabPeers, tagHeight, type PeerGrid, type SheetPlace } from './presence'
import type { Selection } from './selection'
import type { TypingPreview } from './typing-previews'
import type { Peer } from '../../shared/live-view'
import type { GridView as View } from './grid-view.svelte'
import type { SheetSession as Session } from './session.svelte'

/*
	Other people's places in a spreadsheet: what this person sends (`placeOf`), how a received place is
	checked, where a peer's frames and name tag go, and which tabs get dots. The pure decisions on a small
	hand-made grid, then the real `GridView` placing them with frozen rows, hidden rows and merged cells.
*/

/** A selection of `ranges` (A1 notation), the active cell at `active` (default: the last range's start). */
function selectionOf(ranges: string[], active?: string): Selection {
	const parsed = ranges.map((r) => parseRange(r)!)
	const at = active ? parseRange(active)!.start : parsed[parsed.length - 1].start
	return { ranges: parsed, active: at, focus: parsed[parsed.length - 1].end }
}

/** A peer on `sheet` with `ranges` selected (A1 notation) and the active cell at `active`. */
function peerOn(id: number, sheet: string, ranges: string[], active: string, extra: Partial<SheetPlace> = {}): Peer {
	const place = placeOf({ sheetId: sheet, selection: selectionOf(ranges, active), editing: null })
	return { id, name: `Peer ${id}`, color: '#3949ab', place: { ...place, ...extra } }
}

describe('the place this person sends (placeOf)', () => {
	test('the tab shown, every selected range as 0-based rows and columns, and the active cell', () => {
		const place = placeOf({ sheetId: 's2', selection: selectionOf(['A1:B2', 'D4'], 'D4'), editing: null })
		expect(place).toEqual({ kind: 'sheet', sheet: 's2', ranges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }, { r1: 3, c1: 3, r2: 3, c2: 3 }], row: 3, col: 3, editing: false })
	})

	test('typing: editing is set; picking cells on another tab, the place stays on the cell being typed in', () => {
		const selection = selectionOf(['C3'])
		expect(placeOf({ sheetId: 's1', selection, editing: { sheetId: 's1', row: 2, col: 2 } }).editing).toBe(true)
		// (The formula picks on s2; the change lands in s1!B5.)
		expect(placeOf({ sheetId: 's2', selection, editing: { sheetId: 's1', row: 4, col: 1 } })).toEqual({ kind: 'sheet', sheet: 's1', ranges: [{ r1: 4, c1: 1, r2: 4, c2: 1 }], row: 4, col: 1, editing: true })
	})

	test('at most the latest few ranges go out, the current one among them', () => {
		const many = Array.from({ length: maxPlaceRanges + 5 }, (_, i) => `A${i + 1}`)
		const place = placeOf({ sheetId: 's1', selection: selectionOf(many), editing: null })
		expect(place.ranges).toHaveLength(maxPlaceRanges)
		expect(place.ranges.at(-1)).toEqual({ r1: maxPlaceRanges + 4, c1: 0, r2: maxPlaceRanges + 4, c2: 0 })
	})
})

describe('a place received from another device (sheetPlaceOf)', () => {
	test('a good place reads back as it was sent; corners out of order are put in order', () => {
		const sent = placeOf({ sheetId: 's1', selection: selectionOf(['B2:C4']), editing: null })
		expect(sheetPlaceOf(JSON.parse(JSON.stringify(sent)))).toEqual(sent)
		expect(sheetPlaceOf({ ...sent, ranges: [{ r1: 4, c1: 3, r2: 1, c2: 0 }] })?.ranges).toEqual([{ r1: 1, c1: 0, r2: 4, c2: 3 }])
	})

	test('malformed places are not drawn; malformed ranges are left out', () => {
		expect(sheetPlaceOf(null)).toBeNull()
		expect(sheetPlaceOf({ kind: 'drawing', x: 1, y: 2, selected: [] })).toBeNull()
		expect(sheetPlaceOf({ kind: 'sheet', sheet: 's1', ranges: [], row: -1, col: 0 })).toBeNull()
		expect(sheetPlaceOf({ kind: 'sheet', sheet: 's1', ranges: [], row: 1.5, col: 0 })).toBeNull()
		expect(sheetPlaceOf({ kind: 'sheet', sheet: '', ranges: [], row: 0, col: 0 })).toBeNull()
		const place = sheetPlaceOf({ kind: 'sheet', sheet: 's1', ranges: [{ r1: 0, c1: 0, r2: 'x', c2: 0 }, { r1: 0, c1: 0, r2: 1e9, c2: 0 }, null, { r1: 2, c1: 2, r2: 2, c2: 2 }], row: 2, col: 2, editing: 'yes' })
		expect(place).toEqual({ kind: 'sheet', sheet: 's1', ranges: [{ r1: 2, c1: 2, r2: 2, c2: 2 }], row: 2, col: 2, editing: false })
	})
})

/** A grid of 30×10 cells, 100×24 px, in the panes' coordinates; row 4 hidden, B7:C8 merged, `frozen` rows, scrolled `scroll` px down. */
function smallGrid(frozen = 0, scroll = 0): PeerGrid {
	const rows = new Axis(30, (r) => (r === 4 ? 0 : 24))
	const cols = new Axis(10, () => 100)
	const merge = parseRange('B7:C8')!
	return {
		rectOf: (range: CellRange) => ({
			x: rowHeaderWidth + cols.start(range.start.col),
			y: headerHeight + rows.start(range.start.row),
			width: cols.end(Math.min(range.end.col, cols.count - 1)) - cols.start(range.start.col),
			height: rows.end(Math.min(range.end.row, rows.count - 1)) - rows.start(range.start.row)
		}),
		extentOf: (at) => (at.row >= merge.start.row && at.row <= merge.end.row && at.col >= merge.start.col && at.col <= merge.end.col ? merge : { start: at, end: at }),
		visibleTop: (row) => headerHeight + (row < frozen ? 0 : rows.start(frozen) + scroll)
	}
}

describe("where a peer's marks go (peerMarks)", () => {
	test('a frame round each range, a stronger one round the active cell, the tag above its top-right corner', () => {
		const [mark] = peerMarks([peerOn(7, 's1', ['A2:B3', 'D10'], 'D10')], 's1', smallGrid())
		expect(mark.key).toBe('7')
		expect(mark.ranges).toEqual([{ x: rowHeaderWidth, y: headerHeight + 24, width: 200, height: 48 }])
		// (Row 4 is hidden: row 9 starts 8 rows down.)
		expect(mark.active).toEqual({ x: rowHeaderWidth + 300, y: headerHeight + 8 * 24, width: 100, height: 24 })
		expect(mark.tag).toEqual({ right: rowHeaderWidth + 400, top: headerHeight + 8 * 24 - tagHeight })
		// (Dark indigo: white text reads better on it; pale yellow: black.)
		expect(mark.ink).toBe('#ffffff')
		expect(peerMarks([{ ...peerOn(1, 's1', ['A1'], 'A1'), color: '#ffee58' }], 's1', smallGrid())[0].ink).toBe('#000000')
	})

	test('a range that is just the active cell gets no second frame', () => {
		expect(peerMarks([peerOn(1, 's1', ['C3'], 'C3')], 's1', smallGrid())[0].ranges).toEqual([])
	})

	test('an active cell in a merge is framed with the whole merge', () => {
		const [mark] = peerMarks([peerOn(1, 's1', ['B7:C8'], 'B7')], 's1', smallGrid())
		expect(mark.active).toEqual({ x: rowHeaderWidth + 100, y: headerHeight + 5 * 24, width: 200, height: 48 })
	})

	test('in a hidden row: no frame and no tag, but the person is still listed', () => {
		const [mark] = peerMarks([peerOn(1, 's1', ['A5'], 'A5')], 's1', smallGrid())
		expect([mark.active, mark.tag, mark.ranges]).toEqual([null, null, []])
	})

	test('the tag goes inside the cell where above would be under the column letters or the frozen rows', () => {
		// Row 1: no room above it.
		expect(peerMarks([peerOn(1, 's1', ['B1'], 'B1')], 's1', smallGrid())[0].tag?.top).toBe(headerHeight)
		// Row 6 with two frozen rows and the sheet scrolled three rows down: right under the frozen rows.
		const top = headerHeight + 4 * 24
		expect(peerMarks([peerOn(1, 's1', ['B6'], 'B6')], 's1', smallGrid(2, 3 * 24))[0].tag?.top).toBe(top)
		// The same cell unscrolled has room above it.
		expect(peerMarks([peerOn(1, 's1', ['B6'], 'B6')], 's1', smallGrid(2, 0))[0].tag?.top).toBe(top - tagHeight)
	})

	test('only peers on the tab shown, with a valid place', () => {
		const peers = [peerOn(1, 's2', ['A1'], 'A1'), { id: 2, name: 'No place', color: '#888888', place: null }, { id: 3, name: 'Bad', color: '#888888', place: { kind: 'sheet' } as never }, peerOn(4, 's1', ['A1'], 'A1')]
		expect(peerMarks(peers, 's1', smallGrid()).map((m) => m.key)).toEqual(['4'])
	})
})

describe('dots on the tabs (tabPeers)', () => {
	test('each peer on a tab other than the one shown, by sheet; none for the tab shown or without a place', () => {
		const peers = [peerOn(1, 's2', ['A1'], 'A1'), peerOn(2, 's3', ['A1'], 'A1'), peerOn(3, 's2', ['B2'], 'B2'), peerOn(4, 's1', ['A1'], 'A1'), { id: 5, name: 'Away', color: '#888888', place: null }]
		const away = tabPeers(peers, 's1')
		expect([...away.keys()].sort()).toEqual(['s2', 's3'])
		expect(away.get('s2')).toEqual([
			{ key: '1', name: 'Peer 1', color: '#3949ab' },
			{ key: '3', name: 'Peer 3', color: '#3949ab' }
		])
	})
})

/*
	The real grid placing them: `GridView.peerMarks` with the tab's own layout (frozen rows, a hidden row,
	a merge), so a peer's frame lands exactly on the outline the grid would draw for the same cells.
*/
describe("the grid's view placing other people (GridView.peerMarks, typingMarks)", () => {
	let runes: CompiledRunes
	let GridView: new (session: Session, options?: { peers?: () => readonly Peer[]; typing?: () => readonly TypingPreview[]; readonly?: boolean }) => View
	let SheetSession: new (host: unknown) => Session
	let svelte: { effect_root(fn: () => void): () => void; flush(): void }

	beforeAll(async () => {
		runes = await compileRunes(import.meta.dir, ['grid-view', 'floating-charts', 'session', 'markdown-cells'])
		GridView = (await runes.load<{ GridView: typeof GridView }>('grid-view')).GridView
		SheetSession = (await runes.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
		svelte = await import(Bun.resolveSync('svelte/internal/client', import.meta.dir))
	})
	afterAll(() => runes.remove())

	/** A session on a tab with two frozen rows, row 4 hidden and B7:C8 merged. */
	function sessionWithLayout(): Session {
		const spreadsheet = spreadsheetWith({ A1: 'x' }, ['Other'])
		spreadsheet.sheets[0] = { ...spreadsheet.sheets[0], frozenRows: 2, hiddenRows: [4], merges: ['B7:C8'] }
		const session = new SheetSession({ openLink() {}, notify() {} })
		session.load(spreadsheet, true)
		return session
	}

	test("a peer's frames are where the grid's own outlines for those cells are; none read-only or for other tabs", () => {
		const session = sessionWithLayout()
		const peers: Peer[] = [peerOn(1, 's1', ['A2:B3', 'B7:C8'], 'B7'), peerOn(2, 's2', ['A1'], 'A1')]
		let view!: View
		let readonlyView!: View
		const stop = svelte.effect_root(() => {
			view = new GridView(session, { peers: () => peers })
			readonlyView = new GridView(session, { peers: () => peers, readonly: true })
		})
		expect(view.peerMarks.map((m) => m.key)).toEqual(['1'])
		const [mark] = view.peerMarks
		expect(mark.ranges).toEqual([view.rectOf(parseRange('A2:B3')!)])
		expect(mark.active).toEqual(view.rectOf(parseRange('B7:C8')!))
		// (Row 4 hidden: B7 starts five rows of 24 px down.)
		expect(mark.active?.y).toBe(headerHeight + 5 * 24)
		expect(mark.tag?.top).toBe(mark.active!.y - tagHeight)

		// Scrolled so B7 sits right under the frozen rows: the tag moves inside it.
		view.scroll = { top: 3 * 24, left: 0 }
		svelte.flush()
		expect(view.peerMarks[0].tag?.top).toBe(mark.active!.y)

		expect(readonlyView.peerMarks).toEqual([])
		stop()
	})

	test("what others type is drawn over its cell, a merge whole; not in a hidden row, on another tab, read-only, or in the cell typed in here", () => {
		const session = sessionWithLayout()
		const typed = (sheet: string, cell: string, text: string): TypingPreview => {
			const { row, col } = parseRange(cell)!.start
			return { key: `${sheet}!${cell}`, name: 'Arthur', color: '#3949ab', sheet, row, col, text, long: false }
		}
		const typing = [typed('s1', 'A3', 'hel'), typed('s1', 'B7', '=SUM('), typed('s1', 'A5', 'hidden'), typed('s2', 'A3', 'else')]
		let view!: View
		let readonlyView!: View
		const stop = svelte.effect_root(() => {
			view = new GridView(session, { typing: () => typing })
			readonlyView = new GridView(session, { typing: () => typing, readonly: true })
		})
		expect(view.typingMarks).toEqual([
			{ key: 's1!A3', color: '#3949ab', text: 'hel', long: false, rect: view.rectOf(parseRange('A3')!) },
			{ key: 's1!B7', color: '#3949ab', text: '=SUM(', long: false, rect: view.rectOf(parseRange('B7:C8')!) }
		])
		expect(readonlyView.typingMarks).toEqual([])

		// The formula bar shows the active cell's; not while this person types, when it is theirs.
		expect(view.barTyping).toBeNull()
		session.select(parseRange('A3')!.start)
		expect(view.barTyping?.text).toBe('hel')
		session.startEdit({ text: 'mine' })
		expect(view.barTyping).toBeNull()
		expect(view.typingMarks.map((mark) => mark.key)).toEqual(['s1!B7'])
		session.cancelEdit()
		expect(view.typingMarks.map((mark) => mark.key)).toEqual(['s1!A3', 's1!B7'])

		// (Typing a formula here while picking cells on another tab, whose active cell someone types in.)
		session.startEdit({ text: '=' })
		session.showSheet('s2')
		expect(view.typingMarks.map((mark) => mark.key)).toEqual(['s2!A3'])
		expect(session.selection.active).toEqual({ row: 2, col: 0 })
		expect(view.barTyping).toBeNull()
		stop()
	})
})

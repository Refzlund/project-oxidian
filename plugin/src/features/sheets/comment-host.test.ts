/*
	`SheetComments` against stand-ins: a grid of 100×24 cells whose column widths can change, a session
	holding a spreadsheet, the comments UI recording what it was asked, and a write that applies the change
	to an in-memory note the way `SheetView.writeComments` does.
*/

import { describe, expect, test } from 'bun:test'
import { appendLines, applyEdits, readLines, removeLines } from '@oxidian/comments/section'
import { parseRange, type CellPosition, type CellRange } from './address'
import { SheetComments, type SheetCommentWrite } from './comment-host'
import { spreadsheetWith } from './engine/workbook-fixture'
import type { Draft } from '../comments/host'
import type { CellComment, Spreadsheet } from './model'

/** A note's comments section holding one thread with one message. */
const section = (thread: string) =>
	[
		'<!-- oxidian-comments',
		`{"type":"thread","id":"${thread}","by":"p1","name":"Ann","at":"2026-12-01T10:00:00Z"}`,
		`{"type":"message","id":"m${thread.slice(1)}","thread":"${thread}","by":"p1","name":"Ann","at":"2026-12-01T10:00:00Z","text":"Look"}`,
		'-->'
	].join('\n')

/** A host over a stand-in grid and view; `widths` are the columns' widths (default 100). */
function setUp(options: { comments?: Record<string, CellComment[]>; text?: string; refusal?: string | null; gate?: string | null; failWrites?: boolean } = {}) {
	const widths: Record<number, number> = {}
	const merges: CellRange[] = []
	const width = (c: number) => widths[c] ?? 100
	const start = (c: number) => Array.from({ length: c }, (_, i) => width(i)).reduce((a, b) => a + b, 0)
	const s = spreadsheetWith({ A1: '1' })
	for (const [cell, list] of Object.entries(options.comments ?? {})) s.cells.push({ sheet: 's1', cell, comments: list })
	const session = { spreadsheet: s as Spreadsheet, sheetId: 's1', commentTool: false, showSheet(id: string) { this.sheetId = id } }
	const grid = {
		scroll: { top: 0, left: 0 },
		scroller: null,
		revealed: [] as CellPosition[],
		get layout() {
			const mergeAt = new Map<string, CellRange>()
			for (const m of merges) for (let r = m.start.row; r <= m.end.row; r++) for (let c = m.start.col; c <= m.end.col; c++) mergeAt.set(`${r},${c}`, m)
			return { mergeAt }
		},
		rectOf: (range: CellRange) => ({ x: 46 + start(range.start.col), y: 24 + range.start.row * 24, width: start(range.end.col + 1) - start(range.start.col), height: (range.end.row - range.start.row + 1) * 24 }),
		reveal(at: CellPosition) {
			this.revealed.push(at)
		}
	}
	const asked = { drafts: [] as Draft[], toggles: 0, panels: 0 }
	const ui = {
		draft: (_host: unknown, draft: Draft) => void asked.drafts.push(draft),
		toggle: () => void asked.toggles++,
		shown: () => true,
		gate: () => options.gate ?? null
	}
	const note = { text: options.text ?? '', writes: [] as SheetCommentWrite[], notices: [] as string[] }
	const later: (() => void)[] = []
	let ids = 0
	const host = new SheetComments({
		ui: ui as never,
		session: session as never,
		layers: { content: {} as HTMLElement, pane: {} as HTMLElement },
		path: () => 'Budget.md',
		text: () => note.text,
		cannotWrite: () => options.refusal ?? null,
		write: async (change) => {
			if (options.failWrites) throw new Error('the disk is full')
			note.writes.push(change)
			if (change.cells) session.spreadsheet = change.cells(session.spreadsheet)
			note.text = applyEdits(note.text, change.section(note.text))
		},
		notify: (message) => void note.notices.push(message),
		makeId: () => `n${String(++ids).padStart(7, '0')}`,
		later: (task) => void later.push(task),
		openPanel: () => void asked.panels++
	})
	host.connect(grid as never)
	return { host, session, grid, widths, merges, asked, note, runLater: async () => { for (const task of later.splice(0)) task(); await Bun.sleep(0) } }
}

describe('anchors through resizes (mutant: anchors not read from the grid’s live sizes)', () => {
	test('a pin near the right edge stays that far from it as the column is widened, and is held inside as it shrinks', () => {
		const { host, widths } = setUp({ comments: { B2: [{ thread: 't1', x: ['right', -14], y: ['top', 6] }] } })
		expect(host.anchors()[0].at).toEqual({ x: 46 + 100 + 86, y: 54 })
		widths[1] = 250
		expect(host.anchors()[0].at).toEqual({ x: 46 + 100 + 236, y: 54 })
		widths[1] = 10
		expect(host.anchors()[0].at).toEqual({ x: 46 + 100, y: 54 })
		// A column to its left widened: the pin moves with its cell.
		widths[0] = 200
		widths[1] = 100
		expect(host.anchors()[0].at).toEqual({ x: 46 + 200 + 86, y: 54 })
	})

	test('a hidden column makes its comments offscreen', () => {
		const { host, widths } = setUp({ comments: { B2: [{ thread: 't1' }] } })
		widths[1] = 0
		expect(host.anchors()[0].offscreen).toBe(true)
	})
})

describe('placing a comment (mutant: the point stored from the wrong corner, or merged cells not anchored to their top-left)', () => {
	test('a point in a cell opens a draft holding its nearest edges; nothing is written yet', () => {
		const { host, asked, note } = setUp()
		host.commentAt({ row: 1, col: 1 }, { x: 90, y: 4 })
		expect(asked.drafts).toHaveLength(1)
		expect(asked.drafts[0].spot).toEqual({ sheet: 's1', cell: 'B2', x: ['right', -10], y: ['top', 4] })
		expect(asked.drafts[0].at).toEqual({ x: 46 + 190, y: 52 })
		expect(note.writes).toEqual([])
	})

	test('the "Add comment" button\'s right-click opens the comments panel through the place (mutant: nothing opens)', () => {
		const { host, asked } = setUp()
		host.openPanel()
		expect(asked.panels).toBe(1)
	})

	test('placing a draft puts the Comment tool down, so the next click selects again (mutant: the tool stays armed)', () => {
		const { host, asked, session } = setUp()
		session.commentTool = true
		host.commentAt({ row: 1, col: 1 }, { x: 90, y: 4 })
		expect(asked.drafts).toHaveLength(1)
		expect(session.commentTool).toBe(false)
	})

	test('on the whole cell: no edges, pointed at the top-right corner', () => {
		const { host, asked } = setUp()
		host.commentAt({ row: 0, col: 0 }, null)
		expect(asked.drafts[0].spot).toEqual({ sheet: 's1', cell: 'A1' })
		expect(asked.drafts[0].at).toEqual({ x: 146, y: 24 })
	})

	test('a covered cell of a merge places it on the merge’s top-left cell, measured on the whole merge', () => {
		const { host, merges, asked } = setUp()
		merges.push(parseRange('A1:B2')!)
		host.commentAt({ row: 1, col: 1 }, { x: 150, y: 40 })
		expect(asked.drafts[0].spot).toEqual({ sheet: 's1', cell: 'A1', x: ['right', -50], y: ['bottom', -8] })
	})

	test('sending it writes the thread’s lines and its anchor on the cell together', async () => {
		const { host, asked, note, session } = setUp()
		host.commentAt({ row: 1, col: 1 }, { x: 90, y: 4 })
		await host.write({ section: () => [], anchor: { kind: 'add', thread: 'tnew0001', draft: asked.drafts[0] }, undoable: true })
		expect(note.writes).toHaveLength(1)
		expect(session.spreadsheet.cells.find((c) => c.cell === 'B2')?.comments).toEqual([{ thread: 'tnew0001', x: ['right', -10], y: ['top', 4] }])
	})

	test('"Place again" takes the next pick instead of opening a draft, and moves the thread there', async () => {
		const { host, asked, session } = setUp({ comments: { A1: [{ thread: 'told0001' }] } })
		const picked = host.pick()
		expect(session.commentTool).toBe(true)
		host.commentAt({ row: 2, col: 2 }, null)
		const draft = (await picked)!
		expect(asked.drafts).toEqual([])
		expect(session.commentTool).toBe(false)
		await host.write({ section: () => [], anchor: { kind: 'add', thread: 'told0001', draft }, undoable: true })
		const placed = session.spreadsheet.cells.filter((c) => c.comments?.length).map((c) => [c.cell, c.comments!.map((x) => x.thread)])
		expect(placed).toEqual([['C3', ['told0001']]])
	})

	test('cancelling "Place again" answers null', async () => {
		const { host } = setUp()
		const picked = host.pick()
		host.cancelPick()
		expect(await picked).toBeNull()
	})

	test('deleting a thread takes its anchor off the cell', async () => {
		const { host, session } = setUp({ comments: { B2: [{ thread: 'tdel0001' }] } })
		await host.write({ section: () => [], anchor: { kind: 'remove', thread: 'tdel0001' }, undoable: true })
		expect(session.spreadsheet.cells.some((c) => c.comments?.length)).toBe(false)
	})
})

describe('copying threads for pasted cells (mutant: lines not written, written per copy, or copies made when comments can’t be written)', () => {
	test('answers new ids at once and writes all their lines in one later write', async () => {
		const { host, note, runLater } = setUp({ text: `Note\n\n${section('t0000001')}\n` })
		const first = host.copyThread('t0000001')!
		const second = host.copyThread('t0000001')!
		expect(first).not.toBeNull()
		expect(second).not.toBe(first)
		expect(note.writes).toHaveLength(0)
		await runLater()
		expect(note.writes).toHaveLength(1)
		expect(note.writes[0].cells).toBeUndefined()
		const threads = readLines(note.text).filter((line) => line.type === 'thread').map((line) => line.id)
		expect(threads).toEqual(['t0000001', first, second])
		const messages = readLines(note.text).filter((line) => line.type === 'message')
		expect(messages.map((m) => (m as { thread: string }).thread)).toEqual(['t0000001', first, second])
		expect(new Set(messages.map((m) => m.id)).size).toBe(3)
	})

	test('refuses a thread whose lines the note doesn’t hold', () => {
		const { host } = setUp({ text: section('t0000001') })
		expect(host.copyThread('tmissing')).toBeNull()
	})

	test('refuses while the note can’t take comments, or the build gate holds them back', () => {
		expect(setUp({ text: section('t0000001'), refusal: 'unclosed' }).host.copyThread('t0000001')).toBeNull()
		expect(setUp({ text: section('t0000001'), gate: 'Waiting for 1 device to update' }).host.copyThread('t0000001')).toBeNull()
	})

	test('lines that fail to save: the user is told, not only the console (mutant: the failure only logged)', async () => {
		const { host, note, runLater } = setUp({ text: section('t0000001'), failWrites: true })
		const error = console.error
		console.error = () => {}
		try {
			expect(host.copyThread('t0000001')).not.toBeNull()
			await runLater()
		} finally {
			console.error = error
		}
		expect(note.notices).toHaveLength(1)
		expect(note.notices[0]).toContain("Couldn't copy the comments")
		expect(note.notices[0]).toContain('the disk is full')
	})
})

describe('revealing a thread', () => {
	test('shows its tab and scrolls to its cell; a thread on no cell is not revealed', async () => {
		const { host, session, grid } = setUp()
		session.spreadsheet = { ...session.spreadsheet, cells: [...session.spreadsheet.cells, { sheet: 's2', cell: 'C4', comments: [{ thread: 'there001' }] }] }
		expect(await host.reveal('there001')).toBe(true)
		expect(session.sheetId).toBe('s2')
		expect(grid.revealed).toEqual([{ row: 3, col: 2 }])
		expect(await host.reveal('nowhere1')).toBe(false)
	})
})

/*
	The layers take no presses themselves (happy-dom never hit-tests, so the rules are read from `styles.css`):
	the cards' layer covers the whole sheet view or block, above the cells and the in-place pencil.
*/
describe('the comment layers let presses through to the sheet (mutant: a layer over the sheet taking every press)', () => {
	/** The declarations of the rule whose selector is exactly `selector`, whitespace folded. */
	async function rule(selector: string): Promise<string> {
		const css = (await Bun.file(new URL('../../../styles.css', import.meta.url)).text()).replace(/\s+/g, ' ')
		const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		const found = new RegExp(`(?:^|[}/] )${escaped} \\{([^}]*)\\}`).exec(css)
		if (!found) throw new Error(`no rule for ${selector}`)
		return found[1]
	}

	test('the cards’ layer over the view and blocks takes no presses; the pop-overs take their own', async () => {
		expect(await rule('.oxidian-sheet-comments-pane')).toContain('pointer-events: none;')
		expect(await rule('.oxidian-comments-popover')).toContain('pointer-events: auto;')
	})

	test('the pins’ layer over the cells takes no presses; its pins and cell triangles do', async () => {
		expect(await rule('.oxidian-sheet-comment-layer')).toContain('pointer-events: none;')
		expect(await rule('.oxidian-sheet-comment-layer .oxidian-comments-pin')).toContain('pointer-events: auto;')
	})

	test('a drawing’s overlay is the same: no presses on the layer, its pins take their own', async () => {
		expect(await rule('.oxidian-drawing-overlay')).toContain('pointer-events: none;')
		expect(await rule('.oxidian-drawing-overlay .oxidian-comments-pin')).toContain('pointer-events: auto;')
	})
})

/*
	A thread's lines follow its anchor through the sheet's own undo and redo (`drawings/thread-undo.ts`): the
	session tells `travelled` after an undo or redo, and `anchorsTaken` after an edit taking anchors away.
*/
describe('undo and redo of a thread made or deleted here (mutant: only the cell’s anchor is undone)', () => {
	const draftOn = (cell: string) => ({ at: { x: 0, y: 0 }, spot: { sheet: 's1', cell } })
	/** The ids of the lines in the note. */
	const ids = (text: string) => readLines(text).map((line) => line.id)
	/** The lines of a new thread `t0000002` by `p1`. */
	const newThread = (text: string) => [appendLines(text, readLines(section('t0000002')))]

	/** A host whose note holds `t0000001`, with `t0000002` just started on B2 here. */
	async function started() {
		const made = setUp({ text: `Note\n\n${section('t0000001')}\n` })
		await made.host.write({ section: newThread, anchor: { kind: 'add', thread: 't0000002', draft: draftOn('B2') }, undoable: true })
		return made
	}

	test('undoing a new comment takes its lines away too; redoing it puts them back', async () => {
		const { host, note } = await started()
		expect(host.following).toBe(true)
		host.travelled(['t0000002'], [])
		await Bun.sleep(0)
		expect(ids(note.text)).toEqual(['t0000001', 'm0000001'])
		host.travelled([], ['t0000002'])
		await Bun.sleep(0)
		expect(ids(note.text)).toEqual(['t0000001', 'm0000001', 't0000002', 'm0000002'])
	})

	test('one someone else replied to stays, detached, with their reply', async () => {
		const { host, note } = await started()
		const theirs = { type: 'message' as const, id: 'mtheirs1', thread: 't0000002', by: 'p2', name: 'Bo', at: '2026-12-01T10:05:00Z', text: 'Mine too' }
		note.text = applyEdits(note.text, [appendLines(note.text, [theirs])])
		host.travelled(['t0000002'], [])
		await Bun.sleep(0)
		expect(ids(note.text)).toEqual(['t0000001', 'm0000001', 't0000002', 'm0000002', 'mtheirs1'])
	})

	test('undoing Delete thread brings its messages back with its anchor', async () => {
		const { host, note } = setUp({ text: `Note\n\n${section('t0000001')}\n`, comments: { B2: [{ thread: 't0000001' }] } })
		await host.write({ section: (text) => removeLines(text, ['t0000001', 'm0000001']), anchor: { kind: 'remove', thread: 't0000001' }, undoable: true })
		expect(ids(note.text)).toEqual([])
		host.travelled([], ['t0000001'])
		await Bun.sleep(0)
		expect(ids(note.text)).toEqual(['t0000001', 'm0000001'])
	})

	test('an anchor taken away by an edit (its cell cleared) leaves the thread to undo alone', async () => {
		const { host, note } = await started()
		host.anchorsTaken(['t0000002'])
		host.travelled([], ['t0000002'])
		host.travelled(['t0000002'], [])
		await Bun.sleep(0)
		expect(ids(note.text)).toEqual(['t0000001', 'm0000001', 't0000002', 'm0000002'])
		expect(host.following).toBe(false)
	})
})

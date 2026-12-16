import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { formatCell, parseRange } from './address'
import { clearSelection, copySelection, deleteSelectedLines, fillSelection, fillTyped, insertRows, pasteData, renameTab } from './commands'
import { cellAt } from './edit'
import { relativeFormula } from './engine/refs'
import { spreadsheetWith } from './engine/workbook-fixture'
import { parseSheet, serializeSheet } from './format'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'
import type { LiveLink } from '../../shared/live-view'
import type { SheetSession as Session } from './session.svelte'

/*
	The real `SheetSession`, compiled for bun: its runes only run once Svelte's compiler has turned them
	into its runtime's calls, which bun's own loader doesn't do. The session module (and the one rune module
	it imports) is compiled into a scratch folder with every import made absolute, so the rest of the
	plugin's modules are the very ones the other tests load.

	→ NOTE: other test files stand a fake in for `./session.svelte` (`mock.module`); this copy has its own
	  path, so it is never the fake, whichever file runs first.
*/

const here = import.meta.dir
const runeModules = ['session', 'markdown-cells']

/** A rune module compiled to plain JavaScript, its imports pointing at absolute paths. */
async function compiled(name: string): Promise<string> {
	const source = await Bun.file(join(here, `${name}.svelte.ts`)).text()
	const javascript = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
	const code = compileModule(javascript, { filename: `${name}.svelte.js`, generate: 'client' }).js.code
	return code.replace(/from\s*["']([^"']+)["']/g, (_, specifier: string) => {
		const rune = runeModules.find((other) => specifier === `./${other}.svelte`)
		if (rune) return `from './${rune}.svelte.js'`
		const path = specifier.startsWith('.') ? join(here, specifier) : Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path.replace(/\\/g, '/'))}`
	})
}

let SheetSession: typeof Session
let folder = ''

beforeAll(async () => {
	folder = mkdtempSync(join(tmpdir(), 'oxidian-session-'))
	for (const name of runeModules) await Bun.write(join(folder, `${name}.svelte.js`), await compiled(name))
	SheetSession = (await import(join(folder, 'session.svelte.js'))).SheetSession
})

afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** A real session on a spreadsheet, its active cell at `cell`. */
function sessionOn(spreadsheet: Spreadsheet, cell: string): Session {
	const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof Session>[0])
	session.load(spreadsheet, true)
	session.select(parseRange(cell)!.start)
	return session
}

const inputAt = (session: Session, cell: string) => cellAt(session.spreadsheet, 's1', parseRange(cell)!.start)?.input

describe('what a cell draws, for fitting a column or row to it', () => {
	test('a named cell draws what is written (and its answer), not its value; others their value', () => {
		const session = sessionOn(spreadsheetWith({ A1: '$total = 2+3', A2: '**$asks = 2+3 =**', A3: '=2+3', A4: '{{$set = 2+3}}' }), 'A1')
		expect(['A1', 'A2', 'A3', 'A4'].map((cell) => session.drawn(parseRange(cell)!.start.row, 0))).toEqual(['$total = 2+3', '$asks = 2+3 = 5', '5', '5'])
		expect(session.shown(0, 0)).toBe('5')
	})

	test('typed maths shows, draws and copies as written, while its value is its number', () => {
		const session = sessionOn(spreadsheetWith({ A1: '$\\frac12$', B1: '=A1*2' }), 'A1')
		expect(session.value(0, 0)).toBe(0.5)
		expect([session.shown(0, 0), session.drawn(0, 0), session.shown(0, 1)]).toEqual(['$\\frac12$', '$\\frac12$', '1'])
		session.extendSelection(parseRange('B1')!.start)
		expect(copySelection(session, false).text).toBe('$\\frac12$\t1')
	})
})

describe('typing in a cell with Markdown emphasis (the real session)', () => {
	test('opened on its input (F2, Enter), the caret is inside the emphasis, at the end of the formula', () => {
		const session = sessionOn(spreadsheetWith({ A1: '1', B1: '**=SUM(A1:A3)**' }), 'B1')
		session.startEdit()
		expect(session.editing?.text).toBe('**=SUM(A1:A3)**')
		expect(session.editing?.caret).toBe('**=SUM(A1:A3)'.length)
	})

	test('typed over, the new value keeps the emphasis; opened and changed, the text is written as it stands', () => {
		const session = sessionOn(spreadsheetWith({ C1: '**5**', C2: '**6**' }), 'C1')
		session.startEdit({ text: '7' })
		session.commitEdit(null)
		expect(inputAt(session, 'C1')).toBe('**7**')

		session.select(parseRange('C2')!.start)
		session.startEdit()
		session.updateEdit('8', 1)
		session.commitEdit(null)
		expect(inputAt(session, 'C2')).toBe('8')
	})

	test('Ctrl/Cmd+Enter after opening a cell: that cell takes the text as written, the others keep their emphasis', () => {
		const session = sessionOn(spreadsheetWith({ C1: '**5**', C2: '*6*' }), 'C1')
		const both = parseRange('C1:C2')!
		session.selection = { ranges: [both], active: both.start, focus: both.end }
		session.startEdit()
		session.updateEdit('9', 1)
		session.commitToSelection(fillTyped)
		expect([inputAt(session, 'C1'), inputAt(session, 'C2')]).toEqual(['9', '*9*'])
	})
})

describe('outside values', () => {
	/** A session whose outside variables answer nothing, `bad` being assigned (an error) and every other name unknown. */
	const withOutside = (cells: Record<string, string>) => {
		const external = { variable: () => undefined, isUnknown: (name: string) => name !== 'bad', reference: () => null }
		const session = new SheetSession({ openLink() {}, notify() {}, external } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells), true)
		return session
	}

	test('which names are unknown comes from the host: an assigned error stays an error to a symbolic function', () => {
		const session = withOutside({ A1: '=SIMPLIFY($bad*$x)', A2: '=SIMPLIFY($x)' })
		expect(session.workbook.value('s1', 0, 0)).toEqual({ error: '#NAME?', message: "Unknown variable: '$bad'." })
		// An unknown goes to the maths engine (none runs in this test, so the answer is #N/A).
		expect(session.workbook.value('s1', 1, 0)).toMatchObject({ error: '#N/A', message: 'The maths engine isn’t running.' })
		// A plot's copy reads the same outside values.
		expect(session.copyWorkbook().value('s1', 0, 0)).toEqual({ error: '#NAME?', message: "Unknown variable: '$bad'." })
	})
})

/*
	The cells' comment anchors through undo and redo: the session tells its comments host which threads'
	anchors an undo or redo takes away or brings back (`travelled`), and which an ordinary edit takes away
	(`anchorsTaken`), so a thread's lines can follow its anchor (`drawings/thread-undo.ts`).
*/
describe('comment anchors through undo and redo (mutant: the comments never told)', () => {
	/** A real session whose comments host records what it was told. */
	function withComments() {
		const told: string[] = []
		const comments = {
			following: true,
			travelled: (gone: readonly string[], back: readonly string[]) => void told.push(`travelled -${gone.join(',')} +${back.join(',')}`),
			anchorsTaken: (threads: readonly string[]) => void told.push(`taken ${threads.join(',')}`)
		}
		const session = new SheetSession({ openLink() {}, notify() {}, comments } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: '1' }), true)
		return { session, comments, told }
	}
	const withThread = (spreadsheet: Spreadsheet, thread: string): Spreadsheet => ({ ...spreadsheet, cells: [...spreadsheet.cells, { sheet: 's1', cell: 'B2', comments: [{ thread }] }] })
	const withoutThreads = (spreadsheet: Spreadsheet): Spreadsheet => ({ ...spreadsheet, cells: spreadsheet.cells.filter((cell) => !cell.comments) })

	test('undoing a comment’s anchor takes it away; redoing brings it back', () => {
		const { session, told } = withComments()
		session.apply((s) => withThread(s, 't0000001'))
		session.undo()
		session.redo()
		expect(told).toEqual(['travelled -t0000001 +', 'travelled - +t0000001'])
	})

	test('an edit taking an anchor away says so; one that doesn’t, nothing', () => {
		const { session, told } = withComments()
		session.apply((s) => withThread(s, 't0000001'))
		session.apply((s) => s)
		session.apply((s) => withoutThreads(s))
		expect(told).toEqual(['taken t0000001'])
	})

	test('while no thread follows its anchor, nothing is worked out or told', () => {
		const { session, comments, told } = withComments()
		comments.following = false
		session.apply((s) => withThread(s, 't0000001'))
		session.undo()
		session.apply((s) => withoutThreads(withThread(s, 't0000002')))
		expect(told).toEqual([])
	})
})

describe('the Comment tool and the Comments setting', () => {
	test('armed, then comments turned off: no longer armed (its button is hidden); never armed while off', () => {
		const session = new SheetSession({ openLink() {}, notify() {}, comments: {} } as unknown as ConstructorParameters<typeof Session>[0])
		session.options = { ...session.options, comments: true }
		session.commentTool = true
		expect(session.commentTool).toBe(true)
		session.options = { ...session.options, comments: false }
		expect(session.commentTool).toBe(false)
		session.commentTool = true
		expect(session.commentTool).toBe(false)
	})
})

/*
	Another device's change arriving while this person works (`SheetView.#takeIn` → `load(next, false)`): the
	spreadsheet as read from the note's text, so every cell is a fresh object, also those this device wrote.
*/
describe('a change from another device arriving while working (the real session)', () => {
	/**
	 * The spreadsheet as another device sends it: this one's, written to text and read back, with `cells` set
	 * (an input, or null to empty it).
	 */
	function arriving(session: Session, cells: Record<string, string | null>, change: (s: Spreadsheet) => Spreadsheet = (s) => s): Spreadsheet {
		const read = parseSheet(serializeSheet(change(session.spreadsheet)))
		const keys = new Set(Object.keys(cells))
		const kept = read.cells.filter((cell) => !keys.has(cell.cell))
		const added = Object.entries(cells).flatMap(([cell, input]) => (input === null ? [] : [{ sheet: 's1', cell, input }]))
		return { ...read, cells: [...kept, ...added] }
	}

	test('typed over: the draft stays while their change comes in, and wins on its cell when committed', () => {
		// (A row their change leaves alone: with every filled row changed there'd be no telling whether rows moved.)
		const session = sessionOn(spreadsheetWith({ A1: 'title', B2: 'old', C3: '1' }), 'B2')
		session.startEdit({ text: 'mine' })
		session.load(arriving(session, { B2: 'theirs', C3: '2' }), false)
		expect(session.editing?.text).toBe('mine')
		expect([inputAt(session, 'B2'), inputAt(session, 'C3')]).toEqual(['theirs', '2'])
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'C3')]).toEqual(['mine', '2'])
	})

	test('opened on the cell (F2) and changed: the draft wins over their change to it; left unchanged, theirs stays', () => {
		const session = sessionOn(spreadsheetWith({ B2: '5', B3: '5' }), 'B2')
		session.startEdit()
		session.updateEdit('6', 1)
		session.load(arriving(session, { B2: '7' }), false)
		session.commitEdit(null)
		expect(inputAt(session, 'B2')).toBe('6')

		// (Nothing typed: nothing of this person's to keep, and writing the old text would undo theirs.)
		session.select(parseRange('B3')!.start)
		session.startEdit()
		session.load(arriving(session, { B3: '8' }), false)
		session.commitEdit(null)
		expect(inputAt(session, 'B3')).toBe('8')
	})

	test('undo and redo still step through this person\'s own changes, keeping theirs', () => {
		const session = sessionOn(spreadsheetWith({ C1: '1' }), 'A1')
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		// (A1 comes back from the note's text too, a fresh object: still this person's change, still undone.)
		session.load(arriving(session, { B1: 'theirs', C1: '2' }), false)
		expect(session.history.canUndo).toBe(true)
		session.undo()
		expect([inputAt(session, 'A1'), inputAt(session, 'B1'), inputAt(session, 'C1')]).toEqual([undefined, 'theirs', '2'])
		session.redo()
		expect([inputAt(session, 'A1'), inputAt(session, 'B1'), inputAt(session, 'C1')]).toEqual(['5', 'theirs', '2'])
	})

	test('undo never writes over a cell someone else changed since, even one this person had changed', () => {
		const session = sessionOn(spreadsheetWith({}), 'A1')
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		session.select(parseRange('A2')!.start)
		session.startEdit({ text: '6' })
		session.commitEdit(null)
		session.load(arriving(session, { A1: '7' }), false)
		session.undo()
		session.undo()
		expect([inputAt(session, 'A1'), inputAt(session, 'A2')]).toEqual(['7', undefined])
	})

	test('a change to more than cells (a tab renamed elsewhere) clears the history, as before', () => {
		const session = sessionOn(spreadsheetWith({}), 'A1')
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		session.load(arriving(session, {}, (s) => ({ ...s, sheets: s.sheets.map((sheet) => ({ ...sheet, name: 'Renamed' })) })), false)
		expect(session.history.canUndo).toBe(false)
	})

	test('the selection stays on the same cells: kept inside a grid that shrank, and the tab gone elsewhere goes to A1', () => {
		const session = sessionOn(spreadsheetWith({ A3000: 'far' }, ['Other']), 'B3050')
		const before = session.selection
		session.load(arriving(session, { C1: 'x' }), false)
		// (Same cells: the very same selection, so nothing following it is told of a change.)
		expect(session.selection).toBe(before)

		// The far cell emptied: the grid is 1,000 rows again, and the selection its last row.
		session.load(arriving(session, { A3000: null }), false)
		expect(session.selection.active).toEqual({ row: 999, col: 1 })
		expect(session.selection.ranges).toEqual([{ start: { row: 999, col: 1 }, end: { row: 999, col: 1 } }])

		session.showSheet('s2')
		session.select(parseRange('D4')!.start)
		session.load(arriving(session, {}, (s) => ({ ...s, sheets: s.sheets.filter((sheet) => sheet.sheet !== 's2') })), false)
		expect([session.sheetId, session.selection.active]).toEqual(['s1', { row: 0, col: 0 }])
	})

	test('cells merged elsewhere round the active cell: the selection takes in the merge, on its top-left cell', () => {
		const session = sessionOn(spreadsheetWith({}), 'C3')
		session.load(arriving(session, {}, (s) => ({ ...s, sheets: [{ ...s.sheets[0], merges: ['B2:C3'] }] })), false)
		expect(session.selection.active).toEqual({ row: 1, col: 1 })
		expect(session.selection.ranges).toEqual([parseRange('B2:C3')!])
	})
})

/*
	A note this person may only read (its live link says so): every way of changing it is refused, and no
	cell editor opens, while selecting and copying go on.
*/
describe('a note bound live read only (the real session)', () => {
	/** A session on `cells`, bound to a live link that is read only, counting the changes it hands on. */
	function readOnlySession(cells: Record<string, string>) {
		let saved = 0
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof Session>[0], () => saved++)
		session.load(spreadsheetWith(cells), true)
		session.live = { readOnly: true, changed() {}, awareness: {} } as unknown as LiveLink
		return { session, saved: () => saved }
	}

	test('typing on the grid, F2 and the formula bar open no editor', () => {
		const { session } = readOnlySession({ A1: 'theirs' })
		session.startEdit({ text: 'x' })
		session.startEdit()
		session.startEdit({ place: 'bar' })
		expect(session.editing).toBeNull()
	})

	test('Delete, inserting and deleting rows, pasting, filling, renaming a tab and undo change nothing', () => {
		const { session, saved } = readOnlySession({ A1: '1', A2: '2' })
		const before = session.spreadsheet
		session.select(parseRange('A1')!.start)
		clearSelection(session)
		insertRows(session, 'above')
		deleteSelectedLines(session, 'row')
		pasteData(session, { text: '9', html: null })
		session.extendSelection(parseRange('A2')!.start)
		fillSelection(session, 'down')
		expect(renameTab(session, 's1', 'Renamed')).toBe(true)
		session.undo()
		expect(session.spreadsheet).toBe(before)
		expect(saved()).toBe(0)
	})

	test('undo and redo of edits made before it became read only change nothing either', () => {
		const { session, saved } = readOnlySession({})
		session.live = null
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		session.live = { readOnly: true, changed() {}, awareness: {} } as unknown as LiveLink
		session.undo()
		session.redo()
		expect([inputAt(session, 'A1'), saved()]).toEqual(['5', 1])
	})

	test('selecting and copying go on, and "Read only" shows at the top unless sync has something to say', () => {
		const { session } = readOnlySession({ A1: 'theirs' })
		session.select(parseRange('B2')!.start)
		expect(session.selection.active).toEqual({ row: 1, col: 1 })
		session.select(parseRange('A1')!.start)
		expect(copySelection(session, false).text).toBe('theirs')
		expect(session.notice?.label).toBe('Read only')
		session.syncNotice = { icon: 'lucide-cloud-off', label: 'Offline', detail: 'Offline' }
		expect(session.notice?.label).toBe('Offline')
	})

	test('allowed to write again, the same edits go through (the gate is the live link, nothing else)', () => {
		const { session, saved } = readOnlySession({ A1: '1' })
		session.live = { readOnly: false, changed() {}, awareness: {} } as unknown as LiveLink
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		clearSelection(session)
		expect([inputAt(session, 'A1'), saved(), session.notice]).toEqual([undefined, 2, null])
	})
})

/*
	Changes arriving while this person types (`line-shift.ts`, rule v4, `SheetSession.load`): the draft is written
	only on a cell certain to be its own; otherwise the edit ends, the notice shows what was typed, and nothing is
	written. Never onto another record.
*/
describe('typing while the sheet changes elsewhere (the real session)', () => {
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))
	/** `change` to the cell at `address` (added if missing), as another device's arrival would carry it. */
	const touching = (address: string, change: Record<string, unknown>) => (s: Spreadsheet) =>
		s.cells.some((cell) => cell.cell === address) ? { ...s, cells: s.cells.map((cell) => (cell.cell === address ? { ...cell, ...change } : cell)) } : { ...s, cells: [...s.cells, { sheet: 's1', cell: address, ...change }] }
	/** Several cells set (or cleared, with '') in one arrival, as a paste, a clear or a Find & Replace sends them. */
	const touchingAll = (inputs: Record<string, string>) => (s: Spreadsheet) =>
		Object.entries(inputs).reduce((next, [address, input]) => touching(address, { input: input || undefined })(next), s)
	const drafts = (session: Session) => session.spreadsheet.cells.filter((cell) => cell.input === 'mine').map((cell) => cell.cell)
	const ended = (cell: string) => `The sheet changed around the cell you were typing in (${cell}), so your text wasn't saved: mine`

	/** A session typing `mine` over `cell`, telling into `told`. */
	function typingIn(cells: Record<string, string>, cell: string, told: string[] = []): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells), true)
		session.select(parseRange(cell)!.start)
		session.startEdit({ text: 'mine' })
		return session
	}
	/** Arrivals in turn, then Enter: the cells holding the draft, and what was told. */
	function afterArrivals(cells: Record<string, string>, cell: string, ...changes: ((s: Spreadsheet) => Spreadsheet)[]) {
		const told: string[] = []
		const session = typingIn(cells, cell, told)
		for (const change of changes) session.load(arriving(session, change), false)
		session.commitEdit(null)
		return { session, written: drafts(session), told }
	}

	test('a row deleted above and Fuel typed into the row below, in one arrival (a running total): ended, nothing written', () => {
		const ledger = { A1: 'What', B1: 'Amount', C1: 'Running', A2: 'Rent', B2: '900', C2: '=B2', A3: 'Food', B3: '40', C3: '=C2+B3' }
		const fuel = (s: Spreadsheet) => touching('A3', { input: 'Fuel' })(touching('B3', { input: '60' })(touching('C3', { input: '=C2+B3' })(deleteLines(s, 's1', 'row', 1, 1))))
		const { written, told } = afterArrivals(ledger, 'D3', fuel)
		expect([written, told]).toEqual([[], [ended('D3')]])
	})

	// (A title, a header in row 3 and three records.)
	const expenses = {
		A1: 'Expenses',
		...Object.fromEntries(['Date', 'What', 'Who', 'Amount', 'Notes', 'Paid'].map((name, i) => [`${String.fromCharCode(65 + i)}3`, name])),
		...Object.fromEntries([4, 5, 6].flatMap((row, k) => [[`A${row}`, `1/${k + 1}`], [`B${row}`, ['bread', 'fuel', 'rent'][k]], [`C${row}`, ['ann', 'bob', 'ann'][k]], [`D${row}`, String(10 * (k + 1))], [`E${row}`, ['shop', 'car', 'flat'][k]], [`F${row}`, 'yes']]))
	}

	test('a filled column deleted under a title row: the draft follows its Amount column, Notes untouched', () => {
		const { session, written, told } = afterArrivals(expenses, 'D5', (s) => deleteLines(s, 's1', 'col', 2, 1))
		expect([written, inputAt(session, 'D5'), told]).toEqual([['C5'], 'car', []])
	})

	test('a filled column deleted with no title row: the same', () => {
		const { A1: _title, ...plain } = expenses
		const { session, written } = afterArrivals(plain, 'D5', (s) => deleteLines(s, 's1', 'col', 2, 1))
		expect([written, inputAt(session, 'D5')]).toEqual([['C5'], 'car'])
	})

	test('a column moved: the draft follows its column', () => {
		const { written } = afterArrivals(expenses, 'D5', (s) => moveLines(s, 's1', 'col', 3, 1, 0))
		expect(written).toEqual(['A5'])
	})

	test('a row deleted above and one inserted below (the counts kept): the draft follows its unique row', () => {
		const { session, written } = afterArrivals(expenses, 'D5', (s) => insertLines(deleteLines(s, 's1', 'row', 3, 1), 's1', 'row', 5, 1))
		expect([written, inputAt(session, 'B4')]).toEqual([['D4'], 'fuel'])
	})

	test('its row and both neighbours rewritten: ended', () => {
		const rewrite = (s: Spreadsheet) => [4, 5, 6].reduce((sheet, row) => touching(`B${row}`, { input: `new${row}` })(sheet), s)
		const { written, told } = afterArrivals(expenses, 'D5', rewrite)
		expect([written, told]).toEqual([[], [ended('D5')]])
	})

	test('rows inserted or deleted above or below, its row unique: it follows (or stays)', () => {
		const list = { A1: 'Name', A2: 'ann', A3: 'bob', A4: 'cat' }
		expect(afterArrivals(list, 'B3', (s) => insertLines(s, 's1', 'row', 1, 1)).written).toEqual(['B4'])
		expect(afterArrivals(list, 'B3', (s) => deleteLines(s, 's1', 'row', 1, 1)).written).toEqual(['B2'])
		expect(afterArrivals(list, 'B3', (s) => insertLines(s, 's1', 'row', 3, 1)).written).toEqual(['B3'])
		expect(afterArrivals(list, 'B3', (s) => deleteLines(s, 's1', 'row', 3, 1)).written).toEqual(['B3'])
	})

	test('everyday changes elsewhere never cost the draft', () => {
		const people = { A1: 'Name', B1: 'Age', A2: 'ann', B2: '30', A3: 'bob', B3: '40', A4: 'cat', B4: '50' }
		const cases: [string, Record<string, string>, string, ((s: Spreadsheet) => Spreadsheet)[]][] = [
			['a number format on its column', people, 'B3', [touching('B2', { format: { kind: 'number', decimals: 2 } })]],
			['its row made bold', people, 'B3', [touching('A3', { style: { bold: true } })]],
			['two other cells of its row edited, in two arrivals', { ...people, C3: 'oslo' }, 'B3', [touching('A3', { input: 'robert' }), touching('C3', { input: 'rome' })]],
			['the item renamed in a two-column list', people, 'B3', [touching('A3', { input: 'bobby' })]],
			['an item renamed in a one-column list', { A1: 'milk', A2: 'eggs', A3: 'bread' }, 'B2', [touching('A2', { input: 'free-range eggs' })]],
			['a single-row sheet, its other cell edited', { A1: 'title', B1: 'x' }, 'C1', [touching('B1', { input: 'y' })]]
		]
		for (const [name, cells, cell, changes] of cases) {
			const { written, told } = afterArrivals(cells, cell, ...changes)
			expect([name, written, told]).toEqual([name, [cell], []])
		}
	})

	test('every single-row move in a 10-row list: the draft follows its own record or ends, never elsewhere', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `item ${i}`]))
		const wrong: string[] = []
		for (let from = 0; from < 10; from++) {
			for (let to = 0; to < 10; to++) {
				if (to === from) continue
				for (let row = 0; row < 10; row++) {
					const { session, written, told } = afterArrivals(list, `B${row + 1}`, (s) => moveLines(s, 's1', 'row', from, 1, to))
					const record = written.map((cell) => inputAt(session, `A${cell.slice(1)}`))
					if (written.length ? record[0] !== `item ${row}` : told.length !== 1) wrong.push(`${from}→${to}, row ${row}: ${written} ${record}`)
				}
			}
		}
		expect(wrong).toEqual([])
	})

	test('a column deleted left of it and one filled in at the end (the counts kept): it follows its column, not the one that slid in', () => {
		const sheet = { A1: 'Name', B1: 'Note', C1: 'Amount', D1: 'Paid', A2: 'ann', B2: 'n1', C2: '10', D2: 'yes', A3: 'bob', A4: 'cat', B4: 'n3', C4: '30', D4: 'no' }
		const refill = (s: Spreadsheet) => [['D1', 'Due'], ['D2', 'mon'], ['D4', 'tue']].reduce((next, [cell, input]) => touching(cell, { input })(next), deleteLines(s, 's1', 'col', 1, 1))
		const { written } = afterArrivals(sheet, 'C3', refill)
		expect(written).toEqual(['B3'])
	})

	test('rows alike, a row deleted above: the counts changed and the row isn\'t unique, so ended', () => {
		const { written, told } = afterArrivals({ A1: 'h', A2: 'x', A3: 'x', A4: 'x' }, 'B3', (s) => deleteLines(s, 's1', 'row', 0, 1))
		expect([written, told]).toEqual([[], [ended('B3')]])
	})

	test('of two rows alike, one deleted: no telling which was its own, so ended', () => {
		const { written, told } = afterArrivals({ A1: 'x', B1: '1', A2: 'x', B2: '1', A3: 'y', B3: '2' }, 'C1', (s) => deleteLines(s, 's1', 'row', 1, 1))
		expect([written, told]).toEqual([[], [ended('C1')]])
	})

	test('of two columns alike, one deleted: no telling which was its own, so ended', () => {
		for (const deleted of [0, 1]) {
			const { written, told } = afterArrivals({ A1: 'p', A2: 'q', B1: 'p', B2: 'q', C1: 'r' }, 'B3', (s) => deleteLines(s, 's1', 'col', deleted, 1))
			expect([deleted, written, told]).toEqual([deleted, [], [ended('B3')]])
		}
	})

	test('of two columns alike, its own deleted, a longer column right of them: ended, not written into the twin', () => {
		const sheet = { A1: 'p', A2: 'q', B1: 'p', B2: 'q', C1: 'c1', C2: 'c2', C3: 'c3', C4: 'c4' }
		const { written, told } = afterArrivals(sheet, 'B3', (s) => deleteLines(s, 's1', 'col', 1, 1))
		expect([written, told]).toEqual([[], [ended('B3')]])
	})

	test('its column replaced by a new one while the two beside it swapped: ended, not written into the new column', () => {
		const sheet = { A1: 'Name', B1: 'Age', C1: 'City', D1: 'Pet', A2: 'ann', B2: '30', C2: 'oslo', D2: 'cat', A3: 'bob', C3: 'rome', D3: 'dog', A4: 'cy', B4: '50', C4: 'nice', D4: 'eel' }
		const replaced = (s: Spreadsheet) => {
			const swapped = moveLines(insertLines(deleteLines(s, 's1', 'col', 1, 1), 's1', 'col', 1, 1), 's1', 'col', 3, 1, 2)
			return touchingAll({ B1: 'Tag', B2: 't1', B3: 't2', B4: 't3' })(swapped)
		}
		const { written, told } = afterArrivals(sheet, 'B3', replaced)
		expect([written, told]).toEqual([[], [ended('B3')]])
	})

	test('its row swapped with a row differing from it in one cell, its neighbours unchanged: it follows its row', () => {
		const sheet = { ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`C${i + 1}`, 'x']]).flat()), B1: 'h' }
		const { session, written } = afterArrivals(sheet, 'B3', touchingAll({ A3: 'p8', A8: 'p3' }))
		expect([written, inputAt(session, 'A8')]).toEqual([['B8'], 'p3'])
	})

	test('two cells of its own row changed in one arrival, its neighbours unchanged: ended (a record put in its place)', () => {
		const sheet = { ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`C${i + 1}`, `c${i + 1}`]]).flat()), B1: 'h' }
		const { written, told } = afterArrivals(sheet, 'B3', touchingAll({ A3: 'other', C3: 'record' }))
		expect([written, told]).toEqual([[], [ended('B3')]])
	})

	test('typing in a blank row while its column is edited and the column beside it rewritten whole: ended', () => {
		const sheet = { A1: 'ann', B1: '30', C1: 'oslo', A3: 'bob', B3: '40', C3: 'rome', A4: 'cy', B4: '50', C4: 'nice' }
		const { written, told } = afterArrivals(sheet, 'B2', touchingAll({ B1: '31', C1: 'x', C3: 'y', C4: 'z' }))
		expect([written, told]).toEqual([[], [ended('B2')]])
	})

	test('its row moved while its column swapped with another (its row empty there): ended, not written into the other column', () => {
		const sheet = { A1: 'Name', B1: 'Age', C1: 'City', A2: 'ann', B2: '30', C2: 'oslo', A3: 'bob', A4: 'cat', B4: '50', C4: 'nice' }
		const swapped = (s: Spreadsheet) => moveLines(moveLines(s, 's1', 'col', 2, 1, 1), 's1', 'row', 2, 1, 3)
		const { written, told } = afterArrivals(sheet, 'B3', swapped)
		expect([written, told]).toEqual([[], [ended('B3')]])
	})

	test('its row moved past a near-twin (row and column follow both possible, the column kept): it follows its row', () => {
		const sheet = { A1: 'Name', B1: 'Price', C1: 'Qty', A2: 'bob', C2: '1', A3: 'bob', A4: 'cat', C4: '3' }
		const { session, written } = afterArrivals(sheet, 'B2', (s) => moveLines(s, 's1', 'row', 1, 1, 2))
		expect([written, inputAt(session, 'C3')]).toEqual([['B3'], '1'])
	})

	test('the mirror: its column moved past a near-twin column: it follows its column', () => {
		const sheet = { A1: 'Name', A2: 'Price', A3: 'Qty', B1: 'bob', B3: '1', C1: 'bob', D1: 'cat', D3: '3' }
		const { session, written } = afterArrivals(sheet, 'B2', (s) => moveLines(s, 's1', 'col', 1, 1, 2))
		expect([written, inputAt(session, 'C3')]).toEqual([['C2'], '1'])
	})

	test('its row moved and a column moved elsewhere in one arrival: it follows its row, its column kept', () => {
		const sheet = { A1: 'Name', B1: 'Age', D1: 'x', E1: 'y', A2: 'ann', B2: '30', A3: 'bob', A4: 'cat' }
		const both = (s: Spreadsheet) => moveLines(moveLines(s, 's1', 'col', 4, 1, 3), 's1', 'row', 2, 1, 3)
		const { session, written } = afterArrivals(sheet, 'B3', both)
		expect([written, inputAt(session, 'A4')]).toEqual([['B4'], 'bob'])
	})

	test('Ctrl+Enter into B2:B3 after any row of it moved: nothing written, notice shown; next edit goes through', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		for (const change of [(s: Spreadsheet) => moveLines(s, 's1', 'row', 2, 1, 9), (s: Spreadsheet) => insertLines(s, 's1', 'row', 0, 1)]) {
			const told: string[] = []
			const session = typingIn(list, 'B2', told)
			session.extendSelection(parseRange('B3')!.start)
			session.load(arriving(session, change), false)
			session.commitToSelection(fillTyped)
			expect([drafts(session), told]).toEqual([[], ["The sheet changed around the cells you were typing into, so your text wasn't saved: mine"]])
			session.select(parseRange('C1')!.start)
			session.extendSelection(parseRange('C2')!.start)
			session.startEdit({ text: 'mine' })
			session.commitToSelection(fillTyped)
			expect(drafts(session)).toEqual(['C1', 'C2'])
		}
	})

	test('Ctrl+Enter into a range whose rows and columns all stayed: it fills the range', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		const session = typingIn(list, 'B2')
		session.extendSelection(parseRange('B3')!.start)
		session.load(arriving(session, touching('A9', { input: 'renamed' })), false)
		session.commitToSelection(fillTyped)
		expect(drafts(session)).toEqual(['B2', 'B3'])
	})
	// (Ten records: a name, an amount and a city; the cells one types beside are empty columns D on.)
	const records = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`B${i + 1}`, String(i % 3)], [`C${i + 1}`, ['oslo', 'rome'][i % 2]]]).flat())

	test('a row dragged whose only difference is a reference to another sheet: it follows its row', () => {
		const sheet = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`A${i + 1}`, `=Data!A${i + 1}`]))
		const { session, written } = afterArrivals(sheet, 'B5', (s) => moveLines(s, 's1', 'row', 4, 1, 1))
		expect([written, inputAt(session, 'A2')]).toEqual([['B2'], '=Data!A5'])
	})

	test('a row dragged whose only difference is a `{{…}}` value: it follows its row', () => {
		const sheet = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`A${i + 1}`, `={{Budget:A${i + 1}}}*2`]))
		const { session, written } = afterArrivals(sheet, 'B5', (s) => moveLines(s, 's1', 'row', 4, 1, 1))
		expect([written, inputAt(session, 'A2')]).toEqual([['B2'], '={{Budget:A5}}*2'])
	})

	test('blank rows around a record and its empty cell typed into: the record dragged up a row, the draft goes with it', () => {
		const sheet = { A1: 'Name', B1: 'Age', A2: 'ann', B2: '30', A5: 'X', B5: '1', A7: 'cat', B7: '3' }
		const { session, written } = afterArrivals(sheet, 'C5', (s) => moveLines(s, 's1', 'row', 4, 1, 3))
		expect([written, inputAt(session, 'A4')]).toEqual([['C4'], 'X'])
	})

	test('a sort swapping its row with another, the rows between unchanged: it follows its row, not stays', () => {
		const swap = touchingAll({ A3: 'p8', B3: '1', C3: 'rome', A8: 'p3', B8: '2', C8: 'oslo' })
		const { session, written } = afterArrivals(records, 'D3', swap)
		expect([written, inputAt(session, 'A8')]).toEqual([['D8'], 'p3'])
	})

	test('Ctrl+Enter into D2:D3 while a sort swaps row 3 with row 8: nothing written, notice shown', () => {
		const told: string[] = []
		const session = typingIn(records, 'D2', told)
		session.extendSelection(parseRange('D3')!.start)
		session.load(arriving(session, touchingAll({ A3: 'p8', B3: '1', C3: 'rome', A8: 'p3', B8: '2', C8: 'oslo' })), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told]).toEqual([[], ["The sheet changed around the cells you were typing into, so your text wasn't saved: mine"]])
	})

	test('everyday arrivals the draft must survive, each in one arrival', () => {
		const cases: [string, string, (s: Spreadsheet) => Spreadsheet, string][] = [
			['two people filling the first empty column', 'D5', touchingAll({ D2: 'theirs' }), 'D5'],
			['both filling the new row below the list', 'B11', touchingAll({ A11: 'p11' }), 'B11'],
			['a header typed into the empty column it types in', 'D5', touchingAll({ D1: 'Notes' }), 'D5'],
			['a column inserted left of the empty column it types in', 'D5', (s) => insertLines(s, 's1', 'col', 1, 1), 'E5'],
			['a column inserted right of the empty column it types in', 'D5', (s) => insertLines(s, 's1', 'col', 5, 1), 'D5'],
			['a block pasted into its column above it', 'B5', touchingAll({ B2: 'x', B3: 'y', B4: 'z', C2: 'x', C3: 'y', C4: 'z' }), 'B5'],
			['a block cleared in its column below it', 'B5', touchingAll({ B6: '', B7: '', B8: '', C6: '', C7: '', C8: '' }), 'B5'],
			['Find & Replace across its column', 'C5', touchingAll({ C1: 'lisbon', C3: 'lisbon', C7: 'lisbon', C9: 'lisbon' }), 'C5'],
			['a block pasted beside its empty cell in a blank row', 'B12', touchingAll({ A11: 'q', B11: 'r', A13: 's', B13: 't' }), 'B12'],
			['two cells of another row edited', 'B5', touchingAll({ A3: 'renamed', C3: 'paris' }), 'B5']
		]
		for (const [name, cell, change, landing] of cases) {
			const sheet = name.includes('blank row') ? { ...records, A11: 'p11', B11: '1', A13: 'p13', B13: '2' } : records
			const { written, told } = afterArrivals(sheet, cell, change)
			expect([name, written, told]).toEqual([name, [landing], []])
		}
	})
})

/*
	Selections of people NOT typing: nothing can be written through them, so they follow best effort; only one a
	draft is to fill (Ctrl+Enter) must stay exactly or collapse.
*/
describe('a selection while the sheet changes elsewhere, no draft open (the real session)', () => {
	const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
	/** A session showing `list` with B2:B3 selected and nothing being typed. */
	function selecting() {
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(list), true)
		session.select(parseRange('B2')!.start)
		session.extendSelection(parseRange('B3')!.start)
		return session
	}
	const shown = (session: Session) => session.selection.ranges.map((range) => `${formatCell(range.start)}:${formatCell(range.end)}`)

	test('a row inserted above: the range moves down with its rows', () => {
		const session = selecting()
		session.load(parseSheet(serializeSheet(insertLines(session.spreadsheet, 's1', 'row', 0, 1))), false)
		expect(shown(session)).toEqual(['B3:B4'])
	})

	test('a row appended below the list: the range stays', () => {
		const session = selecting()
		session.load(parseSheet(serializeSheet(spreadsheetWith({ ...list, A11: 'p11' }))), false)
		expect(shown(session)).toEqual(['B2:B3'])
	})
})

/*
	Random tables with repeated values, a running-total column, a column of references to another sheet, blank
	separator rows and an empty column, and random arrivals of one to three operations: rows inserted (filled or
	blank), deleted, moved and sorted; columns deleted, moved and inserted filled (half of them copies of another
	column); cells edited and styled; blocks
	pasted and cleared. Every record and column carries a hidden id the session never sees. A draft must land in
	its own record's own column, or nowhere with a notice; only the accepted blind spots (`line-shift.ts`) are
	excused, each narrowly. Run alone: `bun test src/features/sheets/session.test.ts -t "random arrivals"`.
*/
describe('random arrivals (the real session)', () => {
	/** A record: its id and its values by column id (a blank separator row holds none). */
	interface Row {
		id: number
		values: Record<number, string>
		bold?: number
		/** Its running total reads the row above (`=D4+C5`); the first record's reads its amount alone (`=C1`), and keeps that form wherever it moves, as a moved formula does. */
		chained?: boolean
	}
	/** The running total (reads the row above), the reference to another sheet, and the column left empty. */
	const running = -1
	const crossSheet = -2
	const emptyColumn = -3
	const derived = [running, crossSheet, emptyColumn]
	const spliced = (rows: readonly Row[], at: number, count: number, ...added: Row[]) => [...rows.slice(0, at), ...added, ...rows.slice(at + count)]

	/** The table as a spreadsheet: rows in order, columns in order. */
	function render(rows: readonly Row[], cols: readonly number[]): Spreadsheet {
		const amount = cols.indexOf(2)
		const total = cols.indexOf(running)
		const letter = (col: number) => formatCell({ row: 0, col }).replace(/\d+$/, '')
		const cells: Spreadsheet['cells'] = []
		rows.forEach((row, r) => {
			const blank = !Object.keys(row.values).length
			cols.forEach((id, c) => {
				let input = row.values[id]
				// (Its amount column deleted, the running total reads #REF!, as the sheet rewrites it.)
				if (id === running && !blank) input = amount < 0 ? '=#REF!' : !row.chained || r === 0 ? `=${letter(amount)}${r + 1}` : `=${letter(total)}${r}+${letter(amount)}${r + 1}`
				if (id === crossSheet && !blank) input = `=Data!A${(row.id % 4) + 1}`
				if (input) cells.push({ sheet: 's1', cell: formatCell({ row: r, col: c }), input, ...(row.bold === id ? { style: { bold: true } } : {}) })
			})
		})
		return { ...spreadsheetWith({}), cells }
	}
	/** A column's inputs by row index as the rule reads them (`relativeFormula`). */
	const columnAt = (sheet: Spreadsheet, col: number) =>
		sheet.cells
			.map((cell) => ({ at: parseRange(cell.cell)!.start, input: cell.input! }))
			.filter(({ at }) => at.col === col)
			.map(({ at, input }) => `${at.row}:${relativeFormula(input, at.row, at.col)}`)
			.join('|')
	/** A row's inputs by column index as the rule reads them (`relativeFormula`), leaving out one column. */
	const positional = (sheet: Spreadsheet, row: number, skip: number) =>
		sheet.cells
			.map((cell) => ({ at: parseRange(cell.cell)!.start, input: cell.input! }))
			.filter(({ at }) => at.row === row && at.col !== skip)
			.map(({ at, input }) => `${at.col}:${relativeFormula(input, at.row, at.col)}`)
			.sort()
			.join('|')

	const structuralKinds = new Set(['insert', 'blank', 'delete', 'move', 'sort', 'column delete', 'column move', 'column insert'])

	/**
	 * Runs `trials` random sessions; returns how drafts ended up, and the failures.
	 * @param kinds - the operations an arrival may hold
	 * @param opsPerArrival - fewest and most operations in one arrival
	 */
	function run(trials: number, seed: number, kinds: readonly string[], opsPerArrival: [number, number] = [1, 3]) {
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
		const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
		let fresh = 0
		const results = { trials, kept: 0, ended: 0, together: 0, twins: 0, replaced: 0, wrong: [] as string[] }
		for (let trial = 0; trial < trials; trial++) {
			let nextRow = 0
			let nextCol = 3
			const value = (col: number) => (col === 0 ? pick(['open', 'done']) : col === 1 ? pick(['ann', 'bob', 'cat']) : col === 2 ? pick(['1', '2', '3', '4']) : pick(['x', 'y']))
			const record = (): Row => ({ id: nextRow, chained: nextRow++ > 0, values: { 0: value(0), 1: value(1), 2: value(2) } })
			let rows: Row[] = Array.from({ length: 4 + Math.floor(random() * 7) }, () => (random() < 0.15 ? { id: nextRow++, values: {} } : record()))
			const cols = [0, 1, 2, running, crossSheet, emptyColumn]
			// (Typing in a record's cell, or into the empty column, or into a blank row.)
			const mine = rows[Math.floor(random() * rows.length)]
			const mineRow = mine.id
			// (Typed into a blank row or the empty column, the draft's record or field is no one's yet: any row, or
			// column, still empty is as much its own. A record someone typed or put into that very row meanwhile is
			// writing together into a new row: counted apart.)
			const mineBlank = !Object.keys(mine.values).length
			const blankAt = (index: number) => !rows[index] || !Object.keys(rows[index].values).length
			const emptyColumnAt = (index: number) => cols[index] === undefined || cols[index] === emptyColumn || (!derived.includes(cols[index]) && rows.every((row) => !row.values[cols[index]]))
			// (Once someone put a record or a column into the draft's own empty row or column, that cell is its own too.)
			let together: { row: number | undefined; col: number | undefined } | null = null
			const ownCell = (row: number, col: number) =>
				((rows[row]?.id === mineRow || (mineBlank && blankAt(row))) && (cols[col] === mineCol || (mineCol === emptyColumn && emptyColumnAt(col)))) ||
				(!!together && rows[row]?.id === together.row && cols[col] === together.col)
			const mineCol = random() < 0.15 ? emptyColumn : pick([0, 1, 2])
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			let sheet = render(rows, cols)
			session.load(sheet, true)
			session.select({ row: rows.indexOf(mine), col: cols.indexOf(mineCol) })
			const draft = `DRAFT${trial}`
			session.startEdit({ text: draft })
			// (The first arrival that left the edit off its own record: on a blind spot, or wrong.)
			let off: 'twin' | 'replaced' | 'wrong' | null = null

			for (let arrival = 0, arrivals = 1 + Math.floor(random() * 2); arrival < arrivals; arrival++) {
				const placeBefore = { row: rows.findIndex((row) => row.id === mineRow), col: cols.indexOf(mineCol) }
				const sheetBefore = sheet
				const rowsBefore = rows
				const colsBefore = [...cols]
				let structural = false
				const inserted = new Set<number>()
				const insertedCols = new Set<number>()
				for (let op = 0, ops = opsPerArrival[0] + Math.floor(random() * (opsPerArrival[1] - opsPerArrival[0] + 1)); op < ops; op++) {
					const kind = pick(kinds)
					if (structuralKinds.has(kind)) structural = true
					const at = Math.floor(random() * rows.length)
					const data = cols.filter((id) => !derived.includes(id))
					const block = () => {
						const top = Math.floor(random() * rows.length)
						const height = 1 + Math.floor(random() * 3)
						const left = Math.floor(random() * data.length)
						return { top, rowsIn: rows.slice(top, top + height).map((row) => row.id), colsIn: data.slice(left, left + 1 + Math.floor(random() * 2)) }
					}
					if (kind === 'insert') {
						inserted.add(nextRow)
						rows = spliced(rows, Math.floor(random() * (rows.length + 1)), 0, record())
					}
					else if (kind === 'blank') rows = spliced(rows, Math.floor(random() * (rows.length + 1)), 0, { id: nextRow++, values: {} })
					else if (kind === 'delete' && rows.length > 3) rows = spliced(rows, at, 1)
					else if (kind === 'move') rows = spliced(spliced(rows, at, 1), Math.floor(random() * rows.length), 0, rows[at])
					else if (kind === 'sort') {
						const key = pick(data)
						rows = [...rows].sort((x, y) => (x.values[key] ?? '').localeCompare(y.values[key] ?? ''))
					} else if (kind === 'column delete' && data.length > 2) cols.splice(cols.indexOf(pick(data)), 1)
					else if (kind === 'column move') {
						const [moved] = cols.splice(Math.floor(random() * cols.length), 1)
						cols.splice(Math.floor(random() * (cols.length + 1)), 0, moved)
					} else if (kind === 'column insert') {
						const id = nextCol++
						insertedCols.add(id)
						cols.splice(Math.floor(random() * (cols.length + 1)), 0, id)
						// (Half the time a copy of another column, as a pasted duplicate: columns alike.)
						const copied = random() < 0.5 ? pick(data) : undefined
						rows = rows.map((row) => (Object.keys(row.values).length ? { ...row, values: { ...row.values, [id]: copied === undefined ? value(id) : (row.values[copied] ?? '') } } : row))
					} else if (kind === 'edit') {
						const col = pick(data)
						if ((rows[at].id !== mineRow || col !== mineCol) && Object.keys(rows[at].values).length) rows = spliced(rows, at, 1, { ...rows[at], values: { ...rows[at].values, [col]: `v${fresh++}` } })
					} else if (kind === 'style') rows = spliced(rows, at, 1, { ...rows[at], bold: pick(data) })
					else if (kind === 'paste' || kind === 'clear') {
						// (A block over other records, within the table and above its last row, as a paste or a clear does.)
						const { rowsIn, colsIn } = block()
						const lastFilled = rows.map((row) => Object.keys(row.values).length > 0).lastIndexOf(true)
						if (rowsIn.includes(mineRow) || rows.findIndex((row) => row.id === rowsIn.at(-1)) >= lastFilled) continue
						rows = rows.map((row) => (rowsIn.includes(row.id) && Object.keys(row.values).length ? { ...row, values: { ...row.values, ...Object.fromEntries(colsIn.map((id) => [id, kind === 'paste' ? `p${fresh++}` : ''])) } } : row))
					}
				}
				sheet = render(rows, cols)
				const editBefore = session.editing && { row: session.editing.row, col: session.editing.col }
				session.load(parseSheet(serializeSheet(sheet)), false)

				// Where the edit sits now, judged against its own record: off it, only the accepted blind spots are excused.
				const editing = session.editing
				if (!editing || off || placeBefore.row < 0 || placeBefore.col < 0) continue
				if (ownCell(editing.row, editing.col)) continue
				const rowTogether = mineBlank && editing.row === editBefore?.row && inserted.has(rows[editing.row]?.id ?? -1)
				const colTogether = mineCol === emptyColumn && editing.col === editBefore?.col && insertedCols.has(cols[editing.col]) && (rows[editing.row]?.id === mineRow || (mineBlank && blankAt(editing.row)))
				if (rowTogether || colTogether) {
					together = { row: rows[editing.row]?.id, col: cols[editing.col] }
					continue
				}
				const atOwnIndex = editing.row === placeBefore.row && cols[editing.col] === mineCol
				const gone = !rows.some((row) => row.id === mineRow)
				const filled = [...new Set(sheetBefore.cells.map((cell) => parseRange(cell.cell)!.start.row))].filter((row) => row !== placeBefore.row)
				const nearest = [filled.filter((row) => row < placeBefore.row).at(-1), filled.find((row) => row > placeBefore.row)]
				// (A neighbour unchanged: the same record at the same index, holding the same in every column.)
				const kept = (row: number | undefined) => row === undefined || (rowsBefore[row]?.id === rows[row]?.id && JSON.stringify(rowsBefore[row]?.values) === JSON.stringify(rows[row]?.values))
				const columnReplaced = () => {
					const ownRow = rows[editing.row]?.id === mineRow || (mineBlank && blankAt(editing.row))
					if (cols.includes(mineCol) || !ownRow || editing.col !== placeBefore.col) return false
					const filledCols = [...new Set(sheetBefore.cells.map((cell) => parseRange(cell.cell)!.start.col))].filter((col) => col !== placeBefore.col)
					const beside = [filledCols.filter((col) => col < placeBefore.col).at(-1), filledCols.find((col) => col > placeBefore.col)]
					// (Unlike a row's, its neighbours may be edited, a paste over two columns, or be a copy holding the same:
					// both must write, and read alike.)
					return beside.every((col) => col === undefined || colsBefore[col] === cols[col] || columnAt(sheetBefore, col) === columnAt(sheet, col))
				}
				const other = rows[editing.row]
				const ownBefore = rowsBefore[placeBefore.row]
				const alike = !!other && rowsBefore.some((row) => row.id === other.id) && cols.every((id) => derived.includes(id) || id === mineCol || (ownBefore.values[id] ?? '') === (other.values[id] ?? ''))
				const twin = alike || positional(sheetBefore, placeBefore.row, placeBefore.col) === positional(sheet, editing.row, editing.col)
				// (A column copied whole: the column it landed in holds what its own held, row by row, but for its own row.)
				const columnValues = (list: readonly Row[], id: number | undefined) => list.map((row) => (row.id === mineRow || id === undefined ? '' : (row.values[id] ?? ''))).join('|')
				const ownRow = rows[editing.row]?.id === mineRow || (mineBlank && blankAt(editing.row))
				const columnTwin = ownRow && mineCol !== emptyColumn && cols[editing.col] !== mineCol && columnValues(rowsBefore, mineCol) === columnValues(rows, cols[editing.col])
				// (Blind spot 1: after a structural change, an exact twin of its row took its index; or, its record gone,
				// an exact twin stands elsewhere, which reads as the record moved there; or, the same for its column, a
				// copy of it, inserted or kept, is the one found.)
				if (structural && twin && (atOwnIndex || (gone && cols[editing.col] === mineCol))) off = 'twin'
				else if (structural && columnTwin) off = 'twin'
				// (Blind spot 2: its record gone, another put at its index, both neighbours unchanged; or its column gone,
				// another put at its index, on its own row, the columns beside it where they were.)
				else if (gone && atOwnIndex && nearest.every(kept)) off = 'replaced'
				else if (columnReplaced()) off = 'replaced'
				else off = 'wrong'
			}
			session.commitEdit(null)

			const written = session.spreadsheet.cells.find((cell) => cell.input === draft)
			if (off === 'wrong') results.wrong.push(`trial ${trial}: once taken off its own record`)
			if (!written) {
				results.ended++
				if (told.length !== 1) results.wrong.push(`trial ${trial}: ended without a notice`)
				continue
			}
			const place = parseRange(written.cell)!.start
			if (together && !off && rows[place.row]?.id === together.row && cols[place.col] === together.col) results.together++
			else if (ownCell(place.row, place.col) && !off) results.kept++
			else if (off === 'twin') results.twins++
			else if (off === 'replaced') results.replaced++
			else if (off !== 'wrong') results.wrong.push(`trial ${trial}: written at ${written.cell}, record ${rows[place.row]?.id} column ${cols[place.col]}, its own ${mineRow}/${mineCol}`)
		}
		return results
	}

	const everyday = ['edit', 'style', 'paste', 'clear']
	const all = [...structuralKinds, ...everyday]

	test('mixed arrivals of one to three operations: never another record', () => {
		const results = run(1500, 12345, all)
		expect(results.wrong).toEqual([])
		expect(results.kept).toBeGreaterThan(results.trials / 5)
	})

	test('one operation per arrival, of each kind: never another record; an everyday one never ends a draft', () => {
		for (const kind of all) {
			const results = run(300, 4242, [kind], [1, 1])
			expect([kind, results.wrong, everyday.includes(kind) ? results.ended : 0]).toEqual([kind, [], 0])
		}
	})

	test('everyday arrivals of one to three operations: never another record', () => {
		// (Some end: its own row and a neighbouring row both edited in one arrival read as rows that may have moved.)
		expect(run(800, 777, everyday).wrong).toEqual([])
	})
})

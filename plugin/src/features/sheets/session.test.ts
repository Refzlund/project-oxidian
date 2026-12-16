import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { formatCell, parseRange } from './address'
import { clearSelection, copySelection, deleteSelectedLines, fillSelection, fillTyped, insertRows, pasteData, renameTab } from './commands'
import { cellAt } from './edit'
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
	Changes arriving while this person types (`line-shift.ts`, rule v3, `SheetSession.load`): the draft is written
	only on a cell certain to be its own; otherwise the edit ends, the notice shows what was typed, and nothing is
	written. Never onto another record.
*/
describe('typing while the sheet changes elsewhere (the real session)', () => {
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))
	/** `change` to the cell at `address` (added if missing), as another device's arrival would carry it. */
	const touching = (address: string, change: Record<string, unknown>) => (s: Spreadsheet) =>
		s.cells.some((cell) => cell.cell === address) ? { ...s, cells: s.cells.map((cell) => (cell.cell === address ? { ...cell, ...change } : cell)) } : { ...s, cells: [...s.cells, { sheet: 's1', cell: address, ...change }] }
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
		const { written, told } = afterArrivals({ A1: 'p', A2: 'q', B1: 'p', B2: 'q', C1: 'r' }, 'B3', (s) => deleteLines(s, 's1', 'col', 0, 1))
		expect([written, told]).toEqual([[], [ended('B3')]])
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
})

/*
	Random tables with repeated values and a running-total column, and random arrivals of one to three operations:
	rows inserted, deleted, moved and sorted; columns deleted, moved and inserted filled; cells edited and styled.
	Every record and column carries a hidden id the session never sees. A draft must land in its own record's own
	column, or nowhere with a notice. Only the two accepted blind spots (`line-shift.ts`) are excused, each narrowly.
*/
describe('random arrivals (the real session)', () => {
	/** A record: its id and its values by column id. */
	interface Row {
		id: number
		values: Record<number, string>
		bold?: number
	}
	const running = -1
	/** `rows` with `count` taken out at `at` and `added` put there: a copy. */
	const spliced = (rows: readonly Row[], at: number, count: number, ...added: Row[]) => [...rows.slice(0, at), ...added, ...rows.slice(at + count)]

	/** The table as a spreadsheet: rows in order, columns in order; the running total reads the row above. */
	function render(rows: readonly Row[], cols: readonly number[]): Spreadsheet {
		const amount = cols.indexOf(2)
		const total = cols.indexOf(running)
		const letter = (col: number) => formatCell({ row: 0, col }).replace(/\d+$/, '')
		const cells: Spreadsheet['cells'] = []
		rows.forEach((row, r) =>
			cols.forEach((id, c) => {
				const input = id === running ? (amount < 0 ? '' : r === 0 ? `=${letter(amount)}1` : `=${letter(total)}${r}+${letter(amount)}${r + 1}`) : row.values[id]
				if (input) cells.push({ sheet: 's1', cell: formatCell({ row: r, col: c }), input, ...(row.bold === id ? { style: { bold: true } } : {}) })
			})
		)
		return { ...spreadsheetWith({}), cells }
	}
	/** A row's inputs by column index, references blanked, leaving out one column: what rule v3 compares. */
	const positional = (sheet: Spreadsheet, row: number, skip: number) =>
		sheet.cells
			.filter((cell) => parseRange(cell.cell)!.start.row === row && parseRange(cell.cell)!.start.col !== skip)
			.map((cell) => `${parseRange(cell.cell)!.start.col}:${cell.input!.replace(/\$?\b[A-Za-z]{1,3}\$?\d+\b/g, '#')}`)
			.sort()
			.join('|')

	/** A column's inputs by row index, references blanked, leaving out one row. */
	const column = (sheet: Spreadsheet, col: number, skip: number) =>
		sheet.cells
			.filter((cell) => parseRange(cell.cell)!.start.col === col && parseRange(cell.cell)!.start.row !== skip)
			.map((cell) => `${parseRange(cell.cell)!.start.row}:${cell.input!.replace(/\$?\b[A-Za-z]{1,3}\$?\d+\b/g, '#')}`)
			.sort()
			.join('|')

	/**
	 * Runs `trials` random sessions; returns the outcomes by arrival kind and the failures.
	 * @param kinds - the operations an arrival may hold
	 */
	function run(trials: number, seed: number, kinds: readonly string[], opsPerArrival: [number, number] = [1, 3]) {
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
		const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
		let fresh = 0
		const results = { trials, kept: 0, ended: 0, twins: 0, replaced: 0, wrong: [] as string[] }
		for (let trial = 0; trial < trials; trial++) {
			let nextRow = 0
			let nextCol = 3
			const value = (col: number) => (col === 0 ? pick(['open', 'done']) : col === 1 ? pick(['ann', 'bob', 'cat']) : col === 2 ? pick(['1', '2', '3', '4']) : pick(['x', 'y']))
			let rows: Row[] = Array.from({ length: 4 + Math.floor(random() * 7) }, () => ({ id: nextRow++, values: { 0: value(0), 1: value(1), 2: value(2) } }))
			const cols = [0, 1, 2, running]
			const mineRow = rows[Math.floor(random() * rows.length)].id
			const mineCol = pick([0, 1, 2])
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			let sheet = render(rows, cols)
			session.load(sheet, true)
			session.select({ row: rows.findIndex((row) => row.id === mineRow), col: cols.indexOf(mineCol) })
			const draft = `DRAFT${trial}`
			session.startEdit({ text: draft })
			// (The first arrival that left the edit off its own record: on a blind spot, or wrong.)
			let off: 'twin' | 'replaced' | 'wrong' | null = null

			for (let arrival = 0, arrivals = 1 + Math.floor(random() * 2); arrival < arrivals; arrival++) {
				const placeBefore = { row: rows.findIndex((row) => row.id === mineRow), col: cols.indexOf(mineCol) }
				const sheetBefore = sheet
				const rowsBefore = rows
				const colsBefore = [...cols]
				for (let op = 0, ops = opsPerArrival[0] + Math.floor(random() * (opsPerArrival[1] - opsPerArrival[0] + 1)); op < ops; op++) {
					const kind = pick(kinds)
					const at = Math.floor(random() * rows.length)
					const data = cols.filter((id) => id !== running)
					if (kind === 'insert') rows = spliced(rows, Math.floor(random() * (rows.length + 1)), 0, { id: nextRow++, values: Object.fromEntries(data.map((id) => [id, value(id)])) })
					else if (kind === 'delete' && rows.length > 3) rows = spliced(rows, at, 1)
					else if (kind === 'move') rows = spliced(spliced(rows, at, 1), Math.floor(random() * rows.length), 0, rows[at])
					else if (kind === 'sort') {
						const key = pick(data)
						rows = [...rows].sort((x, y) => (x.values[key] ?? '').localeCompare(y.values[key] ?? ''))
					} else if (kind === 'column delete' && data.length > 2) cols.splice(cols.indexOf(pick(data)), 1)
					else if (kind === 'column move') {
						const from = Math.floor(random() * cols.length)
						const [moved] = cols.splice(from, 1)
						cols.splice(Math.floor(random() * (cols.length + 1)), 0, moved)
					} else if (kind === 'column insert') {
						const id = nextCol++
						cols.splice(Math.floor(random() * (cols.length + 1)), 0, id)
						rows = rows.map((row) => ({ ...row, values: { ...row.values, [id]: value(id) } }))
					} else if (kind === 'edit') {
						const col = pick(data)
						if (rows[at].id !== mineRow || col !== mineCol) rows = spliced(rows, at, 1, { ...rows[at], values: { ...rows[at].values, [col]: `v${fresh++}` } })
					} else if (kind === 'style') rows = spliced(rows, at, 1, { ...rows[at], bold: pick(data) })
				}
				sheet = render(rows, cols)
				session.load(parseSheet(serializeSheet(sheet)), false)

				// Where the edit sits now, judged against its own record: off it, only the two blind spots are excused.
				const editing = session.editing
				if (!editing || off || placeBefore.row < 0 || placeBefore.col < 0) continue
				if (rows[editing.row]?.id === mineRow && cols[editing.col] === mineCol) continue
				const lines = (axis: 'row' | 'col') => [...new Set(sheetBefore.cells.map((cell) => parseRange(cell.cell)!.start[axis]))].sort((a, b) => a - b)
				const nearest = (found: number[], line: number) => [found.filter((other) => other < line).at(-1), found.find((other) => other > line)]
				const rowKept = (row: number | undefined) => row === undefined || positional(sheetBefore, row, placeBefore.col) === positional(sheet, row, placeBefore.col)
				const colKept = (col: number | undefined) => col === undefined || column(sheetBefore, col, placeBefore.row) === column(sheet, col, placeBefore.row)
				const atOwnIndex = editing.row === placeBefore.row && editing.col === placeBefore.col
				// (Blind spot 1: an exact twin of its row, every other column's input identical before this arrival, by
				// position or as records through columns moved; the mirror for a column.)
				const otherBefore = rowsBefore.find((row) => row.id === rows[editing.row]?.id)
				const recordBefore = rowsBefore[placeBefore.row]
				const otherNow = rows[editing.row]
				const twinOver = (ids: readonly number[], other: Row | undefined) => !!other && ids.every((id) => id === running || id === mineCol || (recordBefore.values[id] ?? '') === (other.values[id] ?? ''))
				// (Alike before the arrival, or alike in every column left after it: a twin once a column is gone.)
				const recordTwin = twinOver(colsBefore, otherBefore) || twinOver(cols.filter((id) => colsBefore.includes(id)), otherNow)
				if (cols[editing.col] === mineCol && (recordTwin || positional(sheetBefore, placeBefore.row, placeBefore.col) === positional(sheet, editing.row, editing.col))) off = 'twin'
				else if (rows[editing.row]?.id === mineRow && column(sheetBefore, placeBefore.col, placeBefore.row) === column(sheet, editing.col, editing.row)) off = 'twin'
				// (Blind spot 2: its record replaced in place, at its index, both neighbours unchanged; by rule (3), its column likewise.)
				else if (atOwnIndex && cols[editing.col] === mineCol && nearest(lines('row'), placeBefore.row).every(rowKept)) off = 'replaced'
				else if (atOwnIndex && rows[editing.row]?.id === mineRow && nearest(lines('col'), placeBefore.col).every(colKept)) off = 'replaced'
				else off = 'wrong'
			}
			session.commitEdit(null)

			const written = session.spreadsheet.cells.find((cell) => cell.input === draft)
			if (!written) {
				results.ended++
				if (told.length !== 1) results.wrong.push(`trial ${trial}: ended without a notice`)
				continue
			}
			const place = parseRange(written.cell)!.start
			if (rows[place.row]?.id === mineRow && cols[place.col] === mineCol) results.kept++
			else if (off === 'twin') results.twins++
			else if (off === 'replaced') results.replaced++
			else results.wrong.push(`trial ${trial}: written at ${written.cell}, record ${rows[place.row]?.id} column ${cols[place.col]}, its own ${mineRow}/${mineCol}`)
		}
		return results
	}

	const structural = ['insert', 'delete', 'move', 'sort', 'column delete', 'column move', 'column insert', 'edit', 'style']

	test('mixed arrivals of one to three operations: never another record', () => {
		const results = run(1500, 12345, structural)
		expect(results.wrong).toEqual([])
		// (Many end: 1-3 operations per arrival on small tables of repeated values. None may go anywhere else.)
		expect(results.kept).toBeGreaterThan(results.trials / 5)
	})

	test('one operation per arrival, of each kind: never another record', () => {
		for (const kind of structural) expect([kind, run(300, 4242, [kind], [1, 1]).wrong]).toEqual([kind, []])
	})

	test('one everyday operation per arrival (an edit or formatting): always kept', () => {
		const results = run(800, 777, ['edit', 'style'], [1, 1])
		expect([results.ended, results.wrong]).toEqual([0, []])
	})
})

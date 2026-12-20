import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { formatCell, parseRange, type CellPosition } from './address'
import { addTab, clearSelection, copySelection, deleteSelectedLines, deleteTab, duplicateTab, fillSelection, fillTyped, insertColumns, insertRows, moveSelectedLines, pasteData, renameTab } from './commands'
import { cellAt, setInput } from './edit'
import { relativeFormula } from './engine/refs'
import { spreadsheetWith } from './engine/workbook-fixture'
import { parseSheet, serializeSheet } from './format'
import type { Spreadsheet } from './model'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'
import { deleteSheet } from './tabs'
import type { LiveLink } from '../../shared/live-view'
import type { SheetSession as Session } from './session.svelte'
import { lineOpBetween } from './sheet-ops'

/*
	The real `SheetSession`, compiled for bun: its runes only run once Svelte's compiler has turned them
	into its runtime's calls, which bun's own loader doesn't do. The session module (and the one rune module
	it imports) is compiled into a scratch folder with every import made absolute, so the rest of the
	plugin's modules are the very ones the other tests load.

	→ NOTE: other test files stand a fake in for `./session.svelte` (`mock.module`); this copy has its own
	  path, so it is never the fake, whichever file runs first.
	→ GOTCHA: a relative import is made absolute exactly as bun resolves it (`Bun.resolveSync`, spelled as it gives
	  it), not by joining paths. Bun keeps a module per spelling: a joined path (here, or in another test file run
	  before this one that compiles the session so: `cell-typeset.test.ts`) loaded a second copy of `sheet-ops.ts`,
	  so a structural change the tests made (`structure.ts` tags it) read as none inside the session.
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
		const path = Bun.resolveSync(specifier, here)
		return `from ${JSON.stringify(path)}`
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
	Undo and redo over a structural change: done as a structural change of their own (its inverse, or it again),
	told to the view as one and agreed with the others like any (the gate), and cells another device changed since
	follow their records through it.
*/
describe('undo and redo of a structural change (the real session)', () => {
	const records = () => spreadsheetWith({ A1: 'name1', B1: 'v1', A2: 'name2', B2: 'v2', A3: 'name3', B3: 'v3' })

	test('undo is the change undone, and redo the change again, each told as a structural change', () => {
		const session = sessionOn(records(), 'A1')
		session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
		const inserted = session.spreadsheet
		session.undo()
		expect(lineOpBetween(inserted, session.spreadsheet)).toEqual({ kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: -1 })
		expect(inputAt(session, 'A1')).toBe('name1')
		const undone = session.spreadsheet
		session.redo()
		expect(lineOpBetween(undone, session.spreadsheet)).toEqual({ kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1 })
		expect(inputAt(session, 'A2')).toBe('name1')
		// (An edit of cells alone is undone as before: no structural change.)
		session.select(parseRange('C2')!.start)
		session.startEdit({ text: 'x' })
		session.commitEdit(null)
		const typed = session.spreadsheet
		session.undo()
		expect(lineOpBetween(typed, session.spreadsheet)).toBeNull()
	})

	test('held back by the gate, the step stays where it was, and is gone once let through', () => {
		const session = sessionOn(records(), 'A1')
		session.apply((s) => deleteLines(s, 's1', 'row', 1, 1))
		const asked: { travel?: boolean }[] = []
		let retry: (() => boolean) | null = null
		session.gate = (_before, _next, again, travel) => {
			asked.push({ travel })
			retry = again
			return false
		}
		const deleted = session.spreadsheet
		session.undo()
		expect([session.spreadsheet, session.history.canUndo, session.history.canRedo, asked]).toEqual([deleted, true, false, [{ travel: true }]])
		expect(retry!()).toBe(true)
		expect([inputAt(session, 'A2'), inputAt(session, 'B2'), session.history.canUndo, session.history.canRedo]).toEqual(['name2', 'v2', false, true])
	})

	/** A session whose structural changes wait at the gate (the others agreeing them); `let` makes the last one. */
	function heldSession() {
		const told: string[] = []
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'name1', A2: 'name2', A3: 'name3', A4: 'name4', A5: 'name5', A6: 'name6' }), true)
		let retry: (() => boolean) | null = null
		const hold = () =>
			(session.gate = (before, next, again) => {
				// (As the view: only a structural change waits.)
				if (!lineOpBetween(before, next)) return true
				retry = again
				return false
			})
		return { session, told, hold, let: () => retry!() }
	}

	test('a change made once agreed takes the cell being typed in (begun meanwhile) and the selection with it', () => {
		const { session, hold, let: made } = heldSession()
		hold()
		session.apply((s) => deleteLines(s, 's1', 'row', 1, 1))
		session.select(parseRange('B5')!.start)
		session.startEdit({ text: 'for name5' })
		expect(made()).toBe(true)
		expect([session.editing?.row, session.selection.active]).toEqual([3, { row: 3, col: 1 }])
		session.commitEdit(null)
		expect([inputAt(session, 'A4'), inputAt(session, 'B4')]).toEqual(['name5', 'for name5'])
	})

	test('an undo held while an edit was made meanwhile is not made (that edit is the next one to undo), said', () => {
		const { session, told, hold, let: made } = heldSession()
		session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
		hold()
		session.undo()
		session.select(parseRange('C3')!.start)
		session.startEdit({ text: 'meanwhile' })
		session.commitEdit(null)
		expect(made()).toBe(false)
		expect([inputAt(session, 'A2'), inputAt(session, 'C3')]).toEqual(['name1', 'meanwhile'])
		expect(told).toEqual(["your undo wasn't made: the spreadsheet changed here while the others with it open were answering. Try again."])
		// Both steps are still there to undo, the edit first.
		session.gate = null
		session.undo()
		expect([inputAt(session, 'A2'), inputAt(session, 'C3')]).toEqual(['name1', undefined])
		session.undo()
		expect(inputAt(session, 'A1')).toBe('name1')
	})

	test('a redo held while an edit was made meanwhile is not made (nothing is left to redo), said', () => {
		const { session, told, hold, let: made } = heldSession()
		session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
		session.undo()
		hold()
		session.redo()
		session.select(parseRange('C3')!.start)
		session.startEdit({ text: 'meanwhile' })
		session.commitEdit(null)
		expect(made()).toBe(false)
		expect(inputAt(session, 'A1')).toBe('name1')
		expect(told).toEqual(["your redo wasn't made: the spreadsheet changed here while the others with it open were answering. Try again."])
	})

	test("a cell changed elsewhere since follows its record through the undo, and back through the redo", () => {
		const session = sessionOn(records(), 'A1')
		session.apply((s) => insertLines(s, 's1', 'row', 0, 1))
		// Another device changes name2's value, on row 3 now.
		session.load(parseSheet(serializeSheet({ ...session.spreadsheet, cells: session.spreadsheet.cells.map((c) => (c.cell === 'B3' ? { ...c, input: 'theirs' } : c)) })), false)
		session.undo()
		expect([inputAt(session, 'A2'), inputAt(session, 'B2'), inputAt(session, 'B3')]).toEqual(['name2', 'theirs', 'v3'])
		const undone = session.spreadsheet
		session.redo()
		expect([inputAt(session, 'A3'), inputAt(session, 'B3'), inputAt(session, 'B4')]).toEqual(['name2', 'theirs', 'v3'])
		// (Redone onto a version read back from the note, which no change tagged: the step itself knows the change.)
		expect(lineOpBetween(undone, session.spreadsheet)).toEqual({ kind: 'lines', sheet: 's1', axis: 'row', at: 0, count: 1 })
	})
})

/*
	A spreadsheet a newer version of Oxidian saved (its header's `version` above `sheetFormatVersion`): read only,
	whoever shows it (the view and the inline sheet load it through the session), and the person is told once.
*/
/*
	An edit ended because the note itself went or can't be written any more: the notice quotes ALL that was typed, line
	breaks included, so it can be typed (or copied) again. `#notSaved` and the hosts' `notify` cut nothing.
*/
describe('typing when the note itself goes: told, quoting all that was typed (the real session)', () => {
	/** About 500 characters over two lines, as a long note typed into a cell. */
	const long = `${'a long first line, '.repeat(13)}\n${'and a second one after the break, '.repeat(8)}`

	/**
	 * @description A session on `A1: x`, typing `typed` into B2 (or the edit opened on B2's `old` and left so), telling
	 * into `told`.
	 * @param told - the notices shown, in order
	 * @param typed - the text typed, or null to open the edit on `old` and change nothing
	 */
	function typingInB2(told: string[], typed: string | null = 'mine'): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'x', B2: 'old' }), true)
		session.select(parseRange('B2')!.start)
		if (typed === null) session.startEdit()
		else session.startEdit({ text: typed })
		return session
	}
	/** Another note, read into this pane. */
	const otherNote = () => spreadsheetWith({ A1: 'another note' })

	test('another note loaded into the pane while typing: the edit ends, told once that the spreadsheet was closed', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.load(otherNote(), true)
		expect([session.editing, told]).toEqual([null, ["The spreadsheet you were typing in was closed, so your text wasn't saved: mine"]])
	})

	test('closed while typing a long text over two lines: the notice quotes all of it', () => {
		const told: string[] = []
		const session = typingInB2(told, long)
		session.load(otherNote(), true)
		// (The premise: long, and over a line break.)
		expect([long.length > 490, long.includes('\n')]).toEqual([true, true])
		expect(told).toEqual([`The spreadsheet you were typing in was closed, so your text wasn't saved: ${long}`])
	})

	test('closed while typing: what runs before an edit ends runs first, and the notice quotes what it wrote', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.beforeEditEnds(() => session.updateEdit('mine $x$', 'mine $x$'.length))
		session.load(otherNote(), true)
		expect(told).toEqual(["The spreadsheet you were typing in was closed, so your text wasn't saved: mine $x$"])
	})

	test('another note loaded with no edit open, or one opened and left as it was: nothing told', () => {
		const told: string[] = []
		const idle = sessionOn(spreadsheetWith({ A1: 'x' }), 'A1')
		;(idle.host as { notify: (message: string) => void }).notify = (message) => told.push(message)
		idle.load(otherNote(), true)
		const unchanged = typingInB2(told, null)
		unchanged.load(otherNote(), true)
		expect([unchanged.editing, told]).toEqual([null, []])
	})

	/*
		A newer version of Oxidian saved the note on another device while this one types: it opens read only here. The
		edit ends at once, told with the text, in place of the plain notice, so Enter can't be what discards it.
	*/
	const newerSentence = (text: string) => `A newer version of Oxidian saved this spreadsheet while you were typing, so it opens read only here and your text wasn't saved: ${text}`
	const plainNewer = 'a newer version of Oxidian saved this spreadsheet, so it opens read only here. Update Oxidian to change it.'
	/** The spreadsheet as a newer version saves it, with `C3` changed there: what arrives from that device. */
	const savedNewer = (session: Session) => parseSheet(serializeSheet({ ...session.spreadsheet, header: { type: 'oxidian-sheet', version: 2 }, cells: [...session.spreadsheet.cells, { sheet: 's1', cell: 'C3', input: 'theirs' }] }))

	test('a newer format arriving while typing: the edit ends at once, told with the text in place of the plain notice', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.load(savedNewer(session), false)
		expect([session.editing, session.readOnly, told]).toEqual([null, true, [newerSentence('mine')]])
	})

	test('a newer format arriving while typing, then Enter: nothing written, nothing more told', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.load(savedNewer(session), false)
		session.commitEdit('enter')
		expect([inputAt(session, 'B2'), told.length]).toEqual(['old', 1])
	})

	test('a newer format arriving while typing a long text over two lines: the notice quotes all of it', () => {
		const told: string[] = []
		const session = typingInB2(told, long)
		session.load(savedNewer(session), false)
		expect(told).toEqual([newerSentence(long)])
	})

	test('a newer format arriving with an edit opened and left as it was: it ends, and the plain notice is told', () => {
		const told: string[] = []
		const session = typingInB2(told, null)
		session.load(savedNewer(session), false)
		expect([session.editing, told]).toEqual([null, [plainNewer]])
	})

	test('a newer note loaded into the pane while typing in the old one: told it was closed, then the plain notice', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.load(parseSheet(serializeSheet({ ...otherNote(), header: { type: 'oxidian-sheet', version: 2 } })), true)
		expect(told).toEqual(["The spreadsheet you were typing in was closed, so your text wasn't saved: mine", plainNewer])
	})

	/*
		This person's level becomes read only while they type: the view binds a new live link that says so
		(`SheetView.liveAttach`, when the level comes or changes). The edit ends at once, told with the text. Before, its
		editors turned read only, Enter cleared it, `apply` refused, and only the "Read only" label said anything.
	*/
	const readerSentence = (text: string) => `This spreadsheet became read only for you while you were typing, so your text wasn't saved: ${text}`
	/** A live link, read only or not, as the view binds one. */
	const link = (readOnly: boolean) => ({ readOnly, changed() {}, awareness: {} }) as unknown as LiveLink

	test('the live link turning read only while typing: the edit ends at once, told with the text', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.live = link(false)
		session.live = link(true)
		expect([session.editing, session.readOnly, told]).toEqual([null, true, [readerSentence('mine')]])
	})

	test('the live link turning read only while typing, then Enter: nothing written, nothing more told', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.live = link(true)
		session.commitEdit('enter')
		expect([inputAt(session, 'B2'), told.length]).toEqual(['old', 1])
	})

	test('the live link turning read only while typing a long text over two lines: the notice quotes all of it', () => {
		const told: string[] = []
		const session = typingInB2(told, long)
		session.live = link(true)
		expect(told).toEqual([readerSentence(long)])
	})

	test('the live link turning read only with no edit, or one left as it was: nothing told', () => {
		const told: string[] = []
		const idle = sessionOn(spreadsheetWith({ A1: 'x' }), 'A1')
		;(idle.host as { notify: (message: string) => void }).notify = (message) => told.push(message)
		idle.live = link(true)
		const unchanged = typingInB2(told, null)
		unchanged.live = link(true)
		expect([unchanged.editing, told]).toEqual([null, []])
	})

	/*
		The pane letting the note go has taken its text for the last save (`SheetView` saving with `clear`), and calls
		`noteClosing`: until the next note loads, nothing is taken in, since nothing would be saved. Changes made later
		for the others' agreement still go.
	*/
	/** `input` written into Sheet 1's `address`, as a command's change writes it. */
	const setInputAt = (s: Spreadsheet, address: string, input: string) => setInput(s, 's1', parseRange(address)!.start, input)
	/** A session on `A1: x`, B1 `y` written then (one step to undo), its note being let go. */
	function closing(): Session {
		const session = sessionOn(spreadsheetWith({ A1: 'x' }), 'B1')
		session.startEdit({ text: 'y' })
		session.commitEdit(null)
		session.noteClosing()
		return session
	}

	test('the note let go: typing starts no edit', () => {
		const session = closing()
		session.startEdit({ text: 'late' })
		expect(session.editing).toBeNull()
	})

	test('the note let go: a change asked here is refused, nothing made', () => {
		const session = closing()
		const before = session.spreadsheet
		expect([session.apply((s) => setInputAt(s, 'C1', 'late')), session.spreadsheet === before]).toEqual([false, true])
	})

	test('the note let go: Undo and Redo pressed do nothing', () => {
		const session = sessionOn(spreadsheetWith({ A1: 'x' }), 'B1')
		session.startEdit({ text: 'y' })
		session.commitEdit('enter')
		session.startEdit({ text: 'z' })
		session.commitEdit(null)
		// (One step to undo, B1, and one to redo, B2.)
		session.undo()
		session.noteClosing()
		session.undo()
		session.redo()
		expect([inputAt(session, 'B1'), inputAt(session, 'B2'), session.history.canUndo, session.history.canRedo]).toEqual(['y', undefined, true, true])
	})

	test('the note let go: a change made later for the others still goes (not asked here)', () => {
		const session = closing()
		expect([session.apply((s) => setInputAt(s, 'C1', 'agreed'), {}, false), inputAt(session, 'C1')]).toEqual([true, 'agreed'])
	})

	test('the note let go, then the next note loaded: it takes typing and changes as usual', () => {
		const session = closing()
		session.load(spreadsheetWith({ A1: 'next note' }), true)
		session.select(parseRange('B2')!.start)
		session.startEdit({ text: 'mine' })
		session.commitEdit(null)
		session.undo()
		session.redo()
		expect([inputAt(session, 'B2'), session.apply((s) => setInputAt(s, 'C1', 'more')), inputAt(session, 'C1')]).toEqual(['mine', true, 'more'])
	})

	test('a new live link that may still write, while typing: the edit stays open, nothing told', () => {
		const told: string[] = []
		const session = typingInB2(told)
		session.live = link(false)
		session.live = link(false)
		session.live = null
		expect([session.editing?.text, told]).toEqual(['mine', []])
	})
})

/*
	Every notice telling that typed text wasn't saved carries that text apart, whole (`notify`'s `copy`), so the host's
	notice can offer it to copy (`sheet-notice.ts`); the other notices carry nothing.
*/
describe('the text that was not saved, carried apart to copy (the real session)', () => {
	/** About 500 characters over two lines. */
	const long = `${'a long first line, '.repeat(13)}\n${'and a second one after the break, '.repeat(8)}`
	/** What the host was handed: each notice's sentence and the text it carries to copy, if any. */
	type Told = { message: string; copy: string | undefined }[]

	/**
	 * @description A session on Sheet 1 (`old` in B2, a list in A1:A4) and Data, typing `long` over Sheet 1!B2, telling
	 * into `told` with what each notice carries.
	 * @param told - each notice's sentence and its `copy`
	 */
	function typingLong(told: Told): Session {
		const host = { openLink() {}, notify: (message: string, options?: { copy?: string }) => told.push({ message, copy: options?.copy }) }
		const session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'a', A2: 'b', A3: 'c', A4: 'd', B2: 'old', 'Data!A1': 'x' }, ['Data']), true)
		session.select(parseRange('B2')!.start)
		session.startEdit({ text: long })
		return session
	}
	/** Ways an edit ends unsaved, each told. */
	const endings: Record<string, (session: Session) => void> = {
		'the tab deleted here': (session) => deleteTab(session, 's1'),
		'the row deleted': (session) => deleteSelectedLines(session, 'row'),
		'the column deleted': (session) => deleteSelectedLines(session, 'col'),
		'another note loaded': (session) => session.load(spreadsheetWith({ A1: 'another note' }), true),
		'a newer format arriving': (session) => session.load(parseSheet(serializeSheet({ ...session.spreadsheet, header: { type: 'oxidian-sheet', version: 2 } })), false),
		'the link turning read only': (session) => (session.live = { readOnly: true, changed() {}, awareness: {} } as unknown as LiveLink),
		'its row and both neighbours rewritten': (session) => session.load(parseSheet(serializeSheet(setInput(setInput(setInput(session.spreadsheet, 's1', { row: 0, col: 0 }, 'A'), 's1', { row: 1, col: 0 }, 'B'), 's1', { row: 2, col: 0 }, 'C'))), false),
		'Ctrl+Enter with another tab shown': (session) => {
			session.showSheet('s2')
			session.commitToSelection(fillTyped)
		}
	}

	for (const [how, end] of Object.entries(endings)) {
		test(`${how}: told once, the text carried apart, whole`, () => {
			const told: Told = []
			const session = typingLong(told)
			end(session)
			expect(told.map((one) => [one.message.endsWith(`: ${long}`), one.copy])).toEqual([[true, long]])
		})
	}

	test('a cell emptied (its text deleted, the edit then ended): told as before, with nothing carried to copy', () => {
		const told: Told = []
		const session = typingLong(told)
		// (Opened on B2's own `old` instead, then cleared: a change, told, with nothing typed to copy.)
		session.cancelEdit()
		session.startEdit()
		session.updateEdit('', 0)
		deleteTab(session, 's1')
		expect(told).toEqual([{ message: "The sheet you were typing in was deleted, so your text wasn't saved: ", copy: undefined }])
	})

	test('a notice about no text lost carries none (the plain newer-format notice)', () => {
		const told: Told = []
		const host = { openLink() {}, notify: (message: string, options?: { copy?: string }) => told.push({ message, copy: options?.copy }) }
		const session = new SheetSession(host as unknown as ConstructorParameters<typeof Session>[0])
		session.load(parseSheet(serializeSheet({ ...spreadsheetWith({ A1: '1' }), header: { type: 'oxidian-sheet', version: 2 } })), true)
		expect(told.map((one) => one.copy)).toEqual([undefined])
	})
})

describe('a spreadsheet in a newer format (the real session)', () => {
	/** `cells`, saved by format version `version`, as a note read back holds it. */
	const savedBy = (version: number, cells: Record<string, string>) => parseSheet(serializeSheet({ ...spreadsheetWith(cells), header: { type: 'oxidian-sheet', version } }))

	test('it opens read only, said once, and nothing changes it; one this version knows opens as before', () => {
		const told: string[] = []
		let saved = 0
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0], () => saved++)
		session.load(savedBy(2, { A1: '1' }), true)
		session.load(savedBy(2, { A1: '2' }), false)
		expect(told).toEqual(['a newer version of Oxidian saved this spreadsheet, so it opens read only here. Update Oxidian to change it.'])
		expect([session.readOnly, session.notice?.label, session.notice?.detail]).toEqual([true, 'Read only', 'Read only: a newer version of Oxidian saved this spreadsheet. Update Oxidian to change it.'])
		session.select(parseRange('A1')!.start)
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		clearSelection(session)
		insertRows(session, 'above')
		expect([inputAt(session, 'A1'), saved]).toEqual(['2', 0])
		session.load(savedBy(1, { A1: '3' }), false)
		session.startEdit({ text: '5' })
		session.commitEdit(null)
		expect([session.readOnly, session.notice, inputAt(session, 'A1'), saved]).toEqual([false, null, '5', 1])
	})

	test("today's notes say version 1, as they always did: nothing written changes", () => {
		expect(serializeSheet(spreadsheetWith({ A1: '1' })).split('\n')[0]).toBe('{"type":"oxidian-sheet","version":1}')
	})
})

/*
	Changes arriving while this person types (`line-shift.ts`, rule v5, `SheetSession.load`): the draft is written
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

	/*
		The tab typed in deleted: the edit ends and the notice shows what was typed, saying the tab "was deleted", never
		where. It may have been deleted here: a tab's own menu keeps the edit open (its tab's mousedown keeps the focus
		in the editor, `Tabs.svelte`, and Obsidian's menu keeps it on every press in the menu), so Delete there ends it
		as the tab goes (`#endEditOnTabGone`). Left open, Enter threw (`setInput: no sheet`) and wrote nothing, the text
		lost with no notice, or, unchanged, showed the tab gone; and the next change to arrive told the person who had
		deleted it "deleted elsewhere".
	*/
	describe('the tab typed in deleted: the edit ends, said "was deleted", wherever that was done', () => {
		const said = "The sheet you were typing in was deleted, so your text wasn't saved: mine"
		/** The cells on Data, as a spreadsheet holds them. */
		const onData = (s: Spreadsheet | null) => (s?.cells ?? []).filter((cell) => cell.sheet === 's2').map((cell) => `${cell.cell}=${cell.input}`)

		/**
		 * @description A session on Sheet 1 and Data (`old` in Data!B2), typing over Data!B2, telling into `told` and
		 * saving into `saved`.
		 * @param told - the notices shown, in order
		 * @param saved - the last spreadsheet handed to the host to save
		 * @param typed - `mine` typed over it, or the edit opened on `old` and left as it was
		 * @returns the session, its edit open on Data!B2 with Data shown
		 */
		function typingOnData(told: string[], saved: { last: Spreadsheet | null }, typed: 'mine' | 'unchanged' = 'mine'): Session {
			const host = { openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0]
			const session = new SheetSession(host, (spreadsheet) => (saved.last = spreadsheet))
			session.load(spreadsheetWith({ A1: 'x', 'Data!A1': 'd', 'Data!B2': 'old' }, ['Data']), true)
			session.showSheet('s2')
			session.select(parseRange('B2')!.start)
			if (typed === 'mine') session.startEdit({ text: 'mine' })
			else session.startEdit()
			return session
		}

		/*
			Each claim of a Delete from the tab's menu is its own case, none reached only through another's assertion:
			an edit left open fails the Enter case by Enter's own throw, and one told yet left open fails the arrival case
			by being told twice.
		*/
		test("deleted here, from the tab's menu while typing: the edit ends as the tab goes, told so", () => {
			const told: string[] = []
			const session = typingOnData(told, { last: null })
			deleteTab(session, 's2')
			expect([session.editing, session.sheetId, session.spreadsheet.sheets.map((sheet) => sheet.name), told]).toEqual([null, 's1', ['Sheet 1'], [said]])
		})

		test("deleted here, from the tab's menu while typing: Enter then throws nothing and writes nowhere", () => {
			const [told, saved] = [[] as string[], { last: null as Spreadsheet | null }]
			const session = typingOnData(told, saved)
			deleteTab(session, 's2')
			expect(() => session.commitEdit('enter')).not.toThrow()
			// (The deletion was saved, so the save read is a real one: no `mine` in it, and no cell of Data's.)
			const mine = (s: Spreadsheet | null) => (s?.cells ?? []).filter((cell) => cell.input === 'mine').map((cell) => `${cell.sheet}!${cell.cell}`)
			expect([session.sheetId, mine(session.spreadsheet), onData(session.spreadsheet), mine(saved.last), onData(saved.last)]).toEqual(['s1', [], [], [], []])
		})

		test("deleted here, from the tab's menu while typing: nothing told again as the next change arrives", () => {
			const told: string[] = []
			const session = typingOnData(told, { last: null })
			deleteTab(session, 's2')
			session.load(arriving(session, touching('A2', { input: 'theirs' })), false)
			expect([inputAt(session, 'A2'), told]).toEqual(['theirs', [said]])
		})

		test('deleted here with nothing typed: the edit ends unsaid', () => {
			const told: string[] = []
			const session = typingOnData(told, { last: null }, 'unchanged')
			deleteTab(session, 's2')
			expect([session.editing, told]).toEqual([null, []])
		})

		test('deleted here with nothing typed: Enter then throws nothing and leaves the tab shown where it is', () => {
			const told: string[] = []
			const session = typingOnData(told, { last: null }, 'unchanged')
			deleteTab(session, 's2')
			expect(() => session.commitEdit('enter')).not.toThrow()
			expect([session.sheetId, onData(session.spreadsheet), told]).toEqual(['s1', [], []])
		})

		test('deleted on another device: the same sentence, true there too', () => {
			const told: string[] = []
			const session = typingOnData(told, { last: null })
			session.load(arriving(session, (s) => deleteSheet(s, 's2')), false)
			expect([session.editing, session.spreadsheet.sheets.map((sheet) => sheet.name), told]).toEqual([null, ['Sheet 1'], [said]])
		})

		/*
			The tab typed in is not always the tab shown, nor the tab deleted. Typing `=` on Data and picking on Sheet 1
			shows Sheet 1 while the edit stays on Data: deleting Data must end it all the same (an end keyed on the tab
			SHOWN would leave it on Data gone, and Enter threw). Deleting a third tab must leave it alone (an end on ANY
			deletion would end it, told a false "was deleted").
		*/

		/**
		 * @description `=` typed over Data!B2, then Sheet 1 shown and its B1 picked into it: the edit is on Data, Sheet 1
		 * the tab shown.
		 * @param told - the notices shown, in order
		 * @param saved - the last spreadsheet handed to the host to save
		 * @returns the session, and the formula as it then stands (`='Sheet 1'!B1`, as picking writes it)
		 */
		function pickingOnSheet1(told: string[], saved: { last: Spreadsheet | null }): { session: Session; typed: string } {
			const session = typingOnData(told, saved, 'unchanged')
			session.updateEdit('=', 1)
			session.showSheet('s1')
			session.pick(parseRange('B1')!.start)
			return { session, typed: session.editing!.text }
		}

		test('Data deleted while its edit picks on Sheet 1 (the tab shown not the one deleted): the edit ends, told once', () => {
			const [told, saved] = [[] as string[], { last: null as Spreadsheet | null }]
			const { session, typed } = pickingOnSheet1(told, saved)
			// (The premise: the edit is on Data, picking on the tab shown.)
			expect([session.editing?.sheetId, session.sheetId, typed]).toEqual(['s2', 's1', "='Sheet 1'!B1"])
			deleteTab(session, 's2')
			expect([session.editing, session.sheetId, told]).toEqual([null, 's1', [`The sheet you were typing in was deleted, so your text wasn't saved: ${typed}`]])
		})

		test('Data deleted while its edit picks on Sheet 1: Enter then throws nothing and writes the formula nowhere', () => {
			const [told, saved] = [[] as string[], { last: null as Spreadsheet | null }]
			const { session, typed } = pickingOnSheet1(told, saved)
			deleteTab(session, 's2')
			expect(() => session.commitEdit('enter')).not.toThrow()
			expect([session.sheetId, session.spreadsheet.cells.filter((cell) => cell.input === typed).map((cell) => `${cell.sheet}!${cell.cell}`)]).toEqual(['s1', []])
		})

		/**
		 * @description A session on Sheet 1, Data and Other (`old` in Sheet 1!B2), typing `mine` over Sheet 1!B2, the tab
		 * shown, telling into `told`.
		 * @param told - the notices shown, in order
		 * @returns the session, its edit open on Sheet 1!B2
		 */
		function typingBesideOther(told: string[]): Session {
			const host = { openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0]
			const session = new SheetSession(host)
			session.load(spreadsheetWith({ A1: 'x', B2: 'old', 'Data!A1': 'd', 'Other!A1': 'o' }, ['Data', 'Other']), true)
			session.select(parseRange('B2')!.start)
			session.startEdit({ text: 'mine' })
			return session
		}

		test('another tab deleted from its menu while typing: the edit stays open, nothing told', () => {
			const told: string[] = []
			const session = typingBesideOther(told)
			deleteTab(session, 's3')
			expect([session.spreadsheet.sheets.map((sheet) => sheet.name), session.editing?.sheetId, session.editing?.text, told]).toEqual([['Sheet 1', 'Data'], 's1', 'mine', []])
		})

		test('another tab deleted from its menu while typing: Enter then writes the text into its own cell', () => {
			const told: string[] = []
			const session = typingBesideOther(told)
			deleteTab(session, 's3')
			session.commitEdit('enter')
			expect([inputAt(session, 'B2'), told]).toEqual(['mine', []])
		})

		/*
			However the edit ends, what `beforeEditEnds` asked runs first: a cell's editor leaves a maths field with the
			focus, which writes the field's text into the edit (`FormulaInput.svelte`, `CellTextEditor.leaveField`).
			Here the listener stands in for that write, so the notice must quote the text it wrote.
		*/
		test('the tab typed in deleted, here or on another device: what runs before an edit ends runs first, and the notice quotes what it wrote', () => {
			const ends = { here: 0, there: 0 }
			const withField = (place: keyof typeof ends, told: string[]) => {
				const session = typingOnData(told, { last: null })
				session.beforeEditEnds(() => {
					ends[place]++
					session.updateEdit('mine $x$', 'mine $x$'.length)
				})
				return session
			}
			const [toldHere, toldThere] = [[] as string[], [] as string[]]
			deleteTab(withField('here', toldHere), 's2')
			const there = withField('there', toldThere)
			there.load(arriving(there, (s) => deleteSheet(s, 's2')), false)
			const quoted = ["The sheet you were typing in was deleted, so your text wasn't saved: mine $x$"]
			expect([ends, toldHere, toldThere]).toEqual([{ here: 1, there: 1 }, quoted, quoted])
		})
	})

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

	test('ended by a change arriving: what runs before an edit ends runs first, and the notice quotes what it wrote', () => {
		const told: string[] = []
		const session = typingIn(expenses, 'D5', told)
		let ran = 0
		// (A stand-in for a maths field's text written into the edit as it ends: `FormulaInput.svelte`.)
		session.beforeEditEnds(() => {
			ran++
			session.updateEdit('mine $x$', 'mine $x$'.length)
		})
		const rewrite = (s: Spreadsheet) => [4, 5, 6].reduce((sheet, row) => touching(`B${row}`, { input: `new${row}` })(sheet), s)
		session.load(arriving(session, rewrite), false)
		expect([session.editing, ran, told]).toEqual([null, 1, ["The sheet changed around the cell you were typing in (D5), so your text wasn't saved: mine $x$"]])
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

	test('Ctrl+Enter into D2:D3, rows moved below it and a cell of row 3 edited in the same arrival: refuses', () => {
		// (Rows reordered anywhere: every row of the range must be found exactly where it was, and row 3 changed.)
		const told: string[] = []
		const session = typingIn(records, 'D2', told)
		session.extendSelection(parseRange('D3')!.start)
		session.load(arriving(session, (s) => moveLines(touching('A3', { input: 'renamed' })(s), 's1', 'row', 6, 1, 9)), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told.length]).toEqual([[], 1])
	})

	test('Ctrl+Enter into a range whose rows and columns all stayed: it fills the range', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		const session = typingIn(list, 'B2')
		session.extendSelection(parseRange('B3')!.start)
		session.load(arriving(session, touching('A9', { input: 'renamed' })), false)
		session.commitToSelection(fillTyped)
		expect(drafts(session)).toEqual(['B2', 'B3'])
	})
	// (Ten records sorted by amount but for rows 3 and 8, which a sort by amount swaps; the same with a name
	// shared by rows 4 and 8, which the sort swaps, and a pull from another sheet in column D.)
	const sortable = Object.fromEntries([1, 2, 8, 4, 5, 6, 7, 3, 9, 10].flatMap((amount, i) => [[`A${i + 1}`, `p${i + 1}`], [`B${i + 1}`, String(amount)]]))
	const pulling = Object.fromEntries([1, 2, 3, 8, 5, 6, 7, 4, 9, 10].flatMap((amount, i) => [[`A${i + 1}`, i === 3 || i === 7 ? 'same' : `p${i + 1}`], [`B${i + 1}`, String(amount)], [`D${i + 1}`, `=Data!B${i + 1}`]]))
	/** The real sort of A1:D10 by column B's numbers, as `sortRange` does it (references shifted with their rows). */
	const byAmount = (s: Spreadsheet) =>
		sortRange(s, 's1', parseRange('A1:D10')!, [{ col: 1 }], false, (row, col) => Number(cellAt(s, 's1', { row, col })?.input ?? ''))

	// (Ten records: a name, an amount and a city; the cells one types beside are empty columns D on.)
	const records = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`B${i + 1}`, String(i % 3)], [`C${i + 1}`, ['oslo', 'rome'][i % 2]]]).flat())

	test('a row dragged whose only difference is a reference to another sheet: ended (read relative, every row is alike)', () => {
		const sheet = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`A${i + 1}`, `=Data!A${i + 1}`]))
		const { session, written, told } = afterArrivals(sheet, 'B5', (s) => moveLines(s, 's1', 'row', 4, 1, 1))
		expect([inputAt(session, 'A2'), written, told]).toEqual(['=Data!A5', [], [ended('B5')]])
	})

	test('a row dragged that tells itself apart as written and read relative: it follows its row', () => {
		const sheet = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [[`A${i + 1}`, `=Data!A${i + 1}`], [`C${i + 1}`, `n${i + 1}`]]).flat())
		const { session, written, told } = afterArrivals(sheet, 'B5', (s) => moveLines(s, 's1', 'row', 4, 1, 1))
		expect([inputAt(session, 'A2'), written, told]).toEqual(['=Data!A5', ['B2'], []])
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
		const { session, written } = afterArrivals(sortable, 'D3', byAmount)
		expect([written, inputAt(session, 'A8')]).toEqual([['D8'], 'p3'])
	})

	test('a sort swapping two records alike but for the amount, beside a pull from another sheet: ended, nothing written', () => {
		// (The sort rewrote the pull with the row, so as written its record is found nowhere: no exact match.)
		const { session, written, told } = afterArrivals(pulling, 'E4', byAmount)
		expect([inputAt(session, 'B8'), inputAt(session, 'D8'), written, told]).toEqual(['8', '=Data!B8', [], [ended('E4')]])
	})

	test('the same sort with two pulls per record (its content as written then differs in two cells): ended, nothing written', () => {
		const twoPulls = { ...pulling, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`F${i + 1}`, `=Data!C${i + 1}`])) }
		const byAmountWide = (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:F10')!, [{ col: 1 }], false, (row, col) => Number(cellAt(s, 's1', { row, col })?.input ?? ''))
		const { session, written, told } = afterArrivals(twoPulls, 'E4', byAmountWide)
		expect([inputAt(session, 'F8'), written, told]).toEqual(['=Data!C8', [], [ended('E4')]])
	})

	test('its columns swapped while rows moved, the two columns sharing a header: ended, not written into the other', () => {
		// (Row 3 holds its name alone, so it is found wherever it goes: only the column can tell it wrong.)
		const sheet = { A1: 'p1', B1: 'x', C1: 'x', A2: 'p2', B2: 'b2', C2: 'c2', A3: 'p3', A4: 'p4', B4: 'b4', C4: 'c4' }
		const swappedAndMoved = (s: Spreadsheet) => moveLines(moveLines(s, 's1', 'col', 2, 1, 1), 's1', 'row', 3, 1, 1)
		const { session, written, told } = afterArrivals(sheet, 'B3', swappedAndMoved)
		expect([inputAt(session, 'B2'), written, told]).toEqual(['c4', [], [ended('B3')]])
	})

	test('Ctrl+Enter into B3:B4 beside a twin of row 4 edited and sorted past it: refuses', () => {
		const twins = { A1: 'same', B1: '1', C1: '=Data!B1', A2: 'same', B2: '2', C2: '=Data!B2', A3: 'same', B3: '3', C3: '=Data!B3', A4: 'same', B4: '3', C4: '=Data!B4' }
		const retypedAndSorted = (s: Spreadsheet) => {
			const retyped = touching('B3', { input: '5' })(s)
			return sortRange(retyped, 's1', parseRange('A1:C4')!, [{ col: 1 }], false, (row, col) => Number(cellAt(retyped, 's1', { row, col })?.input ?? ''))
		}
		const told: string[] = []
		const session = typingIn(twins, 'D3', told)
		session.extendSelection(parseRange('D4')!.start)
		session.load(arriving(session, retypedAndSorted), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told.length]).toEqual([[], 1])
	})

	test('Ctrl+Enter into B3:B4 while its record, alike the rest but for the amount, is sorted to the top: refuses', () => {
		const alike = { A1: 'same', B1: 'same', C1: '3', D1: '=C1', E1: '=Data!B1', A2: 'same', B2: 'same', C2: '4', D2: '=D1+C2', E2: '=Data!B2', A3: 'same', B3: 'same', C3: '4', D3: '=D2+C3', E3: '=Data!B3', A4: 'same', B4: 'same', C4: '1', D4: '=D3+C4', E4: '=Data!B4' }
		const byC = (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:E4')!, [{ col: 2 }], false, (row, col) => Number(cellAt(s, 's1', { row, col })?.input ?? ''))
		const told: string[] = []
		const session = typingIn(alike, 'F3', told)
		session.extendSelection(parseRange('F4')!.start)
		session.load(arriving(session, byC), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told.length]).toEqual([[], 1])
	})

	test('its names column replaced by a new one and a record typed in above, in one arrival: ended, not written into the new column', () => {
		// (Its row is found, moved down by one; its column holds, at every row found so, something else now.)
		const before = { A5: 'open', B5: 'ann', C5: '4', E5: '=Data!B5', D5: '=C5', A3: 'done', B3: 'cat', C3: '2', E3: '=Data!B3', D3: '=D2+C3', A4: 'done', B4: 'bob', C4: '3', E4: '=Data!B4', D4: '=D3+C4', A6: 'done', B6: 'ann', C6: '4', E6: '=Data!B6', D6: '=D5+C6', A1: 'done', B1: 'cat', C1: '1', E1: '=Data!B1', D1: '=#REF!+C1', A2: 'open', B2: 'ann', C2: '1', E2: '=Data!B2', D2: '=D1+C2' }
		const after = { A6: 'open', C6: '4', E6: '=Data!B5', D6: '=C6', A4: 'done', C4: '2', E4: '=Data!B3', D4: '=D3+C4', A5: 'done', C5: '3', E5: '=Data!B4', D5: '=D4+C5', A7: 'done', C7: '4', E7: '=Data!B6', D7: '=D6+C7', A2: 'done', C2: '1', E2: '=Data!B1', D2: '=#REF!+C2', A3: 'open', C3: '1', E3: '=Data!B2', D3: '=D2+C3', A1: 'open', C1: '2', E1: '=Data!B1', B1: 'y', B2: 'x', B3: 'x', B4: 'x', B5: 'x', B6: 'x', B7: 'y' }
		const { written, told } = afterArrivals(before, 'B1', () => spreadsheetWith(after))
		expect([written, told]).toEqual([[], [ended('B1')]])
	})

	test('a twin of its column next to it edited and swapped with it (reads as its own column edited): ended', () => {
		const twins = { A1: 'same', B1: 'same', C1: '1', A2: 'same', B2: 'same', C2: '2', A3: 'same', B3: 'same', C3: '3', A4: 'same', B4: 'same', C4: '4' }
		const editedAndSwapped = (s: Spreadsheet) => moveLines(touching('A1', { input: 'edited' })(s), 's1', 'col', 1, 1, 0)
		const { session, written, told } = afterArrivals(twins, 'B4', editedAndSwapped)
		expect([inputAt(session, 'B1'), written, told]).toEqual(['edited', [], [ended('B4')]])
	})

	test('a twin of its record next to it edited and sorted past it (reads as its own row edited): ended', () => {
		// (Rows 3 and 4 alike in every input read relative; row 3's amount retyped to 5 and sorted below row 4: the
		// note now reads exactly as if C4 had been retyped. It must not write into the record that moved in.)
		const twins = { A1: 'same', B1: '1', C1: '=Data!B1', A2: 'same', B2: '2', C2: '=Data!B2', A3: 'same', B3: '3', C3: '=Data!B3', A4: 'same', B4: '3', C4: '=Data!B4' }
		const retypedAndSorted = (s: Spreadsheet) => {
			const retyped = touching('B3', { input: '5' })(s)
			return sortRange(retyped, 's1', parseRange('A1:C4')!, [{ col: 1 }], false, (row, col) => Number(cellAt(retyped, 's1', { row, col })?.input ?? ''))
		}
		const { session, written, told } = afterArrivals(twins, 'D4', retypedAndSorted)
		expect([inputAt(session, 'B4'), inputAt(session, 'C4'), written, told]).toEqual(['5', '=Data!B4', [], [ended('D4')]])
	})

	test('records alike but for the amount, its own sorted to the top (its running total turned #REF!): ended', () => {
		// (Row 4 then differs from before in the amount alone, between unchanged neighbours, and its own record, a
		// cell changed in moving, is found nowhere exactly: only nearly, at the top.)
		const alike = { A1: 'same', B1: 'same', C1: '3', D1: '=C1', E1: '=Data!B1', A2: 'same', B2: 'same', C2: '4', D2: '=D1+C2', E2: '=Data!B2', A3: 'same', B3: 'same', C3: '4', D3: '=D2+C3', E3: '=Data!B3', A4: 'same', B4: 'same', C4: '1', D4: '=D3+C4', E4: '=Data!B4' }
		const byC = (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:E4')!, [{ col: 2 }], false, (row, col) => Number(cellAt(s, 's1', { row, col })?.input ?? ''))
		const { session, written, told } = afterArrivals(alike, 'B4', byC)
		expect([inputAt(session, 'D1'), written, told]).toEqual(['=#REF!+C1', [], [ended('B4')]])
	})

	test('Ctrl+Enter into E3:E4 while that sort swaps row 4 away: nothing written, notice shown', () => {
		const told: string[] = []
		const session = typingIn(pulling, 'E3', told)
		session.extendSelection(parseRange('E4')!.start)
		session.load(arriving(session, byAmount), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told]).toEqual([[], ["The sheet changed around the cells you were typing into, so your text wasn't saved: mine"]])
	})

	test('its record moved and edited while a record alike but for its pull moved to where the pulls read alike: ended', () => {
		// (Moved lines keep `=Data!B4` as written, so read relative the second record reads as the first did.)
		const sheet = { A1: 'p1', B1: '1', C1: '=Data!B1', A2: 'p2', B2: '2', C2: '=Data!B2', A3: 'p3', B3: '3', C3: '=Data!B3', A4: 'p4', B4: '4', C4: '=Data!B4', A5: 'same', B5: '5', C5: '=Data!B4', A6: 'same', B6: '5', C6: '=Data!B1', A7: 'p7', B7: '7', C7: '=Data!B7', A8: 'p8', B8: '8', C8: '=Data!B8' }
		const moves = (s: Spreadsheet) => {
			const xMoved = moveLines(s, 's1', 'row', 4, 1, 7)
			const yMoved = moveLines(xMoved, 's1', 'row', 4, 1, 1)
			return touching('B8', { input: '6' })(yMoved)
		}
		const { session, written, told } = afterArrivals(sheet, 'D5', moves)
		expect([inputAt(session, 'C2'), inputAt(session, 'C8'), written, told]).toEqual(['=Data!B1', '=Data!B4', [], [ended('D5')]])
	})

	test('typing in an empty cell of a column whose every other cell is cleared: it writes (a clear, not a deletion)', () => {
		const sheet = { A1: 'p1', A2: 'p2', A3: 'p3', A4: 'p4', C1: 'x', C2: 'y' }
		const { written, told } = afterArrivals(sheet, 'C3', touchingAll({ C1: '', C2: '' }))
		expect([written, told]).toEqual([['C3'], []])
	})

	test('Ctrl+Enter into D2:D3 while row 3 is replaced by another record in place (two cells changed): refuses', () => {
		const told: string[] = []
		const session = typingIn(records, 'D2', told)
		session.extendSelection(parseRange('D3')!.start)
		session.load(arriving(session, touchingAll({ A3: 'other', B3: '9' })), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told.length]).toEqual([[], 1])
	})

	test('its row, holding something else, deleted as the last row: ended, not kept where the row was', () => {
		const list = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`B${i + 1}`, String(i)]]).flat())
		const { written, told } = afterArrivals(list, 'B6', (s) => deleteLines(s, 's1', 'row', 5, 1))
		expect([written, told]).toEqual([[], [ended('B6')]])
	})

	test('its cell, holding something, deleted with the last column: ended, not kept where the column was', () => {
		const list = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`B${i + 1}`, String(i)], [`C${i + 1}`, `c${i}`]]).flat())
		const { written, told } = afterArrivals(list, 'C3', (s) => deleteLines(s, 's1', 'col', 2, 1))
		expect([written, told]).toEqual([[], [ended('C3')]])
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
	Typing on one tab while another is shown (picking a cell for a formula, or just looking): the selection
	Ctrl+Enter fills is the edit's tab's, so a change on the tab shown must not move it, and a change on the edit's
	tab must judge it there.
*/
describe('typing on one tab, another shown (the real session)', () => {
	const told: string[] = []
	/** A session on Sheet 1 and Data, typing `text` into `cell` of Sheet 1 with `range` selected, Data then shown. */
	function typingThenData(text: string, cell: string, range = cell) {
		told.length = 0
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		const cells = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [[`A${i + 1}`, `p${i + 1}`], [`Data!B${i + 1}`, String(i)]]).flat())
		session.load(spreadsheetWith(cells, ['Data']), true)
		session.select(parseRange(cell)!.start)
		session.startEdit({ text })
		session.extendSelection(parseRange(range)!.end)
		session.showSheet('s2')
		return session
	}
	const arrive = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => session.load(parseSheet(serializeSheet(change(session.spreadsheet))), false)
	const written = (session: Session, text: string) => session.spreadsheet.cells.filter((cell) => cell.sheet === 's1' && cell.input?.startsWith(text)).map((cell) => cell.cell)

	test('picking on Data, a row inserted on Data: Ctrl+Enter fills its own cell, not the one below', () => {
		const session = typingThenData('=SUM(', 'D2')
		session.pick(parseRange('B4')!.start)
		arrive(session, (s) => insertLines(s, 's2', 'row', 0, 1))
		session.commitToSelection(fillTyped)
		expect([written(session, '=SUM('), told]).toEqual([['D2'], []])
	})

	test('picking on Data with D2:D3 selected, a row inserted on Sheet 1: Ctrl+Enter refuses, nothing written', () => {
		const session = typingThenData('=SUM(', 'D2', 'D3')
		session.pick(parseRange('B1')!.start)
		arrive(session, (s) => insertLines(s, 's1', 'row', 0, 1))
		session.commitToSelection(fillTyped)
		expect([written(session, '=SUM('), told.length]).toEqual([[], 1])
	})

	test('Data shown without picking (its selection from A1): Ctrl+Enter refuses rather than fill Sheet 1 there', () => {
		const session = typingThenData('mine', 'D2')
		session.commitToSelection(fillTyped)
		expect([written(session, 'mine'), told]).toEqual([[], ["The selected cells are on another tab than the cell you were typing in, so your text wasn't saved: mine"]])
	})
})

/*
	A command of rows or columns from the cell's own menu while typing: a right-press on the row's header moves the focus
	to the grid, which commits nothing, so the menu runs with the edit open (review 🟡2). The edit goes with its cell
	through this pane's own change, known exactly (`#editThroughOwn`), or ends, told, where its row or column went.
	Before, it stayed put: Delete row wrote the draft over cap's 3, and Insert row above into the new empty row.
*/
describe("a row or column command from the cell's menu while typing (the real session)", () => {
	const list = { A1: 'Name', B1: 'Qty', A2: 'pen', B2: '1', A3: 'ink', B3: '2', A4: 'cap', B4: '3' }
	const rowGone = "The row you were typing in was deleted, so your text wasn't saved: mine"
	const colGone = "The column you were typing in was deleted, so your text wasn't saved: mine"
	/** The list's rows as `Name|Qty` (C too, where a column was inserted), from row 1 to `rows`. */
	const rowsOf = (session: Session, rows: number, cols = 'AB') =>
		Array.from({ length: rows }, (_, r) => [...cols].map((col) => inputAt(session, `${col}${r + 1}`) ?? '').join('|'))
	/** Where `mine` was written on Sheet 1. */
	const mine = (session: Session) => session.spreadsheet.cells.filter((cell) => cell.input === 'mine').map((cell) => `${cell.sheet}!${cell.cell}`)

	/**
	 * @description A session on the list, typing `mine` over ink's Qty (B3), telling into `told`.
	 * @param told - the notices shown, in order
	 * @param hold - when given, a change of rows or columns is held back as the view's agreement does (`gate`), its
	 * retry kept here to be made later
	 */
	function typingInInk(told: string[], hold?: { retry: (() => boolean) | null }): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(list), true)
		if (hold) {
			// (As the view's: only a change of rows or columns waits; a cell typed in goes at once.)
			session.gate = (before, next, retry) => {
				if (!lineOpBetween(before, next)) return true
				hold.retry = retry
				return false
			}
		}
		session.select(parseRange('B3')!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('Delete row 3, its own: the edit ends, told the row was deleted', () => {
		const told: string[] = []
		const session = typingInInk(told)
		deleteSelectedLines(session, 'row')
		expect([session.editing, told]).toEqual([null, [rowGone]])
	})

	test("Delete row 3, its own, then Enter: cap's 3 is untouched and the draft is written nowhere", () => {
		const session = typingInInk([])
		deleteSelectedLines(session, 'row')
		session.commitEdit('enter')
		expect([rowsOf(session, 3), mine(session)]).toEqual([['Name|Qty', 'pen|1', 'cap|3'], []])
	})

	test("Insert row above, then Enter: the draft goes into ink's row, the new row left empty", () => {
		const told: string[] = []
		const session = typingInInk(told)
		insertRows(session, 'above')
		session.commitEdit('enter')
		expect([rowsOf(session, 5), told]).toEqual([['Name|Qty', 'pen|1', '|', 'ink|mine', 'cap|3'], []])
	})

	test('a row deleted above it, then Enter: the draft follows ink up a row', () => {
		const told: string[] = []
		const session = typingInInk(told)
		session.apply((s) => deleteLines(s, 's1', 'row', 1, 1))
		session.commitEdit('enter')
		expect([rowsOf(session, 3), told]).toEqual([['Name|Qty', 'ink|mine', 'cap|3'], []])
	})

	test('Insert column left, then Enter: the draft goes into the Qty column, now C, the new column left empty', () => {
		const told: string[] = []
		const session = typingInInk(told)
		insertColumns(session, 'left')
		session.commitEdit('enter')
		expect([rowsOf(session, 4, 'ABC'), told]).toEqual([['Name||Qty', 'pen||1', 'ink||mine', 'cap||3'], []])
	})

	test('Delete column B, its own: the edit ends, told the column was deleted, and Enter writes nowhere', () => {
		const told: string[] = []
		const session = typingInInk(told)
		deleteSelectedLines(session, 'col')
		session.commitEdit('enter')
		expect([told, rowsOf(session, 4, 'A'), mine(session)]).toEqual([[colGone], ['Name', 'pen', 'ink', 'cap'], []])
	})

	test('Delete row 3 held back for the others to agree, made later: the same, told the row was deleted', () => {
		const told: string[] = []
		const hold = { retry: null as (() => boolean) | null }
		const session = typingInInk(told, hold)
		deleteSelectedLines(session, 'row')
		// (The premise: held, nothing made yet, the edit still open.)
		expect([rowsOf(session, 4), session.editing?.text]).toEqual([['Name|Qty', 'pen|1', 'ink|2', 'cap|3'], 'mine'])
		hold.retry!()
		session.commitEdit('enter')
		expect([told, rowsOf(session, 3), mine(session)]).toEqual([[rowGone], ['Name|Qty', 'pen|1', 'cap|3'], []])
	})

	test('Insert row above held back, made later: the draft goes into ink\'s row', () => {
		const told: string[] = []
		const hold = { retry: null as (() => boolean) | null }
		const session = typingInInk(told, hold)
		insertRows(session, 'above')
		hold.retry!()
		session.commitEdit('enter')
		expect([rowsOf(session, 5), told]).toEqual([['Name|Qty', 'pen|1', '|', 'ink|mine', 'cap|3'], []])
	})

	test('rows inserted on another tab while picking there: the edit stays on its own cell', () => {
		const told: string[] = []
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ ...list, 'Data!B2': '5' }, ['Data']), true)
		session.select(parseRange('B3')!.start)
		session.startEdit({ text: '=' })
		session.showSheet('s2')
		session.pick(parseRange('B2')!.start)
		session.apply((s) => insertLines(s, 's2', 'row', 0, 2))
		session.commitEdit('enter')
		expect([inputAt(session, 'B3'), told]).toEqual(['=Data!B2', []])
	})

	/*
		Held back and made later, beside a twin row: the selection Ctrl+Enter fills must go through the command exactly as
		the edit does (`opShift`). Read by content, it stayed on the row that slid into the edit's place while the edit
		went with its record, and Ctrl+Enter overwrote rent's 500 (0.6.1 review, 🔴1).
	*/
	/** Two `food` rows and rent, typing `25` over food 20's amount (B3), changes of rows held back for the others. */
	function typingBesideATwin(told: string[], hold: { retry: (() => boolean) | null }): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'Category', B1: 'Amount', A2: 'food', B2: '10', A3: 'food', B3: '20', A4: 'rent', B4: '500' }), true)
		session.gate = (before, next, retry) => {
			if (!lineOpBetween(before, next)) return true
			hold.retry = retry
			return false
		}
		session.select(parseRange('B3')!.start)
		session.startEdit({ text: '25' })
		return session
	}

	test('Move row down held back beside a twin, made later, then Ctrl+Enter: food takes 25, rent keeps 500', () => {
		const told: string[] = []
		const hold = { retry: null as (() => boolean) | null }
		const session = typingBesideATwin(told, hold)
		moveSelectedLines(session, 'row', 1)
		// (The premise: held, nothing moved yet.)
		expect(rowsOf(session, 4)).toEqual(['Category|Amount', 'food|10', 'food|20', 'rent|500'])
		hold.retry!()
		session.commitToSelection(fillTyped)
		expect([rowsOf(session, 4), told]).toEqual([['Category|Amount', 'food|10', 'rent|500', 'food|25'], []])
	})

	test('Insert row above held back beside a twin, made later, then Ctrl+Enter: the draft goes into its record, the new row left empty', () => {
		const told: string[] = []
		const hold = { retry: null as (() => boolean) | null }
		const session = typingBesideATwin(told, hold)
		insertRows(session, 'above')
		hold.retry!()
		session.commitToSelection(fillTyped)
		expect([rowsOf(session, 5), told]).toEqual([['Category|Amount', 'food|10', '|', 'food|25', 'rent|500'], []])
	})

	test('B3:B4 selected for Ctrl+Enter, Move row down held beside a twin, made later: the range the move broke up refuses, nothing written', () => {
		const told: string[] = []
		const hold = { retry: null as (() => boolean) | null }
		const session = typingBesideATwin(told, hold)
		const range = parseRange('B3:B4')!
		session.selection = { ranges: [range], active: range.start, focus: range.end }
		session.apply((s) => moveLines(s, 's1', 'row', 2, 1, 3))
		hold.retry!()
		session.commitToSelection(fillTyped)
		expect([rowsOf(session, 4), told]).toEqual([['Category|Amount', 'food|10', 'rent|500', 'food|20'], ["The sheet changed around the cells you were typing into, so your text wasn't saved: 25"]])
	})
})

/*
	A change of tabs that forces the selection away from the cell being typed in (review 🟡3): the tab shown deleted, by
	a change arriving or from this pane's tab menu, or New sheet or Duplicate while typing. The selection goes back to
	the cell typed in (`#selectionBackToEdit`). Before, it was left at the forced tab's A1: Ctrl+Enter filled A1 of the
	edit's tab, over "What", unsaid, and Enter wrote C5 but moved to A2.
*/
describe('typing while a change of tabs forces the selection away (the real session)', () => {
	/**
	 * @description A session on Sheet 1 (`What` in A1, `old` in C5) and Data, typing `mine` into Sheet 1!C5 with Data
	 * shown, telling into `told`.
	 * @param told - the notices shown, in order
	 * @param picking - Data shown while picking (`=` typed first, so the selection stays C5), or shown plainly (its
	 * selection then Data's A1)
	 * @param to - the selection's far corner, from C5, when a range is selected for Ctrl+Enter to fill (C8: C5:C8)
	 */
	function typingWithDataShown(told: string[], picking: boolean, to = 'C5'): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'What', C5: 'old', 'Data!A1': 'd' }, ['Data']), true)
		session.select(parseRange('C5')!.start)
		session.extendSelection(parseRange(to)!.start)
		session.startEdit({ text: picking ? '=' : 'mine' })
		session.showSheet('s2')
		if (picking) session.updateEdit('mine', 4)
		return session
	}
	/** Ways Data, the tab shown, goes. */
	const dataGone = {
		arriving: (session: Session) => session.load(parseSheet(serializeSheet(deleteSheet(session.spreadsheet, 's2'))), false),
		here: (session: Session) => deleteTab(session, 's2')
	}
	/** Sheet 1's A1 and C5, the active cell as an address, and what was told. */
	const outcome = (session: Session, told: string[]) => [inputAt(session, 'A1'), inputAt(session, 'C5'), formatCell(session.selection.active), told]

	for (const [how, gone] of Object.entries(dataGone)) {
		for (const picking of [true, false]) {
			const shown = picking ? 'while picking there' : 'shown plainly'
			test(`Data, ${shown}, deleted (${how}): Ctrl+Enter fills C5, never A1`, () => {
				const told: string[] = []
				const session = typingWithDataShown(told, picking)
				gone(session)
				session.commitToSelection(fillTyped)
				expect(outcome(session, told)).toEqual(['What', 'mine', 'C5', []])
			})
			test(`Data, ${shown}, deleted (${how}): Enter writes C5 and moves to C6`, () => {
				const told: string[] = []
				const session = typingWithDataShown(told, picking)
				gone(session)
				session.commitEdit('enter')
				expect(outcome(session, told)).toEqual(['What', 'mine', 'C6', []])
			})
		}
	}

	/** Ways this pane shows a tab it made, while typing. */
	const made = {
		'New sheet': (session: Session) => addTab(session),
		Duplicate: (session: Session) => duplicateTab(session, 's1')
	}
	for (const [how, make] of Object.entries(made)) {
		test(`${how} while typing in C5: Ctrl+Enter fills C5, never A1`, () => {
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			session.load(spreadsheetWith({ A1: 'What', C5: 'old' }), true)
			session.select(parseRange('C5')!.start)
			session.startEdit({ text: 'mine' })
			make(session)
			// (The premise: the tab made is shown.)
			expect([session.spreadsheet.sheets.length, session.sheetId === 's1']).toEqual([2, false])
			session.commitToSelection(fillTyped)
			expect(outcome(session, told)).toEqual(['What', 'mine', 'C5', []])
		})
	}

	test('New sheet with nothing being typed: the new tab is shown from its A1', () => {
		const session = sessionOn(spreadsheetWith({ A1: 'What', C5: 'old' }), 'C5')
		addTab(session)
		expect([session.sheetId === 's1', formatCell(session.selection.active)]).toEqual([false, 'A1'])
	})

	/*
		With C5:C8 selected for Ctrl+Enter to fill, the selection put back is that range, as long as Ctrl+Enter would
		have filled it (it is on the edit's tab) and it holds the cell typed in; otherwise the cell alone.
	*/
	/** Sheet 1's C5 to C8, A1, and what was told. */
	const column = (session: Session, told: string[]) => [['C5', 'C6', 'C7', 'C8'].map((cell) => inputAt(session, cell) ?? ''), inputAt(session, 'A1'), told]
	const allFour = [['mine', 'mine', 'mine', 'mine'], 'What', []]

	for (const [how, gone] of Object.entries(dataGone)) {
		test(`C5:C8 selected, Data shown while picking there and deleted (${how}): Ctrl+Enter fills C5:C8`, () => {
			const told: string[] = []
			const session = typingWithDataShown(told, true, 'C8')
			gone(session)
			session.commitToSelection(fillTyped)
			expect(column(session, told)).toEqual(allFour)
		})
	}

	for (const [how, make] of Object.entries(made)) {
		test(`C5:C8 selected, ${how} while typing in C5: Ctrl+Enter fills C5:C8`, () => {
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			session.load(spreadsheetWith({ A1: 'What', C5: 'old' }), true)
			session.select(parseRange('C5')!.start)
			session.extendSelection(parseRange('C8')!.start)
			session.startEdit({ text: 'mine' })
			make(session)
			session.commitToSelection(fillTyped)
			expect(column(session, told)).toEqual(allFour)
		})
	}

	test('C5:C8 selected, Data then shown plainly and deleted (arriving): Ctrl+Enter fills C5 alone, the range having gone with Data', () => {
		const told: string[] = []
		const session = typingWithDataShown(told, false, 'C8')
		dataGone.arriving(session)
		session.commitToSelection(fillTyped)
		expect(column(session, told)).toEqual([['mine', '', '', ''], 'What', []])
	})

	test('a selection not holding the cell typed in (E5:E6), then New sheet: Ctrl+Enter fills C5 alone, not E5:E6', () => {
		const told: string[] = []
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ A1: 'What', C5: 'old' }), true)
		session.select(parseRange('C5')!.start)
		session.startEdit({ text: 'mine' })
		// (Set directly: no command here selects away from the cell typed in, so this grades the guard alone.)
		const away = parseRange('E5:E6')!
		session.selection = { ranges: [away], active: away.start, focus: away.end }
		addTab(session)
		session.commitToSelection(fillTyped)
		expect([inputAt(session, 'C5'), inputAt(session, 'E5'), inputAt(session, 'E6'), told]).toEqual(['mine', undefined, undefined, []])
	})
})

/*
	Undo or Redo pressed while typing (the toolbar's buttons keep the edit open: their mousedown is prevented,
	`Sheet.svelte`), review 🟡4. Ruled: it drops only the typing, as Escape does, makes no step, and tells nothing; the
	next press undoes or redoes as usual. Before, it ended the edit AND made the step: a redo of Delete took the tab
	being typed in, and what was typed, unsaid. An undo or redo held back for the others and made later still follows
	the edit, as a change arriving does.
*/
describe('Undo or Redo pressed while typing (the real session)', () => {
	/** A session telling into `told`, its spreadsheet `cells` on Sheet 1 and the tabs `sheets` after it. */
	function sessionTelling(told: string[], cells: Record<string, string>, sheets: string[] = []): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells, sheets), true)
		return session
	}
	/** The tabs' names, in order. */
	const tabs = (session: Session) => session.spreadsheet.sheets.map((sheet) => sheet.name)

	/**
	 * @description The review's P5: Data deleted, then undone, then `mine` typed over Data!B2 (`old`), so a redo would
	 * delete the tab being typed in.
	 */
	function typingOnUndeletedData(told: string[]): Session {
		const session = sessionTelling(told, { A1: 'x', 'Data!B2': 'old' }, ['Data'])
		deleteTab(session, 's2')
		session.undo()
		session.showSheet('s2')
		session.select(parseRange('B2')!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('Redo pressed while typing on a tab its step deletes (P5): only the typing goes, the tab stays, nothing told', () => {
		const told: string[] = []
		const session = typingOnUndeletedData(told)
		session.redo()
		expect([session.editing, tabs(session), session.sheetId, session.workbook.value('s2', 1, 1), session.history.canRedo, told]).toEqual([null, ['Sheet 1', 'Data'], 's2', 'old', true, []])
	})

	test('Redo pressed twice while typing on that tab (P5): the second press redoes the deletion', () => {
		const session = typingOnUndeletedData([])
		// (The premise: Data is back, being typed in, so the deletion is there to redo.)
		expect([tabs(session), session.editing?.sheetId]).toEqual([['Sheet 1', 'Data'], 's2'])
		session.redo()
		session.redo()
		expect([session.editing, tabs(session)]).toEqual([null, ['Sheet 1']])
	})

	/** The review's P6: New sheet made, then `mine` typed into its A1, so an undo would take away the tab being typed in. */
	function typingInNewSheet(told: string[]): Session {
		const session = sessionTelling(told, { A1: 'x' })
		addTab(session)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('Undo pressed while typing in a New sheet (P6): only the typing goes, the sheet stays, nothing told', () => {
		const told: string[] = []
		const session = typingInNewSheet(told)
		const made = session.sheetId
		session.undo()
		expect([session.editing, tabs(session).length, session.sheetId === made, session.history.canUndo, told]).toEqual([null, 2, true, true, []])
	})

	test('Undo pressed twice while typing in a New sheet (P6): the second press undoes New sheet', () => {
		const session = typingInNewSheet([])
		session.undo()
		session.undo()
		expect([session.editing, tabs(session)]).toEqual([null, ['Sheet 1']])
	})

	/** `x` typed into A1 (a step to undo), then `mine` being typed into B2. */
	function typingAfterAStep(told: string[]): Session {
		const session = sessionTelling(told, { A1: 'was' })
		session.startEdit({ text: 'x' })
		session.commitEdit(null)
		session.select(parseRange('B2')!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('Undo pressed while typing in another cell: only the typing goes, A1 keeps x, nothing told', () => {
		const told: string[] = []
		const session = typingAfterAStep(told)
		session.undo()
		expect([session.editing, inputAt(session, 'A1'), inputAt(session, 'B2'), told]).toEqual([null, 'x', undefined, []])
	})

	test('Undo pressed twice while typing in another cell: the second press undoes A1', () => {
		const session = typingAfterAStep([])
		session.undo()
		session.undo()
		expect([inputAt(session, 'A1'), inputAt(session, 'B2')]).toEqual(['was', undefined])
	})

	test('Undo pressed while typing: what runs before an edit ends runs first, once (a maths field leaves its focus)', () => {
		const session = typingAfterAStep([])
		let ran = 0
		session.beforeEditEnds(() => ran++)
		session.undo()
		expect([session.editing, ran]).toEqual([null, 1])
	})

	test('an undo held back for the others and made later, typing meanwhile: the edit follows, not ends', () => {
		const told: string[] = []
		const list = { A1: 'Name', B1: 'Qty', A2: 'pen', B2: '1', A3: 'ink', B3: '2', A4: 'cap', B4: '3' }
		const session = sessionTelling(told, list)
		session.apply((s) => deleteLines(s, 's1', 'row', 1, 1))
		let retry: (() => boolean) | null = null
		// (As the view's: only a change of rows or columns waits, an undo of one too.)
		session.gate = (before, next, again) => {
			if (!lineOpBetween(before, next)) return true
			retry = again
			return false
		}
		session.undo()
		// (The premise: held, pen's row not back yet.)
		expect(inputAt(session, 'A2')).toBe('ink')
		session.select(parseRange('B2')!.start)
		session.startEdit({ text: 'mine' })
		retry!()
		expect([session.editing?.row, session.editing?.text]).toEqual([2, 'mine'])
		session.commitEdit('enter')
		expect([inputAt(session, 'A2'), inputAt(session, 'B3'), told]).toEqual(['pen', 'mine', []])
	})

	test('an undo held back and made later beside a twin row, typing meanwhile: the edit follows its record through the undo, not ends', () => {
		const told: string[] = []
		const session = sessionTelling(told, { A1: 'Category', B1: 'Amount', A2: 'food', B2: '10', A3: 'food', B3: '20', A4: 'rent', B4: '500' })
		// (A row inserted above the foods, the step the undo takes back.)
		session.apply((s) => insertLines(s, 's1', 'row', 1, 1))
		let retry: (() => boolean) | null = null
		session.gate = (before, next, again) => {
			if (!lineOpBetween(before, next)) return true
			retry = again
			return false
		}
		session.undo()
		// (Typing 25 over food 20's amount, now B4, while the undo waits.)
		session.select(parseRange('B4')!.start)
		session.startEdit({ text: '25' })
		retry!()
		session.commitEdit('enter')
		const rows = [1, 2, 3, 4].map((row) => `${inputAt(session, `A${row}`)}|${inputAt(session, `B${row}`)}`)
		expect([rows, told]).toEqual([['Category|Amount', 'food|10', 'food|25', 'rent|500'], []])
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
	Random tables of records (status, name, amount, a running total `=D4+C5`, a pull `=Data!B5` from another sheet),
	blank separator rows and an empty column, changed by random arrivals of one to three REAL operations: rows
	inserted (a record typed in, or blank), deleted, moved (`moveLines`) and sorted (`sortRange`); columns deleted,
	moved and inserted filled (half of them copies of another column); cells edited and styled; blocks pasted and
	cleared. Formulas are never drawn again: they are what the operations made of them. Every cell carries a hidden
	tag, its record and its column, which the operations carry along and the session never sees (it loads the
	note's text). A draft must land in its own record's own column, or nowhere with a notice; only the accepted
	blind spots (`line-shift.ts`) are excused, each narrowly. Run alone:
	`bun test src/features/sheets/session.test.ts -t "random arrivals"`.
*/
/**
 * Each random run drives the real session through thousands of arrivals: about 5 s alone on this machine, so
 * bun's 5 s default timed one out about 1 run in 6. The budget leaves room for a loaded machine.
 */
const RANDOM_RUN_MS = 30_000

describe('random arrivals (the real session)', () => {
	/** A cell's hidden identity: the record (row) and the column it was made for. */
	interface Tag {
		record: number
		column: number
	}
	type Cell = Spreadsheet['cells'][number]
	const tagOf = (cell: Cell): Tag | undefined => (cell as Cell & { tag?: Tag }).tag
	const at = (cell: Cell) => parseRange(cell.cell)!.start
	const mine = (sheet: Spreadsheet) => sheet.cells.filter((cell) => cell.sheet === 's1')
	/** The first tag among the cells at places passing `test`. */
	const firstTag = (sheet: Spreadsheet, test: (place: CellPosition) => boolean) => {
		for (const cell of mine(sheet)) if (test(at(cell))) return tagOf(cell)
		return undefined
	}
	/** The record a row holds now, and the column a column is, by their cells' tags (undefined: blank, empty). */
	const record = (sheet: Spreadsheet, row: number) => firstTag(sheet, (place) => place.row === row)?.record
	const column = (sheet: Spreadsheet, col: number) => firstTag(sheet, (place) => place.col === col)?.column
	/** A row's inputs by column as the rule reads them as written (`relativeFormula`), leaving out one column. */
	const positional = (sheet: Spreadsheet, row: number, skip: number) =>
		mine(sheet)
			.filter((cell) => at(cell).row === row && at(cell).col !== skip && cell.input)
			.map((cell) => `${at(cell).col}:${relativeFormula(cell.input!, at(cell).row, at(cell).col)}`)
			.sort()
			.join('|')
	/** A column's inputs by row, leaving out one row. */
	const columnInputs = (sheet: Spreadsheet, col: number, skip: number) =>
		mine(sheet)
			.filter((cell) => at(cell).col === col && at(cell).row !== skip && cell.input)
			.map((cell) => `${at(cell).row}:${relativeFormula(cell.input!, at(cell).row, at(cell).col)}`)
			.sort()
			.join('|')
	/** A row's every input, every reference read relative (other sheets' too), by column. */
	const rowAll = (sheet: Spreadsheet, row: number) =>
		mine(sheet)
			.filter((cell) => at(cell).row === row && cell.input)
			.map((cell) => `${at(cell).col}:${relativeFormula(cell.input!, at(cell).row, at(cell).col, true)}`)
			.sort()
			.join('|')
	/** Whether a row's nearest filled row above or below holds exactly what it holds, read relative. */
	const twinNextDoor = (sheet: Spreadsheet, row: number) => {
		const own = rowAll(sheet, row)
		const filled = filledRows(sheet).filter((r) => r !== row)
		return !!own && [filled.filter((r) => r < row).at(-1), filled.find((r) => r > row)].some((r) => r !== undefined && rowAll(sheet, r) === own)
	}
	const lastFilled = (sheet: Spreadsheet, axis: 'row' | 'col') => Math.max(-1, ...mine(sheet).map((cell) => at(cell)[axis]))
	const filledRows = (sheet: Spreadsheet) => [...new Set(mine(sheet).map((cell) => at(cell).row))].sort((a, b) => a - b)
	const filledCols = (sheet: Spreadsheet) => [...new Set(mine(sheet).map((cell) => at(cell).col))].sort((a, b) => a - b)
	/** The sheet with `cells` set (input '' removes one), each keeping its tag, or given its row's and column's. */
	const setting = (sheet: Spreadsheet, cells: { row: number; col: number; input: string }[]) => {
		const byCell = new Map(cells.map((cell) => [formatCell(cell), cell]))
		const kept = sheet.cells
			.map((cell) => {
				const change = cell.sheet === 's1' ? byCell.get(cell.cell) : undefined
				if (!change) return cell
				byCell.delete(cell.cell)
				return change.input ? { ...cell, input: change.input } : null
			})
			.filter((cell): cell is Cell => cell !== null)
		const added = [...byCell.values()].filter((cell) => cell.input).map((cell) => ({ sheet: 's1', cell: formatCell(cell), input: cell.input, tag: { record: record(sheet, cell.row) ?? -1, column: column(sheet, cell.col) ?? -1 } }))
		return { ...sheet, cells: [...kept, ...added] }
	}

	const structuralKinds = new Set(['insert', 'blank', 'delete', 'move', 'sort', 'column delete', 'column move', 'column insert'])
	const everyday = ['edit', 'style', 'paste', 'clear']
	const all = [...structuralKinds, ...everyday]

	/**
	 * Runs `trials` random sessions; returns how drafts ended up, and the failures.
	 * @param kinds - the operations an arrival may hold
	 * @param opsPerArrival - fewest and most operations in one arrival
	 * @param alike - every record the same but for its amount (and what follows its row): told apart by that alone
	 */
	function run(trials: number, seed: number, kinds: readonly string[], opsPerArrival: [number, number] = [1, 3], alike = false) {
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
		const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
		let fresh = 0
		const results = { trials, kept: 0, ended: 0, twinEnds: 0, together: 0, twins: 0, replaced: 0, wrong: [] as string[] }
		for (let trial = 0; trial < trials; trial++) {
			// Columns 0 status, 1 name, 2 amount, 3 running total, 4 pull; column F (5) left empty.
			let nextRecord = 0
			let nextColumn = 6
			const value = (col: number) => (alike && col !== 2 ? 'same' : col === 0 ? pick(['open', 'done']) : col === 1 ? pick(['ann', 'bob', 'cat']) : col === 2 ? pick(['1', '2', '3', '4']) : pick(['x', 'y']))
			/**
			 * A record's cells in row `row`, as typed into the columns where they stand now (`where`; at first, 0 to 4):
			 * the running total reads the row above (none on the first row); a record typed in later leaves it out.
			 */
			const recordCells = (row: number, id: number, where?: Spreadsheet) => {
				const index = (col: number) => {
					if (!where) return col
					for (const cell of mine(where)) if (tagOf(cell)?.column === col) return at(cell).col
					return undefined
				}
				const typed = [...[0, 1, 2].map((col) => ({ col, input: value(col) })), { col: 4, input: `=Data!B${row + 1}` }]
				if (!where) typed.push({ col: 3, input: row === 0 ? `=C${row + 1}` : `=D${row}+C${row + 1}` })
				return typed.flatMap(({ col, input }) => {
					const placed = index(col)
					return placed === undefined ? [] : [{ sheet: 's1', cell: formatCell({ row, col: placed }), input, tag: { record: id, column: col } }]
				})
			}
			const height = 4 + Math.floor(random() * 7)
			const cells: Cell[] = []
			for (let row = 0; row < height; row++) if (random() >= 0.15) cells.push(...recordCells(row, nextRecord++))
			/** The real sort of the whole table by the column at `key` (`sortRange`: references shift with their rows). */
			const sorted = (by: Spreadsheet, key: number, descending: boolean) => {
				const valueAt = (r: number, c: number) => {
					const input = mine(by).find((cell) => cell.cell === formatCell({ row: r, col: c }))?.input ?? ''
					return input === '' ? null : Number.isNaN(Number(input)) ? input : Number(input)
				}
				const end = { row: lastFilled(by, 'row'), col: lastFilled(by, 'col') }
				return end.row < 0 ? by : sortRange(by, 's1', { start: { row: 0, col: 0 }, end }, [{ col: key, descending }], false, valueAt)
			}
			/** The amount column's index now, if it's still there. */
			const amountAt = (where: Spreadsheet) => mine(where).find((cell) => tagOf(cell)?.column === 2)
			let sheet: Spreadsheet = { ...spreadsheetWith({}, ['Data']), cells }
			// (Half the tables kept sorted by amount, so a later sort by amount moves only the rows an edit put out of
			// order; half of those with two records' amounts swapped, which that sort swaps back, the rows between
			// staying put.)
			if (random() < 0.5) {
				sheet = sorted(sheet, 2, false)
				const rows = filledRows(sheet)
				const [one, two] = [pick(rows), pick(rows)]
				const amountOf = (r: number) => mine(sheet).find((cell) => cell.cell === formatCell({ row: r, col: 2 }))?.input ?? ''
				if (random() < 0.5) sheet = setting(sheet, [{ row: one, col: 2, input: amountOf(two) }, { row: two, col: 2, input: amountOf(one) }])
			}
			const mineRow = Math.floor(random() * height)
			const mineCol = random() < 0.15 ? 5 : pick([0, 1, 2])
			const mineRecord = record(sheet, mineRow)
			const mineColumn = column(sheet, mineCol)
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			session.load(parseSheet(serializeSheet(sheet)), true)
			session.select({ row: mineRow, col: mineCol })
			const draft = `DRAFT${trial}`
			session.startEdit({ text: draft })
			/** Whether a place is the draft's own: its record (or, typed in a blank row, a blank row) and column (or an empty one). */
			const own = (where: Spreadsheet, row: number, col: number) => record(where, row) === mineRecord && ownColumn(column(where, col))
			/** Whether a column is the draft's own: its column, or (typed in an empty one) an empty one or one put there with it. */
			const ownColumn = (id: number | undefined) => (mineColumn === undefined ? id === undefined || id === together : id === mineColumn)
			// (The first arrival that left the edit off its own record: on a blind spot, or wrong.)
			let off: 'twin' | 'replaced' | 'wrong' | null = null
			// (A column inserted where the draft's empty column was, the draft in it: writing together into a new column.)
			let together: number | null = null

			for (let arrival = 0, arrivals = 1 + Math.floor(random() * 2); arrival < arrivals; arrival++) {
				const before = sheet
				const editBefore = session.editing && { row: session.editing.row, col: session.editing.col }
				let structural = false
				const insertedCols = new Set<number>()
				for (let op = 0, ops = opsPerArrival[0] + Math.floor(random() * (opsPerArrival[1] - opsPerArrival[0] + 1)); op < ops; op++) {
					const kind = pick(kinds)
					if (structuralKinds.has(kind)) structural = true
					const rows = lastFilled(sheet, 'row') + 1
					const cols = lastFilled(sheet, 'col') + 1
					const row = Math.floor(random() * Math.max(rows, 1))
					/** Whether a row is the draft's record's (a blank draft row: none is). */
					const draftsRow = (r: number) => mineRecord !== undefined && record(sheet, r) === mineRecord
					/** Data columns now: holding a status, name or amount, or inserted. */
					const data = filledCols(sheet).filter((col) => (column(sheet, col) ?? 3) !== 3 && column(sheet, col) !== 4)
					if (kind === 'insert') {
						const to = Math.floor(random() * (rows + 1))
						const opened = insertLines(sheet, 's1', 'row', to, 1)
						sheet = { ...opened, cells: [...opened.cells, ...recordCells(to, nextRecord++, opened)] }
					} else if (kind === 'blank') sheet = insertLines(sheet, 's1', 'row', Math.floor(random() * (rows + 1)), 1)
					else if (kind === 'delete' && filledRows(sheet).length > 3) sheet = deleteLines(sheet, 's1', 'row', row, 1)
					else if (kind === 'move' && rows > 1) {
						const to = Math.floor(random() * rows)
						if (to !== row) sheet = moveLines(sheet, 's1', 'row', row, 1, to)
					} else if (kind === 'sort' && data.length) {
						// (A third of the time the list sorted by amount again; a third, an amount retyped or two records' amounts
						// swapped first: one record moves past a few, or two swap places with the rows between them staying put.)
						const amount = amountAt(sheet)
						const how = random()
						if (amount && how < 2 / 3) {
							const col = at(amount).col
							const other = pick(filledRows(sheet))
							const inputAt = (r: number) => mine(sheet).find((cell) => cell.cell === formatCell({ row: r, col }))?.input ?? ''
							const retype = how < 1 / 3 && !draftsRow(row) && record(sheet, row) !== undefined
							if (retype && random() < 0.5 && !draftsRow(other)) sheet = setting(sheet, [{ row, col, input: inputAt(other) }, { row: other, col, input: inputAt(row) }])
							else if (retype) sheet = setting(sheet, [{ row, col, input: String(1 + Math.floor(random() * 5)) }])
							sheet = sorted(sheet, col, false)
						} else sheet = sorted(sheet, pick(data), random() < 0.5)
					} else if (kind === 'column delete' && data.length > 2) sheet = deleteLines(sheet, 's1', 'col', pick(data), 1)
					else if (kind === 'column move' && cols > 1) {
						const from = Math.floor(random() * cols)
						const to = Math.floor(random() * cols)
						if (to !== from) sheet = moveLines(sheet, 's1', 'col', from, 1, to)
					} else if (kind === 'column insert') {
						const to = Math.floor(random() * (cols + 1))
						const id = nextColumn++
						insertedCols.add(id)
						// (Half the time a copy of another column, as a pasted duplicate: columns alike.)
						const copied = random() < 0.5 && data.length ? pick(data) : undefined
						const opened = insertLines(sheet, 's1', 'col', to, 1)
						const source = copied === undefined ? undefined : copied >= to ? copied + 1 : copied
						const added = filledRows(opened).flatMap((r) => {
							const input = source === undefined ? value(id) : mine(opened).find((cell) => cell.cell === formatCell({ row: r, col: source }))?.input
							return input ? [{ sheet: 's1', cell: formatCell({ row: r, col: to }), input, tag: { record: record(opened, r) ?? -1, column: id } }] : []
						})
						sheet = { ...opened, cells: [...opened.cells, ...added] }
					} else if (kind === 'edit' && data.length) {
						const col = pick(data)
						const isMine = draftsRow(row) && column(sheet, col) === mineColumn
						if (!isMine && record(sheet, row) !== undefined) sheet = setting(sheet, [{ row, col, input: `v${fresh++}` }])
					} else if (kind === 'style') sheet = { ...sheet, cells: sheet.cells.map((cell) => (cell.sheet === 's1' && at(cell).row === row ? { ...cell, style: { bold: true } } : cell)) }
					else if ((kind === 'paste' || kind === 'clear') && data.length) {
						// (A block over other records, above the table's last row and off the draft's row, as a paste or a clear.)
						const top = Math.floor(random() * rows)
						const rowsIn = filledRows(sheet).filter((r) => r >= top && r < top + 1 + Math.floor(random() * 3) && r < lastFilled(sheet, 'row') && !draftsRow(r))
						const left = Math.floor(random() * data.length)
						const colsIn = data.slice(left, left + 1 + Math.floor(random() * 2))
						sheet = setting(sheet, rowsIn.flatMap((r) => colsIn.map((col) => ({ row: r, col, input: kind === 'paste' ? `p${fresh++}` : '' }))))
					}
				}
				session.load(parseSheet(serializeSheet(sheet)), false)

				// Where the edit sits now, judged by the hidden tags: off its own record, only the blind spots are excused.
				const editing = session.editing
				// (Ended beside a whole twin of its row, read relative: an edit to it reads as one to its twin moved.)
				if (!editing && editBefore && twinNextDoor(before, editBefore.row)) results.twinEnds++
				if (!editing || off || !editBefore) continue
				if (own(sheet, editing.row, editing.col)) continue
				const landedColumn = column(sheet, editing.col)
				if (mineColumn === undefined && landedColumn !== undefined && insertedCols.has(landedColumn) && editing.col === editBefore.col && record(sheet, editing.row) === mineRecord) {
					together = landedColumn
					continue
				}
				const atOwnIndex = editing.row === editBefore.row && editing.col === editBefore.col
				const recordGone = mineRecord !== undefined && !mine(sheet).some((cell) => tagOf(cell)?.record === mineRecord)
				const columnGone = mineColumn !== undefined && !mine(sheet).some((cell) => tagOf(cell)?.column === mineColumn)
				const onOwnRow = record(sheet, editing.row) === mineRecord
				const onOwnColumn = ownColumn(landedColumn)
				// (Twins: the landing line holds, as written, exactly what its own held, but for the draft's own cell.)
				const rowTwin = onOwnColumn && positional(before, editBefore.row, editBefore.col) === positional(sheet, editing.row, editing.col)
				const columnTwin = onOwnRow && columnInputs(before, editBefore.col, editBefore.row) === columnInputs(sheet, editing.col, editing.row)
				// (A neighbour kept: the same record at the same index, holding the same.)
				const near = filledRows(before).filter((r) => r !== editBefore.row)
				const nearest = [near.filter((r) => r < editBefore.row).at(-1), near.find((r) => r > editBefore.row)]
				const rowKept = (r: number | undefined) => r === undefined || (record(before, r) === record(sheet, r) && positional(before, r, -1) === positional(sheet, r, -1))
				const nearCols = filledCols(before).filter((c) => c !== editBefore.col)
				const beside = [nearCols.filter((c) => c < editBefore.col).at(-1), nearCols.find((c) => c > editBefore.col)]
				const colPut = (c: number | undefined) => c === undefined || column(before, c) === column(sheet, c) || columnInputs(before, c, -1) === columnInputs(sheet, c, -1)
				// (Blind spot 1: after a structural change, an exact twin of its row or column where it landed: identical in
				// every input but the draft's own cell, read as the rule reads it, nothing tolerated.)
				if (structural && (rowTwin || columnTwin)) off = 'twin'
				// (Blind spot 2: its record gone, another put at its index, both neighbours kept; or its column gone, another
				// put at its index, on its own row, the columns beside it where they were or holding the same.)
				else if (recordGone && atOwnIndex && onOwnColumn && nearest.every(rowKept)) off = 'replaced'
				else if (columnGone && atOwnIndex && onOwnRow && beside.every(colPut)) off = 'replaced'
				else off = 'wrong'
			}
			session.commitEdit(null)

			if (off === 'wrong') results.wrong.push(`trial ${trial}: once taken off its own record`)
			const written = session.spreadsheet.cells.find((cell) => cell.input === draft)
			if (!written) {
				results.ended++
				if (told.length !== 1) results.wrong.push(`trial ${trial}: ended without a notice`)
				continue
			}
			const place = at(written)
			if (off === 'twin') results.twins++
			else if (off === 'replaced') results.replaced++
			else if (off) continue
			else if (own(sheet, place.row, place.col)) results[together !== null && column(sheet, place.col) === together ? 'together' : 'kept']++
			else results.wrong.push(`trial ${trial}: written at ${written.cell}, record ${record(sheet, place.row)} column ${column(sheet, place.col)}, its own ${mineRecord}/${mineColumn}`)
		}
		return results
	}

	test('mixed arrivals of one to three operations: never another record', () => {
		const results = run(1500, 12345, all)
		expect(results.wrong).toEqual([])
		expect(results.kept).toBeGreaterThan(results.trials / 5)
	}, RANDOM_RUN_MS)

	test('one operation per arrival, of each kind: never another record; an everyday one ends a draft only beside a twin', () => {
		for (const kind of all) {
			const results = run(300, 4242, [kind], [1, 1])
			expect([kind, results.wrong, everyday.includes(kind) ? results.ended - results.twinEnds : 0]).toEqual([kind, [], 0])
		}
	}, RANDOM_RUN_MS)

	test('sorts of records the same but for their amount, nearly sorted by it: never another record', () => {
		// (The stress for sorts: every record alike but one cell, the pulls and running totals rewritten with their
		// rows. Only an exact positional twin may take the draft's place unseen.)
		for (const seed of [4242, 99, 5]) expect([seed, run(300, seed, ['sort'], [1, 1], true).wrong]).toEqual([seed, []])
	}, RANDOM_RUN_MS)

	test('everyday arrivals of one to three operations: never another record', () => {
		// (Some end: its own row and a neighbouring row both edited in one arrival read as rows that may have moved.)
		expect(run(800, 777, everyday).wrong).toEqual([])
	}, RANDOM_RUN_MS)
})

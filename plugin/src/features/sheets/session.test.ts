import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileModule } from 'svelte/compiler'
import { parseRange } from './address'
import { clearSelection, copySelection, deleteSelectedLines, fillSelection, fillTyped, insertRows, pasteData, renameTab } from './commands'
import { cellAt } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { parseSheet, serializeSheet } from './format'
import type { Spreadsheet } from './model'
import { deleteLines, insertLines, moveLines } from './structure'
import { sortRange } from './sort'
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
		const session = sessionOn(spreadsheetWith({ B2: 'old', C3: '1' }), 'B2')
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
	Rows or columns inserted or deleted elsewhere while this person types: the edit stays on the cell it was
	typed in (`line-shift.ts`), so Enter writes into that cell wherever it went, never into the one that took
	its address.
*/
describe('rows and columns inserted or deleted elsewhere while typing (the real session)', () => {
	// (Each row with a formula reading it, which an insertion or deletion above rewrites: `=B5*2` → `=B6*2`.)
	const words = ['one', 'two', 'three', 'four', 'five', 'six']
	const column = Object.fromEntries(words.flatMap((word, i) => [[`B${i + 1}`, word], [`C${i + 1}`, `=B${i + 1}*2`]]))
	/** The spreadsheet as another device sends it after `change`: written to text and read back. */
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))

	/** A session typing `mine` over B5. */
	function typingInB5(notify: (message: string) => void = () => {}): Session {
		const session = new SheetSession({ openLink() {}, notify } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(column), true)
		session.select(parseRange('B5')!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('a row inserted above: the edit and the selection go down with the cell, and Enter writes there', () => {
		const session = typingInB5()
		session.load(arriving(session, (s) => insertLines(s, 's1', 'row', 2, 1)), false)
		expect([session.editing?.row, session.editing?.col, session.selection.active]).toEqual([5, 1, { row: 5, col: 1 }])
		session.commitEdit(null)
		expect([inputAt(session, 'B5'), inputAt(session, 'B6'), inputAt(session, 'C6')]).toEqual(['four', 'mine', '=B6*2'])
	})

	test('a row deleted above: the edit goes up with the cell', () => {
		const session = typingInB5()
		session.load(arriving(session, (s) => deleteLines(s, 's1', 'row', 1, 1)), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B3'), inputAt(session, 'B4'), inputAt(session, 'B5')]).toEqual(['four', 'mine', 'six'])
	})

	test('a column inserted to the left: the edit goes right with the cell', () => {
		const session = typingInB5()
		session.load(arriving(session, (s) => insertLines(s, 's1', 'col', 0, 1)), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B5'), inputAt(session, 'C5'), inputAt(session, 'C6')]).toEqual([undefined, 'mine', 'six'])
	})

	test('an edit elsewhere, above it: nothing moves', () => {
		const session = typingInB5()
		const selection = session.selection
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'B2' ? { ...cell, input: 'TWO' } : cell)) })), false)
		expect([session.editing?.row, session.selection]).toEqual([4, selection])
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'B5'), inputAt(session, 'B6')]).toEqual(['TWO', 'mine', 'six'])
	})

	test('its own row deleted: the edit ends, what was typed is told and not written over the cell that moved up', () => {
		const told: string[] = []
		const session = typingInB5((message) => told.push(message))
		session.load(arriving(session, (s) => deleteLines(s, 's1', 'row', 4, 1)), false)
		expect(session.editing).toBeNull()
		expect(inputAt(session, 'B5')).toBe('six')
		expect(told).toEqual(["Someone deleted or moved the cell you were typing in, so this wasn't saved: mine"])
	})

	test('its own row deleted, an empty row taking its place: typing goes on there, writing over nothing', () => {
		const session = new SheetSession({ openLink() {}, notify() {} } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith({ B1: 'one', B2: 'two', B3: 'three', B5: 'five' }), true)
		session.select(parseRange('B3')!.start)
		session.startEdit({ text: 'mine' })
		session.load(arriving(session, (s) => deleteLines(s, 's1', 'row', 2, 1)), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'B3'), inputAt(session, 'B4')]).toEqual(['two', 'mine', 'five'])
	})
})

/*
	Rows moved or sorted elsewhere while this person types (finding: one offset for every line misread a move as
	an insertion or a deletion): the edit stays on its own record, moved or not.
*/
describe('rows moved or sorted elsewhere while typing (the real session)', () => {
	const fruit = ['apple', 'banana', 'cherry', 'date', 'elder', 'fig', 'grape']
	// (Fruit in A, a price in B, a formula reading the price in C.)
	const list = Object.fromEntries(fruit.flatMap((name, i) => [[`A${i + 1}`, name], [`B${i + 1}`, String(i + 1)], [`C${i + 1}`, `=B${i + 1}*2`]]))
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))
	const fruitAt = (session: Session, row: number) => cellAt(session.spreadsheet, 's1', { row, col: 0 })?.input

	/** A session typing `mine` over the price in `cell`, telling into `told`. */
	function typingIn(cell: string, told: string[] = []): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(list), true)
		session.select(parseRange(cell)!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('a row moved up above it: the edit stays on its own row (fig), not the next one (grape)', () => {
		const session = typingIn('B6')
		session.load(arriving(session, (s) => moveLines(s, 's1', 'row', 4, 1, 1)), false)
		session.commitEdit(null)
		expect([fruitAt(session, 5), inputAt(session, 'B6'), inputAt(session, 'B7')]).toEqual(['fig', 'mine', '7'])
	})

	test('a row moved down past it: the edit goes with its record (banana), and a row below stays', () => {
		const told: string[] = []
		const session = typingIn('B2', told)
		session.load(arriving(session, (s) => moveLines(s, 's1', 'row', 1, 1, 4)), false)
		expect([session.editing?.row, fruitAt(session, 4)]).toEqual([4, 'banana'])
		session.commitEdit(null)
		expect([inputAt(session, 'B5'), inputAt(session, 'B6'), told]).toEqual(['mine', '6', []])
	})

	test('a block sorted above it: the edit in an unmoved row below stays there', () => {
		const session = typingIn('B7')
		const byNameDescending = (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:C5')!, [{ col: 0, descending: true }], false, (row, col) => cellAt(s, 's1', { row, col })?.input ?? null)
		session.load(arriving(session, byNameDescending), false)
		expect(fruitAt(session, 0)).toBe('elder')
		session.commitEdit(null)
		expect([inputAt(session, 'B6'), inputAt(session, 'B7')]).toEqual(['6', 'mine'])
	})

	test('a sorted record being typed in is followed to where the sort put it', () => {
		const session = typingIn('B2')
		session.load(arriving(session, (s) => sortRange(s, 's1', parseRange('A1:C7')!, [{ col: 0, descending: true }], false, (row, col) => cellAt(s, 's1', { row, col })?.input ?? null)), false)
		session.commitEdit(null)
		expect([fruitAt(session, 5), inputAt(session, 'B6')]).toEqual(['banana', 'mine'])
	})

	test("its row deleted, the next record moving up into it: nothing is written onto that record's row", () => {
		const told: string[] = []
		const session = typingIn('D2', told)
		session.load(arriving(session, (s) => deleteLines(s, 's1', 'row', 1, 1)), false)
		expect(session.editing).toBeNull()
		expect([fruitAt(session, 1), inputAt(session, 'D2'), told.length]).toEqual(['cherry', undefined, 1])
	})
})

/*
	The check at commit, under the alignment (`edit-record.ts`): however `line-shift.ts` errs, a draft can be
	lost with a notice, never written onto another record.
*/
describe('a draft is written only where its record still is (the real session)', () => {
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))
	const people = { A1: 'ann', B1: '30', C1: 'oslo', A2: 'bob', B2: '40', C2: 'rome', A3: 'cat', B3: '50', C3: 'nice' }

	/** A session typing `mine` over the cell at `cell`, telling into `told`. */
	function typingIn(cells: Record<string, string>, cell: string, told: string[] = []): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells), true)
		session.select(parseRange(cell)!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	test('the alignment made to err onto another record: nothing is written, and the notice shows the draft', () => {
		const told: string[] = []
		const session = typingIn(people, 'B2', told)
		// (Where cells went, wrongly: bob's age said to be in cat's row.)
		session.followCells = () => (at) => (at.row === 1 ? { row: 2, col: at.col } : at)
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'C1' ? { ...cell, input: 'oslo!' } : cell)) })), false)
		expect(session.editing?.row).toBe(2)
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'B3')]).toEqual(['40', '50'])
		expect(told).toEqual(["Someone deleted or moved the cell you were typing in, so this wasn't saved: mine"])
	})

	test('made to err onto another cell of the same record (its column wrong): nothing is written', () => {
		const told: string[] = []
		const session = typingIn(people, 'B2', told)
		session.followCells = () => (at) => (at.col === 1 ? { row: at.row, col: 2 } : at)
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'A1' ? { ...cell, input: 'ann!' } : cell)) })), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'C2'), told.length]).toEqual(['40', 'rome', 1])
	})

	test('Ctrl+Enter into the selection is held to the same check', () => {
		const told: string[] = []
		const session = typingIn(people, 'B2', told)
		session.followCells = () => (at) => (at.row === 1 ? { row: 2, col: at.col } : at)
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'C1' ? { ...cell, input: 'oslo!' } : cell)) })), false)
		session.commitToSelection(fillTyped)
		expect([inputAt(session, 'B2'), inputAt(session, 'B3'), told.length]).toEqual(['40', '50', 1])
	})

	test('each edit is checked against its own record, not the one an earlier edit remembered', () => {
		const session = typingIn(people, 'B2')
		const touchC1 = (s: Spreadsheet) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'C1' ? { ...cell, input: `${cell.input}!` } : cell)) })
		session.load(arriving(session, touchC1), false)
		session.commitEdit(null)
		session.select(parseRange('B3')!.start)
		session.startEdit({ text: 'again' })
		session.load(arriving(session, touchC1), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'B3')]).toEqual(['mine', 'again'])
	})

	test('typed in a row of its own, made to err onto a filled row: nothing is written', () => {
		const told: string[] = []
		const session = typingIn(people, 'A5', told)
		session.followCells = () => (at) => (at.row === 4 ? { row: 1, col: at.col } : at)
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'C1' ? { ...cell, input: 'oslo!' } : cell)) })), false)
		session.commitEdit(null)
		expect([inputAt(session, 'A2'), told.length]).toEqual(['bob', 1])
	})

	test('made to err onto a record sharing one of three cells with it: nothing is written', () => {
		const told: string[] = []
		// (More rows, so the column alone would let it through: only the row's one shared cell of three can't.)
		const teams = { A1: 'bob', B1: '40', C1: 'rome', D1: 'it', A2: 'cat', B2: '50', C2: 'nice', D2: 'it', A3: 'dan', B3: '60', A4: 'eve', B4: '70' }
		const session = typingIn(teams, 'B1', told)
		session.followCells = () => (at) => (at.row === 0 ? { row: 1, col: at.col } : at)
		session.load(arriving(session, (s) => ({ ...s, cells: [...s.cells, { sheet: 's1', cell: 'A9', input: 'new' }] })), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B1'), inputAt(session, 'B2'), told.length]).toEqual(['40', '50', 1])
	})

	test('its record edited elsewhere in part (one of its other cells): the draft is still written', () => {
		const session = typingIn(people, 'B2')
		session.load(arriving(session, (s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'C2' ? { ...cell, input: 'milan' } : cell)) })), false)
		session.commitEdit(null)
		expect([inputAt(session, 'B2'), inputAt(session, 'C2')]).toEqual(['mine', 'milan'])
	})

	test('a new record typed under a list follows the list when a row is inserted above, unasked', () => {
		const told: string[] = []
		const session = typingIn({ A1: 'Name', A2: 'ann', A3: 'bob' }, 'A4', told)
		session.load(arriving(session, (s) => insertLines(s, 's1', 'row', 1, 1)), false)
		session.commitEdit(null)
		expect([inputAt(session, 'A4'), inputAt(session, 'A5'), told]).toEqual(['bob', 'mine', []])
	})
})

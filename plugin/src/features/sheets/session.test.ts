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
import { formatCell } from './address'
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
	Rows or columns moved elsewhere while this person types (`line-shift.ts`, `SheetSession.load`): the draft is
	written only on a cell certain to be its own; otherwise the edit ends, the notice shows what was typed, and
	nothing is written. Never onto another record.
*/
describe('typing while rows or columns move elsewhere (the real session)', () => {
	const arriving = (session: Session, change: (s: Spreadsheet) => Spreadsheet) => parseSheet(serializeSheet(change(session.spreadsheet)))
	/** `change` to the cell at `address`, as another device's arrival would carry it. */
	const touching = (address: string, change: Record<string, unknown>) => (s: Spreadsheet) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === address ? { ...cell, ...change } : cell)) })
	const drafts = (session: Session) => session.spreadsheet.cells.filter((cell) => cell.input === 'mine').map((cell) => cell.cell)

	/** A session typing `mine` over `cell`, telling into `told`. */
	function typingIn(cells: Record<string, string>, cell: string, told: string[] = []): Session {
		const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
		session.load(spreadsheetWith(cells), true)
		session.select(parseRange(cell)!.start)
		session.startEdit({ text: 'mine' })
		return session
	}

	// (Category | Who | Amount | Running, the running total reading the row above.)
	const ledger = { A1: 'Category', B1: 'Who', C1: 'Amount', D1: 'Running', A2: 'Food', B2: 'Ann', C2: '10', D2: '=C2', A3: 'Food', B3: 'Ann', C3: '20', D3: '=D2+C3', A4: 'Food', B4: 'Ann', C4: '30', D4: '=D3+C4' }

	test('its row deleted (the running total below turning into #REF!): ended with a notice, nothing written', () => {
		const told: string[] = []
		const session = typingIn(ledger, 'C3', told)
		session.load(arriving(session, (s) => deleteLines(s, 's1', 'row', 2, 1)), false)
		session.commitEdit(null)
		expect([drafts(session), inputAt(session, 'C3'), told]).toEqual([[], '30', ["Rows moved elsewhere while you were typing in C3, so it wasn't saved: mine"]])
	})

	// (Twelve rows, Status and Owner repeating, Amount telling them apart.)
	const tasks = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [[`A${i + 1}`, i % 2 ? 'open' : 'done'], [`B${i + 1}`, i % 3 ? 'ann' : 'bob'], [`C${i + 1}`, String(100 + i)]]).flat())

	test('its row deleted and the row below, or above, edited in the same arrival: nothing written', () => {
		for (const edited of ['C6', 'C4']) {
			const told: string[] = []
			const session = typingIn(tasks, 'C5', told)
			session.load(arriving(session, (s) => deleteLines(touching(edited, { input: '999' })(s), 's1', 'row', 4, 1)), false)
			session.commitEdit(null)
			expect([edited, drafts(session), told.length]).toEqual([edited, [], 1])
		}
	})

	test('a row inserted above and its own row edited in the same arrival: nothing written', () => {
		const told: string[] = []
		const session = typingIn(tasks, 'C5', told)
		session.load(arriving(session, (s) => insertLines(touching('A5', { input: 'blocked' })(s), 's1', 'row', 1, 1)), false)
		session.commitEdit(null)
		expect([drafts(session), told.length]).toEqual([[], 1])
	})

	test('rows inserted, deleted or moved elsewhere: the draft follows its own unique row', () => {
		const session = typingIn(tasks, 'C5')
		session.load(arriving(session, (s) => insertLines(s, 's1', 'row', 0, 2)), false)
		session.load(arriving(session, (s) => moveLines(s, 's1', 'row', 10, 1, 0)), false)
		session.commitEdit(null)
		expect(drafts(session)).toEqual(['C8'])
		expect(inputAt(session, 'A8')).toBe('done')
	})

	test('Ctrl+Enter into B2:B3 after a row of it was dragged to the bottom: nothing written, notice shown', () => {
		const told: string[] = []
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		const session = typingIn(list, 'B2', told)
		session.extendSelection(parseRange('B3')!.start)
		session.load(arriving(session, (s) => moveLines(s, 's1', 'row', 2, 1, 9)), false)
		session.commitToSelection(fillTyped)
		expect([drafts(session), told]).toEqual([[], ["Rows moved elsewhere while you were typing into the selected cells, so it wasn't saved: mine"]])
	})

	test('after a Ctrl+Enter refused, the next edit\'s Ctrl+Enter goes through', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		const session = typingIn(list, 'B2')
		session.extendSelection(parseRange('B3')!.start)
		session.load(arriving(session, (s) => moveLines(s, 's1', 'row', 2, 1, 9)), false)
		session.commitToSelection(fillTyped)
		session.select(parseRange('C1')!.start)
		session.extendSelection(parseRange('C2')!.start)
		session.startEdit({ text: 'mine' })
		session.commitToSelection(fillTyped)
		expect(drafts(session)).toEqual(['C1', 'C2'])
	})

	test('Ctrl+Enter into a range that moved as a whole: it fills the range where it went', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `p${i + 1}`]))
		const session = typingIn(list, 'B2')
		session.extendSelection(parseRange('B3')!.start)
		session.load(arriving(session, (s) => insertLines(s, 's1', 'row', 0, 1)), false)
		session.commitToSelection(fillTyped)
		expect(drafts(session)).toEqual(['B3', 'B4'])
	})

	test('everyday changes elsewhere never cost the draft: formatting, bold, alignment, edits of its row, renames, notes', () => {
		const people = { A1: 'Name', B1: 'Age', A2: 'ann', B2: '30', A3: 'bob', B3: '40', A4: 'cat', B4: '50' }
		const cases: [string, Record<string, string>, string, ((s: Spreadsheet) => Spreadsheet)[]][] = [
			['a number format on its column', people, 'B3', [touching('B2', { format: { kind: 'number', decimals: 2 } })]],
			['its row made bold', people, 'B3', [touching('A3', { style: { bold: true } })]],
			['its column right-aligned', people, 'B3', [touching('B4', { style: { align: 'right' } })]],
			['the header made bold', people, 'B3', [touching('A1', { style: { bold: true } }), touching('B1', { style: { bold: true } })]],
			['two other cells of its row edited, in two arrivals', { ...people, C3: 'oslo' }, 'B3', [touching('A3', { input: 'robert' }), touching('C3', { input: 'rome' })]],
			['the item renamed in a two-column list', people, 'B3', [touching('A3', { input: 'bobby' })]],
			['a note added beside it in a one-column list', { A1: 'milk', A2: 'eggs', A3: 'bread' }, 'A2', [(s) => ({ ...s, cells: [...s.cells, { sheet: 's1', cell: 'B2', input: 'organic' }] })]]
		]
		for (const [name, cells, cell, changes] of cases) {
			const told: string[] = []
			const session = typingIn(cells, cell, told)
			for (const change of changes) session.load(arriving(session, change), false)
			session.commitEdit(null)
			expect([name, drafts(session), told]).toEqual([name, [cell], []])
		}
	})

	test('a new record typed under a list follows the list when a row is inserted above', () => {
		const told: string[] = []
		const session = typingIn({ A1: 'Name', A2: 'ann', A3: 'bob' }, 'A4', told)
		session.load(arriving(session, (s) => insertLines(s, 's1', 'row', 1, 1)), false)
		session.commitEdit(null)
		expect([drafts(session), told]).toEqual([['A5'], []])
	})

	test('a sort with ties: a draft in a repeated row ends, a unique one follows', () => {
		const rows = ['b|0', 'a|0', 'b|0', 'c|1', 'b|0', 'c|1', 'a|0', 'd|2'].map((row) => row.split('|'))
		const cells = Object.fromEntries(rows.flatMap(([name, value], r) => [[`A${r + 1}`, name], [`B${r + 1}`, value]]))
		const byName = (s: Spreadsheet) => sortRange(s, 's1', parseRange('A1:B8')!, [{ col: 0, descending: true }], false, (row, col) => cellAt(s, 's1', { row, col })?.input ?? null)
		const tied = typingIn(cells, 'B6')
		tied.load(arriving(tied, byName), false)
		tied.commitEdit(null)
		expect(drafts(tied)).toEqual([])
		const unique = typingIn(cells, 'B8')
		unique.load(arriving(unique, byName), false)
		unique.commitEdit(null)
		expect([drafts(unique), inputAt(unique, 'A1')]).toEqual([['B1'], 'd'])
	})

	test('every single-row move in a 10-row list: the draft follows its own record or ends, never elsewhere', () => {
		const list = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`A${i + 1}`, `item ${i}`]))
		const wrong: string[] = []
		for (let from = 0; from < 10; from++) {
			for (let to = 0; to < 10; to++) {
				if (to === from) continue
				for (let row = 0; row < 10; row++) {
					const told: string[] = []
					const session = typingIn(list, `B${row + 1}`, told)
					session.load(arriving(session, (s) => moveLines(s, 's1', 'row', from, 1, to)), false)
					session.commitEdit(null)
					const written = drafts(session)
					const record = written.map((cell) => inputAt(session, `A${cell.slice(1)}`))
					if (written.length ? record[0] !== `item ${row}` : told.length !== 1) wrong.push(`${from}→${to}, row ${row}: ${written} ${record}`)
				}
			}
		}
		expect(wrong).toEqual([])
	})

	/*
		Random tables with repeated values, and random arrivals mixing insertions, deletions, moves, sorts,
		column insertions, cell edits and formatting. Each record (and column) carries a hidden id the session
		never sees; the draft must land in its own record's own column, or nowhere with a notice. Everyday
		arrivals (edits and formatting only) must keep it every time.
	*/
	test('random arrivals: a draft never lands on another record, and everyday ones always keep it', () => {
		let seed = 12345
		const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
		const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
		let fresh = 0
		const results = { everyday: { kept: 0, ended: 0 }, structural: { kept: 0, ended: 0 }, twins: 0, replaced: 0, wrong: [] as string[] }

		interface Row {
			id: number
			cells: string[]
			bold?: number
		}
		/** The rows and column ids as a spreadsheet: row i at row i, column ids placing each value. */
		const render = (rows: readonly Row[], cols: readonly number[]): Spreadsheet => {
			const cells: Spreadsheet['cells'] = []
			rows.forEach((row, r) =>
				cols.forEach((id, c) => {
					if (id < 0 || !row.cells[id]) return
					cells.push({ sheet: 's1', cell: formatCell({ row: r, col: c }), input: row.cells[id], ...(row.bold === id ? { style: { bold: true } } : {}) })
				})
			)
			return { ...spreadsheetWith({}), cells }
		}

		for (let trial = 0; trial < 1500; trial++) {
			let next = 0
			const width = 3
			let rows: Row[] = Array.from({ length: 4 + Math.floor(random() * 8) }, () => ({ id: next++, cells: [pick(['open', 'done']), pick(['ann', 'bob', 'cat']), pick(['1', '2', '3', '4'])] }))
			let cols = Array.from({ length: width }, (_, i) => i)
			const mineRow = rows[Math.floor(random() * rows.length)].id
			const start = [...rows]
			const mineCol = Math.floor(random() * width)
			const told: string[] = []
			const session = new SheetSession({ openLink() {}, notify: (message: string) => told.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
			session.load(render(rows, cols), true)
			session.select({ row: rows.findIndex((row) => row.id === mineRow), col: mineCol })
			const draft = `DRAFT${trial}`
			session.startEdit({ text: draft })

			const everyday = random() < 0.4
			// (The arrival a record was inserted in, and the one that deleted this draft's own: see "replaced" below.)
			const born = new Map<number, number>()
			let mineDeletedIn = -1
			const arrivals = 1 + Math.floor(random() * 2)
			for (let a = 0; a < arrivals; a++) {
				const ops = 1 + Math.floor(random() * 2)
				for (let o = 0; o < ops; o++) {
					const kind = everyday ? pick(['edit', 'style']) : pick(['insert', 'delete', 'move', 'sort', 'column', 'edit', 'style'])
					const at = Math.floor(random() * rows.length)
					if (kind === 'insert') {
						born.set(next, a)
						rows.splice(Math.floor(random() * (rows.length + 1)), 0, { id: next++, cells: [pick(['open', 'done']), pick(['ann', 'bob']), pick(['1', '2', '3'])] })
					} else if (kind === 'delete' && rows.length > 3) {
						if (rows[at].id === mineRow) mineDeletedIn = a
						rows.splice(at, 1)
					}
					else if (kind === 'move') rows.splice(Math.floor(random() * rows.length), 0, ...rows.splice(at, 1))
					else if (kind === 'sort') {
						const key = Math.floor(random() * width)
						rows = [...rows].sort((x, y) => x.cells[key].localeCompare(y.cells[key]))
					} else if (kind === 'column') cols.splice(Math.floor(random() * (cols.length + 1)), 0, -1)
					else if (kind === 'edit') {
						const row = rows[at]
						const col = Math.floor(random() * width)
						if (row.id !== mineRow || col !== mineCol) rows[at] = { ...row, cells: row.cells.map((value, i) => (i === col ? `v${fresh++}` : value)) }
					} else if (kind === 'style') rows[at] = { ...rows[at], bold: Math.floor(random() * width) }
				}
				session.load(parseSheet(serializeSheet(render(rows, cols))), false)
			}
			session.commitEdit(null)

			const written = session.spreadsheet.cells.find((cell) => cell.input === draft)
			const bucket = everyday ? results.everyday : results.structural
			if (!written) {
				bucket.ended++
				if (told.length !== 1) results.wrong.push(`trial ${trial}: ended without a notice`)
				continue
			}
			const place = parseRange(written.cell)!.start
			const recordThere = rows[place.row]?.id
			const columnThere = cols[place.col]
			if (recordThere === mineRow && columnThere === mineCol) bucket.kept++
			// (A record holding exactly what its own held, one deleted and its twin inserted, can't be told from it:
			// inputs are all there is. Counted apart; any other record is a failure.)
			else if (columnThere === mineCol && JSON.stringify(rows[place.row]?.cells) === JSON.stringify(start.find((row) => row.id === mineRow)?.cells)) results.twins++
			// (Its own deleted and another inserted in its place in one arrival reads exactly as its row edited in
			// place, case (a): the inputs are the same either way. Counted apart, as the one other known blind spot.)
			else if (columnThere === mineCol && mineDeletedIn >= 0 && born.get(recordThere ?? -1) === mineDeletedIn) results.replaced++
			else results.wrong.push(`trial ${trial}: written at ${written.cell}, record ${recordThere} column ${columnThere}, its own ${mineRow}/${mineCol}`)
		}
		expect(results.wrong).toEqual([])
		expect(results.everyday.ended).toBe(0)
		// (Structural arrivals do keep most drafts: the policy isn't "end on any move".)
		expect(results.structural.kept).toBeGreaterThan(results.structural.ended)
		;(globalThis as { sheetDraftRates?: unknown }).sheetDraftRates = results
	})
})

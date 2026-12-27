import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import { closedAlone, closedThenQuit, closedWhile, closings, pluginStandIn, type NoteKind } from '../../testing/closing-panes'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { TextFileViewStandIn } from '../../testing/text-file-view'
import { parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { readSheetNote, sheetBlock } from './format'
import type { Spreadsheet } from './model'

/*
	A spreadsheet closed on her device while he goes on typing, through the real view, client and server
	(`testing/closing-panes.ts`): every value is there, once, on every device.
*/

/** The session, without runes: the spreadsheet shown, and a cell typed. */
class SessionStandIn {
	spreadsheet: Spreadsheet = spreadsheetWith({})
	file: string | null = null
	path: string | null = null
	sheetId = 's1'
	markdown = { clear() {}, clearValues() {} }
	constructor(
		public host: unknown,
		public onChange: (spreadsheet: Spreadsheet) => void
	) {}
	get workbook() {
		return new Workbook(this.spreadsheet)
	}
	load(spreadsheet: Spreadsheet) {
		this.spreadsheet = spreadsheet
	}
	commitEdit() {}
	noteClosing() {}
	noteResumed() {}
	refreshExternal() {}
	type(cell: string, text: string) {
		this.spreadsheet = setInput(this.spreadsheet, 's1', parseCell(cell)!, text)
		this.onChange(this.spreadsheet)
	}
}

/** Every notice shown. */
const notices: string[] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	TextFileView: TextFileViewStandIn,
	Notice: class {
		containerEl = { classList: { add() {} }, ownerDocument: { createElement: () => ({ addEventListener() {} }) }, insertBefore() {} }
		messageEl = { addEventListener() {} }
		constructor(message: string) {
			notices.push(message)
		}
		hide() {}
	}
}))
mock.module('./mount', () => ({ mountSheet: () => () => {}, mountSheetTable: () => () => {} }))
mock.module('./session.svelte', () => ({ SheetSession: SessionStandIn, registerShortcuts: () => {} }))
mock.module('./formula-bar.svelte', () => ({ formulaBarOf: () => ({ shown: true, toggle() {} }) }))
const { SheetView } = await import('./view')

/** The cell each name is typed in, as its value. */
const cells: Record<string, string> = { first: 'A1', his0: 'B1', his01: 'B2', his1: 'B3', his2: 'B4', his3: 'B5', hers1: 'C1', hers2: 'C2' }

// (What the console gets are the saves that fail here.)
const said = spyOn(console, 'error').mockImplementation(() => {})
afterAll(() => said.mockRestore())

const sheetNote: NoteKind = {
	path: 'Budget.md',
	start: `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: 'first' }))}\n`,
	names: (text) => readSheetNote(text).spreadsheet.cells.map(({ input }) => String(input)),
	async open(app, file) {
		const view = new SheetView({ app } as never, pluginStandIn(app) as never, {} as never, { openAsMarkdown() {} })
		const session = view.session as unknown as SessionStandIn
		await view.onOpen()
		await (view as unknown as TextFileViewStandIn).loadFile(file)
		return { view: view as unknown as TextFileViewStandIn, add: (id) => session.type(cells[id], id), has: (id) => session.spreadsheet.cells.some((cell) => cell.input === id) }
	}
}

// Mutants killed: the save after a close that failed writes without reading the file first; the waiting save, or a last one
// behind an earlier one, writes what the pane had over what came since.
test.each([...closings])('she closes it $when: every value stays, and she is told nothing', async (closing) => {
	notices.length = 0
	const { have, want } = await closedWhile(sheetNote, closing)
	expect(have).toEqual(want)
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: the save waiting for her change left to run, while the file is still held, in place of the second try.
test('without sync, long after a change of hers and while another program holds the file for a moment: it is saved after, and she is told nothing', async () => {
	notices.length = 0
	expect(await closedAlone(sheetNote)).toEqual(['first', 'hers1'])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: left to the save that waits two seconds.
test('without sync, closed right after a change of hers, and Obsidian quits at once: it is saved', async () => {
	expect(await closedThenQuit(sheetNote)).toEqual(['first', 'hers1'])
}, 30_000)

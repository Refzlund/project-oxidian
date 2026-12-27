import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import { closedAlone, closedThenQuit, closedWhile, closings, pluginStandIn, type NoteKind } from '../../testing/closing-panes'
import { playedSlowly, savesBeforeLive, savesOfNewPanes, savesOfTwoPanes, type SlowKind } from '../../testing/slow-disk'
import { allClosedAtOnce, closedThenReplaced, quitWhileClosing, quitWhileSaving, quitWhileTyping, readsOfTwoPanes } from '../../testing/two-panes'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'
import { TextFileViewStandIn } from '../../testing/text-file-view'
import { parseCell } from './address'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { readSheetNote, sheetBlock, writeSheetNote } from './format'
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
	/** Being typed in a cell. */
	typing: string | null = null
	commitEdit() {
		const typed = this.typing
		this.typing = null
		if (typed) this.type(cells[typed], typed)
	}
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

const sheetNote: NoteKind & SlowKind = {
	path: 'Budget.md',
	start: `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith({ A1: 'first' }))}\n`,
	names: (text) => readSheetNote(text).spreadsheet.cells.flatMap(({ input }) => (input ? [String(input)] : [])),
	put(text, id) {
		return writeSheetNote(text, setInput(readSheetNote(text).spreadsheet, 's1', parseCell(cells[id])!, id), '')
	},
	async open(app, file) {
		const view = new SheetView({ app } as never, pluginStandIn(app) as never, {} as never, { openAsMarkdown() {} })
		const session = view.session as unknown as SessionStandIn
		await view.onOpen()
		await (view as unknown as TextFileViewStandIn).loadFile(file)
		return { view: view as unknown as TextFileViewStandIn, add: (id) => session.type(cells[id], id), remove: (id) => session.type(cells[id], ''), types: (id) => void (session.typing = id), has: (id) => session.spreadsheet.cells.some((cell) => cell.input === id) }
	}
}

// Mutant killed: the waiting save, or a last one behind an earlier one, writes what the pane had over what came since. (That the
// save after a close that failed reads the file first is seen in `view.test.ts`: here it is written only over what the pane
// knows, and reads it then.)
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

// Mutant killed: another pane's save, landed late, taken for an edit from outside.
test.each([...savesOfTwoPanes, ...savesBeforeLive, ...savesOfNewPanes])('$when: every value stays as they left it, on every device', async (slow) => {
	const { have, want } = await playedSlowly(sheetNote, slow)
	expect(have).toEqual(want)
}, 30_000)

// Mutants killed: one pane taking in once more what the other did; a save forgotten as its pane is let go of; a read taken for
// new though the other pane went on meanwhile.
test.each([...readsOfTwoPanes])('$when: every value stays as they left it, on every device', async (slow) => {
	const { have, want } = await playedSlowly(sheetNote, slow)
	expect(have).toEqual(want)
}, 30_000)

// Mutants killed: Obsidian gone while the save after a close that failed is being written; or before it was asked for.
test.each([['the save after that is being written', quitWhileSaving], ['the last save is still being tried', quitWhileClosing]] as const)('closed while another program holds the file, and Obsidian quits as %s: it is saved', async (_, quits) => {
	expect(await quits(sheetNote)).toEqual(['first', 'hers1'])
}, 30_000)

// Mutant killed: lost without a word, as nothing failed.
test('closed while another program holds the file, and that puts another file in its place: she is told', async () => {
	notices.length = 0
	await closedThenReplaced(sheetNote, ({ file }: { file: { deleted?: boolean } }) => file)
	expect(notices).toHaveLength(1)
}, 30_000)

// Mutant killed: left to Obsidian's own save as it quits, which knows of no typing.
test.each([['', true], [', without sync', false]] as const)('Obsidian quits while she is still typing in it%s: that is saved too', async (_, live) => {
	expect(await quitWhileTyping(sheetNote, live)).toEqual(['first', 'hers1'])
}, 30_000)

// Mutant killed: a save under way taken for what the file holds, against which another pane's save took out what was typed last.
test('she closes one, two or three panes of it at once, in any order, their saves landing early or late: all of hers is in it, and what she took out isn’t', async () => {
	expect(await allClosedAtOnce(sheetNote)).toEqual([])
}, 60_000)

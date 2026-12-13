import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../testing/rune-modules'
import { parseRange } from './address'
import { cellAt } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { dragFill } from './fill-options'
import type { FillUi as Ui } from './fill-ui.svelte'
import { flashFillShortcut } from './flash-fill-command'
import type { Spreadsheet } from './model'
import { sheetPdfPaste, withQuoteCell } from './pdf-parts'
import { quoteWords, shownQuoteWords } from './quote-words'
import { sheetValuesSection, writeSheetWithValues } from './note-values'
import { newSheetNote } from './format'
import { escapeQuoted } from '../pdf/core/markdown-escape'
import type { SheetSession as Session } from './session.svelte'

/*
	The grid's fill state on a real `SheetSession` (both compiled for bun): when Flash Fill's preview shows
	while an example is typed, what Enter or Tab accepts with it, the Fill options button's drag, and
	Ctrl/Cmd+E. `grid-input.ts` only calls these.
*/

let runes: CompiledRunes
let SheetSession: typeof Session
let FillUi: typeof Ui

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['session', 'markdown-cells', 'fill-ui'])
	SheetSession = (await runes.load<{ SheetSession: typeof Session }>('session')).SheetSession
	FillUi = (await runes.load<{ FillUi: typeof Ui }>('fill-ui')).FillUi
})

afterAll(() => runes.remove())

// Names in A under a heading; B holds one first name (B2) and is being filled in.
const names = { A1: 'Names', B1: 'First', A2: 'Priyanka Opera', B2: 'Priyanka', A3: 'Amitabh Watchman', A4: 'Shah Rukh', A5: 'Kim Lee' }

/** A real session on `spreadsheet` with `at` active, its fill state, and its notices. */
function sessionOn(spreadsheet: Spreadsheet, at: string) {
	const notices: string[] = []
	const session = new SheetSession({ openLink() {}, notify: (message: string) => notices.push(message) } as unknown as ConstructorParameters<typeof Session>[0])
	session.load(spreadsheet, true)
	session.select(parseRange(at)!.start)
	return { session, ui: new FillUi(session), notices }
}

/** The session typing `text` into its active cell, as the cell editor does key by key. */
function typing(session: Session, text: string) {
	if (!session.editing) session.startEdit({ text: '' })
	session.updateEdit(text, text.length)
}

/** The inputs of column B, from row 1. */
const columnB = (session: Session, rows: number) => Array.from({ length: rows }, (_, i) => cellAt(session.spreadsheet, 's1', { row: i, col: 1 })?.input ?? '')

describe('the preview while an example is typed', () => {
	test('the column’s empty cells below, from the other example and the text typed', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview?.writes).toEqual([
			{ row: 3, value: 'Shah' },
			{ row: 4, value: 'Kim' }
		])
	})

	test('none with the setting off', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		typing(session, 'Amitabh')
		session.options = { ...session.options, fill: { ...session.options.fill, flashFillPreview: false } }
		expect(ui.preview).toBeNull()
	})

	test('none for what would commit as a formula, though the examples are that text', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ ...names, B2: "'=Priyanka" }), 'B3')
		typing(session, '=Amitabh')
		expect(ui.preview).toBeNull()
		// (`+` starts no formula here, so the same pattern does show.)
		const plain = sessionOn(spreadsheetWith({ ...names, B2: "'+Priyanka" }), 'B3')
		typing(plain.session, '+Amitabh')
		expect(plain.ui.preview?.writes).toEqual([
			{ row: 3, value: '+Shah' },
			{ row: 4, value: '+Kim' }
		])
	})

	test('none while a second line is typed, though the examples have one', () => {
		const lines = { A2: 'Priyanka\nOpera', B2: 'Priyanka\nOpera', A3: 'Amitabh\nWatchman', A4: 'Shah\nRukh' }
		const { session, ui } = sessionOn(spreadsheetWith(lines), 'B3')
		typing(session, 'Amitabh\nWatchman')
		expect(ui.preview).toBeNull()
		typing(session, 'Amitabh')
		expect(ui.preview).not.toBeNull()
	})

	test('none for blank text or the first example', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		typing(session, '')
		expect(ui.preview).toBeNull()
		typing(session, '   ')
		expect(ui.preview).toBeNull()
		const first = sessionOn(spreadsheetWith({ ...names, B2: '' }), 'B2')
		typing(first.session, 'Priyanka')
		expect(first.ui.preview).toBeNull()
	})

	test('none while the editor points at another tab, though that tab holds the same', () => {
		const both = Object.fromEntries(Object.entries(names).flatMap(([cell, input]) => [[cell, input], [`Other!${cell}`, input]]))
		const { session, ui } = sessionOn(spreadsheetWith(both, ['Other']), 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview).not.toBeNull()
		session.sheetId = 's2'
		expect(ui.preview).toBeNull()
	})

	test('rows the filter hides or hidden by hand are left out: shown, counted and accepted alike', () => {
		const filtered = spreadsheetWith(names)
		filtered.sheets[0].filter = { range: 'A1:B5', columns: { 0: { hidden: ['Kim Lee'] } } }
		const one = sessionOn(filtered, 'B3')
		typing(one.session, 'Amitabh')
		expect(one.ui.preview?.writes).toEqual([{ row: 3, value: 'Shah' }])

		const hidden = spreadsheetWith(names)
		hidden.sheets[0].hiddenRows = [3]
		const other = sessionOn(hidden, 'B3')
		typing(other.session, 'Amitabh')
		expect(other.ui.preview?.writes).toEqual([{ row: 4, value: 'Kim' }])
		other.session.commitEdit('enter', other.ui.accepted(false))
		expect(columnB(other.session, 5)).toEqual(['First', 'Priyanka', 'Amitabh', '', 'Kim'])
	})

	test('every hidden: no preview', () => {
		const hidden = spreadsheetWith(names)
		hidden.sheets[0].hiddenRows = [3, 4]
		const { session, ui } = sessionOn(hidden, 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview).toBeNull()
	})

	test('the block is found once while only the typing changes, and again once the sheet does', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		let reads = 0
		const drawn = session.drawn.bind(session)
		session.drawn = (row: number, col: number) => (reads++, drawn(row, col))
		typing(session, 'Am')
		void ui.preview
		const first = reads
		expect(first).toBeGreaterThan(0)
		typing(session, 'Amit')
		void ui.preview
		typing(session, 'Amitabh')
		expect(ui.preview?.writes).toHaveLength(2)
		expect(reads).toBe(first)
		session.apply((s) => ({ ...s, cells: [...s.cells, { sheet: 's1', cell: 'A6', input: 'Ada Byron' }] }))
		expect(ui.preview?.writes).toEqual([
			{ row: 3, value: 'Shah' },
			{ row: 4, value: 'Kim' },
			{ row: 5, value: 'Ada' }
		])
		expect(reads).toBeGreaterThan(first)
	})

	test('found again for another cell, and once the values are worked out again', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ ...names, C2: 'Opera' }), 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview?.writes.map((write) => write.value)).toEqual(['Shah', 'Kim'])
		session.cancelEdit()
		session.select({ row: 2, col: 2 })
		typing(session, 'Watchman')
		expect(ui.preview?.writes.map((write) => write.value)).toEqual(['Rukh', 'Lee'])

		let reads = 0
		const drawn = session.drawn.bind(session)
		session.drawn = (row: number, col: number) => (reads++, drawn(row, col))
		session.version++
		void ui.preview
		expect(reads).toBeGreaterThan(0)
	})

	test('found again in the same column below an empty row: another block', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ ...names, A7: 'Ada Byron', B7: 'Ada', A8: 'Alan Turing', A9: 'Grace Hopper' }), 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview?.writes.map((write) => write.value)).toEqual(['Shah', 'Kim'])
		session.cancelEdit()
		session.select({ row: 7, col: 1 })
		typing(session, 'Alan')
		expect(ui.preview?.writes).toEqual([{ row: 8, value: 'Grace' }])
	})

	test('found again on another tab, at the same cell', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ ...names, 'Other!A2': 'Ada Byron', 'Other!B2': 'Byron', 'Other!A3': 'Alan Turing', 'Other!A4': 'Grace Hopper' }, ['Other']), 'B3')
		typing(session, 'Amitabh')
		expect(ui.preview?.writes.map((write) => write.value)).toEqual(['Shah', 'Kim'])
		session.cancelEdit()
		session.sheetId = 's2'
		session.select({ row: 2, col: 1 })
		typing(session, 'Turing')
		expect(ui.preview?.writes.map((write) => write.value)).toEqual(['Hopper'])
	})

	test('found again when a change shows a value differently, though the value is the same', () => {
		const sheet = spreadsheetWith({ A1: '1.5', B1: 'cost 1.5', A2: '2.5', A3: '3.5' })
		const { session, ui } = sessionOn(sheet, 'B2')
		typing(session, 'cost 2.5')
		expect(ui.preview?.writes).toEqual([{ row: 2, value: 'cost 3.5' }])
		session.apply((s) => ({ ...s, cells: s.cells.map((cell) => (cell.cell === 'A3' ? { ...cell, format: { kind: 'number', decimals: 2 } } : cell)) }))
		expect(ui.preview?.writes).toEqual([{ row: 2, value: 'cost 3.50' }])
	})
})

describe('Enter or Tab accepting it', () => {
	test('the preview goes in with the example, as one undo step', () => {
		const before = spreadsheetWith(names)
		const { session, ui } = sessionOn(before, 'B3')
		typing(session, 'Amitabh')
		session.commitEdit('enter', ui.accepted(false))
		expect(columnB(session, 5)).toEqual(['First', 'Priyanka', 'Amitabh', 'Shah', 'Kim'])
		session.undo()
		expect(session.spreadsheet).toBe(before)
	})

	test('with Shift only the example goes in', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		typing(session, 'Amitabh')
		expect(ui.accepted(true)).toBeUndefined()
		session.commitEdit('shift-enter', ui.accepted(true))
		expect(columnB(session, 5)).toEqual(['First', 'Priyanka', 'Amitabh', '', ''])
	})

	test('nothing to add without a preview', () => {
		const { session, ui } = sessionOn(spreadsheetWith(names), 'B3')
		typing(session, '=A3')
		expect(ui.accepted(false)).toBeUndefined()
	})
})

describe('the Fill options button', () => {
	test('shows for the last drag until anything else changes or a cell is edited', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ A1: '1', A2: '2' }), 'A1')
		session.selection = { ...session.selection, ranges: [parseRange('A1:A2')!] }
		ui.drag = dragFill(session, parseRange('A1:A4')!)
		expect(ui.shownDrag).toBe(ui.drag)
		session.startEdit({ text: 'x' })
		expect(ui.shownDrag).toBeNull()
		session.cancelEdit()
		expect(ui.shownDrag).toBe(ui.drag)
		session.apply((s) => ({ ...s, cells: [...s.cells, { sheet: 's1', cell: 'C1', input: 'x' }] }))
		expect(ui.shownDrag).toBeNull()
	})

	test('a choice fills again and keeps offering the options', () => {
		const { session, ui } = sessionOn(spreadsheetWith({ A1: '1', A2: '2' }), 'A1')
		session.selection = { ...session.selection, ranges: [parseRange('A1:A2')!] }
		ui.drag = dragFill(session, parseRange('A1:A4')!)
		ui.choose('copy')
		expect(Array.from({ length: 4 }, (_, i) => cellAt(session.spreadsheet, 's1', { row: i, col: 0 })?.input)).toEqual(['1', '2', '1', '2'])
		expect(ui.shownDrag?.mode).toBe('copy')
	})
})

describe('Ctrl/Cmd+E', () => {
	test('fills the active cell’s column', () => {
		const { session, notices } = sessionOn(spreadsheetWith(names), 'B2')
		expect(flashFillShortcut(session, false)).toBe(true)
		expect(columnB(session, 5)).toEqual(['First', 'Priyanka', 'Amitabh', 'Shah', 'Kim'])
		expect(notices).toHaveLength(1)
	})

	test('rows hidden by hand or by the filter stay empty, the same rows the preview leaves out', () => {
		const sheet = spreadsheetWith({ ...names, A6: 'Ada Byron' })
		sheet.sheets[0].hiddenRows = [3]
		sheet.sheets[0].filter = { range: 'A1:B6', columns: { 0: { hidden: ['Ada Byron'] } } }
		const typed = sessionOn(sheet, 'B3')
		typing(typed.session, 'Amitabh')
		expect(typed.ui.preview?.writes.map((write) => write.row)).toEqual([4])

		const { session } = sessionOn(sheet, 'B2')
		expect(flashFillShortcut(session, false)).toBe(true)
		expect(columnB(session, 6)).toEqual(['First', 'Priyanka', 'Amitabh', '', 'Kim', ''])
	})

	test('not while a cell is edited, nor with Shift: the key goes on', () => {
		const before = spreadsheetWith(names)
		const { session, notices } = sessionOn(before, 'B2')
		expect(flashFillShortcut(session, true)).toBe(false)
		session.startEdit({ text: 'x' })
		expect(flashFillShortcut(session, false)).toBe(false)
		expect(session.spreadsheet).toBe(before)
		expect(notices).toEqual([])
	})
})

describe('the preview over quote cells', () => {
	test('what it would write from a quote is the quote’s stored words, never the words it shows', () => {
		let sheet = spreadsheetWith({ B1: '[sic] here' })
		for (const [row, words] of [[0, 'See [12] and [sic] here'], [1, 'See [14] and [sic] here'], [2, 'See [b] and <img src=https://example.invalid/pv.png> here']] as const) {
			const pasted = sheetPdfPaste(`> [!quote]\n> ${escapeQuoted(words)}\n> — [[Paper.pdf#page=1|Paper, p. 1]]`)
			if (pasted?.kind !== 'quote') throw new Error('a quote cell')
			sheet = withQuoteCell(sheet, 's1', { row, col: 0 }, pasted)
		}
		const { session, ui } = sessionOn(sheet, 'B2')
		typing(session, '[sic] here')
		const [write] = ui.preview?.writes ?? []
		expect(write?.input).toBeDefined()
		expect(write?.input).not.toContain('<')
		expect(shownQuoteWords(write!.input!)).toEndWith('<img src=https://example.invalid/pv.png> here')
	})

	test('an example being typed beside a quote cell counts as learnt from it, though its own cell is empty', () => {
		const pasted = sheetPdfPaste('> [!quote]\n> Smith & Co\n> — [[Paper.pdf#page=1|Paper, p. 1]]')
		if (pasted?.kind !== 'quote') throw new Error('a quote cell')
		const sheet = withQuoteCell(spreadsheetWith({ A2: 'Jones & Co', A3: 'Brown & Co', B2: 'Dr Jones' }), 's1', { row: 0, col: 0 }, pasted)
		const { session, ui } = sessionOn(sheet, 'B1')
		typing(session, 'Dr Smith')
		const writes = ui.preview?.writes ?? []
		// (Premise: the row it writes holds no quote; only the example typed beside A1 does.)
		expect(writes.map((write) => write.row)).toEqual([2])
		expect(writes[0].input).toBe(quoteWords('Dr Brown'))
	})

	test('F2 on a quote cell among the examples, then Enter with nothing changed: what it accepts is stored', () => {
		for (const lead of ['<img src=https://example.invalid/VERIFY-refs-preview.png> ', '<%* /* VERIFY-refs-preview-tp */ %> ', '{{$secret}} ']) {
			let sheet = spreadsheetWith({ A1: 'Smith', A2: 'Jones', A3: 'Brown', A4: 'Green' })
			for (const [row, term] of ['Smith', 'Jones'].entries()) {
				const pasted = sheetPdfPaste(`> [!quote]\n> ${escapeQuoted(`${lead}${term}`)}\n> — [[Paper.pdf#page=1|Paper, p. 1]]`)
				if (pasted?.kind !== 'quote') throw new Error('a quote cell')
				sheet = withQuoteCell(sheet, 's1', { row, col: 1 }, pasted)
			}
			const { session, ui } = sessionOn(sheet, 'B2')
			session.startEdit()
			// (Premise: the preview is on and offers the rows below.)
			expect(ui.preview?.writes.map((write) => write.row)).toEqual([2, 3])
			session.commitEdit('enter', ui.accepted(false))
			const inputs = columnB(session, 4)
			expect(shownQuoteWords(inputs[3])).toBe(`${lead}Green`)
			const markdown = [sheetValuesSection(session.spreadsheet, session.workbook), writeSheetWithValues(newSheetNote(), session.spreadsheet, session.workbook)]
			const live = markdown.some((text) => /(?<!\\)(?:\\\\)*<[A-Za-z/!?%]/.test(text.replaceAll(/<!-- \/?oxidian-[\w-]+ -->/g, '')) || text.replace(/\\(.)/g, '$1').includes('{{'))
			expect({ lead, live }).toEqual({ lead, live: false })
		}
	})
})

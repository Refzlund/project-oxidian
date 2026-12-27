import { expect, test } from 'bun:test'
import { anotherWorld, inAWorld, kinds, notices, path, people, settled, together, type SheetSessionStandIn } from '../testing/block-people'
import { parseCell } from '../features/sheets/address'
import { mergeCells, setInput } from '../features/sheets/edit'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { Workbook } from '../features/sheets/engine/workbook'
import { createFilter, removeFilter, setColumnFilter } from '../features/sheets/filter'
import { deleteLines } from '../features/sheets/structure'
import { addSheet, deleteSheet, moveSheet, renameSheetTo } from '../features/sheets/tabs'
import { findSheetBlocks, parseSheet, sheetBlock } from '../features/sheets/format'
import type { Spreadsheet } from '../features/sheets/model'

/*
	Two people in the same spreadsheet block of a note, tabs and rows of it changed by either (`testing/block-people.ts`): what is in
	the note of both then, what its formulas show, and what she is told. The rules one by one are in `inline-sheet.test.ts`.
*/

inAWorld()

const note = (spreadsheet: Spreadsheet) => `# Plan\n\n${sheetBlock(spreadsheet)}\n`
const type = (spreadsheet: Spreadsheet, cells: Record<string, string>, sheet = 's1') => Object.entries(cells).reduce((all, [cell, text]) => setInput(all, sheet, parseCell(cell)!, text), spreadsheet)

/** She has the block open and makes `hers` of it; he makes `his` of it in his editor; she closes it then. What both have. */
async function both(base: Spreadsheet, hers: Spreadsheet, his: Spreadsheet): Promise<Spreadsheet> {
	const she = (await together(note(base))).hers
	await she.close()
	const reading = she.reading(kinds[1])
	const session = (await reading.edit()) as SheetSessionStandIn
	session.spreadsheet = hers
	session.changed(hers)
	people.his.pane.cm.dispatch({ changes: { from: 0, to: people.his.text().length, insert: note(his) } })
	await settled()
	await she.sees()
	reading.close()
	await settled()
	const [one, other] = Object.values(people).map(({ device }) => device.fs.text(path)!)
	expect(one).toBe(other)
	return parseSheet(findSheetBlocks(one)[0].source)
}
const inputs = ({ cells }: Spreadsheet) => cells.map(({ sheet, cell, input }) => `${sheet} ${cell} ${input}`).sort()
const shows = (spreadsheet: Spreadsheet, cell: string, sheet = 's1') => new Workbook(spreadsheet).value(sheet, parseCell(cell)!.row, parseCell(cell)!.col)

// Mutant killed: a count that is there once less counted as one that is elsewhere, and hers not joined.
test('three counts of 0, he fills in two while she types beside them: all of it is there', async () => {
	const base = spreadsheetWith({ A1: 'Count', A2: '0', A3: '0', A4: '0' })
	const joined = await both(base, type(base, { C1: 'hers' }), type(base, { A2: '3', A3: '4' }))
	expect(inputs(joined)).toEqual(['s1 A1 Count', 's1 A2 3', 's1 A3 4', 's1 A4 0', 's1 C1 hers'])
	expect(notices).toEqual([])
}, 30_000)

const told = (joined: boolean) => `Oxidian: the spreadsheet in “Plan” was changed elsewhere while you were editing it${joined ? '. Where you both changed the same thing, the other version is in the note.' : ', so that version is in the note.'} Copy gives yours.`

// Mutant killed: joined, and what she typed not in the sum, which got shorter with his rows.
test('he deletes two rows of 0 that a sum adds up while she types in the last: his stands, and she is told', async () => {
	const base = spreadsheetWith({ A1: '=SUM(B1:B4)', B1: '0', B2: '0', B3: '0', B4: '0' })
	const [hers, his] = [type(base, { B4: '9' }), deleteLines(base, 's1', 'row', 1, 2)]
	expect(inputs(await both(base, hers, his))).toEqual(inputs(his))
	expect(notices).toEqual([{ message: told(false), copy: sheetBlock(hers) }])
}, 30_000)

/** Names from another tab, and what she types beside one of them. */
const byName = (names: string[], tab: string) =>
	spreadsheetWith(Object.fromEntries([...names.map((name, n) => [`${tab}!A${n + 1}`, name]), ...names.map((_, n) => [`A${n + 1}`, `=${/ /.test(tab) ? `'${tab}'` : tab}!A${n + 1}`])]), [tab])

// Mutant killed: every row read as the same, and hers beside another name.
test.each([
	['a row', 'People', 1],
	['two rows', 'People', 2],
	['a row', 'My People', 1]
])('rows that read names from another tab: he takes %s out above the one she types in (%s); his stands, and she is told', async (_, tab, rows) => {
	const base = byName(['Ann', 'Bo', 'Cy', 'Di', 'Eva'], tab)
	const [hers, his] = [type(base, { B4: '8' }), deleteLines(base, 's1', 'row', 1, rows)]
	expect(inputs(await both(base, hers, his))).toEqual(inputs(his))
	expect(notices).toEqual([{ message: told(false), copy: sheetBlock(hers) }])
}, 30_000)

// Mutant killed: joined, as there are as many rows as before, or no formula is another, and what she typed not in the sum.
test.each([
	['writes a line below', 'B2:B5', { B7: 'a note' }],
	['writes in the row that was the last', 'B2:B5', { C5: 'a note' }],
	['writes in the row that was the last, the sum with another cell in it', 'B2:B5)+SUM(D9', { C5: 'a note' }],
	['nothing else, the sum going by a name', 'Sales', {}],
	['nothing else, the sum reading whole rows', '2:5', {}]
])('he takes out a row a sum adds up and %s, while she types in the last row of it: she is told', async (_, reads, writes: Record<string, string>) => {
	const base = { ...spreadsheetWith({ A1: `=SUM(${reads})`, B2: '0', B3: '0', B4: '0', B5: '0' }), names: reads === 'Sales' ? [{ name: 'Sales', range: "'Sheet 1'!B2:B5" }] : [] }
	const [hers, his] = [type(base, { B5: '9' }), type(deleteLines(base, 's1', 'row', 2, 1), writes)]
	expect(inputs(await both(base, hers, his))).toEqual(inputs(his))
	expect(notices).toEqual([{ message: told(false), copy: sheetBlock(hers) }])
}, 30_000)

/** Three tabs; the first reads the two others. */
const tabs = () => spreadsheetWith({ A1: '=Costs!A1', B1: "='Costs new'!A1", 'Costs!A1': '7', 'Costs!A2': 'old', 'Costs new!A1': '100' }, ['Costs', 'Costs new'])
const names = ({ sheets }: Spreadsheet) => sheets.map(({ name }) => name)

// Mutants killed: his formula reading the tab that had the name before; that tab back with nothing in it but her cell.
test('he puts another tab in the place of one she types in: what he meant is read, that tab stays gone, and she is told, with hers to copy', async () => {
	const hers = type(type(tabs(), { C1: '5' }, 's2'), { C1: "='Costs new'!A1*2" })
	const joined = await both(tabs(), hers, renameSheetTo(deleteSheet(tabs(), 's2'), 's3', 'Costs'))
	expect([names(joined), shows(joined, 'B1'), shows(joined, 'C1')]).toEqual([['Sheet 1', 'Costs'], 100, 200])
	expect(notices).toEqual([{ message: told(true), copy: sheetBlock(hers) }])
}, 30_000)

// Mutant killed: his tab with nothing in it but what he typed.
test('she deletes a tab he types in: it is there as he has it, read again, and she is told', async () => {
	const his = type(tabs(), { A1: '8', C1: '5' }, 's2')
	const joined = await both(tabs(), deleteSheet(tabs(), 's2'), his)
	expect([inputs(joined), shows(joined, 'A1')]).toEqual([inputs(his), 8])
	expect(notices.map(({ message }) => message)).toEqual([told(true)])
}, 30_000)

// Mutant killed: the tab back, empty, as its place among the others is another.
test('he deletes a tab while she drags another: it stays deleted, and nothing is said', async () => {
	const joined = await both(tabs(), moveSheet(tabs(), 's3', 0), deleteSheet(tabs(), 's2'))
	expect(names(joined)).toEqual(['Costs new', 'Sheet 1'])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: hers called after how many tabs there are.
test('both put in a tab of the same name: hers is named near it, and nothing is said', async () => {
	const added = (id: number, text: string) => {
		const { spreadsheet, sheetId } = addSheet(tabs(), () => id)
		return type(renameSheetTo(spreadsheet, sheetId, 'New'), { A1: text }, sheetId)
	}
	const joined = await both(tabs(), added(0.3, 'hers'), added(0.6, 'his'))
	const first = (name: string) => shows(joined, 'A1', joined.sheets.find((one) => one.name === name)!.sheet)
	expect([names(joined).length, first('New'), first('New (2)')]).toEqual([5, 'his', 'hers'])
	expect(notices).toEqual([])
}, 30_000)

// Mutants killed: her choice gone without a word; told of a clash though all of hers is in.
test('she filters a column and he takes the filter off: she is told; he merges the cells she merges, and more: she isn’t', async () => {
	const at = (cell: string) => parseCell(cell)!
	const base = createFilter(spreadsheetWith({ A1: 'Name', A2: 'Bo', A3: 'Ann' }), 's1', { start: at('A1'), end: at('A3') })
	expect((await both(base, setColumnFilter(base, 's1', 0, { hidden: ['Bo'] }), removeFilter(base, 's1'))).sheets[0].filter).toBeUndefined()
	expect(notices.map(({ message }) => message)).toEqual([told(true)])
	notices.length = 0
	await anotherWorld()
	const merged = (...rows: number[]) => mergeCells(base, 's1', rows.map((row) => ({ start: at(`A${row}`), end: at(`B${row}`) })))
	expect((await both(base, merged(5), merged(5, 6))).sheets[0].merges).toEqual(['A5:B5', 'A6:B6'])
	expect(notices).toEqual([])
}, 30_000)

import { describe, expect, test } from 'bun:test'
import { until } from '../../../server/tests/harness'
import { inAWorld, kinds, notices, path, people, settled, stroke, together, type DrawingSessionStandIn, type Kind, type SheetSessionStandIn } from '../testing/block-people'
import { drawingBlock, findDrawingBlocks, parseDrawing, type ParsedDrawing } from '../features/drawings/format'
import { parseCell } from '../features/sheets/address'
import { setInput } from '../features/sheets/edit'
import { spreadsheetWith } from '../features/sheets/engine/workbook-fixture'
import { Workbook } from '../features/sheets/engine/workbook'
import { findSheetBlocks, parseSheet, sheetBlock } from '../features/sheets/format'
import type { Spreadsheet } from '../features/sheets/model'
import { deleteSheet, renameSheetTo } from '../features/sheets/tabs'

/*
	A block edited in a note while others copy it, or take a copy out; and what is joined there without a word, though one of
	them would miss something (`testing/block-people.ts`). What she did is in her own block afterwards, or she is told.
*/

inAWorld()

describe.each([...kinds])('a $what in a note, edited in place', (kind: Kind) => {
	const note = (...ids: string[]) => `# Plan\n\n${kind.block(...ids)}\n\nThe end\n`
	const inFiles = () => Object.values(people).map(({ device }) => kind.names(device.fs.text(path)!))
	const both = (...blocks: string[][]) => [blocks, blocks]
	const elsewhere = `Oxidian: “Plan” was changed elsewhere, and it’s no longer clear which ${kind.what} in it you were editing. So your latest changes aren’t in the note. Copy gives yours.`

	// Mutants killed: one that reads as hers did taken for hers though another was made from it; forgotten what stood there as
	// long as it isn't sure; she told though the block between them says which is hers.
	test.each([
		['further down', 'hers is with his', [['n4']]],
		['right below it', 'hers is not put into the copy, and she is told', []]
	] as [string, string, string[][]][])('in Reading view, he puts a copy of it %s and goes on in the first: %s', async (_, wanted, between) => {
		const { his, hers } = await together([note('first', 'n1'), ...between.map((ids) => note(...ids))].join('\n'))
		await hers.close()
		const reading = hers.reading(kind, 0)
		const session = await reading.edit()
		session.add('hers1')
		his.type(his.text().length, `\n${note('first', 'n1')}`)
		await settled()
		await hers.sees()
		const theirs = await his.edit(0)
		theirs.add('his1')
		theirs.host.done()
		await settled()
		await hers.sees()
		reading.close()
		await settled()
		const told = wanted.includes('told')
		expect(inFiles()).toEqual(both(told ? ['first', 'his1', 'n1'] : ['first', 'hers1', 'his1', 'n1'], ...between, ['first', 'n1']))
		expect(notices).toEqual(told ? [{ message: elsewhere, copy: kind.block('first', 'n1', 'hers1') }] : [])
	}, 30_000)

	// Mutant killed: the one the page showed for a moment as hers remembered as hers.
	test('he puts a copy of it above and goes on in the copy: hers is not put into that', async () => {
		const { his, hers } = await together(note('first', 'n1'))
		const session = await hers.edit()
		session.add('hers1')
		his.type(0, `${note('first', 'n1')}\n`)
		await settled()
		await hers.sees()
		const theirs = await his.edit(0)
		theirs.add('his1')
		theirs.host.done()
		await settled()
		await hers.sees()
		session.host.done()
		await settled()
		expect(inFiles().map(([copy]) => copy)).toEqual([['first', 'his1', 'n1'], ['first', 'his1', 'n1']])
		if (inFiles()[0][1].includes('hers1')) expect([inFiles(), notices]).toEqual([both(['first', 'his1', 'n1'], ['first', 'hers1', 'n1']), []])
		else expect(notices.map(({ copy }) => copy)).toEqual([kind.block('first', 'n1', 'hers1')])
	}, 30_000)

	// Mutant killed: she told that it couldn't be saved, her block standing there unchanged.
	test('two just alike with another between them, he takes the lower one out: hers is in the one that is left', async () => {
		const { his, hers } = await together([note('first', 'n1'), note('n4'), note('first', 'n1')].join('\n'))
		const session = await hers.edit(0)
		session.add('hers1')
		const text = his.text()
		his.pane.cm.dispatch({ changes: { from: text.lastIndexOf('# Plan'), to: text.length, insert: '' } })
		await settled()
		await hers.sees()
		session.host.done()
		await settled()
		expect(inFiles()).toEqual(both(['first', 'hers1', 'n1'], ['n4']))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: given up for good, though it is back a moment later.
	test('Done while he has begun a code block above and not ended it: kept, and saved once he has', async () => {
		const { his, hers } = await together(`Text\n\n${note('first', 'n1')}`)
		await hers.close()
		const reading = hers.reading(kind, 0)
		const session = await reading.edit()
		session.add('hers1')
		his.type(5, '```\n')
		await until(() => hers.device.fs.text(path)!.includes('```\n\n# Plan'))
		session.host.done()
		await until(() => notices.length > 0)
		expect(notices.splice(0).map(({ message }) => message)).toEqual([`Oxidian: the ${kind.what} could not be saved. It is kept here; press Done to try again.`])
		his.type(9, 'code\n```\n')
		await settled()
		reading.close()
		await settled()
		expect(inFiles()).toEqual(both(['first', 'hers1', 'n1']))
		expect(notices).toEqual([])
	}, 30_000)

	// Mutant killed: written into an editor that Obsidian has saved already, and taken for saved.
	test.each(['fails', 'is through late, and she has gone on'])('Done in Reading view, she switches to the editor and closes the pane before that save is through; it %s: all of it is in the note', async (how) => {
		const { hers } = await together(note('first', 'n1'))
		const { pane } = hers
		Object.assign(pane, { getMode: () => 'preview' })
		const reading = hers.reading(kind, 0)
		pane.containerEl.append(document.body.lastElementChild!)
		const session = await reading.edit()
		session.add('hers1')
		Object.assign(hers.held, { now: how === 'fails', slow: 600 })
		session.host.done()
		await Bun.sleep(20)
		if (how !== 'fails') session.add('hers2')
		Object.assign(pane, { getMode: () => 'source' })
		await hers.sees()
		const closed = hers.close()
		reading.close()
		await closed
		await Bun.sleep(600)
		Object.assign(hers.held, { now: false, slow: undefined })
		await Bun.sleep(2600)
		await settled()
		expect(inFiles()).toEqual(both(how === 'fails' ? ['first', 'hers1', 'n1'] : ['first', 'hers1', 'hers2', 'n1']))
		expect(notices.filter(({ copy }) => copy !== undefined)).toEqual([])
	}, 30_000)

	// Mutant killed: taken for saved as soon as it was asked for.
	test('moved to a note of its own, which cannot be made: it stays, with what she did, and she is told', async () => {
		const { hers } = await together(note('first', 'n1'))
		const session = await hers.edit()
		session.add('hers1')
		const fails = async () => Promise.reject(new Error('ENOSPC'))
		Object.assign(hers.vault, { create: fails, createFolder: fails })
		;(session.host as unknown as { moveToNote(): void }).moveToNote()
		await settled()
		expect(inFiles()).toEqual(both(['first', 'hers1', 'n1']))
		expect(notices.map(({ message }) => message)).toEqual([`Oxidian: the ${kind.what} couldn’t be moved to a note of its own, so it stays here.`])
	}, 30_000)
})

// ── What is joined ──

/** What is in her file once she has made `mine` of a block, and it is `theirs` meanwhile. */
async function joined(before: string, theirs: string, edits: (session: unknown) => void): Promise<string> {
	const { hers } = await together(`# Plan\n\n${before}\n`)
	edits(await hers.edit())
	hers.device.fs.put(path, `# Plan\n\n${theirs}\n`)
	hers.device.engine.fileChanged(path)
	hers.changed(path)
	await settled()
	return hers.device.fs.text(path)!
}

/** Three tabs: a formula and a name in the first read the second. */
const tabs = () => {
	const base = spreadsheetWith({ A1: '=Costs!A1', A2: 'y', A3: 'z', A4: 'w', A5: 'v' })
	base.sheets.push({ sheet: 's2', name: 'Costs', order: 1 }, { sheet: 's3', name: 'Other', order: 2 })
	base.cells.push({ sheet: 's2', cell: 'A1', input: '7' }, { sheet: 's2', cell: 'A2', input: '8' }, { sheet: 's3', cell: 'A1', input: '100' })
	base.names.push({ name: 'Total', range: 'Costs!A1:A2' })
	return base
}
const typed = (sheet: Spreadsheet, cell: string, input: string) => setInput(sheet, 's1', parseCell(cell)!, input)
const spending = () => renameSheetTo(tabs(), 's2', 'Spending')
const joinedSheet = async (mine: Spreadsheet, theirs: Spreadsheet) => {
	const text = await joined(sheetBlock(tabs()), sheetBlock(theirs), (session) => {
		const one = session as SheetSessionStandIn
		one.spreadsheet = mine
		one.changed(mine)
	})
	return parseSheet(findSheetBlocks(text)[0].source)
}
const readings = (sheet: Spreadsheet) => ({ first: Object.fromEntries(sheet.cells.filter((one) => one.sheet === 's1' && /^(A1|B2)$/.test(one.cell)).map(({ cell, input }) => [cell, input])), names: sheet.names.map(({ name, range }) => `${name} ${range}`) })

// Mutant killed: a formula that only follows the tab's new name taken for one that was changed, and back though it was cleared.
test.each([
	['he renames a tab and clears the formula reading it, she types elsewhere', () => typed(tabs(), 'B2', 'more'), () => typed(spending(), 'A1', ''), { first: { B2: 'more' }, names: ['Total Spending!A1:A2'] }],
	['he renames a tab and changes the formula reading it, she types elsewhere', () => typed(tabs(), 'B2', 'more'), () => typed(spending(), 'A1', '=Spending!A1*3'), { first: { A1: '=Spending!A1*3', B2: 'more' }, names: ['Total Spending!A1:A2'] }],
	['he renames a tab and deletes the name for its cells, she types elsewhere', () => typed(tabs(), 'B2', 'more'), () => ({ ...spending(), names: [] }), { first: { A1: '=Spending!A1', B2: 'more' }, names: [] }],
	['she renames a tab and clears the formula reading it, he types elsewhere', () => typed(spending(), 'A1', ''), () => typed(tabs(), 'B2', 'more'), { first: { B2: 'more' }, names: ['Total Spending!A1:A2'] }]
] as [string, () => Spreadsheet, () => Spreadsheet, object][])('a spreadsheet in a note, %s: both are in it, and she is told nothing', async (_, mine, theirs, wanted) => {
	expect(readings(await joinedSheet(mine(), theirs()))).toEqual(wanted as never)
	expect(notices).toEqual([])
}, 30_000)

// Mutants killed: her formula reading the tab that has the old name now; the save failing over the name for good.
test('a spreadsheet in a note, he gives two tabs each other’s name, she types a formula reading one: it reads that one still', async () => {
	const swapped = [['s2', 'x'], ['s3', 'Costs'], ['s2', 'Other']].reduce((sheet, [id, name]) => renameSheetTo(sheet, id, name), tabs())
	const sheet = await joinedSheet(typed(tabs(), 'B2', '=Costs!A1*2'), swapped)
	expect(sheet.sheets.map(({ name }) => name)).toEqual(['Sheet 1', 'Other', 'Costs'])
	const book = new Workbook(sheet)
	expect([book.value('s1', 0, 0), book.value('s1', 1, 1)]).toEqual([7, 14])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: her name for it gone without a word.
test('a spreadsheet in a note, he and she rename the same tab: his name stands, formulas follow, and she is told', async () => {
	const sheet = await joinedSheet(typed(renameSheetTo(tabs(), 's2', 'Hers'), 'B2', '=Hers!A1*2'), renameSheetTo(tabs(), 's2', 'His'))
	expect(sheet.sheets.map(({ name }) => name)).toEqual(['Sheet 1', 'His', 'Other'])
	const book = new Workbook(sheet)
	expect([book.value('s1', 0, 0), book.value('s1', 1, 1)]).toEqual([7, 14])
	expect(notices.map(({ message }) => message)).toEqual([expect.stringContaining('Where you both changed the same thing')])
}, 30_000)

// Mutant killed: his name for the tab refused as if the deleted one still had it.
test.each(['she', 'he'])('a spreadsheet in a note, %s deletes a tab and gives its name to another, elsewhere the other one types: both are in it, and nobody is told of a clash', async (who) => {
	const [tidied, more] = [renameSheetTo(deleteSheet(tabs(), 's3'), 's2', 'Other'), typed(tabs(), 'B2', '=Costs!A1*2')]
	const sheet = await (who === 'she' ? joinedSheet(tidied, more) : joinedSheet(more, tidied))
	expect(sheet.sheets.map(({ sheet, name }) => `${sheet} ${name}`)).toEqual(['s1 Sheet 1', 's2 Other'])
	const book = new Workbook(sheet)
	expect([book.value('s1', 0, 0), book.value('s1', 1, 1)]).toEqual([7, 14])
	expect(notices).toEqual([])
}, 30_000)

// Mutants killed: the text back in a cell that was cleared; she told of a clash though nothing of hers is missing.
test.each([
	['he clears a cell, she makes it bold', false],
	['she clears a cell, he makes it bold', true]
])('a spreadsheet in a note, %s: it is empty, and nobody is told', async (_, hersIsEmpty) => {
	const bold = { ...tabs(), cells: tabs().cells.map((one) => (one.sheet === 's1' && one.cell === 'A3' ? { ...one, style: { bold: true } } : one)) }
	const empty = typed(tabs(), 'A3', '')
	const sheet = await (hersIsEmpty ? joinedSheet(empty, bold) : joinedSheet(bold, empty))
	expect(sheet.cells.filter((one) => one.sheet === 's1' && one.cell === 'A3')).toEqual([{ sheet: 's1', cell: 'A3', style: { bold: true } }] as never)
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: the tab back with only her cell in it.
test('a spreadsheet in a note, he deletes a tab in which she makes a cell bold: it stays deleted, and she is told', async () => {
	const bold = { ...tabs(), cells: tabs().cells.map((one) => (one.sheet === 's2' && one.cell === 'A1' ? { ...one, style: { bold: true } } : one)) }
	const sheet = await joinedSheet(bold, deleteSheet(tabs(), 's2'))
	expect(sheet.cells.filter((one) => one.sheet === 's2')).toEqual([])
	expect(notices).toHaveLength(1)
}, 30_000)

// Mutant killed: the save failing over the name for good.
test('a spreadsheet in a note, he deletes a tab and gives its name to another, she types in both: hers is in the one that is left, and she is told', async () => {
	const theirs = renameSheetTo(deleteSheet(tabs(), 's3'), 's2', 'Other')
	const hers = setInput(setInput(tabs(), 's3', parseCell('B1')!, 'in the deleted'), 's2', parseCell('B1')!, 'in the other')
	const sheet = await joinedSheet(hers, theirs)
	expect(sheet.cells.filter(({ cell }) => cell === 'B1').map(({ sheet, input }) => [sheet, input]).sort()).toEqual([['s2', 'in the other']])
	expect(new Set(sheet.sheets.map(({ name }) => name)).size).toBe(2)
	expect(notices.map(({ message }) => message)).toEqual([expect.stringContaining('Where you both changed the same thing')])
}, 30_000)

test('a spreadsheet in a note, he and she give two tabs the same name: his keeps it, and she is told', async () => {
	const theirs = typed(renameSheetTo(tabs(), 's3', 'Plan'), 'B2', '=Plan!A1')
	const sheet = await joinedSheet(renameSheetTo(tabs(), 's2', 'Plan'), theirs)
	expect(sheet.sheets.map(({ name }) => name)).toEqual(['Sheet 1', 'Costs', 'Plan'])
	expect(new Workbook(sheet).value('s1', 1, 1)).toBe(100)
	expect(notices.map(({ message }) => message)).toEqual([expect.stringContaining('Where you both changed the same thing')])
}, 30_000)

test('a drawing in a note, he takes out a shape she has moved, and she has brought another to the front: she is told if her order goes', async () => {
	const drawing = (...elements: unknown[]) => ({ version: 1, elements }) as ParsedDrawing
	const [a, b, c] = ['a', 'b', 'c'].map(stroke)
	const text = await joined(drawingBlock(drawing(a, b, c)), drawingBlock(drawing(b, c)), (session) => {
		const one = session as DrawingSessionStandIn
		one.drawing = drawing({ ...a, x: 5 }, c, b)
		one.changed(one.drawing)
	})
	const order = parseDrawing(findDrawingBlocks(text)[0].source).elements.map(({ id }) => id)
	expect([...order].sort()).toEqual(['a', 'b', 'c'])
	expect(notices.length).toBe(order.indexOf('c') < order.indexOf('b') ? 0 : 1)
}, 30_000)

// Mutant killed: she told that her order is lost as soon as his is another.
test('a drawing in a note, she changes a shape while he brings another to the front: both are in it, and she isn’t told that anything is lost', async () => {
	const drawing = (...elements: unknown[]) => ({ version: 1, elements }) as ParsedDrawing
	const [a, b, c] = ['a', 'b', 'c'].map(stroke)
	const text = await joined(drawingBlock(drawing(a, b, c)), drawingBlock(drawing(b, c, a)), (session) => {
		const one = session as DrawingSessionStandIn
		one.drawing = drawing(a, b, { ...c, color: '#ff0000' })
		one.changed(one.drawing)
	})
	expect(parseDrawing(findDrawingBlocks(text)[0].source)).toEqual(parseDrawing(findDrawingBlocks(drawingBlock(drawing(b, { ...c, color: '#ff0000' }, a)))[0].source))
	expect(notices).toEqual([])
}, 30_000)

// Mutants killed: her formula reading his tab; she told of a clash where nothing is lost.
test('a spreadsheet in a note, he and she each put in a tab of the same name: both are there, and formulas read their own', async () => {
	const withTab = (id: string, input: string, cell: string) => {
		const sheet = typed(tabs(), cell, "='Sheet 4'!A1")
		sheet.sheets = [...sheet.sheets, { sheet: id, name: 'Sheet 4', order: 3 }]
		sheet.cells = [...sheet.cells, { sheet: id, cell: 'A1', input }]
		return sheet
	}
	const book = new Workbook(await joinedSheet(withTab('s4', '11', 'B2'), withTab('s5', '22', 'B3')))
	expect([book.value('s1', 1, 1), book.value('s1', 2, 1)]).toEqual([11, 22])
	expect(notices).toEqual([])
}, 30_000)

// Mutant killed: her note for one person beside another.
test('a spreadsheet embedded in another note, a program puts a row in above as hers waits to be saved: that stands, and she is told', async () => {
	const text = (cells: Record<string, string>) => `# Plan\n\n${sheetBlock(spreadsheetWith(cells))}\n`
	const { hers } = await together(text({ A1: 'Name', B1: 'Kr', A2: 'Bo', B2: '5', A3: 'Ann', B3: '3' }))
	await hers.close()
	const { session, goes } = await hers.embedded(kinds[1])
	session.set('hers2', 'note for Bo')
	const theirs = text({ A1: 'Name', B1: 'Kr', A2: 'Ny', B2: '7', A3: 'Bo', B3: '5', A4: 'Ann', B4: '3' })
	hers.device.fs.put(path, theirs)
	goes()
	await settled()
	expect(hers.device.fs.text(path)).toBe(theirs)
	expect(notices).toEqual([{ message: expect.stringContaining('was changed elsewhere while you were editing it, so that version is in the note'), copy: expect.stringContaining('note for Bo') }])
}, 30_000)

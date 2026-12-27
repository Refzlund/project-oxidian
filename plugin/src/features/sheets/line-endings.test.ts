import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mergeAround } from '../../shared/save-over'
import { loadSheetCode, openSheetView, SheetDevices, type SheetCode, type SheetDevice } from '../../testing/sheet-devices'
import { mergeAroundSheet } from './around-sheet'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { newSheetNote, readSheetNote, sheetBlock, writeSheetNote, writtenLive } from './format'

/*
	──────────────────────────────
	  A note keeps its line breaks
	──────────────────────────────
	A program on Windows may end a note's lines with `\r\n`. A change of the sheet leaves them as they are, so that only
	the lines it changes are others: two people's first changes at the same moment then meet as they do in any note.
*/

/** `rows` rows: `name1`, `name2`… in A, each with its value `v1`, `v2`… in B. */
const sheetOf = (rows: number) => spreadsheetWith(Object.fromEntries(Array.from({ length: rows }, (_, i) => [[`A${i + 1}`, `name${i + 1}`], [`B${i + 1}`, `v${i + 1}`]]).flat()))
const values = '<!-- oxidian-sheet-values -->\n\n**Sheet 1**\n\n<!-- /oxidian-sheet-values -->'
/** A note with that sheet, a line above it and one below; `section`: with its values section as well. */
const note = (rows: number, section = values) => `---\noxidian-sheet: true\n---\nAbove\n\n${sheetBlock(sheetOf(rows))}\n${section && `\n${section}\n`}\nBelow\n`
const windows = (text: string) => text.replaceAll('\n', '\r\n')
/** Every third line ends with `\r\n`, the first among them. */
const mixed = (text: string) => {
	let n = 0
	return text.replace(/\n/g, () => (n++ % 3 ? '\n' : '\r\n'))
}
/** Which of `text`'s lines ends with what: `{"a"…}®` is one that ends with `\r\n`. */
const lines = (text: string) => text.replaceAll('\r', '®').split('\n')

let code: SheetCode
beforeAll(async () => {
	code = await loadSheetCode()
})
afterAll(() => code?.remove())

/** Types `input` in the cell `at` ('C1') of the first sheet, as committing it does. */
const types = (device: Pick<SheetDevice, 'session'>, at: string, input: string) => device.session.apply((s) => setInput(s, 's1', { row: Number(at.slice(1)) - 1, col: at.charCodeAt(0) - 65 }, input))

describe('two people, one note', () => {
	let net: SheetDevices
	afterEach(() => net?.close())
	/** Two devices with `text` open, their ids `ids` (of two lines put in one place at once, the lower's stands first). */
	async function two(text: string, ids: readonly number[] = [2, 9]): Promise<[SheetDevice, SheetDevice]> {
		net = new SheetDevices((nth) => ids[nth])
		const both: [SheetDevice, SheetDevice] = [await net.join(code, 'Basia', text), await net.join(code, 'Emil', text)]
		code.notices.length = 0
		return both
	}

	// (Mutant: the block written with `\n`. Each replaced every line, and one whole block stood behind the other: only the
	// first is read. Lines that differ too much to be compared, or a section put behind the block, take its last line along.)
	for (const [what, text] of [['a note without a values section', note(6, '')], ['a sheet of many cells', note(600)], ['a small sheet', note(6)]] as const) {
		for (const breaks of [windows, mixed]) {
			for (const ids of [[2, 9], [9, 2]]) {
				test(`first changes in different cells at the same moment: both have both (${what}, ${breaks.name}, ids ${ids.join(' and ')})`, async () => {
					const start = breaks(text)
					const [basia, emil] = await two(start, ids)
					net.delay = () => 30
					types(basia, 'C1', 'hers')
					types(emil, 'C2', 'theirs')
					await net.run(1000)
					for (const device of [basia, emil]) expect([device.input('C1'), device.input('C2'), device.input('A6'), device.input('B6')]).toEqual(['hers', 'theirs', 'name6', 'v6'])
					expect(emil.note).toBe(basia.note)
					// (The block is as it was but for the two cells: no line twice, none with another break.)
					const [was, is] = [start, basia.note].map((text) => lines(text.slice(0, text.indexOf('<!--') >>> 0)))
					const added = is.filter((line) => !was.includes(line)).map((line) => line.replace('®', ''))
					expect(added.filter((line) => line.startsWith('{'))).toEqual(['{"sheet":"s1","cell":"C1","input":"hers"}', '{"sheet":"s1","cell":"C2","input":"theirs"}'])
					expect(is.filter((line) => line.includes('"cell":'))).toHaveLength(was.filter((line) => line.includes('"cell":')).length + 2)
					expect(code.notices).toEqual([])
				})
			}
		}
	}

	test('both type in one cell: the one that stays is the one that stays in any note, and no line of the other is left', async () => {
		const ends = []
		for (const breaks of [(text: string) => text, windows]) {
			const [basia, emil] = await two(breaks(note(6)))
			net.delay = () => 30
			types(basia, 'B5', 'hers')
			types(emil, 'B5', 'theirs')
			await net.run(1000)
			types(basia, 'D1', 'next')
			await net.run(1000)
			expect(emil.note).toBe(basia.note)
			ends.push([basia.input('B5'), emil.input('B5'), basia.note.replaceAll('\r', '')])
			net.close()
		}
		expect(ends[1]).toEqual(ends[0])
		expect(ends[1][2].split('"cell":"B5"')).toHaveLength(2)
	})

	test('a text typed and undone leaves the note as it was, its line breaks too', async () => {
		const [basia, emil] = await two(windows(note(6)))
		types(basia, 'B2', 'first')
		await net.run(100)
		const before = basia.note
		expect(lines(before).slice(0, -1).filter((line) => !line.endsWith('®'))).toEqual([])
		types(basia, 'B2', 'second')
		await net.run(100)
		expect(emil.input('B2')).toBe('second')
		basia.session.undo()
		await net.run(100)
		expect([basia.note, emil.note]).toEqual([before, before])
	})

	test('values that change without a cell (made from another note) arrive: nobody is said to have edited the table by hand', async () => {
		const [basia, emil] = await two(windows(note(6)))
		types(basia, 'C1', 'x')
		await net.run(100)
		// (The table alone, another's: as this sheet makes it now, after an older one had stood in the note.)
		const now = emil.note
		const older = now.replace('| name1 |', '| name0 |')
		expect(older).not.toBe(now)
		const view = await openSheetView(code, 'Sheet.md', older)
		;(view as unknown as { app: { loadLocalStorage(): unknown } }).app.loadLocalStorage = () => null
		view.liveAttach({ changed() {}, awareness: emil.awareness, readOnly: false, fileId: 'sheet' } as never)
		view.liveIncoming(now)
		expect(code.notices).toEqual([])
		view.liveIncoming(now.replace('| name1 |', '| by hand |'))
		// (Premise: one edited by hand is told of.)
		expect(code.notices).toHaveLength(1)
		view.liveAttach(null)
	})
})

/** The sheet of `note(6)`, and with its B2 typed over. */
const sheet = readSheetNote(note(6)).spreadsheet
const edited = setInput(sheet, 's1', { row: 1, col: 1 }, 'a text\nof two lines')

describe('what is written into a note', () => {
	/** The lines that `written` has and `text` hadn't. */
	const newIn = (text: string, written: string) => lines(written).filter((line) => !lines(text).includes(line))

	test('only the cell’s line and the section’s are others, whichever breaks there are; a line break in the cell is none of the note’s', () => {
		const section = values.replace('**Sheet 1**', '**Sheet 1**\nB2: a text')
		const cell = '{"sheet":"s1","cell":"B2","input":"a text\\nof two lines"}'
		for (const breaks of [windows, mixed, (text: string) => text]) {
			const text = breaks(note(6))
			const written = writeSheetNote(text, edited, section)
			// (Each with what the line before it has.)
			const own = [cell, 'B2: a text'].map((says) => says + (lines(written)[lines(written).findIndex((line) => line.replace('®', '') === says) - 1].endsWith('®') ? '®' : ''))
			expect(newIn(text, written)).toEqual(own)
			expect(lines(written)).toHaveLength(lines(text).length + 1)
			expect(writtenLive(text, written, () => null).text).toBe(written)
			expect(readSheetNote(written).spreadsheet).toEqual(edited)
			expect(writeSheetNote(text, sheet, values)).toBe(text)
		}
	})

	test('a section or a block that wasn’t there gets the breaks around it, with no empty line too many', () => {
		for (const text of [note(6, ''), '---\noxidian-sheet: true\n---\nHello\n', '---\noxidian-sheet: true\n---\n\nHello\n', '---\noxidian-sheet: true\n---\n']) {
			expect(writeSheetNote(windows(text), edited, values)).toBe(windows(writeSheetNote(text, edited, values)))
		}
	})

	test('a block with \\n in a note with \\r\\n (as an earlier version left it) stays so, and so does another block', () => {
		const other = `\n${sheetBlock(sheetOf(2))}\n`
		const text = windows(note(6, '')).replace(windows(sheetBlock(sheet)), sheetBlock(sheet)) + other
		const written = writeSheetNote(text, edited, values)
		// (But for the section's last, whose break is the one the block's last line had.)
		expect(newIn(text, written).filter((line) => line.endsWith('®'))).toEqual(['<!-- /oxidian-sheet-values -->®'])
		expect(written.endsWith(`Below\r\n${other}`)).toBe(true)
	})

	test('a line twice, once with each break, keeps both', () => {
		const text = note(1).replace('{"sheet":"s1","cell":"A1"', '{"later":1}\r\n{"later":1}\n{"sheet":"s1","cell":"A1"')
		const written = writeSheetNote(text, readSheetNote(text).spreadsheet, values)
		expect(lines(written).filter((line) => line.startsWith('{"later"'))).toEqual(['{"later":1}®', '{"later":1}'])
	})

	test('a new note is made with \\n', () => {
		expect(newSheetNote()).not.toContain('\r')
		expect(writeSheetNote(newSheetNote(), edited, values)).not.toContain('\r')
	})
})

describe('a program wrote all of a note’s line breaks anew', () => {
	const base = note(6, '')
	const [ours, theirs] = [base.replace('Below', 'Below, and ours').replace('true\n', 'true\nours: 1\n'), base.replace('Above', 'Above, and theirs').replace('"v2"', '"new"')]

	test('while something was changed here: merged as with the same breaks, with those it wrote', () => {
		const merged = mergeAroundSheet(base, ours, theirs)
		expect(merged.text).toContain('ours: 1\n---\nAbove, and theirs\n')
		// (Mutant: compared with their breaks. The sheet's own line was another then, and was left in the note as it is.)
		expect(mergeAroundSheet(windows(base), windows(ours), theirs)).toEqual(merged)
		expect(mergeAroundSheet(base, ours, windows(theirs))).toEqual({ ...merged, text: windows(merged.text) })
	})

	test('and the sheet was changed elsewhere since it had read it: the properties and lines it changed stay, with the breaks from before', () => {
		const [last, now] = [windows(ours.replace('"v2"', '"newer"')), theirs]
		const text = mergeAround(windows(base), last, now, () => (text) => writeSheetNote(text, edited, values))
		expect(text).toBe(windows(writeSheetNote(ours.replace('Above', 'Above, and theirs'), edited, values)))
	})
})

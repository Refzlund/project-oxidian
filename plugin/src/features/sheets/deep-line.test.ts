import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { loadSheetCode, openSheetView, SheetDevices, type SheetCode, type SheetDevice } from '../../testing/sheet-devices'
import { setInput } from './edit'
import { spreadsheetWith } from './engine/workbook-fixture'
import { findSheetBlocks, isNewerFormat, knowsLine, lineKey, parseSheet, readSheetNote, serializeSheet, sheetBlock } from './format'

/*
	──────────────────────────────
	  A line nested too deep
	──────────────────────────────
	JSON can be read far deeper than it can be written. One such line in a sheet, and nothing of the sheet could be
	written: it stays as it is instead, as every line that can't be read does (`Spreadsheet.broken`).
	(mutant of each: read as any other line)
*/

const nested = `"more":${'['.repeat(50_000)}${']'.repeat(50_000)}`
const deepCell = `{"sheet":"s1","cell":"B2","input":"deep", ${nested}}`
/** One of each kind. */
const deepLines = [
	`{"type":"oxidian-sheet","version":1,${nested}}`,
	`{"sheet":"s2","name":"Two",${nested}}`,
	`{"name":"rate","range":"A1",${nested}}`,
	`{"chart":"c1","sheet":"s1","anchor":{},"definition":{${nested}}}`,
	`{"plot":"p1","on":"s1","anchor":{},"source":"y = x",${nested}}`,
	deepCell
]
/** A sheet with a name in A1 to A6, and `more` among its cells' lines. */
const note = (...more: string[]) => `---\noxidian-sheet: true\n---\n${sheetBlock(spreadsheetWith(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`A${i + 1}`, `name${i + 1}`])))).replace('{"sheet":"s1","cell":"A3"', (line) => [...more, line].join('\n'))}\n`
const count = (text: string, line: string) => text.split(/\r?\n/).filter((one) => one === line).length

test('each kind of line is kept once, and saving again changes nothing; one that can be written is read', () => {
	const { source } = findSheetBlocks(note(...deepLines))[0]
	const sheet = parseSheet(source)
	expect(sheet.broken).toEqual(deepLines)
	expect(sheet.cells.map((cell) => cell.cell)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'])
	const written = serializeSheet(sheet)
	expect(deepLines.map((line) => count(written, line))).toEqual(deepLines.map(() => 1))
	expect(serializeSheet(parseSheet(written))).toBe(written)
	expect([lineKey(deepCell), knowsLine(deepCell)]).toEqual([null, false])
	expect(parseSheet(deepCell.replace(nested, `"more":${'['.repeat(1000)}${']'.repeat(1000)}`)).cells.map((cell) => cell.input)).toEqual(['deep'])
})

// (mutant: read as a sheet without a header, so that one of a newer format could be changed here)
test('of the sheet’s own line: what isn’t nested in it counts, and is written; one that can be read goes before it', () => {
	const own = `{"type":"oxidian-sheet","version":9,"theme":"dark",${nested}}`
	const cell = '{"sheet":"s1","cell":"A1","input":"x"}'
	const sheet = parseSheet([own, cell].join('\n'))
	expect([sheet.header, sheet.broken, isNewerFormat(sheet)]).toEqual([{ type: 'oxidian-sheet', version: 9, theme: 'dark' }, [own], true])
	const written = serializeSheet(sheet)
	expect(written.split('\n').filter((line) => line.startsWith('{"type"'))).toEqual(['{"type":"oxidian-sheet","version":9,"theme":"dark"}', own])
	expect(serializeSheet(parseSheet(written))).toBe(written)
	// Wherever it stands, and of two of them the first; one without a version is of the first format.
	expect(parseSheet([cell, own, deepLines[0]].join('\n')).header).toEqual({ type: 'oxidian-sheet', version: 9, theme: 'dark' })
	const readable = '{"type":"oxidian-sheet","version":1}'
	for (const lines of [[own, readable], [readable, own]]) expect(parseSheet([...lines, cell].join('\n')).header.version).toBe(1)
	expect(parseSheet(own.replace('"version":9,', '')).header).toEqual({ type: 'oxidian-sheet', version: 1, theme: 'dark' })
	// A line of any other kind has no such say.
	expect(parseSheet(`{"sheet":"s1","name":"One","version":9,${nested}}`).header).toEqual({ type: 'oxidian-sheet', version: 1 })
})

describe('open', () => {
	let code: SheetCode
	let net: SheetDevices | null = null
	beforeAll(async () => {
		code = await loadSheetCode()
	})
	afterEach(() => {
		net?.close()
		net = null
	})
	afterAll(() => code?.remove())
	/** Types `input` in a cell of the first sheet, as committing it does. */
	const types = ({ session }: Pick<SheetDevice, 'session'>, at: string, input: string) => session.apply((s) => setInput(s, 's1', { row: Number(at.slice(1)) - 1, col: at.charCodeAt(0) - 65 }, input))

	test('what is typed is in the text the view saves, and the line is still in it', async () => {
		for (const ending of ['\n', '\r\n']) {
			const view = await openSheetView(code, 'Sheet.md', note(...deepLines).replaceAll('\n', ending))
			types(view as never, 'C1', 'typed')
			// (In the cell the line is about, too.)
			types(view as never, 'B2', 'over it')
			const saved = view.getViewData()
			expect(readSheetNote(saved).spreadsheet.cells.filter(({ cell }) => !cell.startsWith('A')).map(({ cell, input }) => [cell, input])).toEqual([['C1', 'typed'], ['B2', 'over it']])
			expect(deepLines.map((line) => count(saved, line))).toEqual(deepLines.map(() => 1))
			expect(saved.split('\n').slice(0, -1).filter((line) => line.endsWith('\r') !== (ending === '\r\n'))).toEqual([])
		}
	})

	test('a sheet whose own line says a newer format is only read, and no save writes an older one', async () => {
		const own = `{"type":"oxidian-sheet","version":9,${nested}}`
		const text = note().replace('{"type":"oxidian-sheet","version":1}', () => own)
		const view = await openSheetView(code, 'Sheet.md', text)
		const { session } = view as never as Pick<SheetDevice, 'session'>
		expect([count(text, own), session.newerFormat, session.readOnly]).toEqual([1, true, true])
		types({ session }, 'C1', 'typed')
		const saved = view.getViewData()
		expect(saved).not.toContain('typed')
		expect(saved).not.toContain('"version":1')
		expect([count(saved, own), isNewerFormat(readSheetNote(saved).spreadsheet)]).toEqual([1, true])
	})

	test('two devices that type at the same moment both have both, and the line once', async () => {
		net = new SheetDevices((nth) => [2, 9][nth])
		const text = note(...deepLines)
		const [basia, emil] = [await net.join(code, 'Basia', text), await net.join(code, 'Emil', text)]
		code.notices.length = 0
		net.delay = () => 30
		for (const [hers, his] of [['C1', 'C2'], ['B2', 'D5'], ['A1', 'A6']]) {
			types(basia, hers, `hers ${hers}`)
			types(emil, his, `his ${his}`)
			await net.run(1000)
			for (const device of [basia, emil]) expect([device.input(hers), device.input(his)]).toEqual([`hers ${hers}`, `his ${his}`])
			expect(emil.note).toBe(basia.note)
			expect(deepLines.map((line) => count(basia.note, line))).toEqual(deepLines.map(() => 1))
		}
		// (Emptied again: the cell's line goes, the one that can't be read doesn't.)
		types(emil, 'B2', '')
		await net.run(1000)
		expect([basia.input('B2'), count(basia.note, deepCell), basia.note.split('"cell":"B2"').length]).toEqual(['', 1, 2])
		expect(code.notices).toEqual([])
	})
})

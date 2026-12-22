import { describe, expect, test } from 'bun:test'
import type { CellRange } from './address'
import {
	findSheetBlocks,
	hasSheetFlag,
	isValuesLine,
	locateSheetBlock,
	newSheetNote,
	parseSheet,
	readSheetNote,
	replaceSheetBlock,
	serializeSheet,
	sheetBlock,
	valuesLineKinds,
	valuesSection,
	writeSheetNote,
	writtenLive
} from './format'
import { emptySpreadsheet, type Spreadsheet } from './model'

/** A spreadsheet with two sheets, a name, a chart and a few cells, given out of order. */
function sample(): Spreadsheet {
	return {
		header: { type: 'oxidian-sheet', version: 1 },
		sheets: [
			{ sheet: 's2', name: 'Data', order: 1, cols: { '0': 120 } },
			{ sheet: 's1', name: 'Sheet 1', order: 0 }
		],
		names: [{ name: 'Total', range: "'Sheet 1'!B3" }],
		charts: [
			{
				chart: 'c1',
				sheet: 's1',
				anchor: { cell: 'D2', dx: 0, dy: 0, width: 400, height: 300 },
				definition: { type: 'column', title: 'Sales', data: { range: 'A1:B3' } }
			}
		],
		cells: [
			{ sheet: 's2', cell: 'A1', input: 'x' },
			{ sheet: 's1', cell: 'A10', input: '10' },
			{ sheet: 's1', cell: 'B2', input: '=A1*2', style: { bold: true } },
			{ sheet: 's1', cell: 'A2', input: 'hello' }
		],
		broken: []
	}
}

/** A display callback reading shown texts from a `sheet!A1` map, and a used range from the cells given. */
function shown(texts: Record<string, string>) {
	const byKey = new Map(Object.entries(texts))
	const display = (sheet: string, row: number, col: number) => byKey.get(`${sheet}!${String.fromCharCode(65 + col)}${row + 1}`) ?? ''
	const usedRange = (sheet: string): CellRange | null => {
		const cells = [...byKey.keys()].filter((k) => k.startsWith(`${sheet}!`)).map((k) => k.slice(sheet.length + 1))
		if (!cells.length) return null
		const rows = cells.map((c) => Number(c.slice(1)) - 1)
		const cols = cells.map((c) => c.charCodeAt(0) - 65)
		return { start: { row: Math.min(...rows), col: Math.min(...cols) }, end: { row: Math.max(...rows), col: Math.max(...cols) } }
	}
	return { display, usedRange }
}

describe('block format', () => {
	test('header, sheets by order, names, charts, then cells by sheet, row and column', () => {
		const lines = serializeSheet(sample()).split('\n')
		expect(lines[0]).toBe('{"type":"oxidian-sheet","version":1}')
		expect(lines.slice(1, 3).map((l) => JSON.parse(l).sheet)).toEqual(['s1', 's2'])
		expect(JSON.parse(lines[3]).name).toBe('Total')
		expect(JSON.parse(lines[4]).chart).toBe('c1')
		expect(lines.slice(5).map((l) => JSON.parse(l).cell)).toEqual(['A2', 'B2', 'A10', 'A1'])
	})

	test('a round trip gives the same spreadsheet, and saving it again the identical text', () => {
		const text = serializeSheet(sample())
		const back = parseSheet(text)
		expect(back.sheets.map((s) => s.sheet)).toEqual(['s1', 's2'])
		expect(back.cells).toHaveLength(4)
		expect(back.cells.find((c) => c.cell === 'B2')).toEqual({ sheet: 's1', cell: 'B2', input: '=A1*2', style: { bold: true } })
		expect(back.broken).toEqual([])
		expect(serializeSheet(back)).toBe(text)
	})

	test('a custom format is stored as its code, exactly, and read back the same', () => {
		const line = '{"sheet":"s1","cell":"A1","input":"-5","format":{"kind":"custom","code":"#,##0.00;[Red]\\"(\\"0.00\\")\\";\\"–\\";@\\" kg\\""}}'
		const text = ['{"type":"oxidian-sheet","version":1}', '{"sheet":"s1","name":"Sheet 1","order":0}', line].join('\n')
		const back = parseSheet(text)
		expect(back.cells[0].format).toEqual({ kind: 'custom', code: '#,##0.00;[Red]"("0.00")";"–";@" kg"' })
		expect(serializeSheet(back)).toBe(text)
	})

	test('known keys are written first in a fixed order, whatever order the object has', () => {
		const sheet = emptySpreadsheet()
		sheet.cells.push({ style: { italic: true }, input: 'a', cell: 'A1', sheet: 's1' })
		expect(serializeSheet(sheet).split('\n').at(-1)).toBe('{"sheet":"s1","cell":"A1","input":"a","style":{"italic":true}}')
	})

	test('unknown fields survive a round trip', () => {
		const source = [
			'{"type":"oxidian-sheet","version":1,"future":true}',
			'{"sheet":"s1","name":"Sheet 1","order":0,"glow":"blue"}',
			'{"name":"Rate","range":"\'Sheet 1\'!A1","note":"x"}',
			'{"sheet":"s1","cell":"A1","input":"1","style":{"bold":true,"shadow":2},"comment":"hi"}'
		].join('\n')
		expect(serializeSheet(parseSheet(source))).toBe(source)
	})

	test('lines that do not parse or are of no known kind are kept, last', () => {
		const source = [
			'{"type":"oxidian-sheet","version":1}',
			'{"sheet":"s1","cell":"A1", broken',
			'{"sheet":"s1","name":"Sheet 1","order":0}',
			'{"what":"is this"}',
			'{"sheet":"s1","cell":"A1","input":"1"}'
		].join('\n')
		const parsed = parseSheet(source)
		expect(parsed.cells).toHaveLength(1)
		expect(parsed.broken).toEqual(['{"sheet":"s1","cell":"A1", broken', '{"what":"is this"}'])
		const saved = serializeSheet(parsed)
		expect(saved.endsWith('{"sheet":"s1","cell":"A1", broken\n{"what":"is this"}')).toBe(true)
		// Saving again changes nothing.
		expect(serializeSheet(parseSheet(saved))).toBe(saved)
	})

	test('cells and charts on a sheet that does not exist are kept as broken lines', () => {
		const cell = '{"sheet":"gone","cell":"A1","input":"1"}'
		const chart = '{"chart":"c9","sheet":"gone","anchor":{"cell":"A1","dx":0,"dy":0,"width":1,"height":1},"definition":{"type":"line","data":{"range":"A1"}}}'
		const parsed = parseSheet(`{"type":"oxidian-sheet","version":1}\n{"sheet":"s1","name":"Sheet 1","order":0}\n${cell}\n${chart}`)
		expect(parsed.cells).toEqual([])
		expect(parsed.charts).toEqual([])
		expect(parsed.broken).toEqual([chart, cell])
		const saved = serializeSheet(parsed)
		expect(serializeSheet(parseSheet(saved))).toBe(saved)
	})

	test('duplicate keys keep the first; repeated headers, sheets and names are kept as broken lines, repeated cells dropped', () => {
		const source = [
			'{"type":"oxidian-sheet","version":1}',
			'{"type":"oxidian-sheet","version":2}',
			'{"sheet":"s1","name":"Sheet 1","order":0}',
			'{"sheet":"s1","name":"Other","order":1}',
			'{"name":"Total","range":"A1"}',
			'{"name":"TOTAL","range":"A2"}',
			'{"sheet":"s1","cell":"A1","input":"first"}',
			'{"sheet":"s1","cell":"a1","input":"second"}'
		].join('\n')
		const parsed = parseSheet(source)
		expect(parsed.header.version).toBe(1)
		expect(parsed.sheets.map((s) => s.name)).toEqual(['Sheet 1'])
		expect(parsed.names.map((n) => n.range)).toEqual(['A1'])
		expect(parsed.cells.map((c) => c.input)).toEqual(['first'])
		// The second A1 (both people changed it at once, live) isn't kept: it would stay in the note for good.
		expect(parsed.broken).toHaveLength(3)
		expect(parsed.broken.some((l) => l.includes('second'))).toBe(false)
	})

	test('there is always a sheet, and cells of the default sheet attach to it', () => {
		const parsed = parseSheet('{"sheet":"s1","cell":"B2","input":"x"}')
		expect(parsed.header).toEqual({ type: 'oxidian-sheet', version: 1 })
		expect(parsed.sheets).toEqual([{ sheet: 's1', name: 'Sheet 1', order: 0 }])
		expect(parsed.cells).toHaveLength(1)
		expect(parseSheet('').sheets).toHaveLength(1)
	})

	test('sheets are sorted by order; one without an order goes last', () => {
		const parsed = parseSheet(
			['{"sheet":"c","name":"C"}', '{"sheet":"b","name":"B","order":5}', '{"sheet":"a","name":"A","order":2}'].join('\n')
		)
		expect(parsed.sheets.map((s) => [s.sheet, s.order])).toEqual([
			['a', 2],
			['b', 5],
			['c', 6]
		])
	})

	test('cell addresses are stored plain and upper-case; malformed ones are broken', () => {
		const parsed = parseSheet('{"sheet":"s1","cell":"$b$3","input":"1"}\n{"sheet":"s1","cell":"A1:B2","input":"2"}')
		expect(parsed.cells.map((c) => c.cell)).toEqual(['B3'])
		expect(parsed.broken).toEqual(['{"sheet":"s1","cell":"A1:B2","input":"2"}'])
	})

	test('a cell with nothing but its address is not written', () => {
		const sheet = emptySpreadsheet()
		sheet.cells.push({ sheet: 's1', cell: 'A1' }, { sheet: 's1', cell: 'A2', input: '' }, { sheet: 's1', cell: 'A3', input: '' , style: { bold: true } })
		const lines = serializeSheet(sheet).split('\n')
		expect(lines.slice(2).map((l) => JSON.parse(l).cell)).toEqual(['A3'])
	})

	test('CRLF line ends read the same', () => {
		const source = serializeSheet(sample())
		expect(serializeSheet(parseSheet(source.replace(/\n/g, '\r\n')))).toBe(source)
	})
})

describe('blocks in notes', () => {
	test('the fence is longer than any run of backticks inside', () => {
		const sheet = emptySpreadsheet()
		sheet.cells.push({ sheet: 's1', cell: 'A1', input: 'code ```` here' })
		const block = sheetBlock(sheet)
		expect(block.startsWith('`````oxidian-sheet\n')).toBe(true)
		const [found] = findSheetBlocks(`Intro\n${block}\nafter`)
		expect(parseSheet(found.source).cells[0].input).toBe('code ```` here')
	})

	test('blocks are found outside frontmatter and other code', () => {
		const note = ['---', 'a: 1', '---', '```js', '```oxidian-sheet', '```', '```oxidian-sheet', '{"sheet":"s1","name":"Sheet 1","order":0}', '```'].join('\n')
		const blocks = findSheetBlocks(note)
		expect(blocks).toHaveLength(1)
		expect(blocks[0].source).toBe('{"sheet":"s1","name":"Sheet 1","order":0}')
	})

	test('a block is found by its content; identical ones need a nearby line', () => {
		const block = sheetBlock(emptySpreadsheet())
		const source = serializeSheet(emptySpreadsheet())
		const note = `A\n${block}\nB\n${block}\n`
		expect(locateSheetBlock(note, source)).toBeNull()
		expect(locateSheetBlock(note, source, note.lastIndexOf('```oxidian-sheet'))?.from).toBe(note.lastIndexOf('```oxidian-sheet'))
		expect(locateSheetBlock(`x\n${block}`, source)?.from).toBe(2)
	})

	test('a block is replaced where it is, or found again after the note changed', () => {
		const old = sheetBlock(emptySpreadsheet())
		const note = `Intro\n\n${old}\n\nEnd`
		const [block] = findSheetBlocks(note)
		const next = sample()
		expect(replaceSheetBlock(note, block, old, next)).toBe(`Intro\n\n${sheetBlock(next)}\n\nEnd`)
		expect(replaceSheetBlock(`More\n${note}`, block, old, next)).toBe(`More\nIntro\n\n${sheetBlock(next)}\n\nEnd`)
		expect(replaceSheetBlock('nothing here', block, old, next)).toBeNull()
	})
})

describe('spreadsheet notes', () => {
	test('a new note is flagged, has a block and a values section', () => {
		const note = newSheetNote()
		expect(note.startsWith('---\noxidian-sheet: true\n---\n```oxidian-sheet\n')).toBe(true)
		expect(note).toContain('<!-- oxidian-sheet-values -->')
		expect(note).toContain('**Sheet 1**')
		expect(readSheetNote(note).spreadsheet.sheets).toHaveLength(1)
	})

	test('writing replaces the block and the section and keeps everything else', () => {
		const note = [
			'---',
			'oxidian-sheet: true',
			'tags: [a]',
			'---',
			'```oxidian-sheet',
			'{"type":"oxidian-sheet","version":1}',
			'```',
			'',
			'<!-- oxidian-sheet-values -->',
			'old values',
			'<!-- /oxidian-sheet-values -->',
			'',
			'My own notes below.',
			''
		].join('\n')
		const sheet = sample()
		const { display, usedRange } = shown({ 's1!A1': 'See [[Other note]]' })
		const section = valuesSection(sheet, display, usedRange)
		const next = writeSheetNote(note, sheet, section)
		expect(next).toContain('tags: [a]')
		expect(next).toContain('My own notes below.')
		expect(next).toContain('See [[Other note]]')
		expect(next).not.toContain('old values')
		expect(serializeSheet(readSheetNote(next).spreadsheet)).toBe(serializeSheet(sheet))
		// Writing again changes nothing.
		expect(writeSheetNote(next, sheet, section)).toBe(next)
	})

	test('a note without a block or section gets both after its frontmatter', () => {
		const sheet = emptySpreadsheet()
		const next = writeSheetNote('---\noxidian-sheet: true\n---\nHello\n', sheet, valuesSection(sheet, () => '', () => null))
		expect(next.indexOf('```oxidian-sheet')).toBeGreaterThan(0)
		expect(next.indexOf('```oxidian-sheet')).toBeLessThan(next.indexOf('<!-- oxidian-sheet-values -->'))
		expect(next.indexOf('<!-- /oxidian-sheet-values -->')).toBeLessThan(next.indexOf('Hello'))
	})

	test('only the first values section is replaced', () => {
		const sheet = emptySpreadsheet()
		const quoted = '<!-- oxidian-sheet-values -->\nquoted\n<!-- /oxidian-sheet-values -->'
		const note = `${sheetBlock(sheet)}\n\n<!-- oxidian-sheet-values -->\nmine\n<!-- /oxidian-sheet-values -->\n\n${quoted}\n`
		const next = writeSheetNote(note, sheet, 'NEW')
		expect(next).toContain('NEW')
		expect(next).not.toContain('mine')
		expect(next).toContain(quoted)
	})

	test('the flag', () => {
		expect(hasSheetFlag({ 'oxidian-sheet': true })).toBe(true)
		expect(hasSheetFlag({ 'Oxidian-Sheet': 'yes' })).toBe(true)
		expect(hasSheetFlag({ 'oxidian-sheet': false })).toBe(false)
		expect(hasSheetFlag({ 'oxidian-sheet': 'false' })).toBe(false)
		expect(hasSheetFlag({ 'oxidian-drawing': true })).toBe(false)
		expect(hasSheetFlag(null)).toBe(false)
	})
})

describe('values section', () => {
	test('per sheet a bold name and a table of its used area, with letters and row numbers', () => {
		const { display, usedRange } = shown({ 's1!B2': '42', 's1!C3': 'Total', 's2!A1': 'x' })
		const section = valuesSection(sample(), display, usedRange)
		expect(section).toBe(
			[
				'<!-- oxidian-sheet-values -->',
				'',
				'**Sheet 1**',
				'',
				'| | B | C |',
				'| --- | --- | --- |',
				'| 2 | 42 |  |',
				'| 3 |  | Total |',
				'',
				'Chart: Sales (A1:B3)',
				'',
				'**Data**',
				'',
				'| | A |',
				'| --- | --- |',
				'| 1 | x |',
				'',
				'<!-- /oxidian-sheet-values -->'
			].join('\n')
		)
		// No headings, which would clash with `![[Note#Name]]` embeds.
		expect(section).not.toMatch(/^#/m)
	})

	test('text that would break the table, start maths or a comment is escaped', () => {
		const { display, usedRange } = shown({
			's1!A1': 'a | b',
			's1!A2': '$5 and $10',
			's1!A3': 'line 1\nline 2',
			's1!A4': '50%% off',
			's1!A5': '<!-- /oxidian-sheet-values -->',
			's1!A6': '[[Note|alias]] **bold**'
		})
		const section = valuesSection(emptySpreadsheet(), display, usedRange)
		expect(section).toContain('| 1 | a \\| b |')
		expect(section).toContain('| 2 | \\$5 and \\$10 |')
		expect(section).toContain('| 3 | line 1<br>line 2 |')
		expect(section).toContain('| 4 | 50%\\% off |')
		expect(section).toContain('| 5 | <\\!-- /oxidian-sheet-values --> |')
		expect(section).toContain('| 6 | [[Note\\|alias]] **bold** |')
		// The cell's text can't end the section early.
		expect(section.match(/<!-- \/oxidian-sheet-values -->/g)).toHaveLength(1)
	})

	test('a sheet name with Markdown in it stays one bold line', () => {
		const sheet = emptySpreadsheet()
		sheet.sheets[0].name = '*Q1* $ costs # 2'
		const section = valuesSection(sheet, () => '', () => null)
		expect(section).toContain('**\\*Q1\\* \\$ costs \\# 2**')
	})

	test('past the size limit, only cells with letters, links or tags are listed', () => {
		const sheet = emptySpreadsheet()
		sheet.cells.push(
			{ sheet: 's1', cell: 'A1', input: '12' },
			{ sheet: 's1', cell: 'B1', input: 'Rent' },
			{ sheet: 's1', cell: 'A3', input: '=x' },
			{ sheet: 's1', cell: 'A2', input: '#paid' }
		)
		const texts: Record<string, string> = { 's1!A1': '12', 's1!B1': 'Rent $', 's1!A2': '#paid', 's1!A3': '[[Bills]]' }
		const display = (s: string, row: number, col: number) => texts[`${s}!${String.fromCharCode(65 + col)}${row + 1}`] ?? ''
		const usedRange = (): CellRange => ({ start: { row: 0, col: 0 }, end: { row: 99, col: 99 } })
		const section = valuesSection(sheet, display, usedRange, { maxCells: 5000 })
		expect(section).not.toContain('|')
		expect(section).toContain('*Only cells with text are listed here; the rest is in the sheet.*')
		expect(section).toContain('**Sheet 1**\n\nB1: Rent \\$\nA2: #paid\nA3: [[Bills]]')
		expect(section).not.toContain('A1: 12')
		// At the limit, tables are still written.
		expect(valuesSection(sheet, display, usedRange, { maxCells: 10_000 })).toContain('| --- |')
	})

	/** A sheet with a chart of each sort, texts that could pass for something else, and a name with Markdown in it. */
	const everything = (): Spreadsheet => {
		const anchor = { cell: 'D2', dx: 0, dy: 0, width: 400, height: 300 }
		const texts = ['Rent', '**bold**', '{"sheet":"s1"}', '| a |', 'line 1\nline 2', '<!-- oxidian-sheet-values -->', 'B2: x']
		return {
			...sample(),
			sheets: [{ sheet: 's1', name: '*Q1* {x}\nof 2', order: 0 }, { sheet: 's2', name: 'Data', order: 1 }],
			charts: [
				...sample().charts,
				{ chart: 'c2', name: 'Spending: 2026', sheet: 's1', anchor, definition: { type: 'line', data: { range: 'A1:B3' } } },
				{ chart: 'c3', name: 'Sales', sheet: 's2', anchor, definition: { type: 'column', title: 'Sales' } },
				{ chart: 'p1', sheet: 's1', anchor, definition: { type: 'plot', plot: 'y = x' } },
				{ chart: 'd1', sheet: 's1', anchor, definition: { type: 'pdf', link: '[[a.pdf#page=2|A | B]]' } }
			] as unknown as Spreadsheet['charts'],
			cells: texts.map((input, i) => ({ sheet: 's1', cell: `B${i + 1}`, input }))
		}
	}

	test('each of its lines is known as one by itself, as tables and as a list, and every kind there is is in one of them (isValuesLine)', () => {
		const sheet = everything()
		const display = (id: string, row: number, col: number) => (id === 's1' && col === 1 ? (sheet.cells[row]?.input ?? '') : '')
		const usedRange = (id: string): CellRange | null => (id === 's1' ? { start: { row: 0, col: 0 }, end: { row: 7, col: 2 } } : null)
		const written = [5000, 1].flatMap((maxCells) => [false, true].map((outside) => valuesSection(sheet, display, usedRange, { maxCells, outsideText: () => outside })))
		const lines = new Set(written.flatMap((section) => section.split('\n')).filter((line) => line))
		expect([...lines].filter((line) => !isValuesLine(line))).toEqual([])
		// (A kind of line new there fails here until this sheet has one of it.)
		expect(valuesLineKinds.filter((kind) => ![...lines].some((line) => isValuesLine(line, kind)))).toEqual([])
		// (Each line is of one kind alone, so none is there only by another's rule.)
		expect([...lines].filter((line) => valuesLineKinds.filter((kind) => isValuesLine(line, kind)).length !== 1)).toEqual([])
		for (const start of ['Chart: ', 'Chart Spending: 2026: ', 'Plot: ', 'PDF part: ']) expect([start, [...lines].some((line) => line.startsWith(start))]).toEqual([start, true])
	})

	test('no line of a sheet passes for one of its values section: any of its own, a damaged one, one of a later version', () => {
		const own = serializeSheet({ ...everything(), broken: ['{"future":"line"}', '{"sheet":"s1","cell":"A1", broken', 's1","name":"Chart: x"}', '"B2: x"}', 'words of mine'] }).split('\n')
		expect(own.filter((line) => isValuesLine(line))).toEqual([])
	})

	test('the default limit is 5000 cells', () => {
		const sheet = emptySpreadsheet()
		const area = (rows: number) => (): CellRange => ({ start: { row: 0, col: 0 }, end: { row: rows - 1, col: 49 } })
		expect(valuesSection(sheet, () => '', area(100))).toContain('| --- |')
		expect(valuesSection(sheet, () => '', area(101))).not.toContain('| --- |')
	})

	test('the same spreadsheet and values give the same section', () => {
		const { display, usedRange } = shown({ 's1!A1': 'a', 's2!B2': 'b' })
		expect(valuesSection(sample(), display, usedRange)).toBe(valuesSection(sample(), display, usedRange))
	})
})

describe('cell comments in the block', () => {
	const commented = (): Spreadsheet => {
		const s = emptySpreadsheet()
		s.cells = [
			// Keys out of order, as an edit may leave them, and a newer version's key, which goes after the known ones.
			{ newer: 1, comments: [{ thread: 'k3a9x2m1', x: ['right', -14], y: ['top', 6] }, { thread: 'q9w3e7rt' }], style: { bold: true }, input: '1200', cell: 'B3', sheet: 's1' },
			{ sheet: 's1', cell: 'C1', comments: [{ thread: 'only', future: 1 }] }
		]
		return s
	}

	test('come after style, in a stable order', () => {
		const text = serializeSheet(commented())
		expect(text).toContain(
			'{"sheet":"s1","cell":"B3","input":"1200","style":{"bold":true},"comments":[{"thread":"k3a9x2m1","x":["right",-14],"y":["top",6]},{"thread":"q9w3e7rt"}],"newer":1}'
		)
		expect(text).toContain('{"sheet":"s1","cell":"C1","comments":[{"thread":"only","future":1}]}')
	})

	test('round trip unchanged, a line holding only comments and unknown keys included', () => {
		const text = serializeSheet(commented())
		const read = parseSheet(text)
		expect(read.cells.find((c) => c.cell === 'C1')?.comments).toEqual([{ thread: 'only', future: 1 }])
		expect(serializeSheet(read)).toBe(text)
	})
})

describe('a block written live', () => {
	/** A note whose block holds `lines` (cell lines as `serializeSheet` writes them), after the header. */
	const note = (...lines: string[]) => `---\noxidian-sheet: true\n---\n\`\`\`oxidian-sheet\n{"type":"oxidian-sheet","version":1}\n${lines.join('\n')}\n\`\`\`\n`
	const cell = (address: string, input: string) => `{"sheet":"s1","cell":"${address}","input":"${input}"}`
	/** Nothing is this device's own. */
	const none = () => null
	/** `lines` are this device's own, each where it was. */
	const own = (...lines: string[]) => (line: string) => (lines.includes(line) ? line : null)

	test("keeps the text's order of its lines, a changed one in its place, and puts a new one after the line before it", () => {
		const previous = note(cell('A1', 'x'), cell('K1', 'typed elsewhere'), cell('B1', 'y'))
		const next = note(cell('A1', 'x'), cell('B1', 'z'), cell('C1', 'new'), cell('K1', 'typed elsewhere'))
		expect(writtenLive(previous, next, none)).toEqual({ text: note(cell('A1', 'x'), cell('K1', 'typed elsewhere'), cell('B1', 'z'), cell('C1', 'new')), reread: false, dropped: [] })
	})

	test('keeps two lines for one record each in its own place (the line diff would make one of them new)', () => {
		const previous = note(cell('V5', 'read'), cell('M6', 'between'), cell('V5', 'passed over'))
		// (Written from what was read: V5 as its first line has it, C1 new.)
		const next = note(cell('C1', 'new'), cell('V5', 'read'), cell('M6', 'between'))
		expect(writtenLive(previous, next, own(cell('V5', 'passed over'))).text).toBe(note(cell('C1', 'new'), cell('V5', 'read'), cell('M6', 'between'), cell('V5', 'passed over')))
	})

	test('drops a line the sheet no longer has, and keeps the header first and what follows the block', () => {
		const previous = note(cell('A1', 'x'), cell('B1', 'y'))
		expect(writtenLive(previous, `${note(cell('B1', 'y'))}after\n`, none).text).toBe(`${note(cell('B1', 'y'))}after\n`)
	})

	test("puts back this device's own second line for a record, after the line read, where the sheet written still has that line", () => {
		const previous = note(cell('A1', 'x'), cell('L5', 'theirs, about to move'), cell('L5', 'mine'), cell('B1', 'y'))
		// (Written from what was read: L5 as its first line has it, B1 changed, C1 new.)
		const next = note(cell('A1', 'x'), cell('L5', 'theirs, about to move'), cell('B1', 'z'), cell('C1', 'new'))
		const kept = note(cell('A1', 'x'), cell('L5', 'theirs, about to move'), cell('L5', 'mine'), cell('B1', 'z'), cell('C1', 'new'))
		expect(writtenLive(previous, next, own(cell('L5', 'mine')))).toEqual({ text: kept, reread: false, dropped: [] })
		// Not its own (another's line written at the same moment, or what a race left behind): it goes, named, so
		// its author is told (one that moved since knows its line by the new place: `OwnChanges.lostOwn`).
		expect(writtenLive(previous, next, own(cell('L5', 'theirs, about to move')))).toEqual({ text: next, reread: false, dropped: [cell('L5', 'mine')] })
	})

	test('names no line it passed over that said what the line read says, or that the sheet written has again', () => {
		const previous = note(cell('L5', 'same'), cell('L5', 'same'), cell('M5', 'first'), cell('M5', 'typed again'))
		const next = note(cell('L5', 'same'), cell('M5', 'typed again'))
		expect(writtenLive(previous, next, none)).toEqual({ text: next, reread: false, dropped: [] })
	})

	test('puts an own second line a structural change of ours carried in the place of the line for its record now, to be shown', () => {
		// Ours, hidden at L5 behind theirs, and a row inserted above: what was read moved to L6, and so did ours.
		const previous = note(cell('A1', 'x'), cell('L5', 'theirs, about to move'), cell('L5', 'mine'))
		const next = note(cell('A1', 'x'), cell('L6', 'theirs, about to move'))
		const carried = (line: string) => (line === cell('L5', 'mine') ? cell('L6', 'mine') : null)
		// (Theirs, read, loses its place: named, so its author is told unless it moves on and writes it again.)
		expect(writtenLive(previous, next, carried)).toEqual({ text: note(cell('A1', 'x'), cell('L6', 'mine')), reread: true, dropped: [cell('L6', 'theirs, about to move')] })
		// Its record emptied by the change, or never written: ours still goes in.
		expect(writtenLive(previous, note(cell('A1', 'x')), carried)).toEqual({ text: note(cell('A1', 'x'), cell('L6', 'mine')), reread: true, dropped: [] })
	})

	test('leaves its own second line out where the record was written (changed or emptied), and adds nothing without one', () => {
		const previous = note(cell('L5', 'first'), cell('L5', 'second'), cell('M5', 'first'), cell('M5', 'second'))
		const next = note(cell('L5', 'typed over'))
		expect(writtenLive(previous, next, own(cell('L5', 'second'), cell('M5', 'second'))).text).toBe(next)
		const plain = note(cell('A1', 'x'), cell('B1', 'y'))
		expect(writtenLive(plain, note(cell('A1', 'x')), own(cell('B1', 'y'))).text).toBe(note(cell('A1', 'x')))
	})

	test('takes a broken line that only looks like a cell for no second line (the sheet keeps it as it is)', () => {
		const broken = '{"sheet":"s1","cell":"L5","input":'
		const previous = note(cell('L5', 'x'), broken)
		const next = note(cell('L5', 'x'))
		expect(writtenLive(previous, next, (line) => line).text).toBe(next)
	})
})

import { describe, expect, test } from 'bun:test'
import { columnName, parseRange } from './address'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import { chartDefinitionOf, emptySpreadsheet, type CellData, type SheetChartData, type Spreadsheet } from './model'
import { sortRange } from './sort'
import { deleteLines, insertLines, moveLines } from './structure'

/** A base spreadsheet: one sheet, a few cells, a named range and a chart. */
function base(): Spreadsheet {
	const sheet = emptySpreadsheet()
	sheet.sheets[0].cols = { '0': 100 }
	sheet.cells = [
		{ sheet: 's1', cell: 'A1', input: '1' },
		{ sheet: 's1', cell: 'A2', input: '2', style: { bold: true } },
		{ sheet: 's1', cell: 'A3', input: '=A1+A2', format: { kind: 'number', decimals: 2 } }
	]
	sheet.names = [{ name: 'Total', range: "'Sheet 1'!A3" }]
	sheet.charts = [
		{
			chart: 'c1',
			sheet: 's1',
			anchor: { cell: 'C1', dx: 0, dy: 0, width: 300, height: 200 },
			definition: { type: 'column', title: 'Sales', data: { range: 'A1:A3' } }
		}
	]
	return sheet
}

/** A deep copy changed by `edit`. */
function edited(from: Spreadsheet, edit: (sheet: Spreadsheet) => void): Spreadsheet {
	const copy = structuredClone(from)
	edit(copy)
	return copy
}

const cellOf = (sheet: Spreadsheet, address: string, id = 's1'): CellData | undefined =>
	sheet.cells.find((c) => c.sheet === id && c.cell === address)
const chartOf = (sheet: Spreadsheet, id: string): SheetChartData | undefined => sheet.charts.find((c) => c.chart === id)

describe('merging spreadsheets', () => {
	test('unchanged on both sides gives the same spreadsheet', () => {
		const b = base()
		const result = mergeSheets(b, structuredClone(b), structuredClone(b))
		expect(serializeSheet(result.spreadsheet)).toBe(serializeSheet(b))
		expect(result.conflicts).toEqual([])
	})

	test('edits to different cells on the two sides both land', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A1')!.input = '10'))
		const theirs = edited(b, (s) => (cellOf(s, 'A2')!.input = '20'))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A1')!.input).toBe('10')
		expect(cellOf(spreadsheet, 'A2')!.input).toBe('20')
		expect(conflicts).toEqual([])
	})

	test('a custom format on one side and an edit of the same cell on the other both land, the code whole', () => {
		const b = base()
		const code = '#,##0.00;[Red]-#,##0.00'
		const ours = edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'custom', code }))
		const theirs = edited(b, (s) => (cellOf(s, 'A3')!.input = '=A1*A2'))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A3')).toEqual({ sheet: 's1', cell: 'A3', input: '=A1*A2', format: { kind: 'custom', code } })
		expect(conflicts).toEqual([])
	})

	test('two different custom codes on one cell are a conflict, and one side’s code wins whole', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'custom', code: '0.0%' }))
		const theirs = edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'custom', code: '"kr "#,##0' }))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(['0.0%', '"kr "#,##0']).toContain(cellOf(spreadsheet, 'A3')!.format!.code as string)
		expect(cellOf(spreadsheet, 'A3')!.format!.kind).toBe('custom')
		expect(conflicts.length).toBeGreaterThan(0)
	})

	test("the same cell's input on one side and its style keys on the other both land", () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A2')!.input = '5'))
		const theirs = edited(b, (s) => (cellOf(s, 'A2')!.style = { bold: true, italic: true }))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A2')).toEqual({ sheet: 's1', cell: 'A2', input: '5', style: { bold: true, italic: true } })
		expect(conflicts).toEqual([])
	})

	test('different style keys of one cell changed on the two sides both land', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A2')!.style = { bold: false, color: 'red' }))
		const theirs = edited(b, (s) => (cellOf(s, 'A2')!.style = { bold: true, fill: 'yellow' }))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A2')!.style).toEqual({ bold: false, color: 'red', fill: 'yellow' })
		expect(conflicts).toEqual([])
	})

	test('format keys merge one by one too', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'number', decimals: 0 }))
		const theirs = edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'number', decimals: 2, grouping: false }))
		expect(cellOf(mergeSheets(b, ours, theirs).spreadsheet, 'A3')!.format).toEqual({ kind: 'number', decimals: 0, grouping: false })
	})

	describe('a format one side took away while the other changed a setting of it: the side with a kind, whole, on both devices (coordinator: F1 (d))', () => {
		/** The version both start from: a percent on A3. */
		const start = () => edited(base(), (s) => (cellOf(s, 'A3')!.format = { kind: 'percent' }))
		/** Arthur's version: A3's format taken away (Automatic). */
		const cleared = (b: Spreadsheet) => edited(b, (s) => delete cellOf(s, 'A3')!.format)
		/** Basia's version: 3 decimals on the percent. */
		const decimals = (b: Spreadsheet) => edited(b, (s) => (cellOf(s, 'A3')!.format = { kind: 'percent', decimals: 3 }))
		/** A3's format and the whole text of a merge. */
		const result = (merged: Spreadsheet) => ({ format: cellOf(merged, 'A3')!.format, text: serializeSheet(merged) })

		test('key by key it would have no kind (premise); merged, each device has the percent with 3 decimals', () => {
			const b = start()
			// (Premise: no format here, a percent there, 3 decimals added: key by key that is `{decimals: 3}`.)
			expect(cellOf(cleared(b), 'A3')!.format).toBeUndefined()
			const arthur = mergeSheets(b, cleared(b), decimals(b))
			const basia = mergeSheets(b, decimals(b), cleared(b))
			expect(result(arthur.spreadsheet)).toEqual(result(basia.spreadsheet))
			expect(cellOf(arthur.spreadsheet, 'A3')!.format).toEqual({ kind: 'percent', decimals: 3 })
			expect([arthur.conflicts, basia.conflicts]).toEqual([[], []])
		})

		test("in both arrival orders: one device takes the other's version in, the other then takes in what it made, and they agree", () => {
			const b = start()
			for (const [first, second] of [
				[cleared(b), decimals(b)],
				[decimals(b), cleared(b)]
			]) {
				// The second device takes the first's version in; the first then takes in the second's merged version.
				const secondNow = mergeSheets(b, second, first).spreadsheet
				const firstNow = mergeSheets(b, first, secondNow).spreadsheet
				expect(result(firstNow)).toEqual(result(secondNow))
				expect(cellOf(firstNow, 'A3')!.format).toEqual({ kind: 'percent', decimals: 3 })
			}
		})
	})

	test('both sides changing one field differently: ours wins, and it is reported', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A1')!.input = 'ours'))
		const theirs = edited(b, (s) => (cellOf(s, 'A1')!.input = 'theirs'))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A1')!.input).toBe('ours')
		expect(conflicts).toEqual(['cell s1!A1'])
	})

	test('both sides making the same change is no conflict', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A1')!.input = 'same'))
		const theirs = edited(b, (s) => (cellOf(s, 'A1')!.input = 'same'))
		expect(mergeSheets(b, ours, theirs).conflicts).toEqual([])
	})

	test('deleted on one side and unchanged on the other: deleted', () => {
		const b = base()
		const ours = edited(b, (s) => (s.cells = s.cells.filter((c) => c.cell !== 'A1')))
		const theirs = edited(b, (s) => (cellOf(s, 'A2')!.input = '7'))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A1')).toBeUndefined()
		expect(cellOf(spreadsheet, 'A2')!.input).toBe('7')
		expect(conflicts).toEqual([])
		// And the other way round.
		expect(cellOf(mergeSheets(b, theirs, ours).spreadsheet, 'A1')).toBeUndefined()
	})

	test('deleted on one side and changed on the other: the change is kept and reported', () => {
		const b = base()
		const ours = edited(b, (s) => (s.cells = s.cells.filter((c) => c.cell !== 'A1')))
		const theirs = edited(b, (s) => (cellOf(s, 'A1')!.input = 'kept'))
		for (const [o, t] of [
			[ours, theirs],
			[theirs, ours]
		]) {
			const { spreadsheet, conflicts } = mergeSheets(b, o, t)
			expect(cellOf(spreadsheet, 'A1')!.input).toBe('kept')
			expect(conflicts).toEqual(['cell s1!A1'])
		}
	})

	test('cells added on either side are kept; the same cell added on both merges field by field', () => {
		const b = base()
		const ours = edited(b, (s) => s.cells.push({ sheet: 's1', cell: 'B1', input: 'mine' }, { sheet: 's1', cell: 'C5', input: 'x' }))
		const theirs = edited(b, (s) => s.cells.push({ sheet: 's1', cell: 'B2', input: 'yours' }, { sheet: 's1', cell: 'C5', style: { bold: true } }))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'B1')!.input).toBe('mine')
		expect(cellOf(spreadsheet, 'B2')!.input).toBe('yours')
		expect(cellOf(spreadsheet, 'C5')).toEqual({ sheet: 's1', cell: 'C5', input: 'x', style: { bold: true } })
		expect(conflicts).toEqual([])
	})

	test('sheets merge field by field, and column widths key by key', () => {
		const b = base()
		const ours = edited(b, (s) => {
			s.sheets[0].name = 'Budget'
			s.sheets[0].cols = { '0': 100, '1': 80 }
		})
		const theirs = edited(b, (s) => {
			s.sheets[0].frozenRows = 1
			s.sheets[0].cols = { '0': 150 }
		})
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(spreadsheet.sheets[0]).toEqual({ sheet: 's1', name: 'Budget', order: 0, cols: { '0': 150, '1': 80 }, frozenRows: 1 })
		expect(conflicts).toEqual([])
	})

	test('a sheet added on each side is kept, and a clashing name is made unique', () => {
		const b = base()
		const ours = edited(b, (s) => s.sheets.push({ sheet: 'a', name: 'Notes', order: 1 }))
		const theirs = edited(b, (s) => s.sheets.push({ sheet: 'b', name: 'notes', order: 2 }))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(spreadsheet.sheets.map((s) => [s.sheet, s.name])).toEqual([
			['s1', 'Sheet 1'],
			['a', 'Notes'],
			['b', 'notes (2)']
		])
		expect(conflicts).toEqual(['sheet b'])
	})

	test('a sheet deleted on one side comes back when the other side changed a cell on it', () => {
		const b = edited(base(), (s) => {
			s.sheets.push({ sheet: 's2', name: 'Data', order: 1 })
			s.cells.push({ sheet: 's2', cell: 'A1', input: 'old' })
		})
		const ours = edited(b, (s) => {
			s.sheets = s.sheets.filter((sh) => sh.sheet !== 's2')
			s.cells = s.cells.filter((c) => c.sheet !== 's2')
		})
		const theirs = edited(b, (s) => (cellOf(s, 'A1', 's2')!.input = 'new'))
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(spreadsheet.sheets.map((s) => s.sheet)).toEqual(['s1', 's2'])
		expect(cellOf(spreadsheet, 'A1', 's2')!.input).toBe('new')
		expect(conflicts).toEqual(['cell s2!A1', 'sheet s2'])
		// Deleted with nothing changed on it, it stays deleted, cells and all.
		const quiet = mergeSheets(b, ours, structuredClone(b)).spreadsheet
		expect(quiet.sheets.map((s) => s.sheet)).toEqual(['s1'])
		expect(quiet.cells.some((c) => c.sheet === 's2')).toBe(false)
	})

	test('named ranges merge by name', () => {
		const b = base()
		const ours = edited(b, (s) => s.names.push({ name: 'Rate', range: 'B1' }))
		const theirs = edited(b, (s) => (s.names[0].range = "'Sheet 1'!A1:A3"))
		const { spreadsheet } = mergeSheets(b, ours, theirs)
		expect(spreadsheet.names).toEqual([
			{ name: 'Total', range: "'Sheet 1'!A1:A3" },
			{ name: 'Rate', range: 'B1' }
		])
	})

	test("charts merge by id: the anchor as one field, the definition's keys one by one", () => {
		const b = base()
		const ours = edited(b, (s) => {
			chartOf(s, 'c1')!.anchor = { cell: 'E1', dx: 0, dy: 0, width: 300, height: 200 }
			chartOf(s, 'c1')!.definition.title = 'Revenue'
		})
		const theirs = edited(b, (s) => {
			chartDefinitionOf(chartOf(s, 'c1')!)!.stacked = true
			chartDefinitionOf(chartOf(s, 'c1')!)!.legend = 'none'
		})
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		const chart = chartOf(spreadsheet, 'c1')!
		expect(chart.anchor.cell).toBe('E1')
		expect(chart.definition).toEqual({ type: 'column', title: 'Revenue', data: { range: 'A1:A3' }, stacked: true, legend: 'none' })
		expect(conflicts).toEqual([])

		// Moving on one side and resizing on the other changes the one anchor field twice: ours wins.
		const resized = edited(b, (s) => (chartOf(s, 'c1')!.anchor.width = 500))
		const both = mergeSheets(b, ours, resized)
		expect(chartOf(both.spreadsheet, 'c1')!.anchor).toEqual({ cell: 'E1', dx: 0, dy: 0, width: 300, height: 200 })
		expect(both.conflicts).toEqual(['chart c1'])
	})

	test('broken lines: both sides kept, one removed on one side and untouched on the other stays removed', () => {
		const b = edited(base(), (s) => (s.broken = ['old broken', 'kept']))
		const ours = edited(b, (s) => (s.broken = ['kept', 'ours new']))
		const theirs = edited(b, (s) => (s.broken = ['old broken', 'kept', 'theirs new']))
		expect(mergeSheets(b, ours, theirs).spreadsheet.broken).toEqual(['kept', 'ours new', 'theirs new'])
	})

	test('header fields merge like any other', () => {
		const b = base()
		const ours = edited(b, (s) => (s.header.theme = 'dark'))
		const theirs = edited(b, (s) => (s.header.locale = 'da-DK'))
		expect(mergeSheets(b, ours, theirs).spreadsheet.header).toEqual({ type: 'oxidian-sheet', version: 1, theme: 'dark', locale: 'da-DK' })
	})

	test('key order inside a style is not a change', () => {
		const b = base()
		const ours = edited(b, (s) => (cellOf(s, 'A2')!.style = { italic: false, bold: true }))
		const theirs = edited(b, (s) => (cellOf(s, 'A2')!.style = { bold: true, italic: false }))
		expect(mergeSheets(b, ours, theirs).conflicts).toEqual([])
	})

	test('a merged spreadsheet saves and reads back the same', () => {
		const b = base()
		const ours = edited(b, (s) => s.cells.push({ sheet: 's1', cell: 'Z9', input: 'z' }))
		const theirs = edited(b, (s) => s.cells.push({ sheet: 's1', cell: 'B1', input: 'b' }))
		const text = serializeSheet(mergeSheets(b, ours, theirs).spreadsheet)
		expect(serializeSheet(parseSheet(text))).toBe(text)
		expect(text.split('\n').slice(-5).map((l) => JSON.parse(l).cell)).toEqual(['A1', 'B1', 'A2', 'A3', 'Z9'])
	})
})

describe('merging cell comments per thread', () => {
	const withThreads = (from: Spreadsheet, address: string, comments: CellData['comments']) =>
		edited(from, (s) => {
			const cell = cellOf(s, address)
			if (cell) cell.comments = comments
			else s.cells.push({ sheet: 's1', cell: address, comments })
		})

	test('two people placing threads on one cell at once both keep theirs, in either order', () => {
		const b = base()
		const ours = withThreads(b, 'A1', [{ thread: 'mine' }])
		const theirs = withThreads(b, 'A1', [{ thread: 'yours', x: ['left', 4], y: ['top', 6] }])
		for (const [first, second] of [[ours, theirs], [theirs, ours]]) {
			const { spreadsheet, conflicts } = mergeSheets(b, first, second)
			expect(cellOf(spreadsheet, 'A1')?.comments?.map((c) => c.thread).sort()).toEqual(['mine', 'yours'])
			expect(conflicts).toEqual([])
		}
	})

	test('a thread moved on one side and another added on the other: both', () => {
		const b = withThreads(base(), 'A1', [{ thread: 't1', x: ['left', 2], y: ['top', 2] }])
		const ours = withThreads(b, 'A1', [{ thread: 't1', x: ['right', -3], y: ['top', 2] }])
		const theirs = withThreads(b, 'A1', [{ thread: 't1', x: ['left', 2], y: ['top', 2] }, { thread: 't2' }])
		for (const [first, second] of [[ours, theirs], [theirs, ours]]) {
			const { spreadsheet, conflicts } = mergeSheets(b, first, second)
			const comments = cellOf(spreadsheet, 'A1')?.comments ?? []
			expect(comments.find((c) => c.thread === 't1')).toEqual({ thread: 't1', x: ['right', -3], y: ['top', 2] })
			expect(comments.map((c) => c.thread).sort()).toEqual(['t1', 't2'])
			expect(conflicts).toEqual([])
		}
	})

	test('a thread removed on one side while the other types into the cell: removed, and the typing kept', () => {
		const b = withThreads(base(), 'A1', [{ thread: 't1' }, { thread: 't2' }])
		const ours = withThreads(b, 'A1', [{ thread: 't2' }])
		const theirs = edited(b, (s) => (cellOf(s, 'A1')!.input = '9'))
		for (const [first, second] of [[ours, theirs], [theirs, ours]]) {
			const { spreadsheet } = mergeSheets(b, first, second)
			expect(cellOf(spreadsheet, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: '9', comments: [{ thread: 't2' }] })
		}
	})

	test('the last thread removed on one side leaves no empty field', () => {
		const b = withThreads(base(), 'A1', [{ thread: 't1' }])
		const ours = edited(b, (s) => delete cellOf(s, 'A1')!.comments)
		const theirs = edited(b, (s) => (cellOf(s, 'A1')!.input = '9'))
		for (const [first, second] of [[ours, theirs], [theirs, ours]]) {
			const { spreadsheet } = mergeSheets(b, first, second)
			expect(cellOf(spreadsheet, 'A1')).toEqual({ sheet: 's1', cell: 'A1', input: '9' })
		}
	})

	test('one thread placed differently on both sides keeps ours and reports the cell', () => {
		const b = withThreads(base(), 'A1', [{ thread: 't1' }])
		const ours = withThreads(b, 'A1', [{ thread: 't1', x: ['left', 1], y: ['top', 1] }])
		const theirs = withThreads(b, 'A1', [{ thread: 't1', x: ['right', -1], y: ['bottom', -1] }])
		const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
		expect(cellOf(spreadsheet, 'A1')?.comments).toEqual([{ thread: 't1', x: ['left', 1], y: ['top', 1] }])
		expect(conflicts).toEqual(['cell s1!A1'])
	})
})

describe('a look on one side and a text on the other, made at the same moment: both kept', () => {
	/** A sheet: a header row, records a (qty 5) and b (qty 7), c (qty 9) below, and D1 doubling b's qty. */
	const start = (): Spreadsheet => ({
		...emptySpreadsheet(),
		cells: [
			['A1', 'tag'],
			['B1', 'qty'],
			['D1', '=B3*2'],
			['A2', 'a'],
			['B2', '5'],
			['A3', 'b'],
			['B3', '7'],
			['A4', 'c'],
			['B4', '9']
		].map(([cell, input]) => ({ sheet: 's1', cell, input }))
	})
	/** `from` with D1's input made `input` (and, when given, its number format `format`). */
	const d1 = (from: Spreadsheet, input: string, format?: CellData['format']) =>
		edited(from, (s) => {
			cellOf(s, 'D1')!.input = input
			if (format) cellOf(s, 'D1')!.format = format
		})
	/** Every cell of a spreadsheet as its block writes it: the same text whichever side was ours. */
	const text = (merged: Spreadsheet) => serializeSheet(merged)

	/**
	 * @description Merges `x` and `y` both ways, each device merging with itself as ours, and checks the two agree.
	 * @returns the merge at the device that made `x`
	 */
	function bothWays(b: Spreadsheet, x: Spreadsheet, y: Spreadsheet) {
		const atX = mergeSheets(b, x, y)
		const atY = mergeSheets(b, y, x)
		expect(text(atX.spreadsheet)).toBe(text(atY.spreadsheet))
		expect(atY.conflicts).toEqual(atX.conflicts)
		return atX
	}

	describe('combined, in both directions, nobody told', () => {
		const cases: [string, string, string, string, string][] = [
			['bold against a retype', '=B3*2', '**=B3*2**', '=B2*2', '**=B2*2**'],
			['italic against a retype', '=B3*2', '*=B3*2*', '=B2*2', '*=B2*2*'],
			['strikethrough against a retype', '=B3*2', '~~=B3*2~~', '=B2*2', '~~=B2*2~~'],
			['highlight against a retype of a text', 'b', '==b==', 'c', '==c=='],
			['7 typed over the formula against bold', '=B3*2', '**=B3*2**', '7', '**7**'],
			['bold taken off against a retype inside it', '**=B3*2**', '=B3*2', '**=B2*2**', '=B2*2']
		]
		for (const [name, was, look, typed, combined] of cases) {
			test(name, () => {
				const b = d1(start(), was)
				const merged = bothWays(b, d1(b, look), d1(b, typed))
				expect(cellOf(merged.spreadsheet, 'D1')).toEqual({ sheet: 's1', cell: 'D1', input: combined })
				expect(merged.conflicts).toEqual([])
			})
		}

		test('with a row inserted below it on the look’s side, the records that moved move and D1 is combined', () => {
			const b = start()
			const look = edited(insertLines(b, 's1', 'row', 3, 1), (s) => (cellOf(s, 'D1')!.input = '**=B3*2**'))
			// (Premise: c moved down a row on the look’s side, and D1 reads nothing that moved, so it was only made bold there.)
			expect([cellOf(look, 'A5')?.input, cellOf(look, 'A4'), cellOf(look, 'D1')?.input]).toEqual(['c', undefined, '**=B3*2**'])
			const merged = bothWays(b, look, d1(b, '=B2*2'))
			expect(cellOf(merged.spreadsheet, 'D1')!.input).toBe('**=B2*2**')
			expect([cellOf(merged.spreadsheet, 'A4'), cellOf(merged.spreadsheet, 'A5')?.input, cellOf(merged.spreadsheet, 'B5')?.input]).toEqual([undefined, 'c', '9'])
			expect(merged.conflicts).toEqual([])
		})

		test('with a row inserted below it on the text’s side, the same', () => {
			const b = start()
			const typed = edited(insertLines(b, 's1', 'row', 3, 1), (s) => (cellOf(s, 'D1')!.input = '=B2*2'))
			const merged = bothWays(b, d1(b, '**=B3*2**'), typed)
			expect(cellOf(merged.spreadsheet, 'D1')!.input).toBe('**=B2*2**')
			expect([cellOf(merged.spreadsheet, 'A4'), cellOf(merged.spreadsheet, 'A5')?.input]).toEqual([undefined, 'c'])
			expect(merged.conflicts).toEqual([])
		})

		test('three devices: A’s bold and B’s retype, then C’s change elsewhere, in every order: one text', () => {
			const b = start()
			const [a, bee, c] = [d1(b, '**=B3*2**'), d1(b, '=B2*2'), edited(b, (s) => s.cells.push({ sheet: 's1', cell: 'A6', input: 'note' }))]
			const orders = [
				mergeSheets(b, mergeSheets(b, a, bee).spreadsheet, c),
				mergeSheets(b, c, mergeSheets(b, bee, a).spreadsheet),
				mergeSheets(b, mergeSheets(b, a, c).spreadsheet, bee),
				mergeSheets(b, bee, mergeSheets(b, c, a).spreadsheet),
				mergeSheets(b, mergeSheets(b, c, bee).spreadsheet, a)
			]
			for (const merged of orders) {
				expect(text(merged.spreadsheet)).toBe(text(orders[0].spreadsheet))
				expect(merged.conflicts).toEqual([])
			}
			expect([cellOf(orders[0].spreadsheet, 'D1')!.input, cellOf(orders[0].spreadsheet, 'A6')!.input]).toEqual(['**=B2*2**', 'note'])
		})

		test('bold and a percent format against a retype: the text in the look, the format whole', () => {
			const b = start()
			const merged = bothWays(b, d1(b, '**=B3*2**', { kind: 'percent', decimals: 1 }), d1(b, '=B2*2'))
			expect(cellOf(merged.spreadsheet, 'D1')).toEqual({ sheet: 's1', cell: 'D1', input: '**=B2*2**', format: { kind: 'percent', decimals: 1 } })
			expect(merged.conflicts).toEqual([])
			expect(merged.spreadsheet.cells.filter((cell) => cell.format && !cell.format.kind)).toEqual([])
		})

		test('bold and a fill against a retype: the text in the look, the fill kept', () => {
			const b = start()
			const look = edited(d1(b, '**=B3*2**'), (s) => (cellOf(s, 'D1')!.style = { fill: 'red' }))
			const merged = bothWays(b, look, d1(b, '=B2*2'))
			expect(cellOf(merged.spreadsheet, 'D1')).toEqual({ sheet: 's1', cell: 'D1', input: '**=B2*2**', style: { fill: 'red' } })
			expect(merged.conflicts).toEqual([])
		})

		test('beside a format left without its kind elsewhere in the same merge, that format is still made whole', () => {
			const b = edited(start(), (s) => (cellOf(s, 'B2')!.format = { kind: 'percent' }))
			const ours = edited(d1(b, '**=B3*2**'), (s) => delete cellOf(s, 'B2')!.format)
			const theirs = edited(d1(b, '=B2*2'), (s) => (cellOf(s, 'B2')!.format = { kind: 'percent', decimals: 3 }))
			const merged = bothWays(b, ours, theirs)
			expect([cellOf(merged.spreadsheet, 'D1')!.input, cellOf(merged.spreadsheet, 'B2')!.format]).toEqual(['**=B2*2**', { kind: 'percent', decimals: 3 }])
			expect(merged.conflicts).toEqual([])
		})
	})

	describe('still a conflict: ours kept and the cell reported, as before', () => {
		const cases: [string, string, string, CellData['format']?][] = [
			['two retypes', '=B2*2', '=B2*3'],
			['italic against bold', '*=B3*2*', '**=B3*2**'],
			['a retype made bold against a bold', '**=B2*2**', '**=B3*2**'],
			['a retype made italic against a bold', '*=B2*2*', '**=B3*2**'],
			['a retype made bold against a retype', '**=B2*2**', '=B2*3'],
			['a retype with a percent format against a bold', '=B2*2', '**=B3*2**', { kind: 'percent' }]
		]
		for (const [name, ours, theirs, format] of cases) {
			test(name, () => {
				const b = start()
				for (const [mine, other] of [
					[d1(b, ours, format), d1(b, theirs)],
					[d1(b, theirs), d1(b, ours, format)]
				]) {
					const { spreadsheet, conflicts } = mergeSheets(b, mine, other)
					expect(cellOf(spreadsheet, 'D1')!.input).toBe(cellOf(mine, 'D1')!.input)
					expect(conflicts).toEqual(['cell s1!D1'])
				}
			})
		}

		test('a row inserted above, a record in every row of the column: the one shifted into D2 is D1’s, so nothing is combined', () => {
			const b = edited(start(), (s) => s.cells.push({ sheet: 's1', cell: 'D2', input: '=B2*9' }))
			// D1's record moves to D2 there, its reference following (B3 to B4); D2's to D3.
			const inserted = insertLines(b, 's1', 'row', 0, 1)
			const bold = edited(b, (s) => (cellOf(s, 'D2')!.input = '**=B2*9**'))
			// (Premise: at D2 the inserter's side reads as a retype of D2 in D2's look, which alone would combine.)
			expect([cellOf(inserted, 'D2')?.input, cellOf(inserted, 'D3')?.input]).toEqual(['=B4*2', '=B3*9'])
			for (const [ours, theirs] of [
				[bold, inserted],
				[inserted, bold]
			]) {
				const { spreadsheet, conflicts } = mergeSheets(b, ours, theirs)
				expect(cellOf(spreadsheet, 'D2')!.input).toBe(cellOf(ours, 'D2')!.input)
				expect(spreadsheet.cells.filter((cell) => cell.input === '**=B4*2**')).toEqual([])
				expect(conflicts).toEqual(['cell s1!D2'])
			}
		})
	})
})

describe('a change to the lines on one side puts another record at the address: nothing combined, ours kept and reported, as before', () => {
	/** A sheet of the given inputs on Sheet 1, by address. */
	const sheetOf = (inputs: Record<string, string>): Spreadsheet => ({
		...emptySpreadsheet(),
		cells: Object.entries(inputs).map(([cell, input]) => ({ sheet: 's1', cell, input }))
	})
	/** `from` with the cell at `address` given `change`. */
	const changed = (from: Spreadsheet, address: string, change: Partial<CellData>) => edited(from, (s) => Object.assign(cellOf(s, address)!, change))

	/**
	 * @description Merges `x` and `y` at both devices, each with itself as ours.
	 * @returns both merges, `x`'s first
	 */
	const atBoth = (b: Spreadsheet, x: Spreadsheet, y: Spreadsheet) => [mergeSheets(b, x, y), mergeSheets(b, y, x)] as const
	/** The inputs a merged spreadsheet holds, by address. */
	const inputs = (merged: Spreadsheet) => Object.fromEntries(merged.cells.map((cell) => [cell.cell, cell.input]))

	/** Column A: a tag, then x, y and z. */
	const xyz = () => sheetOf({ A1: 'tag', A2: 'x', A3: 'y', A4: 'z' })

	test('a row inserted above x on one side, y made bold on the other: x is not made bold', () => {
		const b = xyz()
		const [atBold, atInserter] = atBoth(b, changed(b, 'A3', { input: '**y**' }), insertLines(b, 's1', 'row', 1, 1))
		expect(inputs(atBold.spreadsheet)).toEqual({ A1: 'tag', A3: '**y**', A4: 'y', A5: 'z' })
		expect(inputs(atInserter.spreadsheet)).toEqual({ A1: 'tag', A3: 'x', A4: 'y', A5: 'z' })
		expect([atBold.conflicts, atInserter.conflicts]).toEqual([['cell s1!A3'], ['cell s1!A3']])
	})

	test('a column inserted left of x on one side, y made bold on the other: x is not made bold', () => {
		const b = sheetOf({ A1: 'tag', B1: 'x', C1: 'y', D1: 'z' })
		for (const merged of atBoth(b, changed(b, 'C1', { input: '**y**' }), insertLines(b, 's1', 'col', 1, 1))) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**x**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!C1'])
		}
	})

	test('the same with y’s bold and a percent format: x is not made bold', () => {
		const b = xyz()
		for (const merged of atBoth(b, changed(b, 'A3', { input: '**y**', format: { kind: 'percent' } }), insertLines(b, 's1', 'row', 1, 1))) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**x**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!A3'])
		}
	})

	test('x’s row deleted on one side, x made bold on the other: y is not made bold', () => {
		const b = xyz()
		for (const merged of atBoth(b, changed(b, 'A2', { input: '**x**' }), deleteLines(b, 's1', 'row', 1, 1))) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**y**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!A2'])
		}
	})

	test('sorted by qty on one side, a’s tag made bold on the other: c’s tag is not made bold', () => {
		const b = sheetOf({ A1: 'tag', B1: 'qty', A2: 'a', B2: '7', A3: 'b', B3: '5', A4: 'c', B4: '2' })
		const valueAt = (row: number, col: number) => {
			const input = cellOf(b, `${columnName(col)}${row + 1}`)?.input ?? ''
			return input === '' || Number.isNaN(Number(input)) ? input : Number(input)
		}
		const sorted = sortRange(b, 's1', parseRange('A2:B4')!, [{ col: 1, descending: false }], false, valueAt)
		// (Premise: c's record is at row 2 there.)
		expect([cellOf(sorted, 'A2')?.input, cellOf(sorted, 'B2')?.input]).toEqual(['c', '2'])
		for (const merged of atBoth(b, changed(b, 'A2', { input: '**a**' }), sorted)) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**c**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!A2'])
		}
	})

	test('a row inserted above r2 on one side, r3 retyped in its bold on the other: r2’s done is not lost, and it is reported', () => {
		const b = sheetOf({ A1: 'status', A2: 'done', A3: '**done**', A4: 'open' })
		const [atRetyper, atInserter] = atBoth(b, changed(b, 'A3', { input: '**late**' }), insertLines(b, 's1', 'row', 1, 1))
		expect(inputs(atInserter.spreadsheet)).toEqual({ A1: 'status', A3: 'done', A4: '**done**', A5: 'open' })
		expect(inputs(atRetyper.spreadsheet)).toEqual({ A1: 'status', A3: '**late**', A4: '**done**', A5: 'open' })
		expect([atRetyper.conflicts, atInserter.conflicts]).toEqual([['cell s1!A3'], ['cell s1!A3']])
	})

	test('rows moved past each other, the same typed text in other looks: row 2 moved to row 4, B3 retyped late: r3’s record is not given it', () => {
		const b = sheetOf({ B2: '**y**', B3: 'y', B4: '*y*' })
		const moved = moveLines(b, 's1', 'row', 1, 1, 3)
		// (Premise: r3’s `*y*` is at B3 there, and every cell of column B is still typed y: only its looks moved.)
		expect(inputs(moved)).toEqual({ B2: 'y', B3: '*y*', B4: '**y**' })
		const [atRetyper, atMover] = atBoth(b, changed(b, 'B3', { input: 'late' }), moved)
		expect(inputs(atMover.spreadsheet)).toEqual({ B2: 'y', B3: '*y*', B4: '**y**' })
		expect(inputs(atRetyper.spreadsheet)).toEqual({ B2: 'y', B3: 'late', B4: '**y**' })
		expect([atRetyper.conflicts, atMover.conflicts]).toEqual([['cell s1!B3'], ['cell s1!B3']])
	})

	test('the same, with open in three looks in column A: r3’s record is not given it', () => {
		const b = sheetOf({ A2: 'open', A3: '**open**', A4: '*open*', B2: '**y**', B3: 'y', B4: '*y*' })
		for (const merged of atBoth(b, changed(b, 'B3', { input: 'late' }), moveLines(b, 's1', 'row', 1, 1, 3))) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '*late*')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!B3'])
		}
	})

	test('the accepted cost: a whole column or row made bold on one side, one cell of it retyped on the other: a conflict, as before', () => {
		const b = sheetOf({ B2: 'a', B3: 'b', B4: 'c', C3: 'd', D3: 'e' })
		const column = edited(b, (s) => s.cells.filter((cell) => cell.cell.startsWith('B')).forEach((cell) => (cell.input = `**${cell.input}**`)))
		const row = edited(b, (s) => s.cells.filter((cell) => cell.cell.endsWith('3')).forEach((cell) => (cell.input = `**${cell.input}**`)))
		for (const bold of [column, row])
			for (const [ours, theirs] of [
				[bold, changed(b, 'B3', { input: 'x' })],
				[changed(b, 'B3', { input: 'x' }), bold]
			]) {
				const merged = mergeSheets(b, ours, theirs)
				expect(cellOf(merged.spreadsheet, 'B3')!.input).toBe(cellOf(ours, 'B3')!.input)
				expect(merged.conflicts).toEqual(['cell s1!B3'])
			}
	})

	/** `from` with a row inserted above row 2 and a column before column B: every record from B2 on moves one cell down and right. */
	const diagonal = (from: Spreadsheet) => insertLines(insertLines(from, 's1', 'row', 1, 1), 's1', 'col', 1, 1)

	test('a row and a column inserted on one side, C3 (alone in its row and column) made bold on the other: x is not made bold', () => {
		const b = sheetOf({ B2: 'x', C3: 'y' })
		const moved = diagonal(b)
		// (Premise: B2's x is at C3 there, and C3 has no other cell in its row or column on any side.)
		expect(inputs(moved)).toEqual({ C3: 'x', D4: 'y' })
		const [atBold, atMover] = atBoth(b, changed(b, 'C3', { input: '**y**' }), moved)
		expect(inputs(atMover.spreadsheet)).toEqual({ C3: 'x', D4: 'y' })
		expect(inputs(atBold.spreadsheet)).toEqual({ C3: '**y**', D4: 'y' })
		expect([atBold.conflicts, atMover.conflicts]).toEqual([['cell s1!C3'], ['cell s1!C3']])
	})

	test('the same with done and **done**, r3 retyped **late** on the other: r2’s done is not lost unsaid', () => {
		const b = sheetOf({ B2: 'done', C3: '**done**' })
		const [atMover, atRetyper] = atBoth(b, diagonal(b), changed(b, 'C3', { input: '**late**' }))
		expect(inputs(atMover.spreadsheet)).toEqual({ C3: 'done', D4: '**done**' })
		expect(inputs(atRetyper.spreadsheet)).toEqual({ C3: '**late**', D4: '**done**' })
		expect([atMover.conflicts, atRetyper.conflicts]).toEqual([['cell s1!C3'], ['cell s1!C3']])
	})

	test('the same with a formula, whose reference the change rewrote: it is known by the rest of it', () => {
		const b = sheetOf({ B2: '=A9*2', C3: 'y' })
		const moved = diagonal(b)
		expect(inputs(moved)).toEqual({ C3: '=A10*2', D4: 'y' })
		for (const merged of atBoth(b, changed(b, 'C3', { input: '**y**' }), moved)) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**=A10*2**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!C3'])
		}
	})

	test.each([
		['a row inserted above it', 'row', { B2: 'x', B3: 'y' }],
		['a column inserted beside it', 'col', { A3: 'x', B3: 'y' }]
	] as const)('%s, and the record that came to B3 typed over there: B3’s bold isn’t put on it', (_, axis, cells) => {
		const b = sheetOf(cells)
		const late = changed(insertLines(b, 's1', axis, axis === 'row' ? 1 : 0, 1), 'B3', { input: 'late' })
		for (const merged of atBoth(b, changed(b, 'B3', { input: '**y**' }), late)) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**late**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!B3'])
		}
	})

	test('the same shift where C3 has other cells in its row and column: they show it, reported', () => {
		const b = sheetOf({ A1: 'h', B2: 'x', C3: 'y', D3: 'n', C5: 'm' })
		for (const merged of atBoth(b, changed(b, 'C3', { input: '**y**' }), diagonal(b))) {
			expect(merged.spreadsheet.cells.filter((cell) => cell.input === '**x**')).toEqual([])
			expect(merged.conflicts).toEqual(['cell s1!C3'])
		}
	})

	test('a row inserted that only rewrote C1’s reference, C1 made bold on the other side: combined, as one record', () => {
		const b = sheetOf({ A1: 'tag', B1: 'qty', C1: '=B3*2', A2: 'a', B2: '5', A3: 'b', B3: '7' })
		const [atBold, atInserter] = atBoth(b, changed(b, 'C1', { input: '**=B3*2**' }), insertLines(b, 's1', 'row', 2, 1))
		for (const merged of [atBold, atInserter]) {
			expect(cellOf(merged.spreadsheet, 'C1')!.input).toBe('**=B4*2**')
			expect(merged.conflicts).toEqual([])
		}
		expect(serializeSheet(atBold.spreadsheet)).toBe(serializeSheet(atInserter.spreadsheet))
	})
})

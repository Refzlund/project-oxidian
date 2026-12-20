import { describe, expect, test } from 'bun:test'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import { chartDefinitionOf, emptySpreadsheet, type CellData, type SheetChartData, type Spreadsheet } from './model'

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

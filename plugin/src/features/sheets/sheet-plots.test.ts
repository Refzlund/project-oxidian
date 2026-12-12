import { describe, expect, test } from 'bun:test'
import { parseCell } from './address'
import { spreadsheetWith } from './engine/workbook-fixture'
import { Workbook } from './engine/workbook'
import { parseSheet, serializeSheet } from './format'
import { mergeSheets } from './merge'
import { isSheetPlot, plotDefinition, type SheetChartData, type Spreadsheet } from './model'
import { defaultSheetPlot, formulaPlot, insertedPlot, plotPrecedents, rewritePlotCells, sheetPlotParts, StandInCopy } from './sheet-plots'
import { deleteLines, insertLines } from './structure'
import { moveCells } from './move'
import { parseRange } from './address'
import { renameSheetTo } from './tabs'
import { plotMarks } from '../plots/marks'
import { plotView } from '../plots/plot-layout'

const anchor = { cell: 'D2', dx: 0, dy: 0, width: 480, height: 300 }
/** A spreadsheet with these cells and one plot of these lines. */
const withPlot = (cells: Record<string, string>, lines: string, sheets: string[] = []): Spreadsheet => {
	const spreadsheet = spreadsheetWith(cells, sheets)
	const plot: SheetChartData = { chart: 'p1', name: 'Plot', sheet: 's1', anchor, definition: plotDefinition(lines) }
	return { ...spreadsheet, charts: [plot] }
}
/** What `sheetPlotParts` reads, over a spreadsheet: its live workbook and copies of it. */
const source = (spreadsheet: Spreadsheet) => {
	const workbook = new Workbook(spreadsheet)
	return { spreadsheet, workbook, copyWorkbook: (part: Spreadsheet = spreadsheet) => new Workbook(part) }
}
const plotOf = (s: Spreadsheet) => s.charts.find(isSheetPlot)!

describe('the plot line', () => {
	test('is its own kind of line, and reads back as a plot held among the charts', () => {
		const spreadsheet = withPlot({ A1: '1' }, 'y = {{B2}}\n$x in A2')
		const text = serializeSheet(spreadsheet)
		const line = text.split('\n').find((l) => l.includes('"plot"'))!
		expect(JSON.parse(line)).toEqual({ plot: 'p1', name: 'Plot', on: 's1', anchor, source: 'y = {{B2}}\n$x in A2' })
		expect(text).not.toContain('"chart":"p1"')
		const read = parseSheet(text)
		expect(read.charts).toEqual(spreadsheet.charts)
		expect(serializeSheet(read)).toBe(text)
	})

	test('keeps fields it does not know, and a repeated id is broken', () => {
		const text = serializeSheet(withPlot({}, 'y = $x')).replace('"source"', '"future":1,"source"')
		expect(serializeSheet(parseSheet(text))).toContain('"future":1')
		const twice = `${text}\n{"chart":"p1","sheet":"s1","anchor":{"cell":"A1","dx":0,"dy":0,"width":1,"height":1},"definition":{}}`
		expect(parseSheet(twice).broken).toHaveLength(1)
	})

	test("a line that isn't one (no source) is kept as broken", () => {
		const read = parseSheet('{"type":"oxidian-sheet","version":1}\n{"plot":"p1","name":"Plot","on":"s1","anchor":{}}')
		expect(read.charts).toEqual([])
		expect(read.broken).toEqual(['{"plot":"p1","name":"Plot","on":"s1","anchor":{}}'])
	})

	test('a version before plots reads a real plot line as nothing at all (kept in broken)', () => {
		const line = serializeSheet(withPlot({}, 'y = {{B2}}', ['Sheet 2'])).split('\n').find((l) => l.includes('"plot"'))!
		expect(lineKindBeforePlots(JSON.parse(line))).toBeNull()
	})

	test('a plot line carrying a key its chart would overwrite (a newer version) is kept whole', () => {
		const text = serializeSheet(withPlot({}, 'y = $x')).replace('"source"', '"definition":{"type":"x"},"source"')
		const read = parseSheet(text)
		expect(read.charts).toEqual([])
		expect(read.broken.some((l) => l.includes('"definition":{"type":"x"}'))).toBe(true)
	})

	test('merges as a chart does', () => {
		const base = withPlot({}, 'y = $x')
		const theirs = { ...base, charts: [{ ...base.charts[0], definition: plotDefinition('y = 2*$x') }] }
		const ours = { ...base, charts: [{ ...base.charts[0], anchor: { ...anchor, cell: 'E5' } }] }
		const merged = mergeSheets(base, ours, theirs).spreadsheet.charts[0]
		expect(merged.anchor.cell).toBe('E5')
		expect((merged.definition as { plot: string }).plot).toBe('y = 2*$x')
	})
})

describe('the cells a plot names follow the sheet', () => {
	test('inserting a row above moves {{B2}}, the $x in cell and the anchor', () => {
		const next = insertLines(withPlot({}, 'y = {{B2}} + {{Budget:B2}}\n$x in A2\nmark zeros'), 's1', 'row', 0, 1)
		expect(plotOf(next).definition.plot).toBe('y = {{B3}} + {{Budget:B2}}\n$x in A3\nmark zeros')
		expect(next.charts[0].anchor.cell).toBe('D3')
	})

	test('renaming a tab renames it in the plot', () => {
		const next = renameSheetTo(withPlot({}, "y = {{'Sheet 2'!B2}}", ['Sheet 2']), 's2', 'Data')
		expect(plotOf(next).definition.plot).toBe('y = {{Data!B2}}')
	})

	test('rewritePlotCells leaves everything but this spreadsheet\'s cells alone', () => {
		expect(rewritePlotCells('y = {{$a}} * {{B2}}\n$a from 0 to 1', () => 'Z9')).toBe('y = {{$a}} * {{Z9}}\n$a from 0 to 1')
	})
})

describe('plotting a formula over a cell', () => {
	test('"Plot this formula" puts $x in the first cell the formula reads', () => {
		expect(formulaPlot('B2', '=A2^2 - 2')).toBe('y = {{B2}}\n$x in A2\n$x from -10 to 10')
		expect(formulaPlot('B2', "=SUM('Data 2'!C4) * 2")).toContain("$x in 'Data 2'!C4")
		expect(formulaPlot('B2', '=PI()')).toBeNull()
	})

	test("B2's formula is worked out with A2 = $x, in a copy: the sheet's own workbook never changes", () => {
		const spreadsheet = withPlot({ A2: '1', B2: '=A2^2 - 2', C2: '=B2 * 10' }, 'y = {{C2}}\n$x in A2\n$x from -5 to 5\nmark zeros')
		const live = source(spreadsheet)
		const parts = sheetPlotParts(live, plotOf(spreadsheet))
		const curve = parts.figure.curves[0]
		expect(parts.problems).toEqual([])
		expect(curve.y!(3)).toBe(70)
		const zeros = plotMarks([curve.y], ['zeros'], plotView(parts.figure).x).map((m) => m.x)
		expect(zeros[0]).toBeCloseTo(-Math.SQRT2, 8)
		expect(zeros[1]).toBeCloseTo(Math.SQRT2, 8)
		expect(live.workbook.value('s1', 1, 0)).toBe(1)
		expect(live.workbook.value('s1', 1, 2)).toBe(-10)
		expect(spreadsheet.cells.find((c) => c.cell === 'A2')?.input).toBe('1')
	})

	test('without $x in, a plot reads the live values, and named cells as variables', () => {
		const spreadsheet = withPlot({ B2: '3', B3: '=B2 + 1' }, 'y = {{B3}} * $x')
		const parts = sheetPlotParts(source(spreadsheet), plotOf(spreadsheet))
		expect(parts.figure.curves[0].y!(2)).toBe(8)
	})

	test("a stand-in that isn't one cell, or a variable that isn't a curve's, is a problem", () => {
		const range = withPlot({}, 'y = {{B2}}\n$x in A2:A4')
		expect(sheetPlotParts(source(range), plotOf(range)).problems.map((p) => p.message)).toEqual(["A2:A4 isn't one cell, such as A2."])
		const other = withPlot({}, 'y = {{B2}}\n$a in A2')
		expect(sheetPlotParts(source(other), plotOf(other)).problems[0].message).toMatch(/Only a curve's own variable/)
	})

	test('a {{…}} that can never be one number is a problem on its line, not an empty curve', () => {
		const lines = 'y = {{B2}} * $x\ny = {{B2:B3}} * $x\ny = {{Nowhere!B2}}\ny = {{Plan:goal}}\n$x in A2'
		const spreadsheet = withPlot({ B2: '1', B3: '2' }, lines)
		const parts = sheetPlotParts(source(spreadsheet), plotOf(spreadsheet))
		expect(parts.problems).toEqual([
			{ line: 1, message: '{{B2:B3}} is several cells; a curve reads one.' },
			{ line: 2, message: '{{Nowhere!B2}}: There\'s no sheet "Nowhere".' },
			{ line: 3, message: 'A plot on a spreadsheet reads its own cells, such as {{B2}}.' }
		])
		expect(parts.figure.curves).toHaveLength(1)
	})

	test('"Insert plot" on a formula that reads no single cell says so, instead of plotting a sine', () => {
		expect(insertedPlot('B2', '=PI() * 2')).toEqual({ problem: "B2's formula reads no single cell to plot it over, such as A2." })
		expect(insertedPlot('B2', '=A2^2')).toEqual({ lines: 'y = {{B2}}\n$x in A2\n$x from -10 to 10' })
		expect(insertedPlot('B2', '12')).toEqual({ lines: defaultSheetPlot })
		expect(insertedPlot('B2', undefined)).toEqual({ lines: defaultSheetPlot })
	})
})

/**
 * FROZEN copy of `format.ts`'s `lineKind` as it was before plots (8929342), for checking what a version
 * without plots makes of a plot line. Never update it: it stands for code already on people's devices.
 */
function lineKindBeforePlots(value: unknown): string | null {
	const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
	if (!isRecord(value)) return null
	if (value.type === 'oxidian-sheet') return 'header'
	if (typeof value.chart === 'string') return typeof value.sheet === 'string' && isRecord(value.anchor) && isRecord(value.definition) ? 'chart' : null
	if (typeof value.sheet === 'string' && typeof value.cell === 'string') return parseCell(value.cell) ? 'cell' : null
	if (typeof value.sheet === 'string' && typeof value.name === 'string') return 'sheet'
	if (typeof value.name === 'string' && typeof value.range === 'string') return 'name'
	return null
}

describe('the stand-in copy stays clean', () => {
	const cells = { A2: '1', A3: '5', B2: '=A2 + A3' }
	const value = (copy: StandInCopy, address: 'A2' | 'A3' | 'B2') => copy.workbook.rangeByText(address, 's1') as unknown as number[][]

	test('a cell not named any more goes back to its own input', () => {
		const spreadsheet = spreadsheetWith(cells)
		const copy = new StandInCopy(new Workbook(spreadsheet), spreadsheet, 's1')
		copy.put([['A2', 10]])
		expect(value(copy, 'B2')[0][0]).toBe(15)
		copy.put([['A3', 7]])
		expect(value(copy, 'A2')[0][0]).toBe(1)
		expect(value(copy, 'B2')[0][0]).toBe(8)
		copy.put([])
		expect(value(copy, 'B2')[0][0]).toBe(6)
	})

	test('checking a cell writes nothing', () => {
		const spreadsheet = spreadsheetWith(cells)
		const copy = new StandInCopy(new Workbook(spreadsheet), spreadsheet, 's1')
		expect(copy.check('A2')).toBeNull()
		expect(copy.check('A2:A3')).toBe("A2:A3 isn't one cell, such as A2.")
		expect(value(copy, 'B2')[0][0]).toBe(6)
	})

	test('one copy kept across figures: changing $x in A2 to A3 and back reads the right cells (Edit plot, Cancel)', () => {
		const spreadsheet = withPlot({ ...cells, C2: '=A2 * 10' }, 'y = {{C2}}\n$x in A2')
		const live = source(spreadsheet)
		const shared = new StandInCopy(new Workbook(spreadsheet), spreadsheet, 's1')
		const draft = { ...plotOf(spreadsheet), definition: plotDefinition('y = {{C2}}\n$x in A3') }
		sheetPlotParts(live, draft, {}, () => shared).figure.curves[0].y!(3)
		expect(sheetPlotParts(live, plotOf(spreadsheet), {}, () => shared).figure.curves[0].y!(0)).toBe(0)
		// The draft never wrote A2; it reads A2 as it is (1).
		expect(sheetPlotParts(live, draft, {}, () => shared).figure.curves[0].y!(0)).toBe(10)
	})

	test('two curves with their own cells each see the other cell as it is', () => {
		const spreadsheet = withPlot({ ...cells, C3: '=A3 + 100' }, 'y = {{B2}}\n$x in A2\nx = $t\ny = {{C3}}\n$t in A3\n$t from 0 to 1')
		const parts = sheetPlotParts(source(spreadsheet), plotOf(spreadsheet))
		const [explicit, parametric] = parts.figure.curves
		expect(parametric.point(0.5)).toEqual({ x: 0.5, y: 100.5 })
		// A3 is 5 again for the y = curve, not 0.5 (and never the 0 a check used to write).
		expect(explicit.y!(2)).toBe(7)
	})
})

describe('the copy holds only what the plot depends on', () => {
	test('cells between the stand-in and the plotted cell, not other readers of the stand-in', () => {
		const many = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`D${i + 1}`, `=A2 + ${i}`]))
		const spreadsheet = withPlot({ A2: '1', B2: '=A2^2', C2: '=B2 * 10', ...many }, 'y = {{C2}}\n$x in A2')
		const part = plotPrecedents(spreadsheet, new Workbook(spreadsheet), 's1', plotOf(spreadsheet).definition.plot)
		expect(part.cells.map((c) => c.cell).sort()).toEqual(['A2', 'B2', 'C2'])
	})

	test('a formula whose cells the text cannot tell keeps the whole spreadsheet', () => {
		const spreadsheet = withPlot({ A2: '1', B2: '=INDIRECT("A2")', D1: '=A2' }, 'y = {{B2}}\n$x in A2')
		expect(plotPrecedents(spreadsheet, new Workbook(spreadsheet), 's1', plotOf(spreadsheet).definition.plot)).toBe(spreadsheet)
	})

	test('a spilled cell brings the formula that spilled it', () => {
		const spreadsheet = withPlot({ A1: '=SEQUENCE(3) * B1', B1: '2' }, 'y = {{A3}} * $x')
		const part = plotPrecedents(spreadsheet, new Workbook(spreadsheet), 's1', plotOf(spreadsheet).definition.plot)
		expect(part.cells.map((c) => c.cell).sort()).toEqual(['A1', 'B1'])
	})
})

describe('a plot follows moved and deleted cells', () => {
	test('moving the cells it names moves them in its lines', () => {
		const next = moveCells(withPlot({ A2: '1', B2: '=A2' }, 'y = {{B2}}\n$x in A2'), 's1', parseRange('A2:B2')!, 's1', { row: 9, col: 0 })
		expect(plotOf(next).definition.plot).toBe('y = {{B10}}\n$x in A10')
	})

	test('deleting a row above moves them up; the anchor too', () => {
		const next = deleteLines(withPlot({}, 'y = {{B4}}\n$x in A4'), 's1', 'row', 0, 1)
		expect(plotOf(next).definition.plot).toBe('y = {{B3}}\n$x in A3')
		expect(next.charts[0].anchor.cell).toBe('D1')
	})
})

describe('3D and field plots on a sheet', () => {
	test("a surface puts $x and $y in their cells: B1's formula over the plane, in the copy", () => {
		const spreadsheet = withPlot({ A1: '0', A2: '0', B1: '=A1 * A2 + 1' }, 'z = {{B1}}\n$x in A1\n$y in A2')
		const live = source(spreadsheet)
		const parts = sheetPlotParts(live, plotOf(spreadsheet))
		expect(parts.problems).toEqual([])
		expect(parts.figure.space).toBe(true)
		expect(parts.figure.curves[0].surface!(2, 3)).toEqual({ x: 2, y: 3, z: 7 })
		expect(live.workbook.value('s1', 0, 1)).toBe(1)
	})

	test('a surface over $u and $v whose lines name only cells: $u in and $v in make it one', () => {
		const spreadsheet = withPlot({ A1: '0', A2: '0', B1: '=A1', B2: '=A2', B3: '=A1 + A2' }, 'x = {{B1}}\ny = {{B2}}\nz = {{B3}}\n$u in A1\n$v in A2')
		const parts = sheetPlotParts(source(spreadsheet), plotOf(spreadsheet))
		expect(parts.problems).toEqual([])
		expect(parts.figure.curves[0].surface!(1, 2)).toEqual({ x: 1, y: 2, z: 3 })
	})

	test('a heat map, contour plot or vector field reads cells and puts $x and $y in them too', () => {
		const spreadsheet = withPlot({ A1: '0', A2: '0', B1: '=A1 - A2', C1: '5' }, 'heat {{B1}}\ncontour {{B1}} * {{C1}}\nvector {{B1}}, {{C1}}\n$x in A1\n$y in A2')
		const parts = sheetPlotParts(source(spreadsheet), plotOf(spreadsheet))
		expect(parts.problems).toEqual([])
		const [heat, contour, vectors] = parts.figure.curves
		expect(heat.field!(5, 2)).toBe(3)
		expect(contour.field!(5, 2)).toBe(15)
		expect(vectors.vector!(5, 2)).toEqual({ x: 3, y: 5 })
	})
})

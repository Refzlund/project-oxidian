import { describe, expect, test } from 'bun:test'
import { defaultChart, type ChartDefinition } from '../charts/definition'
import { emptySpreadsheet, type Spreadsheet } from '../sheets/model'
import { chartData, chartEditorChoices, chartFit, chartLayoutMinimum, defaultChartSize, newChartElement, parseChartEmbed, sheetChartDefinition } from './chart-element'
import { copies, fromClipboard, moveBy, toClipboard } from './edit'
import { parseDrawing, readDrawingNote, sectionTexts, serializeDrawing, textSection, writeDrawingNote, newDrawingNote } from './format'
import { elementAt, fitTo, resizeBox } from './geometry'
import { mergeDrawings } from './merge'
import { isAttachable, isChart, type ChartElement, type Drawing, type DrawingElement } from './model'
import { holdsText } from './text-color'

/** A seeded stand-in for `Math.random`, so ids are the same on every run. */
function seeded(seed = 1) {
	let s = seed
	return () => {
		s = (s * 16807) % 2147483647
		return (s - 1) / 2147483646
	}
}

/** A chart element over (x, y), 300 × 200, drawing `chart`. */
const chartEl = (id: string, x = 0, y = 0, chart: ChartDefinition = defaultChart()): ChartElement => ({ id, type: 'chart', x, y, w: 300, h: 200, chart })

describe('the chart element', () => {
	test('loads and saves with its definition, unknown fields of the definition kept', () => {
		const chart = { ...defaultChart(), title: 'Spending', futureSetting: { a: 1 } }
		const source = serializeDrawing({ version: 1, elements: [chartEl('c', 10, 20, chart)] })
		const back = parseDrawing(source)
		expect(back.broken).toBeUndefined()
		expect(back.elements).toEqual([chartEl('c', 10, 20, chart)])
		expect(isChart(back.elements[0])).toBe(true)
	})

	test('a chart line without a definition object is kept as a broken line, not dropped', () => {
		const line = '{"id":"c","type":"chart","x":0,"y":0,"w":10,"h":10,"chart":"oops"}'
		const back = parseDrawing(`{"version":1}\n${line}`)
		expect(back.elements).toEqual([])
		expect(back.broken).toEqual([line])
	})

	test('it is a shape: picked anywhere on it, arrows attach, no text of its own', () => {
		const el = chartEl('c')
		expect(elementAt([el], { x: 150, y: 100 })?.id).toBe('c')
		expect(elementAt([el], { x: 400, y: 100 })).toBeNull()
		expect(isAttachable(el)).toBe(true)
		expect(holdsText(el)).toBe(false)
	})

	test('a click places the default size; a drag keeps its own', () => {
		const random = seeded()
		expect(newChartElement({ x: 5, y: 6, w: 0, h: 0 }, defaultChart(), random)).toMatchObject({ type: 'chart', x: 5, y: 6, ...defaultChartSize })
		expect(newChartElement({ x: 5, y: 6, w: 120, h: 90 }, defaultChart(), random)).toMatchObject({ w: 120, h: 90 })
	})
})

describe('resizing a chart', () => {
	test('at or above the smallest layout it is laid out at its own size', () => {
		expect(chartFit(400, 300)).toEqual({ width: 400, height: 300, scale: 1 })
		expect(chartFit(chartLayoutMinimum.w, chartLayoutMinimum.h)).toEqual({ width: chartLayoutMinimum.w, height: chartLayoutMinimum.h, scale: 1 })
	})

	test('smaller, it is laid out larger and scaled down to fill the box exactly', () => {
		for (const [w, h] of [[80, 300], [400, 20], [10, 10], [1, 1]]) {
			const fit = chartFit(w, h)
			expect(fit.scale).toBeGreaterThan(0)
			expect(fit.scale).toBeLessThan(1)
			expect(fit.width).toBeGreaterThanOrEqual(chartLayoutMinimum.w - 1e-9)
			expect(fit.height).toBeGreaterThanOrEqual(chartLayoutMinimum.h - 1e-9)
			expect(fit.width * fit.scale).toBeCloseTo(w)
			expect(fit.height * fit.scale).toBeCloseTo(h)
		}
	})

	test('no size, a negative one or a broken number still draws something', () => {
		for (const [w, h] of [[0, 0], [-50, 20], [Number.NaN, 100], [Number.POSITIVE_INFINITY, 5]]) {
			const fit = chartFit(w, h)
			expect(Number.isFinite(fit.width) && Number.isFinite(fit.height) && Number.isFinite(fit.scale)).toBe(true)
			expect(fit.width).toBeGreaterThan(0)
			expect(fit.height).toBeGreaterThan(0)
			expect(fit.scale).toBeGreaterThan(0)
		}
	})

	test('dragging a handle past the opposite side keeps a positive box, and the chart comes along', () => {
		const el = chartEl('c', 0, 0)
		const box = resizeBox(el, 'se', { x: -500, y: -500 })
		expect(box.w).toBeGreaterThan(0)
		expect(box.h).toBeGreaterThan(0)
		const resized = fitTo(el, box)
		expect(resized.chart).toBe(el.chart)
		expect(chartFit(resized.w, resized.h).scale).toBeGreaterThan(0)
	})
})

describe('copying and moving a chart', () => {
	test('clipboard round trip gives a new id and the same chart', () => {
		const el = chartEl('c', 10, 10, { ...defaultChart(), title: 'Costs', data: { table: 'costs' } })
		const pasted = fromClipboard(toClipboard([el]))!
		const [copy] = copies(pasted, 20, 20, seeded())
		expect(copy.id).not.toBe('c')
		expect(copy).toMatchObject({ type: 'chart', x: 30, y: 30, w: 300, h: 200 })
		expect(copy.chart).toEqual(el.chart)
	})

	test('moving keeps the same definition object (so its data is not read again)', () => {
		const el = chartEl('c')
		const [moved] = moveBy([el], new Set(['c']), 5, 5) as ChartElement[]
		expect(moved.x).toBe(5)
		expect(moved.chart).toBe(el.chart)
	})
})

describe('merging a chart edited on two devices', () => {
	const base: Drawing = { version: 1, elements: [chartEl('c', 0, 0, { type: 'column', title: 'Chart', data: { rows: [['A', 1]] } })] }
	const edit = (change: (el: ChartElement) => ChartElement): Drawing => ({ ...base, elements: [change(base.elements[0] as ChartElement)] })

	test('different keys of the chart both survive', () => {
		const ours = edit((el) => ({ ...el, chart: { ...el.chart, title: 'Spending' } }))
		const theirs = edit((el) => ({ ...el, chart: { ...el.chart, type: 'line' } }))
		const merged = mergeDrawings(base, ours, theirs)
		expect(merged.conflicts).toEqual([])
		expect((merged.drawing.elements[0] as ChartElement).chart).toEqual({ type: 'line', title: 'Spending', data: { rows: [['A', 1]] } })
	})

	test('the chart and the box change on different sides: both survive', () => {
		const ours = edit((el) => ({ ...el, x: 40 }))
		const theirs = edit((el) => ({ ...el, chart: { ...el.chart, stacked: true } }))
		const merged = mergeDrawings(base, ours, theirs).drawing.elements[0] as ChartElement
		expect(merged.x).toBe(40)
		expect(merged.chart.stacked).toBe(true)
	})

	test('a key removed on one side and untouched on the other is removed', () => {
		const ours = edit((el) => ({ ...el, chart: { type: el.chart.type, data: el.chart.data } }))
		const theirs = edit((el) => ({ ...el, chart: { ...el.chart, legend: 'none' } }))
		const merged = mergeDrawings(base, ours, theirs)
		expect((merged.drawing.elements[0] as ChartElement).chart).toEqual({ type: 'column', data: { rows: [['A', 1]] }, legend: 'none' })
		expect(merged.conflicts).toEqual([])
	})

	test('the same key changed differently keeps ours and is reported', () => {
		const ours = edit((el) => ({ ...el, chart: { ...el.chart, title: 'Ours' } }))
		const theirs = edit((el) => ({ ...el, chart: { ...el.chart, title: 'Theirs', type: 'pie' } }))
		const merged = mergeDrawings(base, ours, theirs)
		expect(merged.conflicts).toEqual(['c'])
		expect((merged.drawing.elements[0] as ChartElement).chart).toMatchObject({ title: 'Ours', type: 'pie' })
	})

	test('other fields are still merged whole (a line label is not merged key by key)', () => {
		const lineBase: DrawingElement = { id: 'r', type: 'rectangle', x: 0, y: 0, w: 1, h: 1, bind: { x: '$a' } }
		const merged = mergeDrawings(
			{ version: 1, elements: [lineBase] },
			{ version: 1, elements: [{ ...lineBase, bind: { x: '$a', y: '$b' } }] },
			{ version: 1, elements: [{ ...lineBase, bind: { x: '$c' } }] }
		)
		expect(merged.conflicts).toEqual(['r'])
		expect(merged.drawing.elements[0].bind).toEqual({ x: '$a', y: '$b' })
	})
})

describe('the text section', () => {
	test("lists each chart's title and description, in reading order with the texts", () => {
		const drawing: Drawing = {
			version: 1,
			elements: [
				{ id: 't', type: 'text', x: 0, y: 300, w: 100, h: 20, text: 'Below' },
				chartEl('c', 0, 0, { ...defaultChart(), title: 'Spending', description: 'Rent and food by month' }),
				chartEl('d', 0, 600, { type: 'pie', data: { rows: [] } })
			]
		}
		expect(sectionTexts(drawing)).toEqual(['Spending\nRent and food by month', 'Below'])
		expect(textSection(drawing)).toContain('Spending\nRent and food by month\n\nBelow')
	})

	test('a drawing note written with a chart keeps the chart and lists its title', () => {
		const drawing: Drawing = { version: 1, elements: [chartEl('c', 0, 0, { ...defaultChart(), title: '# Not a heading' })] }
		const text = writeDrawingNote(newDrawingNote(), drawing)
		expect(readDrawingNote(text).drawing.elements).toEqual(drawing.elements)
		expect(text).toContain('\\# Not a heading')
	})
})

describe('data', () => {
	test('typed rows resolve without a note; tables and ranges say why they cannot', () => {
		const rows = chartData(defaultChart(), null)
		expect('table' in rows && rows.table.rows[1]).toEqual(['A', 3])
		expect(chartData({ type: 'bar', data: { table: 'costs' } }, null)).toHaveProperty('error')
		expect(chartData({ type: 'bar', data: { range: '{{Budget:A1:B3}}' } }, null)).toHaveProperty('error')
	})

	test("a definition this version can't read is an error, not a crash", () => {
		expect(chartData({ type: 'radar', data: { cube: 1 } }, null)).toHaveProperty('error')
		expect(chartData(null, null)).toHaveProperty('error')
	})

	test('a table of the same note, by its block id', () => {
		const noteText = 'Intro\n\n| Item | Cost |\n| --- | --- |\n| Rent | 900 |\n| Food | 300 |\n^costs\n'
		const definition: ChartDefinition = { type: 'bar', data: { table: 'costs' } }
		const data = chartData(definition, { position: 0, noteText })
		expect('table' in data && data.table.rows).toEqual([['Item', 'Cost'], ['Rent', 900], ['Food', 300]])
		expect(chartEditorChoices(definition, data, noteText)).toEqual({ columns: ['A: Item', 'B: Cost'], numeric: [1], tables: ['costs'] })
	})
})

describe('pasting a spreadsheet chart', () => {
	test('an embed of a note part is read; other text is not', () => {
		expect(parseChartEmbed(' ![[Budget#Spending]] ')).toEqual({ note: 'Budget', name: 'Spending' })
		expect(parseChartEmbed('![[Folder/Budget#My chart|alias]]')).toEqual({ note: 'Folder/Budget', name: 'My chart' })
		for (const text of ['![[Budget]]', '[[Budget#Spending]]', 'see ![[Budget#Spending]]', '![[Budget#^block]]', '![[Budget#a#b]]']) expect(parseChartEmbed(text)).toBeNull()
	})

	/** A spreadsheet with two sheets and a chart on the second. */
	function budget(): Spreadsheet {
		const sheet = emptySpreadsheet()
		sheet.sheets.push({ sheet: 's2', name: 'Year 2', order: 1 })
		sheet.charts.push({
			chart: 'spending',
			sheet: 's2',
			anchor: { cell: 'E2', dx: 0, dy: 0, width: 480, height: 300 },
			definition: { type: 'bar', title: 'Spending', data: { range: 'A1:C12' }, x: 0 }
		})
		return sheet
	}

	test("by id or title: the same chart, reading that sheet's range from the drawing, at its size", () => {
		for (const name of ['spending', ' SPENDING ']) {
			expect(sheetChartDefinition(budget(), name, 'Budget')).toEqual({
				definition: { type: 'bar', title: 'Spending', data: { range: "{{Budget:'Year 2'!A1:C12}}" }, x: 0 },
				w: 480,
				h: 300
			})
		}
	})

	test('a range that names its sheet keeps it; a simple sheet name needs no quotes', () => {
		const sheet = budget()
		sheet.charts[0].definition = { type: 'line', data: { range: "'Other one'!B2:B9" } }
		expect(sheetChartDefinition(sheet, 'spending', 'Budget')?.definition.data).toEqual({ range: "{{Budget:'Other one'!B2:B9}}" })
		sheet.sheets[1].name = 'Data'
		sheet.charts[0].definition = { type: 'line', data: { range: 'B2:B9' } }
		expect(sheetChartDefinition(sheet, 'spending', 'Budget')?.definition.data).toEqual({ range: '{{Budget:Data!B2:B9}}' })
	})

	test('a chart named apart from its title answers to its name, as its embed does', () => {
		const sheet = budget()
		sheet.charts[0] = { ...sheet.charts[0], chart: 'c7', name: 'Costs by month' }
		expect(sheetChartDefinition(sheet, 'costs by month', 'Budget')?.definition.title).toBe('Spending')
		// A named chart doesn't answer to its title (its embed wouldn't either).
		expect(sheetChartDefinition(sheet, 'spending', 'Budget')).toBeNull()
	})

	test('no such chart: nothing (the link is pasted as text)', () => {
		expect(sheetChartDefinition(budget(), 'income', 'Budget')).toBeNull()
		expect(sheetChartDefinition(emptySpreadsheet(), 'spending', 'Budget')).toBeNull()
	})
})

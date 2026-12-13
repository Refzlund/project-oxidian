import { describe, expect, test } from 'bun:test'
import type { ChartDefinition } from '../charts/definition'
import { pieToElements, xychartToElements } from './mermaid-chart'
import { MermaidError, type DiagramConverter, type MeasureLabel, type MermaidResult } from './mermaid-common'
import type { BoxElement } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Runs a converter on code at the origin. */
const run = (convert: DiagramConverter, source: string, at = { x: 0, y: 0 }) => convert(source, at, measure, seeded(7))

/** The one element of a result, which must be a chart; its box and its definition. */
function chartOf(result: MermaidResult): { box: BoxElement; chart: ChartDefinition } {
	expect(result.elements).toHaveLength(1)
	const box = result.elements[0] as BoxElement
	expect(box.type).toBe('chart')
	return { box, chart: box.chart! }
}

/** A chart definition's written rows. */
const rowsOf = (chart: ChartDefinition) => (chart.data as { rows: (string | number | null)[][] }).rows

describe('pie', () => {
	test('the docs’ first example: a pie of the slices in order, its title on the header line', () => {
		const result = run(
			pieToElements,
			`pie title Pets adopted by volunteers
    "Dogs" : 386
    "Cats" : 85
    "Rats" : 15`
		)
		const { box, chart } = chartOf(result)
		expect(chart.type).toBe('pie')
		expect(chart.title).toBe('Pets adopted by volunteers')
		expect(rowsOf(chart)).toEqual([
			['Label', 'Value'],
			['Dogs', 386],
			['Cats', 85],
			['Rats', 15]
		])
		expect(chart.legend).toBe('right')
		expect(chart.labels).toBeUndefined()
		expect(box.w).toBeGreaterThanOrEqual(360)
		expect(box.h).toBeGreaterThanOrEqual(240)
		expect(result.warnings).toEqual([])
	})

	test('the docs’ configured example: showData writes the values, donutHole makes a doughnut, the title on its own line', () => {
		const result = run(
			pieToElements,
			`---
config:
  pie:
    textPosition: 0.5
    donutHole: 0.2
    highlightSlice: Potassium
  themeVariables:
    pieOuterStrokeWidth: "5px"
---
pie showData
    title Key elements in Product X
    "Calcium" : 42.96
    "Potassium" : 50.05
    "Magnesium" : 10.01
    "Iron" :  5`
		)
		const { chart } = chartOf(result)
		expect(chart.type).toBe('doughnut')
		expect(chart.labels).toBe(true)
		expect(chart.title).toBe('Key elements in Product X')
		expect(rowsOf(chart).slice(1)).toEqual([
			['Calcium', 42.96],
			['Potassium', 50.05],
			['Magnesium', 10.01],
			['Iron', 5]
		])
	})

	test('goes where it is pasted', () => {
		const { box } = chartOf(run(pieToElements, 'pie\n"A" : 1', { x: 100, y: -40 }))
		expect([box.x, box.y]).toEqual([100, -40])
	})

	test('single quotes, escapes, a repeated label (its first value kept) and a trailing comment', () => {
		const result = run(pieToElements, `pie
			'It\\'s' : 2 %% a note
			"A" : 1
			"A" : 9`)
		expect(rowsOf(chartOf(result).chart).slice(1)).toEqual([
			["It's", 2],
			['A', 1]
		])
		expect(result.warnings).toEqual(['A pie slice named twice kept its first value, as in Mermaid.'])
	})

	test('accessibility text becomes the chart’s description; the front matter’s title is used when the code has none', () => {
		const { chart } = chartOf(
			run(pieToElements, `---
title: From the settings
---
pie
	accTitle: Pets
	accDescr {
		How many of each
		were adopted
	}
	"Dogs" : 3`)
		)
		expect(chart.title).toBe('From the settings')
		expect(chart.description).toBe('How many of each were adopted')
	})

	test('a legend position the canvas has is kept; one it hasn’t is warned about', () => {
		const top = run(pieToElements, '---\nconfig:\n  pie:\n    legendPosition: top\n---\npie\n"A" : 1')
		expect(chartOf(top).chart.legend).toBe('top')
		const left = run(pieToElements, '---\nconfig:\n  pie:\n    legendPosition: left\n---\npie\n"A" : 1')
		expect(chartOf(left).chart.legend).toBe('right')
		expect(left.warnings).toEqual(['The legend was put on the right: a canvas chart can’t put it on the left.'])
	})

	test('many slices make the chart taller, so the legend fits', () => {
		const code = ['pie', ...Array.from({ length: 16 }, (_, i) => `"S${i}" : ${i + 1}`)].join('\n')
		expect(chartOf(run(pieToElements, code)).box.h).toBeGreaterThan(16 * 24)
	})

	test('a line that can’t be read is skipped with a warning', () => {
		const result = run(pieToElements, 'pie\n"A" : 1\nDogs : 3')
		expect(rowsOf(chartOf(result).chart)).toHaveLength(2)
		expect(result.warnings).toEqual(['A line that couldn’t be read was skipped: "Dogs : 3".'])
	})

	test('a negative slice, no slices at all, or another diagram’s code is an error', () => {
		expect(() => run(pieToElements, 'pie\n"A" : 1\n"B" : -2')).toThrow('A pie slice can’t be negative, and “B” is -2.')
		expect(() => run(pieToElements, 'pie title Nothing')).toThrow('This pie chart has no slices to draw.')
		expect(() => run(pieToElements, 'flowchart\nA-->B')).toThrow(MermaidError)
	})
})

describe('xychart', () => {
	const sales = `xychart
    title "Sales Revenue"
    x-axis [jan, feb, mar, apr, may, jun, jul, aug, sep, oct, nov, dec]
    y-axis "Revenue (in $)" 4000 --> 11000
    bar [5000, 6000, 7500, 8200, 9500, 10500, 11000, 10200, 9200, 8500, 7000, 6000]
    line [5000, 6000, 7500, 8200, 9500, 10500, 11000, 10200, 9200, 8500, 7000, 6000]`

	test('the docs’ first example: a combined chart, the categories as rows, the bar as columns and the line as a line', () => {
		const result = run(xychartToElements, sales)
		const { box, chart } = chartOf(result)
		expect(chart.type).toBe('combo')
		expect(chart.title).toBe('Sales Revenue')
		expect(chart.axes).toEqual({ y: 'Revenue (in $)' })
		const rows = rowsOf(chart)
		expect(rows[0]).toEqual(['', 'Bar 1', 'Line 1'])
		expect(rows[1]).toEqual(['jan', 5000, 5000])
		expect(rows.map((row) => row[0]).slice(1)).toEqual(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'])
		expect(chart.series).toEqual([
			{ column: 1, name: 'Bar 1', as: 'column' },
			{ column: 2, name: 'Line 1', as: 'line' }
		])
		// Neither plot is named, so Mermaid shows no legend.
		expect(chart.legend).toBe('none')
		expect(box.w).toBeGreaterThan(360)
		expect(result.warnings).toEqual(['The y-axis range (4000 to 11000) was left to the chart, which fits its axis to the values.'])
	})

	test('the docs’ legend example: named lines in a line chart with a legend (xychart-beta)', () => {
		const { chart } = chartOf(
			run(
				xychartToElements,
				`xychart-beta
  title "An Example Chart"
  x-axis ["90d", "60d", "30d", "7d", "1d", "Current"]
  y-axis "Seconds" 0 --> 198.2
  line "avg" [48.1, 41.5, 45.7, 72.8, 67.7, 59.9]
  line "p50" [38.2, 36.8, 39.7, 54.5, 49.0, 38.4]
  line "p95" [112.2, 75.3, 103.0, 177.0, 180.2, 109.4]`
			)
		)
		expect(chart.type).toBe('line')
		expect(chart.legend).toBe('bottom')
		expect(chart.series!.map((s) => s.name)).toEqual(['avg', 'p50', 'p95'])
		expect(chart.series!.every((s) => s.as === undefined)).toBe(true)
		expect(rowsOf(chart)[6]).toEqual(['Current', 59.9, 38.4, 109.4])
	})

	test('horizontal bars make a bar chart; categories with spaces and an axis title are kept', () => {
		const { box, chart } = chartOf(
			run(
				xychartToElements,
				`xychart horizontal
    title "Genres in top 100 book survey of 2025"
    x-axis Genre [comedy, romance, mystery, crime, "non fiction", other]
    y-axis "Number of Books"
    bar [12,2,20,25,17,24]`
			)
		)
		expect(chart.type).toBe('bar')
		expect(chart.axes).toEqual({ x: 'Genre', y: 'Number of Books' })
		expect(rowsOf(chart)[5]).toEqual(['non fiction', 17])
		expect(box.h).toBeGreaterThanOrEqual(240)
	})

	test('the docs’ palette example: colours from plotColorPalette, plots in the order written, a comma-less title', () => {
		const result = run(
			xychartToElements,
			`---
config:
  themeVariables:
    xyChart:
      plotColorPalette: '#000000, #0000FF, #00FF00, #FF0000'
---
xychart
title "Different Colors in xyChart"
x-axis "categoriesX" ["Category 1", "Category 2", "Category 3", "Category 4"]
y-axis "valuesY" 0 --> 50
%% Black line
line [10,20,30,40]
%% Blue bar
bar [20,30,25,35]
%% Green bar
bar [15,25,20,30]
%% Red line
line [5,15,25,35]`
		)
		const { chart } = chartOf(result)
		expect(chart.type).toBe('combo')
		expect(chart.series!.map((s) => [s.name, s.color, s.as])).toEqual([
			['Line 1', '#000000', 'line'],
			['Bar 1', '#0000ff', 'column'],
			['Bar 2', '#00ff00', 'column'],
			['Line 2', '#ff0000', 'line']
		])
		expect(rowsOf(chart)[0]).toEqual(['categoriesX', 'Line 1', 'Bar 1', 'Bar 2', 'Line 2'])
		expect(chart.axes).toEqual({ x: 'categoriesX', y: 'valuesY' })
	})

	test('showDataLabel writes each value; point labels on a line are left out with a warning', () => {
		const result = run(
			xychartToElements,
			`---
config:
    xyChart:
        showDataLabel: true
---
xychart
    title "Quarterly Performance"
    x-axis [Q1, Q2, Q3, Q4]
    y-axis "Revenue ($M)" 0 --> 100
    line [25 "Launch", 45, 72, 90 "Target Hit"]`
		)
		const { chart } = chartOf(result)
		expect(chart.labels).toBe(true)
		expect(rowsOf(chart).slice(1)).toEqual([
			['Q1', 25],
			['Q2', 45],
			['Q3', 72],
			['Q4', 90]
		])
		expect(result.warnings).toContain('Labels on single points of a line were left out.')
	})

	test('the simplest example: without an x-axis the points are numbered 1 to n', () => {
		const result = run(xychartToElements, 'xychart\n    line [+1.3, .6, 2.4, -.34]')
		expect(rowsOf(chartOf(result).chart)).toEqual([
			['', 'Line 1'],
			['1', 1.3],
			['2', 0.6],
			['3', 2.4],
			['4', -0.34]
		])
		expect(result.warnings).toEqual([])
	})

	test('a numeric x range spreads each plot’s points evenly over it, as Mermaid does', () => {
		const { chart } = chartOf(run(xychartToElements, 'xychart\n x-axis "Time" 0 --> 100\n bar [1, 2, 3, 4, 5]\n line [10, 20, 30]'))
		expect(rowsOf(chart)).toEqual([
			['Time', 'Bar 1', 'Line 1'],
			['0', 1, 10],
			['25', 2, null],
			['50', 3, 20],
			['75', 4, null],
			['100', 5, 30]
		])
	})

	test('values past the last category are left out; missing ones are gaps', () => {
		const result = run(xychartToElements, 'xychart\n x-axis [a, b]\n bar [1, 2, 3]\n line [4]')
		expect(rowsOf(chartOf(result).chart).slice(1)).toEqual([
			['a', 1, 4],
			['b', 2, null]
		])
		expect(result.warnings).toEqual(['Values beyond the last x-axis category were left out, as in Mermaid.'])
	})

	test('statements split by ;, keywords in any case', () => {
		const { chart } = chartOf(run(xychartToElements, 'XYCHART; TITLE Sales  2024; X-AXIS [a, b]; BAR "Sold" [1, 2]'))
		expect(chart.title).toBe('Sales 2024')
		expect(chart.type).toBe('column')
		expect(chart.series![0].name).toBe('Sold')
	})

	test('a horizontal chart with lines is drawn upright, with a warning', () => {
		const result = run(xychartToElements, 'xychart horizontal\n bar [1, 2]\n line [2, 3]')
		expect(chartOf(result).chart.type).toBe('combo')
		expect(result.warnings).toEqual(['A horizontal XY chart with lines was drawn upright: only the canvas’s bar charts lie on their side.'])
	})

	test('lines that can’t be read are skipped; no plots, or another diagram, is an error', () => {
		const result = run(xychartToElements, 'xychart\n y-axis [a, b]\n bar [1, x]\n frobnicate\n line [1, 2]')
		expect(chartOf(result).chart.type).toBe('line')
		expect(result.warnings).toEqual([
			'A line that couldn’t be read was skipped: "y-axis [a, b]".',
			'A line that couldn’t be read was skipped: "bar [1, x]".',
			'A line that couldn’t be read was skipped: "frobnicate".'
		])
		expect(() => run(xychartToElements, 'xychart\n title "Empty"\n x-axis [a]')).toThrow('This XY chart has no bars or lines to draw.')
		expect(() => run(xychartToElements, 'pie\n"A" : 1')).toThrow(MermaidError)
	})
})

import { describe, expect, test } from 'bun:test'
import { chartBlock, chartBlockSize, compactJson, findChartBlocks, locateChartBlock, parseChartSource, serializeChart } from './block-source'
import { defaultChart, type ChartDefinition } from './definition'

const full: ChartDefinition = {
	type: 'combo',
	data: { rows: [['Month', 'Rent', 'Food'], ['Jan', '{{$rent}}', 300], ['Feb', 950, null]] },
	description: 'Rent and food by month',
	title: 'Spending',
	headers: true,
	x: 0,
	series: [{ column: 1, color: 'accent', as: 'column' }, { column: 2, name: 'Groceries' }],
	stacked: false,
	legend: 'right',
	axes: { x: 'Month', y: 'DKK' },
	labels: true,
	height: 240,
	custom: { kept: [1, 2] }
}

/** Reads a block's text, failing the test when it can't be read. */
function definitionOf(source: string): ChartDefinition {
	const parsed = parseChartSource(source)
	if ('error' in parsed) throw new Error(parsed.error)
	return parsed.definition
}

describe('serializeChart', () => {
	test('round-trips every field, unknown ones included', () => {
		expect(definitionOf(serializeChart(full))).toEqual(full)
		expect(definitionOf(serializeChart(defaultChart()))).toEqual(defaultChart())
		for (const data of [{ range: '{{Budget:A1:C4}}' }, { table: 'costs' }, { rows: [] }]) {
			const chart: ChartDefinition = { type: 'pie', data }
			expect(definitionOf(serializeChart(chart))).toEqual(chart)
		}
	})

	test('is stable: writing what it read gives the same text', () => {
		const once = serializeChart(full)
		expect(serializeChart(definitionOf(once))).toBe(once)
	})

	test('puts the title and description first, and each typed row and series on its own line', () => {
		const lines = serializeChart(full).split('\n')
		expect(lines[1]).toBe('\t"title": "Spending",')
		expect(lines[2]).toBe('\t"description": "Rent and food by month",')
		expect(lines[3]).toBe('\t"type": "combo",')
		expect(lines).toContain('\t"data": {"rows": [')
		expect(lines).toContain('\t\t["Jan", "{{$rent}}", 300],')
		expect(lines).toContain('\t\t{"column": 2, "name": "Groceries"}')
		expect(lines.at(-2)).toBe('\t"custom": {"kept": [1, 2]}')
	})

	test('leaves out undefined fields', () => {
		const text = serializeChart({ type: 'line', data: { table: 'x' }, title: undefined })
		expect(text).not.toContain('title')
	})

	test('never writes a backtick, so a title cannot close the code fence', () => {
		const chart: ChartDefinition = { type: 'bar', title: 'a ``` b \\`', data: { rows: [['`x`', 1]] } }
		const block = chartBlock(chart)
		expect(block.slice(3, -3)).not.toContain('`')
		expect(definitionOf(serializeChart(chart))).toEqual(chart)
	})

	test('compactJson spaces objects and arrays like prose', () => {
		expect(compactJson({ a: [1, 'b', null], c: undefined })).toBe('{"a": [1, "b", null]}')
	})
})

describe('parseChartSource', () => {
	test('an empty block is the default chart', () => {
		expect(definitionOf('  \n')).toEqual(defaultChart())
	})

	test('says why a block cannot be read', () => {
		expect(parseChartSource('{"type": ')).toHaveProperty('error')
		expect((parseChartSource('[1]') as { error: string }).error).toContain('one JSON object')
		expect((parseChartSource('{"type":"radar","data":{"rows":[]}}') as { error: string }).error).toContain('Unknown chart type "radar"')
		expect((parseChartSource('{"type":"line"}') as { error: string }).error).toContain('no "data"')
	})
})

describe('finding chart blocks', () => {
	const note = ['---', 'a: 1', '---', 'Text', '```oxidian-chart', '{"type":"line","data":{"table":"t"}}', '```', '', '> ```oxidian-chart', '> {}', '> ```', '', '~~~oxidian-chart', '', '~~~', '```js', '```oxidian-chart', '```'].join('\n')

	test('finds top-level blocks only, with their text', () => {
		const blocks = findChartBlocks(note)
		expect(blocks).toHaveLength(2)
		expect(blocks[0].source).toBe('{"type":"line","data":{"table":"t"}}')
		expect(note.slice(blocks[0].from, blocks[0].to)).toBe('```oxidian-chart\n{"type":"line","data":{"table":"t"}}\n```')
		expect(blocks[1].source).toBe('')
		expect(blocks.every((b) => b.closed)).toBe(true)
	})

	test('an unclosed block runs to the end and is marked so', () => {
		const blocks = findChartBlocks('```oxidian-chart\n{}')
		expect(blocks).toEqual([{ from: 0, to: 19, source: '{}', contentFrom: 17, closed: false }])
	})

	test('locates a block by its text, the nearest when it is there twice', () => {
		const twice = '```oxidian-chart\n{}\n```\n\n```oxidian-chart\n{}\n```'
		expect(locateChartBlock(twice, '{}')).toBeNull()
		expect(locateChartBlock(twice, '{}', 30)?.from).toBe(25)
		expect(locateChartBlock(twice, '{}', 0)?.from).toBe(0)
		expect(locateChartBlock(twice, '{"x":1}', 0)).toBeNull()
	})
})

describe('chartBlockSize', () => {
	const chart = defaultChart()

	test('is 300 px tall at full width by default, or the height it was given', () => {
		expect(chartBlockSize(chart, 700)).toEqual({ width: 700, height: 300 })
		expect(chartBlockSize({ ...chart, height: 420 }, 600)).toEqual({ width: 600, height: 420 })
	})

	test('ignores heights out of range', () => {
		expect(chartBlockSize({ ...chart, height: 5 }, 800).height).toBe(300)
		expect(chartBlockSize({ ...chart, height: '200' }, 800).height).toBe(300)
	})

	test('keeps its shape when narrow, down to a floor', () => {
		expect(chartBlockSize(chart, 300)).toEqual({ width: 300, height: 150 })
		expect(chartBlockSize(chart, 100).height).toBe(140)
		expect(chartBlockSize({ ...chart, height: 100 }, 100).height).toBe(100)
	})
})

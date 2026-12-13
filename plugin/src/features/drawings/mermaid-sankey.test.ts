import { describe, expect, test } from 'bun:test'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { sankeyToElements } from './mermaid-sankey'
import { type BoxElement, isBox, isPath, type PathElement } from './model'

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

const convert = (source: string, at = { x: 0, y: 0 }) => sankeyToElements(source, at, measure, seeded(7))
const shapesOf = (result: MermaidResult) => result.elements.filter((el): el is BoxElement => isBox(el) && el.type !== 'frame')
const linesOf = (result: MermaidResult) => result.elements.filter(isPath)
const overlaps = (a: BoxElement, b: BoxElement) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** The node box whose label starts with `name` (its first line). */
function node(result: MermaidResult, name: string): BoxElement {
	const found = shapesOf(result).filter((el) => el.text?.split('\n')[0] === name)
	if (found.length !== 1) throw new Error(`expected one node named ${JSON.stringify(name)}, found ${found.length}`)
	return found[0]
}

/** The flow arrow from node `from` to node `to`. */
function flow(result: MermaidResult, from: string, to: string): PathElement {
	const source = node(result, from)
	const target = node(result, to)
	const found = linesOf(result).filter((line) => line.start?.id === source.id && line.end?.id === target.id)
	if (found.length !== 1) throw new Error(`expected one flow ${from} → ${to}, found ${found.length}`)
	return found[0]
}

/** The example from Mermaid's sankey page (its first block, shortened to the electricity part). */
const energy = `---
config:
  sankey:
    showValues: false
---
sankey

%% source,target,value
Electricity grid,Over generation / exports,104.453
Electricity grid,Heating and cooling - homes,113.726
Electricity grid,H2 conversion,27.14
H2 conversion,H2,20.897
H2 conversion,Losses,6.242
H2,Road transport,20.897
Wind,Electricity grid,289.366
Solar PV,Electricity grid,59.901`

describe('sankey diagrams', () => {
	test('each node is a box labelled with its name and total; each flow an attached arrow labelled with its value', () => {
		const result = convert(energy)
		expect(shapesOf(result).map((el) => el.text).sort()).toEqual(
			[
				'Electricity grid\n349.267',
				'Over generation / exports\n104.453',
				'Heating and cooling - homes\n113.726',
				'H2 conversion\n27.14',
				'H2\n20.897',
				'Losses\n6.242',
				'Road transport\n20.897',
				'Wind\n289.366',
				'Solar PV\n59.901'
			].sort()
		)
		const wind = flow(result, 'Wind', 'Electricity grid')
		expect(wind.type).toBe('arrow')
		expect(wind.endHead).toBe('arrow')
		expect(wind.text).toBe('289.366')
		expect(flow(result, 'H2 conversion', 'Losses').text).toBe('6.242')
		expect(linesOf(result)).toHaveLength(8)
	})

	test('a flow’s width follows its value: the largest is 24 pixels, the smallest at least 1', () => {
		const result = convert(energy)
		expect(flow(result, 'Wind', 'Electricity grid').strokeWidth).toBe(24)
		expect(flow(result, 'Electricity grid', 'Over generation / exports').strokeWidth).toBe(Math.round((104.453 / 289.366) * 24))
		expect(flow(result, 'H2 conversion', 'Losses').strokeWidth).toBe(1)
	})

	test('the diagram flows left to right, sources before targets, and no boxes overlap', () => {
		const result = convert(energy)
		expect(node(result, 'Wind').x + node(result, 'Wind').w).toBeLessThan(node(result, 'Electricity grid').x)
		expect(node(result, 'Electricity grid').x + node(result, 'Electricity grid').w).toBeLessThan(node(result, 'H2 conversion').x)
		expect(node(result, 'H2 conversion').x).toBeLessThan(node(result, 'H2').x)
		const shapes = shapesOf(result)
		for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) expect(overlaps(shapes[i], shapes[j])).toBe(false)
	})

	test('shapes come before arrows, everything placed from `at`', () => {
		const result = convert(energy, { x: 500, y: 300 })
		const firstLine = result.elements.findIndex(isPath)
		expect(result.elements.slice(firstLine).every(isPath)).toBe(true)
		expect(Math.min(...shapesOf(result).map((el) => el.x))).toBeGreaterThanOrEqual(500)
		expect(Math.min(...shapesOf(result).map((el) => el.y))).toBeGreaterThanOrEqual(300)
	})

	test('says flows are drawn as arrows of matching width', () => {
		expect(convert(energy).warnings).toEqual(['Flows were drawn as arrows whose width follows their value (1 to 24 pixels), not as bands.'])
	})

	test('quoted names may hold commas and doubled quotes; blank lines between rows are fine; sankey-beta works', () => {
		const result = convert(`sankey-beta

Pumped heat,"Heating and cooling, ""homes""",193.026

Pumped heat,"Heating and cooling, ""commercial""",70.672`)
		expect(node(result, 'Pumped heat').text).toBe('Pumped heat\n263.698')
		expect(flow(result, 'Pumped heat', 'Heating and cooling, "homes"').text).toBe('193.026')
		expect(flow(result, 'Pumped heat', 'Heating and cooling, "commercial"').text).toBe('70.672')
	})

	test('rows naming the same source and target add up into one flow', () => {
		const result = convert('sankey\nA,B,1.5\nA,B,2\nB,C,3.5')
		expect(flow(result, 'A', 'B').text).toBe('3.5')
		expect(linesOf(result)).toHaveLength(2)
	})

	test('names are shown as written, not as Markdown', () => {
		const result = convert('sankey\n*Coal*,Power_plant,5')
		expect(shapesOf(result).map((el) => el.text)).toContain('\\*Coal\\*\n5')
	})

	test('a row without three fields is skipped, and a value that isn’t a number is drawn as 0', () => {
		const result = convert('sankey\nA,B,10\nA,B\nB,C,lots')
		expect(result.warnings).toContain('A line that couldn’t be read was skipped: "A,B".')
		expect(result.warnings).toContain('A flow whose value isn’t a number of 0 or more was drawn as 0.')
		expect(flow(result, 'B', 'C').text).toBe('0')
		expect(flow(result, 'B', 'C').strokeWidth).toBe(1)
	})

	test('code with no flows, or that isn’t a sankey, is refused', () => {
		expect(() => convert('sankey\n')).toThrow(MermaidError)
		expect(() => convert('sankey\n%% nothing yet')).toThrow('This sankey diagram has no flows to draw.')
		expect(() => convert('pie\n"A": 1')).toThrow(MermaidError)
	})
})

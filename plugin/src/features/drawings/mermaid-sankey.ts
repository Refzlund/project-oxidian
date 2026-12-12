/*
	──────────────────────────────
	  Mermaid sankey diagrams to shapes
	──────────────────────────────
	Reads `sankey` / `sankey-beta` code (CSV rows `source,target,value`) into a `Graph` flowing left to
	right: a box for each node, labelled with its name and its total, and an attached arrow for each
	flow, as wide as its share of the largest flow and labelled with its value.

	→ NOTE: the canvas has no bands, so a flow is an arrow whose line width follows its value (1 to 24
	  pixels), and the warnings say so. Rows naming the same source and target are added into one flow.
	→ NOTE: front-matter settings (`showValues`, `nodeColors`, `linkColor`, alignment) are left out with
	  the front matter itself; node totals are always shown.
	→ GOTCHA: rows are read as CSV over the whole body, not by `statementsOf`: a `;` is text in a sankey
	  name, and a quoted field may hold commas, `""` (a quote) and line breaks.
*/

import type { Point } from './geometry'
import { MermaidError, plainLabel, quoteOf, unwrappedLines, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { graphToElements, newGraph, noteNode, type Graph } from './mermaid-graph'

/** A sankey's first line. */
const sankeyHeader = /^sankey(?:-beta)?$/i

/** The thinnest and thickest a flow's arrow is drawn, in pixels. */
const thinnest = 1
const thickest = 24

/** What to tell the person when there are no flows. */
const emptyMessage = 'This sankey diagram has no flows to draw.'

/** One CSV row as read: its fields, and the text it came from (for warnings). */
interface CsvRow {
	/** The fields, unquoted (`""` read as `"`), not yet trimmed. */
	fields: string[]
	/** The row as written, for a warning about it. */
	written: string
}

/** One flow from a source node to a target node. */
interface Flow {
	source: string
	target: string
	/** How much flows: 0 or more. */
	value: number
}

/**
 * The CSV rows of a sankey's body: fields split at commas outside quotes, rows at line ends outside
 * quotes; blank rows are skipped. A quoted field may hold commas, line breaks and `""` (a quote).
 * @param body - The code after the header line.
 */
function csvRows(body: string): CsvRow[] {
	const rows: CsvRow[] = []
	let fields: string[] = []
	let field = ''
	let quoted = false
	let start = 0
	const endRow = (end: number) => {
		fields.push(field)
		const written = body.slice(start, end).trim()
		if (written) rows.push({ fields, written })
		fields = []
		field = ''
		start = end + 1
	}
	for (let i = 0; i < body.length; i++) {
		const c = body[i]
		if (quoted) {
			// A doubled quote inside quotes is one quote; a single one closes the field.
			if (c === '"' && body[i + 1] === '"') {
				field += '"'
				i++
			} else if (c === '"') quoted = false
			else field += c
		} else if (c === '"') quoted = true
		else if (c === ',') {
			fields.push(field)
			field = ''
		} else if (c === '\n') endRow(i)
		else field += c
	}
	endRow(body.length)
	return rows
}

/**
 * Reads a sankey's flows, adding up rows with the same source and target.
 * @param warnings - Gets a sentence for each kind of row skipped or value read as 0.
 * @throws MermaidError when the code doesn't start with `sankey`.
 */
function readFlows(source: string, warnings: Set<string>): Flow[] {
	const lines = unwrappedLines(source).filter((line) => !line.trim().startsWith('%%'))
	const headerAt = lines.findIndex((line) => line.trim())
	if (headerAt < 0 || !sankeyHeader.test(lines[headerAt].trim())) throw new MermaidError('This doesn’t look like a Mermaid sankey diagram: it should start with “sankey”.')

	const byPair = new Map<string, Flow>()
	for (const row of csvRows(lines.slice(headerAt + 1).join('\n'))) {
		const [sourceName, targetName, valueText] = row.fields.map((field) => field.trim())
		if (row.fields.length !== 3 || !sourceName || !targetName) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(row.written)}.`)
			continue
		}
		let value = Number.parseFloat(valueText)
		if (!Number.isFinite(value) || value < 0) {
			warnings.add('A flow whose value isn’t a number of 0 or more was drawn as 0.')
			value = 0
		}
		const key = JSON.stringify([sourceName, targetName])
		const flow = byPair.get(key)
		if (flow) flow.value += value
		else byPair.set(key, { source: sourceName, target: targetName, value })
	}
	return [...byPair.values()]
}

/** A value as it's shown: at most three decimals, without the float noise sums pick up. */
function shownValue(value: number): string {
	return String(Math.round(value * 1000) / 1000)
}

/**
 * The graph of a sankey's flows, left to right: each node labelled with its name and its total (the
 * larger of what flows in and what flows out, as Mermaid shows it), each flow an arrow whose width
 * follows its value.
 */
function sankeyGraph(flows: Flow[]): Graph {
	const graph = newGraph('LR')
	const inflow = new Map<string, number>()
	const outflow = new Map<string, number>()
	for (const flow of flows) {
		outflow.set(flow.source, (outflow.get(flow.source) ?? 0) + flow.value)
		inflow.set(flow.target, (inflow.get(flow.target) ?? 0) + flow.value)
		// Nodes are noted in the order first named, so the layout keeps the order written.
		noteNode(graph, flow.source)
		noteNode(graph, flow.target)
	}
	for (const node of graph.nodes.values()) {
		const total = Math.max(inflow.get(node.id) ?? 0, outflow.get(node.id) ?? 0)
		node.text = `${plainLabel(node.id)}\n${shownValue(total)}`
	}

	const largest = Math.max(...flows.map((flow) => flow.value))
	for (const flow of flows) {
		const share = largest > 0 ? flow.value / largest : 0
		graph.edges.push({
			from: flow.source,
			to: flow.target,
			line: 'solid',
			startHead: 'none',
			endHead: 'arrow',
			length: 1,
			text: shownValue(flow.value),
			look: { strokeWidth: Math.max(thinnest, Math.round(share * thickest)) }
		})
	}
	return graph
}

/**
 * The canvas elements for Mermaid sankey code (`sankey` / `sankey-beta`): a box for each node (its name
 * and total) and an attached arrow for each flow, as wide as its value, laid out left to right.
 * @throws MermaidError when the code isn't a sankey diagram, or has no flows.
 * @example sankeyToElements('sankey\nCoal,Electricity,12.5', { x: 0, y: 0 }, measure, Math.random)
 */
export function sankeyToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const warnings = new Set<string>()
	const flows = readFlows(source, warnings)
	if (!flows.length) throw new MermaidError(emptyMessage)
	const graph = sankeyGraph(flows)
	for (const warning of warnings) graph.warnings.add(warning)
	graph.warnings.add(`Flows were drawn as arrows whose width follows their value (${thinnest} to ${thickest} pixels), not as bands.`)
	return graphToElements(graph, at, measure, random, emptyMessage)
}

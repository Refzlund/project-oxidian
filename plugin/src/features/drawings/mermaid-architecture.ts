/*
	──────────────────────────────
	 Mermaid architecture diagrams to shapes
	──────────────────────────────
	Reads `architecture-beta` / `architecture` code into a `Graph` (`mermaid-graph.ts`): a rounded box
	for each service, a small circle for each junction, a frame for each group (nested by `in`) and an
	attached line or arrow for each edge, laid out in layers.

	→ KEY: the sides an edge names (`db:R -- L:server`) steer the layout. The diagram flows left to right
	  when most sides are L or R, else top to bottom; an edge along the flow puts its two ends in
	  neighbouring layers, in the order its sides say, and an edge across the flow puts them side by
	  side in one layer (`length: 0`). The editor still attaches each end where it routes it, so an
	  arrow may not leave from the very side written.
	→ NOTE: icons are left out (a service shows its label, or its id when it has none), as are `align`
	  hints. An edge to a group's border (`{group}`) is attached to the service it names.
*/

import type { Point } from './geometry'
import { labelText, MermaidError, plainLabel, quoteOf, statementsOf, type MeasureLabel, type MermaidResult } from './mermaid-common'
import type { HeadType } from './model'
import { graphToElements, newGraph, noteGroup, noteNode, putInGroup, type FlowDirection, type Graph, type GraphEdge } from './mermaid-graph'

/** An id: letters, digits, `_` and `-`, not ending in `-`. */
const id = String.raw`\w(?:[-\w]*\w)?`
/** A label in brackets: quoted (may hold brackets, `\"` a quote) or not (no brackets). */
const bracketLabel = String.raw`\[(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\[\]\n]+)\]`

/** An architecture diagram's first line (the first statement may share it). */
const header = /^architecture(?:-beta)?(?![-\w])\s*(.*)$/s
/** `group id(icon)[Label] in parent`. */
const groupStatement = new RegExp(String.raw`^group\s+(${id})\s*(\([-\w:]+\))?\s*(${bracketLabel})?\s*(?:in\s+(${id}))?$`, 's')
/** `service id(icon)[Label] in group`, or with a text icon in quotes in place of `(icon)`. */
const serviceStatement = new RegExp(String.raw`^service\s+(${id})\s*(\([-\w:]+\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')?\s*(${bracketLabel})?\s*(?:in\s+(${id}))?$`, 's')
/** `junction id in group`. */
const junctionStatement = new RegExp(String.raw`^junction\s+(${id})(?:\s+in\s+(${id}))?$`)
/** `a{group}:R <-[label]-> L:b{group}`: ends, sides, heads and an optional label. */
const edgeStatement = new RegExp(
	String.raw`^(${id})(\{group\})?\s*:\s*([LRTB])\s*([<>])?\s*(?:--|-\s*(${bracketLabel})\s*-)\s*([<>])?\s*([LRTB])\s*:\s*(${id})(\{group\})?$`,
	's'
)

/** A side of a service or junction an edge meets. */
type Side = 'L' | 'R' | 'T' | 'B'

/** An edge as written, before it's fitted to the layout's flow. */
interface WrittenEdge {
	from: string
	fromSide: Side
	to: string
	toSide: Side
	/** Whether each end has an arrowhead (`<` / `>` beside the dashes). */
	fromHead: boolean
	toHead: boolean
	text?: string
}

/**
 * A bracketed label (`[Label]`, `["Label"]`) as written: its text (quotes off, `\"` read as `"`,
 * `<br>` as a new line), and whether it's a Markdown string (`"`…`"`), which is Markdown already.
 */
function labelParts(bracketed: string): { text: string; markdown: boolean } {
	const inner = bracketed.slice(1, -1).trim()
	if (/^"`[\s\S]*`"$/.test(inner)) return { text: labelText(inner), markdown: true }
	const quote = inner[0]
	const unquoted = (quote === '"' || quote === "'") && inner.endsWith(quote) && inner.length >= 2 ? inner.slice(1, -1).replace(/\\(.)/g, '$1') : inner
	return { text: labelText(unquoted), markdown: false }
}

/** A bracketed label as a shape shows it (Markdown): a Markdown string as it is, other text as written. */
function shapeLabel(bracketed: string): string {
	const { text, markdown } = labelParts(bracketed)
	return markdown ? text : plainLabel(text)
}

/** The flow that suits the sides edges name: left to right when most are L or R, else top to bottom. */
function flowOf(edges: WrittenEdge[]): FlowDirection {
	let across = 0
	let down = 0
	for (const edge of edges) {
		for (const side of [edge.fromSide, edge.toSide]) {
			if (side === 'L' || side === 'R') across++
			else down++
		}
	}
	return across > down ? 'LR' : 'TD'
}

/**
 * How an edge sits in a layered layout flowing `direction`: which end comes first and how many layers
 * apart they are. Along the flow, the end whose side faces the flow's way (`B` going down, `R` going
 * right) comes first, a layer before the other; across it, both go in one layer (`length` 0), the one
 * on the left (or top) first.
 * @returns Whether the edge is turned around for the layout, and the layers between its ends.
 */
function placementOf(edge: WrittenEdge, direction: FlowDirection): { reversed: boolean; length: number } {
	const vertical = direction === 'TD'
	// Sides that face the flow's way (from the first end), and against it.
	const [forward, backward] = vertical ? ['B', 'T'] : ['R', 'L']
	const [right, left] = vertical ? ['R', 'L'] : ['B', 'T']
	if (edge.fromSide === forward || edge.toSide === backward) return { reversed: false, length: 1 }
	if (edge.fromSide === backward || edge.toSide === forward) return { reversed: true, length: 1 }
	return { reversed: edge.fromSide === left || edge.toSide === right, length: 0 }
}

/** Reads an architecture diagram's code into a graph. */
function parseArchitecture(source: string): Graph {
	const statements = statementsOf(source)
	const opening = statements.length ? header.exec(statements[0]) : null
	if (!opening) throw new MermaidError('This doesn’t look like a Mermaid architecture diagram: it should start with “architecture-beta”.')
	// The first statement may share the header's line.
	const body = opening[1].trim() ? [opening[1].trim(), ...statements.slice(1)] : statements.slice(1)

	const graph = newGraph('TD')
	const written: WrittenEdge[] = []
	let icons = false
	/** The parent group of each service or junction, applied once every group is known. */
	const placed: { node: string; group: string }[] = []
	const ids = new Set<string>()

	for (let s = 0; s < body.length; s++) {
		const statement = body[s]
		let found: RegExpExecArray | null
		if ((found = groupStatement.exec(statement))) {
			const [, groupId, icon, label, parent] = found
			if (icon) icons = true
			let parentId: string | undefined
			if (parent !== undefined) {
				if (graph.groups.has(parent)) parentId = parent
				else graph.warnings.add('A group placed in a group that isn’t declared before it was drawn outside any group.')
			}
			// A frame's name is plain text on one line.
			noteGroup(graph, groupId, label ? labelParts(label).text.replace(/\s*\n\s*/g, ' ') : groupId, parentId)
			ids.add(groupId)
			continue
		}
		if ((found = serviceStatement.exec(statement))) {
			const [, serviceId, icon, label, parent] = found
			if (icon) icons = true
			// A text icon (`"…"`) stands in for the label when there's none.
			const textIcon = icon && !icon.startsWith('(') ? plainLabel(icon.slice(1, -1).replace(/\\(.)/g, '$1')) : ''
			const text = label ? shapeLabel(label) : textIcon || plainLabel(serviceId)
			noteNode(graph, serviceId, { text, shape: 'rounded' })
			ids.add(serviceId)
			if (parent !== undefined) placed.push({ node: serviceId, group: parent })
			continue
		}
		if ((found = junctionStatement.exec(statement))) {
			const [, junctionId, parent] = found
			noteNode(graph, junctionId, { text: '', shape: 'circle', size: { w: 16, h: 16 } })
			ids.add(junctionId)
			if (parent !== undefined) placed.push({ node: junctionId, group: parent })
			continue
		}
		if ((found = edgeStatement.exec(statement))) {
			const [, from, fromGroup, fromSide, fromMark, label, toMark, toSide, to, toGroup] = found
			if (fromGroup || toGroup) graph.warnings.add('Edges to a group’s border ({group}) were attached to the service named beside it, since frames don’t hold arrows.')
			written.push({
				from,
				fromSide: fromSide as Side,
				to,
				toSide: toSide as Side,
				fromHead: fromMark !== undefined,
				toHead: toMark !== undefined,
				...(label ? { text: shapeLabel(label) } : {})
			})
			continue
		}
		if (/^align\s/.test(statement)) {
			graph.warnings.add('Alignment hints (align row, align column) were left out: the layout places the shapes itself.')
			continue
		}
		if (/^(?:title|accTitle|accDescr)\b/.test(statement)) {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			if (/^accDescr\s*\{/.test(statement) && !statement.includes('}')) {
				while (s + 1 < body.length && !body[s].includes('}')) s++
			}
			continue
		}
		graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}

	for (const { node, group } of placed) {
		if (graph.groups.has(group)) putInGroup(graph, node, group)
		else graph.warnings.add('A service placed in a group that isn’t declared was drawn outside any group.')
	}
	if (icons) graph.warnings.add('Icons were left out: each service shows its label (or its id, when it has none).')

	graph.direction = flowOf(written)
	for (const edge of written) {
		if (!graph.nodes.has(edge.from) || !graph.nodes.has(edge.to)) {
			const missing = graph.nodes.has(edge.from) ? edge.to : edge.from
			const what = ids.has(missing) ? 'a group, which can’t hold an edge' : 'not declared'
			graph.warnings.add(`An edge to “${missing}” (${what}) was left out.`)
			continue
		}
		graph.edges.push(fittedEdge(edge, graph.direction))
	}
	if (written.length) graph.warnings.add('The sides edges name (L, R, T, B) steer the layout, but each line meets its shapes where the editor routes it.')
	return graph
}

/** An edge as the layout takes it: turned around when its sides say so, heads turned with it. */
function fittedEdge(edge: WrittenEdge, direction: FlowDirection): GraphEdge {
	const { reversed, length } = placementOf(edge, direction)
	const head = (has: boolean): HeadType => (has ? 'arrow' : 'none')
	return {
		from: reversed ? edge.to : edge.from,
		to: reversed ? edge.from : edge.to,
		line: 'solid',
		startHead: head(reversed ? edge.toHead : edge.fromHead),
		endHead: head(reversed ? edge.fromHead : edge.toHead),
		length,
		...(edge.text ? { text: edge.text } : {})
	}
}

/**
 * The canvas elements for Mermaid architecture code (`architecture-beta`): a rounded box for each
 * service, a small circle for each junction, a frame for each group and an attached line or arrow for
 * each edge, laid out in layers that follow the sides the edges name.
 * @throws MermaidError when the code isn't an architecture diagram, or has no services or junctions.
 * @example architectureToElements('architecture-beta\n  service db(database)[DB]', { x: 0, y: 0 }, measure, Math.random)
 */
export function architectureToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	return graphToElements(parseArchitecture(source), at, measure, random, 'This architecture diagram has no services to draw.')
}

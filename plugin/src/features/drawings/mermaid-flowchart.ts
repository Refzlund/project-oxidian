/*
	──────────────────────────────
	   Mermaid flowcharts to shapes
	──────────────────────────────
	Reads `flowchart` / `graph` code into a `Graph` (`mermaid-graph.ts`), which becomes the canvas's own
	shapes, frames and attached arrows.

	→ NOTE: what the canvas can't show is swapped for the nearest thing it can, and the warnings say so:
	  hexagons, cylinders, trapezoids and the like become rectangles, a double circle a circle, a cross
	  end (`--x`) a bar end, dotted lines dashed ones. Styling other than `#rgb` / `#rrggbb` fill, line
	  and text colours is left out, as are `linkStyle` and `click`. A subgraph's own `direction` is ignored.
*/

import type { Point } from './geometry'
import { coloursOf, labelText, MermaidError, quoteOf, statementsOf, styleLeftOutWarning, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, type Graph, type GraphEdge, type GraphGroup } from './mermaid-graph'
import type { HeadType } from './model'

/** Thrown while reading one statement: the statement is skipped and the user told. */
class UnreadableStatement extends Error {}

/** How a node's label is opened and closed, and the shape each closing gives (in the order tried: longest first). */
const shapeBrackets: { open: string; close: string[]; shape: string[] }[] = [
	{ open: '(((', close: [')))'], shape: ['double circle'] },
	{ open: '((', close: ['))'], shape: ['circle'] },
	{ open: '([', close: ['])'], shape: ['stadium'] },
	{ open: '(', close: [')'], shape: ['rounded'] },
	{ open: '[[', close: [']]'], shape: ['subroutine'] },
	{ open: '[(', close: [')]'], shape: ['database'] },
	{ open: '[/', close: ['/]', '\\]'], shape: ['parallelogram', 'trapezoid'] },
	{ open: '[\\', close: ['\\]', '/]'], shape: ['parallelogram', 'trapezoid'] },
	{ open: '[', close: [']'], shape: ['rectangle'] },
	{ open: '{{', close: ['}}'], shape: ['hexagon'] },
	{ open: '{', close: ['}'], shape: ['diamond'] },
	{ open: '>', close: [']'], shape: ['asymmetric'] }
]

/** The `@{ shape: … }` names (Mermaid 11.3+) and their aliases, as the shape names the bracket forms give. */
const shapeNames: Record<string, string> = {
	rect: 'rectangle',
	rectangle: 'rectangle',
	proc: 'rectangle',
	process: 'rectangle',
	rounded: 'rounded',
	event: 'rounded',
	stadium: 'stadium',
	pill: 'stadium',
	terminal: 'stadium',
	circle: 'circle',
	circ: 'circle',
	'sm-circ': 'circle',
	'small-circle': 'circle',
	start: 'circle',
	'f-circ': 'circle',
	'filled-circle': 'circle',
	junction: 'circle',
	'dbl-circ': 'double circle',
	'double-circle': 'double circle',
	'fr-circ': 'double circle',
	'framed-circle': 'double circle',
	stop: 'double circle',
	diam: 'diamond',
	decision: 'diamond',
	diamond: 'diamond',
	question: 'diamond',
	hex: 'hexagon',
	hexagon: 'hexagon',
	prepare: 'hexagon',
	cyl: 'database',
	cylinder: 'database',
	database: 'database',
	db: 'database',
	'fr-rect': 'subroutine',
	'framed-rectangle': 'subroutine',
	subproc: 'subroutine',
	subprocess: 'subroutine',
	subroutine: 'subroutine',
	'lean-r': 'parallelogram',
	'lean-right': 'parallelogram',
	'in-out': 'parallelogram',
	'lean-l': 'parallelogram',
	'lean-left': 'parallelogram',
	'out-in': 'parallelogram',
	'trap-b': 'trapezoid',
	trapezoid: 'trapezoid',
	'trapezoid-bottom': 'trapezoid',
	priority: 'trapezoid',
	'trap-t': 'trapezoid',
	'inv-trapezoid': 'trapezoid',
	'trapezoid-top': 'trapezoid',
	manual: 'trapezoid'
}

/** A statement being read, left to right. */
class Reader {
	/** Where reading has got to. */
	i = 0

	/** @param text - The statement. */
	constructor(readonly text: string) {}

	/** Whether everything has been read. */
	get done(): boolean {
		return this.i >= this.text.length
	}

	/** Moves past blank space. */
	skipSpace(): void {
		while (this.i < this.text.length && /\s/.test(this.text[this.i])) this.i++
	}

	/**
	 * Reads `pattern` where reading has got to, and moves past it.
	 * @param pattern - A sticky (`y`) pattern.
	 * @returns The match, or null (without moving) when the text here doesn't match.
	 */
	take(pattern: RegExp): RegExpExecArray | null {
		pattern.lastIndex = this.i
		const found = pattern.exec(this.text)
		if (found) this.i = pattern.lastIndex
		return found
	}
}

/** A node's id: letters, digits and `_`, with single `-` or `.` between them (so `a-b` is one id, `a-->b` isn't). */
const nodeId = /[\p{L}\p{N}_$]+(?:[-.][\p{L}\p{N}_$]+)*/uy
/** An edge's own id before its link (`e1@-->`), which only styling and animation use. */
const edgeIdPattern = /[\p{L}\p{N}_$]+@(?=[-=.<ox~])/uy
/** A node's classes (`:::name`). */
const classSuffix = /:::([\w-]+)/y
/** Links without a label in them; each group is: start end, the run of dashes / equals signs / dots, end. */
const invisibleLink = /~{3,}/y
const plainLink = /([xo<]?)(-{2,})([->xo])/y
const thickLink = /([xo<]?)(={2,})([=>xo])/y
const dottedLink = /([xo<]?)-?(\.+)-([>xo]?)/y
/** The start of a link with its label inside it (`-- text -->`, `== text ==>`, `-. text .->`). */
const labelledLinkStart = /([xo<]?)(--|==|-\.)/y
/** How each labelled link ends: its run of dashes, equals signs or dots, then its end. */
const labelledLinkEnds: Record<string, RegExp> = {
	'--': /(-{2,})([->xo])/g,
	'==': /(={2,})([=>xo])/g,
	'-.': /-?(\.+)-([>xo]?)/g
}

/** What a link's end character draws: `>` an arrow, `o` a circle, `x` a cross (as a bar, the nearest end there is). */
function headOf(mark: string): HeadType {
	if (mark === '>' || mark === '<') return 'arrow'
	if (mark === 'o') return 'circle'
	if (mark === 'x') return 'bar'
	return 'none'
}

/** One node as mentioned in a statement: its id and whatever this mention says about it. */
interface Mention {
	id: string
	text?: string
	shape?: string
	classes: string[]
}

/** A link as read between two groups of nodes. */
interface Link {
	line: GraphEdge['line']
	startHead: HeadType
	endHead: HeadType
	length: number
	text?: string
	/** Its own id (`e1@-->`), if given. */
	id?: string
}

/**
 * Reads up to (not including) the first of `closers`, or a quoted label then that closer.
 * @returns The label as written, and which closer ended it (its index in `closers`).
 * @throws UnreadableStatement when no closer comes.
 */
function readUntil(reader: Reader, closers: string[]): { raw: string; closer: number } {
	const { text } = reader
	const from = reader.i
	let searchFrom = from
	// A quoted label may hold the closing brackets; the closer comes after its closing quote.
	const lead = /\s*"/y
	lead.lastIndex = from
	if (lead.test(text)) {
		const endQuote = text.indexOf('"', lead.lastIndex)
		if (endQuote < 0) throw new UnreadableStatement('unclosed quote')
		searchFrom = endQuote + 1
	}
	let best = -1
	let closer = -1
	closers.forEach((close, k) => {
		const at = text.indexOf(close, searchFrom)
		if (at >= 0 && (best < 0 || at < best)) {
			best = at
			closer = k
		}
	})
	if (best < 0) throw new UnreadableStatement('unclosed label')
	reader.i = best + closers[closer].length
	return { raw: text.slice(from, best), closer }
}

/**
 * The fields of an `@{ … }` block (`shape: diamond, label: "Is it?"`), quotes taken off the values.
 * @param body - What's between the braces.
 */
function metadataOf(body: string): Record<string, string> {
	const fields: Record<string, string> = {}
	const pattern = /([\w-]+)\s*:\s*("[^"]*"|[^,\n]*)/g
	for (const [, key, value] of body.matchAll(pattern)) fields[key] = value.trim()
	return fields
}

/**
 * Reads one node mention: its id, then a bracketed label or an `@{ … }` block, then `:::classes`.
 * @throws UnreadableStatement when there's no id here or a label isn't closed.
 */
function readMention(reader: Reader): Mention {
	reader.skipSpace()
	const id = reader.take(nodeId)
	if (!id) throw new UnreadableStatement('expected a node')
	const mention: Mention = { id: id[0], classes: [] }
	if (reader.text.startsWith('@{', reader.i)) {
		reader.i += 2
		const { raw } = readUntil(reader, ['}'])
		const fields = metadataOf(raw)
		if (fields.shape !== undefined) {
			const name = labelText(fields.shape).toLowerCase()
			mention.shape = shapeNames[name] ?? name
		} else if (fields.icon !== undefined || fields.img !== undefined) mention.shape = fields.icon !== undefined ? 'icon' : 'image'
		if (fields.label !== undefined) mention.text = labelText(fields.label)
	} else {
		const bracket = shapeBrackets.find((b) => reader.text.startsWith(b.open, reader.i))
		if (bracket) {
			reader.i += bracket.open.length
			const { raw, closer } = readUntil(reader, bracket.close)
			mention.text = labelText(raw)
			mention.shape = bracket.shape[closer]
		}
	}
	for (let found = reader.take(classSuffix); found; found = reader.take(classSuffix)) mention.classes.push(found[1])
	return mention
}

/** Reads `A & B & C`: one or more node mentions joined by `&`. */
function readMentions(reader: Reader): Mention[] {
	const mentions = [readMention(reader)]
	for (;;) {
		reader.skipSpace()
		if (reader.text[reader.i] !== '&') return mentions
		reader.i++
		mentions.push(readMention(reader))
	}
}

/**
 * Reads a link and its `|label|`, if one starts here.
 * @returns The link, or null (without moving) when no link starts here.
 * @throws UnreadableStatement when a labelled link (`-- text`) never ends.
 */
function readLink(reader: Reader): Link | null {
	reader.skipSpace()
	const start = reader.i
	const id = reader.take(edgeIdPattern)?.[0].slice(0, -1)
	let link: Link | null = null
	let found: RegExpExecArray | null
	if ((found = reader.take(invisibleLink))) link = { line: 'invisible', startHead: 'none', endHead: 'none', length: 1 }
	else if ((found = reader.take(plainLink)) || (found = reader.take(thickLink))) {
		const thick = found[2][0] === '='
		link = { line: thick ? 'thick' : 'solid', startHead: headOf(found[1]), endHead: headOf(found[3]), length: found[2].length - 1 }
	} else if ((found = reader.take(dottedLink))) {
		link = { line: 'dotted', startHead: headOf(found[1]), endHead: headOf(found[3]), length: found[2].length }
	} else if ((found = reader.take(labelledLinkStart))) {
		const kind = found[2]
		const ending = labelledLinkEnds[kind]
		ending.lastIndex = reader.i
		const end = ending.exec(reader.text)
		if (!end) throw new UnreadableStatement('unfinished link')
		const text = labelText(reader.text.slice(reader.i, end.index))
		reader.i = end.index + end[0].length
		const line = kind === '==' ? 'thick' : kind === '-.' ? 'dotted' : 'solid'
		const length = kind === '-.' ? end[1].length : end[1].length - 1
		link = { line, startHead: headOf(found[1]), endHead: headOf(end[2]), length, ...(text ? { text } : {}) }
	}
	if (!link) {
		reader.i = start
		return null
	}
	if (id) link.id = id
	reader.skipSpace()
	if (reader.text[reader.i] === '|') {
		const close = reader.text.indexOf('|', reader.i + 1)
		if (close < 0) throw new UnreadableStatement('unclosed link label')
		const text = labelText(reader.text.slice(reader.i + 1, close))
		if (text) link.text = text
		reader.i = close + 1
	}
	return link
}

/** A flowchart's first line, and its direction. */
const flowchartHeader = /^(?:graph|flowchart|flowchart-elk)(?:\s+(\S+))?\s*$/i

/**
 * Reads a flowchart's code.
 * @throws MermaidError (for the user) when it doesn't start with a flowchart's header.
 */
function parseFlowchart(source: string): Graph {
	const statements = statementsOf(source)
	const header = statements.length ? flowchartHeader.exec(statements[0]) : null
	if (!header) throw new MermaidError('This doesn’t look like a Mermaid flowchart: it should start with “flowchart” or “graph”.')
	const chart = newGraph(directionAliases[(header[1] ?? 'TD').toUpperCase()] ?? 'TD')

	let autoGroups = 0
	const edgeIds = new Set<string>()
	const nodeStyles = new Map<string, Colours>()
	const nodeClasses = new Map<string, string[]>()
	/** The subgraphs open now, innermost last, each with the ids mentioned directly in it. */
	const open: { group: GraphGroup; mentioned: string[] }[] = []
	/** Nodes already in a closed subgraph: a node goes to the first subgraph to close that mentions it (as in Mermaid). */
	const claimed = new Set<string>()
	const styleLeftOut = () => chart.warnings.add(styleLeftOutWarning)

	const note = (mention: Mention) => {
		let node = chart.nodes.get(mention.id)
		if (!node) {
			node = { id: mention.id, text: mention.id, shape: 'rectangle', classes: [], style: {}, order: chart.nextOrder++ }
			chart.nodes.set(mention.id, node)
		}
		if (mention.text !== undefined) node.text = mention.text
		if (mention.shape !== undefined) node.shape = mention.shape
		node.classes.push(...mention.classes)
		open[open.length - 1]?.mentioned.push(mention.id)
	}

	const close = () => {
		const { group, mentioned } = open.pop()!
		for (const id of mentioned) {
			const inner = chart.groups.get(id)
			// A subgraph named inside another, already closed and in no other, goes inside it (as in Mermaid).
			if (inner && inner !== group) {
				if (inner.parent === undefined && !group.children.includes(id) && !isWithin(chart, group.id, id)) {
					inner.parent = group.id
					group.children.push(id)
				}
				continue
			}
			if (claimed.has(id)) continue
			claimed.add(id)
			group.members.push(id)
		}
		chart.groups.set(group.id, group)
	}

	for (let s = 1; s < statements.length; s++) {
		const statement = statements[s]
		const keyword = /^[\w-]+/.exec(statement)?.[0] ?? ''
		const rest = statement.slice(keyword.length).trim()

		if (keyword === 'subgraph') {
			const titled = /^([^\s[\]"]+)\s*\[(.*)\]$/s.exec(rest)
			let id: string
			let title: string
			if (titled) {
				id = titled[1]
				title = labelText(titled[2])
			} else if (rest && !/\s/.test(rest) && !rest.startsWith('"')) {
				id = rest
				title = rest
			} else {
				id = `subgraph-${++autoGroups}`
				title = labelText(rest)
			}
			const parent = open[open.length - 1]?.group
			const group: GraphGroup = { id, title: title.replace(/\s*\n\s*/g, ' '), members: [], children: [], order: chart.nextOrder++ }
			if (parent) {
				group.parent = parent.id
				parent.children.push(id)
			}
			open.push({ group, mentioned: [] })
			continue
		}
		if (keyword === 'end' && !rest) {
			if (open.length) close()
			else chart.warnings.add('An “end” with no subgraph open was skipped.')
			continue
		}
		if (keyword === 'direction') {
			const direction = directionAliases[rest.toUpperCase()]
			if (open.length) chart.warnings.add('A subgraph’s own direction was ignored: the whole diagram flows one way.')
			else if (direction) chart.direction = direction
			continue
		}
		if (keyword === 'classDef') {
			const found = /^(\S+)\s+(.*)$/s.exec(rest)
			if (!found) continue
			const { colours, leftOut } = coloursOf(found[2])
			if (leftOut) styleLeftOut()
			for (const name of found[1].split(',')) chart.classes.set(name, { ...chart.classes.get(name), ...colours })
			continue
		}
		if (keyword === 'class') {
			const found = /^(\S+)\s+(\S+)$/.exec(rest)
			if (!found) continue
			for (const id of found[1].split(',')) nodeClasses.set(id, [...(nodeClasses.get(id) ?? []), found[2]])
			continue
		}
		if (keyword === 'style') {
			const found = /^(\S+)\s+(.*)$/s.exec(rest)
			if (!found) continue
			const { colours, leftOut } = coloursOf(found[2])
			if (leftOut) styleLeftOut()
			nodeStyles.set(found[1], { ...nodeStyles.get(found[1]), ...colours })
			continue
		}
		if (keyword === 'linkStyle') {
			chart.warnings.add('Line styles (linkStyle) were left out.')
			continue
		}
		if (keyword === 'click' || keyword === 'callback') {
			chart.warnings.add('Click actions (click) were left out.')
			continue
		}
		if (keyword === 'accTitle' || keyword === 'accDescr') {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			if (keyword === 'accDescr' && rest.startsWith('{') && !rest.includes('}')) {
				while (s + 1 < statements.length && !statements[s].includes('}')) s++
			}
			continue
		}
		// An edge's own settings (`e1@{ animate: true }`): only animation and styling, which the canvas leaves out.
		const settings = /^([\p{L}\p{N}_$-]+)@\{/u.exec(statement)
		if (settings && edgeIds.has(settings[1])) continue

		try {
			// The whole statement is read before anything is noted, so a line that can't be read leaves no trace.
			const reader = new Reader(statement)
			let previous = readMentions(reader)
			const mentions = [...previous]
			const pairs: { from: Mention[]; to: Mention[]; link: Link }[] = []
			for (;;) {
				reader.skipSpace()
				if (reader.done) break
				const link = readLink(reader)
				if (!link) throw new UnreadableStatement('expected a link')
				const next = readMentions(reader)
				mentions.push(...next)
				pairs.push({ from: previous, to: next, link })
				previous = next
			}
			for (const mention of mentions) note(mention)
			for (const { from, to, link } of pairs) {
				if (link.id) edgeIds.add(link.id)
				for (const a of from) {
					for (const b of to) {
						chart.edges.push({
							from: a.id,
							to: b.id,
							line: link.line,
							startHead: link.startHead,
							endHead: link.endHead,
							length: Math.max(1, link.length),
							...(link.text ? { text: link.text } : {})
						})
					}
				}
			}
		} catch (error) {
			if (!(error instanceof UnreadableStatement)) throw error
			chart.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
		}
	}
	if (open.length) chart.warnings.add('A subgraph wasn’t closed with “end”; it was closed at the end of the code.')
	while (open.length) close()

	for (const [id, classes] of nodeClasses) chart.nodes.get(id)?.classes.push(...classes)
	for (const [id, style] of nodeStyles) {
		const node = chart.nodes.get(id)
		if (node) node.style = style
		else if (chart.groups.has(id)) styleLeftOut()
	}
	attachGroupEdges(chart)
	return chart
}

/** Whether subgraph `id` is `ancestor` or inside it, however deep. */
function isWithin(chart: Graph, id: string, ancestor: string): boolean {
	for (let at: string | undefined = id; at !== undefined; at = chart.groups.get(at)?.parent) if (at === ancestor) return true
	return false
}

/** The first node in a subgraph, looking in its own nodes first and then in its subgraphs, in order. */
function firstNodeIn(chart: Graph, groupId: string): string | undefined {
	const group = chart.groups.get(groupId)
	if (!group) return undefined
	const own = group.members.find((id) => chart.nodes.has(id))
	if (own) return own
	for (const child of group.children) {
		const found = firstNodeIn(chart, child)
		if (found) return found
	}
	return undefined
}

/**
 * Edges to or from a subgraph go to its first node instead, since frames don't hold arrows; the nodes
 * those edges made under the subgraph's id go. An edge to an empty subgraph is left out.
 */
function attachGroupEdges(chart: Graph): void {
	for (const id of chart.groups.keys()) {
		if (!chart.nodes.has(id)) continue
		chart.nodes.delete(id)
		for (const group of chart.groups.values()) group.members = group.members.filter((member) => member !== id)
	}
	chart.edges = chart.edges.flatMap((edge) => {
		const ends = [edge.from, edge.to].map((end) => {
			if (!chart.groups.has(end)) return end
			const first = firstNodeIn(chart, end)
			const title = chart.groups.get(end)!.title || end
			if (first) chart.warnings.add(`Arrows to or from a subgraph (“${title}”) were attached to its first shape, since frames don’t hold arrows.`)
			else chart.warnings.add(`An arrow to the empty subgraph “${title}” was left out.`)
			return first
		})
		if (!ends[0] || !ends[1]) return []
		return [{ ...edge, from: ends[0], to: ends[1] }]
	})
}

/**
 * The canvas elements for Mermaid flowchart code (`flowchart` / `graph`): a shape for each node, a frame
 * for each subgraph and an attached arrow (or line) for each link, laid out in layers.
 * @throws MermaidError when the code isn't a flowchart, or has no nodes.
 * @example flowchartToElements('flowchart LR\n  A[Start] --> B{Done?}', { x: 0, y: 0 }, measure, Math.random)
 */
export function flowchartToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const chart = parseFlowchart(source)
	const crosses = chart.edges.some((edge) => edge.line !== 'invisible' && (edge.startHead === 'bar' || edge.endHead === 'bar'))
	const result = graphToElements(chart, at, measure, random, 'This flowchart has no shapes to draw.')
	// (Dotted links are drawn dashed without a word: Mermaid itself draws them as short dashes.)
	if (crosses) result.warnings.push('Cross ends (x) were drawn as bar ends.')
	return result
}

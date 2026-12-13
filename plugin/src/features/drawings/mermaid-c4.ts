/*
	──────────────────────────────
	   Mermaid C4 diagrams to shapes
	──────────────────────────────
	Reads `C4Context`, `C4Container`, `C4Component`, `C4Dynamic` and `C4Deployment` code into a `Graph`
	(`mermaid-graph.ts`) flowing top to bottom: a box for each person, system, container or component,
	a frame for each boundary and deployment node, and an attached arrow for each relationship. The
	title, when there is one, goes above as a text box.

	→ KEY: a box's text reads as Mermaid's: a «person» / «system db» / «external container» line, the
	  name in bold, the technology in [brackets] (containers and components), then the description,
	  wrapped. The boxes take Mermaid's C4 colours, so external elements are greyer.
	→ NOTE: Mermaid places C4 shapes in rows in the order written; here the layered layout places them
	  by their relationships instead. `Rel_U` / `Rel_D` put the target above / below, and `Rel_L` /
	  `Rel_R` beside the source (in one layer); `Rel_Back` points its arrow back at the source.
	→ NOTE: left out, with warnings: `UpdateElementStyle`, `UpdateRelStyle` and `UpdateLayoutConfig`,
	  sprites, tags and links, `Lay_*` hints, a relationship's description and the descriptions of
	  boundaries and deployment nodes (a frame shows only its name). Databases and queues are rectangles.
	→ GOTCHA: a macro's arguments are positional or `$name="value"`; an unquoted argument runs to the
	  next comma, and a quoted one has no escapes (Mermaid's rules).
*/

import type { Point } from './geometry'
import { fitText, fontSize, labelText, MermaidError, plainLabel, quoteOf, Shapes, statementsOf, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, noteGroup, noteNode, putInGroup, type FlowDirection, type Graph, type GraphGroup } from './mermaid-graph'
import type { DrawingElement, HeadType } from './model'

/** A C4 diagram's first line. */
const c4Header = /^C4(?:Context|Container|Component|Dynamic|Deployment)$/

/** What to tell the person when there's nothing to draw. */
const emptyMessage = 'This C4 diagram has no people, systems, containers or components to draw.'

/** How wide a box's text may run before it wraps, and how wide a box is at least (Mermaid's 216). */
const textWidth = 200
const boxWidth = 216
/** How wide a relationship's label may run before it wraps. */
const relTextWidth = 180

/*
	──────────────────────────────
	          The vocabulary
	──────────────────────────────
*/

/** What an element is: a person, a system, a container or a component. */
type Family = 'person' | 'system' | 'container' | 'component'

/** An element macro's meaning. */
interface ElementKind {
	family: Family
	/** A database or a queue, when it's one. */
	store?: 'db' | 'queue'
	/** Whether it's outside the system being described (`_Ext`): drawn greyer. */
	external: boolean
}

/** Every element macro (`Person`, `SystemDb_Ext`, `ContainerQueue`, …) by name. */
const elementMacros: Map<string, ElementKind> = new Map(
	(['person', 'system', 'container', 'component'] as const).flatMap((family) => {
		const stores = family === 'person' ? [undefined] : [undefined, 'db' as const, 'queue' as const]
		return stores.flatMap((store) =>
			[false, true].map((external): [string, ElementKind] => {
				const name = `${family[0].toUpperCase()}${family.slice(1)}${store === 'db' ? 'Db' : store === 'queue' ? 'Queue' : ''}${external ? '_Ext' : ''}`
				return [name, { family, ...(store ? { store } : {}), external }]
			})
		)
	})
)

/** Each boundary macro: the type it shows (in parentheses after the name) when it's given none, and whether it's a deployment node. */
const boundaryMacros: Record<string, { type?: string; node: boolean }> = {
	Boundary: { node: false },
	Enterprise_Boundary: { type: 'ENTERPRISE', node: false },
	System_Boundary: { type: 'SYSTEM', node: false },
	Container_Boundary: { type: 'CONTAINER', node: false },
	Deployment_Node: { node: true },
	Node: { node: true },
	Node_L: { node: true },
	Node_R: { node: true }
}

/** What a relationship macro draws. */
type RelKind = 'rel' | 'birel' | 'back' | 'up' | 'down' | 'left' | 'right'

/** Each relationship macro (`RelIndex` is a `Rel` with an index first). */
const relMacros: Record<string, RelKind> = {
	Rel: 'rel',
	RelIndex: 'rel',
	BiRel: 'birel',
	Rel_Back: 'back',
	Rel_U: 'up',
	Rel_Up: 'up',
	Rel_D: 'down',
	Rel_Down: 'down',
	Rel_L: 'left',
	Rel_Left: 'left',
	Rel_R: 'right',
	Rel_Right: 'right'
}

/** The argument slots of each kind of macro, in order. */
const elementSlots = ['alias', 'label', 'descr', 'sprite', 'tags', 'link']
const technElementSlots = ['alias', 'label', 'techn', 'descr', 'sprite', 'tags', 'link']
const boundarySlots = ['alias', 'label', 'type', 'tags', 'link']
const typedBoundarySlots = ['alias', 'label', 'tags', 'link']
const nodeSlots = ['alias', 'label', 'type', 'descr', 'sprite', 'tags', 'link']
const relSlots = ['from', 'to', 'label', 'techn', 'descr', 'sprite', 'tags', 'link']

/** Mermaid's C4 colours (fill, outline, text) for each kind of element, its own and external. */
function coloursOf(kind: ElementKind): Colours {
	const own: Record<Family, Colours> = {
		person: { fill: '#08427b', stroke: '#073b6f', textColor: '#ffffff' },
		system: { fill: '#1168bd', stroke: '#3c7fc0', textColor: '#ffffff' },
		container: { fill: '#438dd5', stroke: '#3c7fc0', textColor: '#ffffff' },
		// (Dark text: white on Mermaid's light blue is hard to read.)
		component: { fill: '#85bbf0', stroke: '#78a8d8', textColor: '#000000' }
	}
	const external: Record<Family, Colours> = {
		person: { fill: '#686868', stroke: '#8a8a8a', textColor: '#ffffff' },
		system: { fill: '#999999', stroke: '#8a8a8a', textColor: '#ffffff' },
		container: { fill: '#b3b3b3', stroke: '#a6a6a6', textColor: '#000000' },
		component: { fill: '#cccccc', stroke: '#bfbfbf', textColor: '#000000' }
	}
	return (kind.external ? external : own)[kind.family]
}

/*
	──────────────────────────────
	        Reading the macros
	──────────────────────────────
*/

/** One argument of a macro call. */
interface Argument {
	/** Its name, for `$name="value"`; none for a positional one. */
	name?: string
	/** Its text, quotes off. */
	value: string
	/** Whether it's a Markdown string (`` "`**bold**`" ``), which is Markdown already. */
	markdown: boolean
}

/** A macro call: `Name(arguments)`, maybe opening a boundary's body with `{`. */
interface Call {
	macro: string
	args: Argument[]
	/** Whether a `{` follows on the same line. */
	opens: boolean
}

/** `Name(…)`, then maybe `{`. The arguments run to the last `)`, since a quoted one may hold brackets. */
const callPattern = /^([A-Za-z_]\w*)\s*\(([\s\S]*)\)\s*(\{)?$/

/** Reads one argument as written (`text`, `"text"`, `$name="value"`). */
function argumentOf(written: string): Argument {
	const text = written.trim()
	const named = /^\$(\w+)\s*=\s*([\s\S]*)$/.exec(text)
	const raw = named ? named[2].trim() : text
	const quoted = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')
	const value = quoted ? raw.slice(1, -1) : raw
	return { ...(named ? { name: named[1] } : {}), value, markdown: quoted && /^`[\s\S]*`$/.test(value) }
}

/** A macro call's parts, or null when the statement isn't one. */
function callOf(statement: string): Call | null {
	const found = callPattern.exec(statement)
	if (!found) return null
	const args: string[] = []
	let current = ''
	let quoted = false
	for (const c of found[2]) {
		if (c === '"') quoted = !quoted
		if (c === ',' && !quoted) {
			args.push(current)
			current = ''
		} else current += c
	}
	args.push(current)
	// `Person()` has no arguments rather than one empty one.
	const written = args.length === 1 && !args[0].trim() ? [] : args
	return { macro: found[1], args: written.map(argumentOf), opens: found[3] !== undefined }
}

/**
 * The arguments by slot name: positional ones fill `slots` in order (named ones skipped), then each
 * `$name` sets its own. An empty argument is left out.
 */
function slotsOf(args: Argument[], slots: string[]): Map<string, Argument> {
	const bySlot = new Map<string, Argument>()
	const positional = args.filter((arg) => arg.name === undefined)
	positional.forEach((arg, i) => {
		if (i < slots.length && arg.value.trim()) bySlot.set(slots[i], arg)
	})
	for (const arg of args) if (arg.name !== undefined && arg.value.trim()) bySlot.set(arg.name, arg)
	return bySlot
}

/*
	──────────────────────────────
	          Writing text
	──────────────────────────────
*/

/**
 * Text wrapped onto lines no wider than `width`, breaking between words (a word wider than that keeps
 * a line to itself); existing line breaks stay.
 */
function wrapped(text: string, width: number, measure: MeasureLabel): string {
	return text
		.split('\n')
		.map((line) => {
			const lines: string[] = []
			let current = ''
			for (const word of line.split(/\s+/).filter(Boolean)) {
				const longer = current ? `${current} ${word}` : word
				if (current && measure(longer, fontSize).w > width) {
					lines.push(current)
					current = word
				} else current = longer
			}
			lines.push(current)
			return lines.join('\n')
		})
		.join('\n')
}

/**
 * An argument's text as a shape shows it (Markdown): a Markdown string as written, other text wrapped
 * at `width` and shown as written (`<br>` a new line).
 */
function shownText(arg: Argument, width: number, measure: MeasureLabel): string {
	if (arg.markdown) return labelText(`"${arg.value}"`)
	return plainLabel(wrapped(labelText(arg.value), width, measure))
}

/** An argument's text on one line, as a frame's name shows it (plain text). */
const nameText = (arg: Argument) => labelText(arg.value).replace(/\s*\n\s*/g, ' ')

/** Bold Markdown for text that may run over several lines (each line bold on its own). */
const bold = (text: string) =>
	text
		.split('\n')
		.map((line) => (line.trim() ? `**${line}**` : line))
		.join('\n')

/*
	──────────────────────────────
	          The diagram
	──────────────────────────────
*/

/** What a C4 diagram's code gives: its graph and its title. */
interface C4Diagram {
	graph: Graph
	/** The title as written, if it has one. */
	title?: string
}

/** A relationship as read, before its ends are checked. */
interface WrittenRel {
	kind: RelKind
	from: string
	to: string
	text?: string
}

/** A boundary whose `{` may come on the next line. */
interface PendingBoundary {
	group: GraphGroup
}

/**
 * Reads a C4 diagram's code into a graph.
 * @throws MermaidError when the code doesn't start with a C4 header.
 */
function parseC4(source: string, measure: MeasureLabel): C4Diagram {
	const statements = statementsOf(source)
	const header = statements.length ? c4Header.exec(statements[0]) : null
	if (!header) throw new MermaidError('This doesn’t look like a Mermaid C4 diagram: it should start with “C4Context”, “C4Container”, “C4Component”, “C4Dynamic” or “C4Deployment”.')
	const dynamic = statements[0] === 'C4Dynamic'
	const graph = newGraph('TD')
	const warnings = graph.warnings
	const rels: WrittenRel[] = []
	let title: string | undefined
	/** The boundaries open now, innermost last. */
	const open: GraphGroup[] = []
	/** A boundary just read whose `{` hasn't come yet. */
	let pending: PendingBoundary | null = null

	for (let s = 1; s < statements.length; s++) {
		let statement = statements[s]
		if (statement === '{' && pending) {
			open.push(pending.group)
			pending = null
			continue
		}
		pending = null
		// A `}` closes the innermost boundary; anything after it on the line is read on its own.
		while (statement.startsWith('}')) {
			if (open.length) open.pop()
			else warnings.add('A “}” with no boundary open was skipped.')
			statement = statement.slice(1).trim()
		}
		if (!statement) continue

		const keyword = /^\w+/.exec(statement)?.[0] ?? ''
		if (keyword === 'title') {
			title = statement.slice(keyword.length).trim()
			continue
		}
		if (keyword === 'direction') {
			const direction = directionAliases[statement.slice(keyword.length).trim().toUpperCase()]
			if (open.length) warnings.add('A boundary’s own direction was ignored: the whole diagram flows one way.')
			else if (direction) graph.direction = direction
			continue
		}
		if (/^(?:accTitle|accDescr|accDescription)\b/.test(statement)) {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			if (/^accDescr\s*\{/.test(statement) && !statement.includes('}')) {
				while (s + 1 < statements.length && !statements[s].includes('}')) s++
			}
			continue
		}

		const call = callOf(statement)
		if (!call) {
			warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
			continue
		}
		const parent = open[open.length - 1]
		const element = elementMacros.get(call.macro)
		if (element) {
			readElement(graph, call, element, parent, measure)
			continue
		}
		const boundary = boundaryMacros[call.macro]
		if (boundary) {
			const group = readBoundary(graph, call, boundary, parent)
			if (!group) continue
			if (call.opens) open.push(group)
			else pending = { group }
			continue
		}
		const rel = relMacros[call.macro]
		if (rel) {
			const written = readRel(call, rel, dynamic ? rels.length + 1 : undefined, measure, warnings)
			if (written) rels.push(written)
			continue
		}
		if (call.macro === 'UpdateElementStyle' || call.macro === 'UpdateRelStyle') {
			warnings.add('Style changes (UpdateElementStyle, UpdateRelStyle) were left out: the shapes keep C4’s colours.')
			continue
		}
		if (call.macro === 'UpdateLayoutConfig') {
			warnings.add('Layout settings (UpdateLayoutConfig) were left out: the layout places the shapes itself.')
			continue
		}
		if (/^Lay_/.test(call.macro)) {
			warnings.add('Layout hints (Lay_U, Lay_D, Lay_L, Lay_R) were left out: the layout places the shapes itself.')
			continue
		}
		warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}
	if (open.length) warnings.add('A boundary wasn’t closed with “}”; it was closed at the end of the code.')

	for (const rel of rels) addRel(graph, rel)
	return { graph, ...(title ? { title } : {}) }
}

/** Notes that sprites, tags or links were given, if any of `slots` holds one. */
function noteExtras(slots: Map<string, Argument>, warnings: Set<string>): void {
	if (slots.has('sprite') || slots.has('tags') || slots.has('link')) warnings.add('Sprites, tags and links were left out.')
}

/**
 * Notes an element (`Person(…)`, `ContainerDb_Ext(…)`, …) in the graph, in the innermost open boundary.
 * An alias written again changes the first element's text rather than adding another.
 */
function readElement(graph: Graph, call: Call, kind: ElementKind, parent: GraphGroup | undefined, measure: MeasureLabel): void {
	const slots = slotsOf(call.args, kind.family === 'container' || kind.family === 'component' ? technElementSlots : elementSlots)
	const alias = slots.get('alias')?.value.trim()
	if (!alias) {
		graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(`${call.macro}(…)`)}.`)
		return
	}
	noteExtras(slots, graph.warnings)
	if (kind.store) graph.warnings.add('Databases and queues were drawn as rectangles; the «…» line in each says which it is.')

	const words = [kind.external ? 'external' : '', kind.family, kind.store ?? ''].filter(Boolean).join(' ')
	const label = slots.get('label')
	const techn = slots.get('techn')
	const descr = slots.get('descr')
	// A Markdown string is shown as written; other names are bold.
	const name = label?.markdown ? shownText(label, textWidth, measure) : bold(label ? shownText(label, textWidth, measure) : plainLabel(alias))
	const lines = [`«${words}»`, name]
	if (techn) lines.push(`\\[${shownText(techn, textWidth, measure)}\\]`)
	if (descr) lines.push(shownText(descr, textWidth, measure))
	const text = lines.join('\n')

	const node = noteNode(graph, alias)
	node.text = text
	node.shape = kind.family === 'person' ? 'rounded' : 'rectangle'
	node.style = coloursOf(kind)
	node.size = fitText(text, measure, { w: boxWidth, h: 60 }, { w: 16, h: 12 })
	if (parent) putInGroup(graph, alias, parent.id)
}

/**
 * Notes a boundary or deployment node as a group inside the innermost open one, named `label (type)` (brackets couldn’t be embedded in a frame link).
 * @returns The group, or null when it has no alias.
 */
function readBoundary(graph: Graph, call: Call, macro: { type?: string; node: boolean }, parent: GraphGroup | undefined): GraphGroup | null {
	const slots = slotsOf(call.args, macro.node ? nodeSlots : macro.type ? typedBoundarySlots : boundarySlots)
	const alias = slots.get('alias')?.value.trim()
	if (!alias) {
		graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(`${call.macro}(…)`)}.`)
		return null
	}
	noteExtras(slots, graph.warnings)
	if (slots.has('descr')) graph.warnings.add('Descriptions of boundaries and deployment nodes were left out: a frame shows only its name.')
	const label = slots.get('label')
	const typeArg = slots.get('type')
	const type = typeArg ? nameText(typeArg) : macro.type
	const name = `${label ? nameText(label) : alias}${type ? ` (${type})` : ''}`
	return noteGroup(graph, alias, name, parent?.id)
}

/**
 * A relationship as read: its ends and its label (`label`, then `[techn]` below it; in a dynamic
 * diagram numbered in the order written, as Mermaid numbers them).
 * @param number - Its number in a dynamic diagram; none otherwise.
 * @returns The relationship, or null (with a warning) when it doesn't name both ends.
 */
function readRel(call: Call, kind: RelKind, number: number | undefined, measure: MeasureLabel, warnings: Set<string>): WrittenRel | null {
	// `RelIndex` takes an index first, which Mermaid doesn't draw (it numbers by order instead).
	const args = call.macro === 'RelIndex' ? dropFirstPositional(call.args) : call.args
	const slots = slotsOf(args, relSlots)
	const from = slots.get('from')?.value.trim()
	const to = slots.get('to')?.value.trim()
	if (!from || !to) {
		warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(`${call.macro}(…)`)}.`)
		return null
	}
	noteExtras(slots, warnings)
	if (slots.has('descr')) warnings.add('Descriptions of relationships were left out: an arrow shows its label and technology.')
	const label = slots.get('label')
	const techn = slots.get('techn')
	const lines: string[] = []
	if (label) lines.push(shownText(label, relTextWidth, measure))
	if (techn) lines.push(`\\[${shownText(techn, relTextWidth, measure)}\\]`)
	let text = lines.join('\n')
	if (number !== undefined) text = `${number}: ${text}`
	return { kind, from, to, ...(text ? { text } : {}) }
}

/** The arguments without the first positional one. */
function dropFirstPositional(args: Argument[]): Argument[] {
	const first = args.findIndex((arg) => arg.name === undefined)
	return first < 0 ? args : args.filter((_, i) => i !== first)
}

/** The first element in a boundary, looking in its own elements first and then in the boundaries inside it. */
function firstNodeIn(graph: Graph, groupId: string): string | undefined {
	const group = graph.groups.get(groupId)
	if (!group) return undefined
	if (group.members.length) return group.members[0]
	for (const child of group.children) {
		const found = firstNodeIn(graph, child)
		if (found) return found
	}
	return undefined
}

/**
 * Adds a relationship to the graph as an edge laid out the way its macro says (`Rel_U` puts the
 * target above, `Rel_L` beside on the left, …). An end naming a boundary goes to its first element;
 * an end naming nothing leaves the relationship out.
 */
function addRel(graph: Graph, rel: WrittenRel): void {
	const ends: string[] = []
	for (const end of [rel.from, rel.to]) {
		if (graph.nodes.has(end)) {
			ends.push(end)
			continue
		}
		const first = graph.groups.has(end) ? firstNodeIn(graph, end) : undefined
		if (first) {
			graph.warnings.add('Relationships to or from a boundary were attached to its first element, since frames don’t hold arrows.')
			ends.push(first)
			continue
		}
		graph.warnings.add(`A relationship with “${end}”, which isn’t an element of the diagram, was left out.`)
		return
	}
	const { reversed, length } = placementOf(rel.kind, graph.direction)
	// Heads as Mermaid draws them, from the source's end and the target's.
	const fromHead: HeadType = rel.kind === 'birel' || rel.kind === 'back' ? 'arrow' : 'none'
	const toHead: HeadType = rel.kind === 'back' ? 'none' : 'arrow'
	graph.edges.push({
		from: reversed ? ends[1] : ends[0],
		to: reversed ? ends[0] : ends[1],
		line: 'solid',
		startHead: reversed ? toHead : fromHead,
		endHead: reversed ? fromHead : toHead,
		length,
		...(rel.text ? { text: rel.text } : {})
	})
}

/**
 * How a relationship sits in a layered layout flowing `direction`: whether it's turned around (so the
 * target comes first) and how many layers its ends are apart. Up and down follow the screen: in a
 * left-to-right flow, `Rel_U` and `Rel_D` put their ends side by side in one layer.
 */
function placementOf(kind: RelKind, direction: FlowDirection): { reversed: boolean; length: number } {
	const vertical = direction === 'TD' || direction === 'BT'
	// Whether the screen's down (or right) runs the same way as the flow (or across it).
	const flowsDown = direction !== 'BT'
	const flowsRight = direction !== 'RL'
	switch (kind) {
		case 'down':
		case 'up': {
			const forward = (kind === 'down') === flowsDown
			return vertical ? { reversed: !forward, length: 1 } : { reversed: kind === 'up', length: 0 }
		}
		case 'left':
		case 'right': {
			const forward = (kind === 'right') === flowsRight
			return vertical ? { reversed: kind === 'left', length: 0 } : { reversed: !forward, length: 1 }
		}
		default:
			return { reversed: false, length: 1 }
	}
}

/**
 * The result with the title as a bold text box above everything, the rest moved down to make room.
 * @param at - Where the diagram's top-left corner goes; the title goes there.
 */
function withTitle(result: MermaidResult, title: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const text = bold(plainLabel(labelText(title)))
	const size = measure(text, 20)
	const gap = 24
	const used = new Set(result.elements.map((el) => el.id))
	const shapes = new Shapes(random)
	let id = shapes.freshId()
	while (used.has(id)) id = shapes.freshId()
	const box: DrawingElement = { id, type: 'text', x: at.x, y: at.y, w: Math.ceil(size.w + 8), h: Math.ceil(size.h), text, fontSize: 20 }
	const moved = result.elements.map((el) => ({ ...el, y: el.y + size.h + gap }))
	// Text boxes go after the frames, so they draw above them, and before the arrows.
	const firstShape = moved.findIndex((el) => el.type !== 'frame')
	moved.splice(firstShape < 0 ? moved.length : firstShape, 0, box)
	return { elements: moved, warnings: result.warnings }
}

/**
 * The canvas elements for Mermaid C4 code (`C4Context`, `C4Container`, `C4Component`, `C4Dynamic`,
 * `C4Deployment`): a coloured box for each element, a frame for each boundary or deployment node, an
 * attached arrow for each relationship and the title above, laid out top to bottom.
 * @throws MermaidError when the code isn't a C4 diagram, or has no elements.
 * @example c4ToElements('C4Context\n  Person(user, "User")\n  System(app, "App")\n  Rel(user, app, "Uses")', { x: 0, y: 0 }, measure, Math.random)
 */
export function c4ToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const { graph, title } = parseC4(source, measure)
	const result = graphToElements(graph, at, measure, random, emptyMessage)
	return title ? withTitle(result, title, at, measure, random) : result
}

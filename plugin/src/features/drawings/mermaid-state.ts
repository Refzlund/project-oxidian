/*
	──────────────────────────────
	  Mermaid state diagrams to shapes
	──────────────────────────────
	Reads `stateDiagram` / `stateDiagram-v2` code into a `Graph` (`mermaid-graph.ts`): each state a
	rounded box, each transition an attached arrow, each composite state a frame around its states,
	and the pseudo-states drawn as UML draws them: the start a filled dot, the end a bullseye, a
	choice a small diamond, a fork or join a thick bar. Each composite (and each concurrent region)
	has its own start and end, as in Mermaid.

	→ KEY: a filled dot and a bar are drawn as a small shape whose outline is as thick as the shape is
	  wide, so they take the line colour in light and dark themes alike. The end's bullseye is a ring
	  and a dot grouped together (`groups`), so they're picked and moved as one.
	→ NOTE: frames don't hold arrows, so a transition to a composite state is attached to its start (or
	  its first state) and one from it to its end (or its last state); the warnings say so. Concurrent
	  regions (`--`) are frames side by side inside their composite's frame. A note is a tinted box
	  joined to its state by a dashed line, before or after it along the flow rather than beside it.
	  A composite's own `direction` is ignored; styling other than `#rgb` / `#rrggbb` colours is left out.
	→ NOTE: two transitions between the same states (a toggle's two ways) are bowed apart, labels
	  staggered, by `graphToElements` (`spreadTwins`).
*/

import { attachPoint, center, withPoints, type Point } from './geometry'
import { coloursOf, labelText, MermaidError, quoteOf, statementsOf, styleLeftOutWarning, unwrappedLines, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, noteGroup, noteNode, putInGroup, type Graph, type GraphGroup, type GraphNode } from './mermaid-graph'
import { isBox, isPath, newId, type BoxElement, type DrawingElement, type PathElement } from './model'

/** The kinds of pseudo-state a `state` line can declare with a marker (`<<choice>>` or `[[choice]]`). */
type Marker = 'choice' | 'fork' | 'join'

/** Where statements are being read: the whole diagram, a composite state, or one of its concurrent regions. */
interface Scope {
	/** What names this scope's own start and end states (`[*]`). */
	key: string
	/** The group new states go into; none at the top. */
	group?: string
	/** The composite state this scope is the inside of; none at the top. */
	composite?: string
	/** Which concurrent region of the composite is being read, from 1. */
	region: number
}

/** A multi-line note being read, up to its `end note`. */
interface OpenNote {
	/** Which side of its state it goes. */
	side: 'left' | 'right'
	/** The state it's about. */
	target: string
	/** Its lines so far. */
	lines: string[]
}

/** A state's id: anything up to a colon, a dash, a brace or blank space, or `[*]`. */
const stateRef = '(\\[\\*\\]|[^\\s:{}-]+)(?::::([\\w-]+(?:,[\\w-]+)*))?'

/** `A --> B : label`, each side a state with optional `:::classes`. */
const transitionLine = new RegExp(`^${stateRef}\\s*-->\\s*${stateRef}\\s*(?::(.*))?$`)

/** `id : description`. */
const descriptionLine = /^([^\s:{}-]+)\s*:(?!::)(.*)$/

/** `id` or `id:::classes` on a line of its own. */
const bareLine = new RegExp(`^${stateRef}$`)

/** `state "description" as id:::classes {` (the classes and the brace optional). */
const describedState = /^"([^"]*)"\s+as\s+([^\s:{}-]+)(?::::([\w-]+(?:,[\w-]+)*))?\s*(\{)?$/

/** `state id <<choice>>` (or `[[choice]]`, `<<fork>>`, `<<join>>`). */
const markedState = /^([^\s:{}-]+)\s*(?:<<|\[\[)(choice|fork|join)(?:>>|\]\])$/i

/** `state id:::classes {` (the classes and the brace optional). */
const plainState = /^([^\s:{}-]+)(?::::([\w-]+(?:,[\w-]+)*))?\s*(\{)?$/

/** The tint notes are drawn in: the canvas's own yellow, which suits light and dark themes. */
const noteFill = 'yellow'

/** How long a fork or join bar is across the flow, and how thick. */
const bar = { long: 70, thick: 4 }

/** The id of a scope's start or end pseudo-state. */
const pseudoId = (kind: 'start' | 'end', key: string) => `[*]${kind}:${key}`

/** Whether a node is a scope's start or end pseudo-state. */
const isPseudo = (id: string) => id.startsWith('[*]')

/** Reads a state diagram's lines into a graph. */
class StateReader {
	/** The graph being filled: a node per state, an edge per transition, a group per composite state. */
	readonly graph: Graph = newGraph('TD')
	/** The scopes open now, the whole diagram first. */
	readonly scopes: Scope[] = [{ key: '', region: 1 }]
	/** Each state's descriptions, in the order given. */
	readonly descriptions = new Map<string, string[]>()
	/** The pseudo-states declared with a marker. */
	readonly markers = new Map<string, Marker>()
	/** Colours from `style` lines, applied once every state is known. */
	readonly styles = new Map<string, Colours>()
	/** Classes given by `class` lines, likewise applied at the end. */
	readonly styleClasses = new Map<string, string[]>()
	/** The note being read over several lines, if any. */
	note: OpenNote | null = null
	/** How many notes so far, for their ids. */
	notes = 0
	/** Whether a multi-line accessible description (`accDescr { … }`) is open, to be skipped. */
	inDescription = false

	/** The scope being read. */
	get scope(): Scope {
		return this.scopes[this.scopes.length - 1]
	}

	/**
	 * The state `id` as mentioned in the scope being read: `[*]` is the scope's start (`asStart`) or end,
	 * anything else a state made in the scope's group on its first mention. A composite state's id is
	 * kept as it is; its arrows are attached inside it at the end.
	 * @returns The id to link.
	 */
	mention(id: string, asStart: boolean, classes?: string): string {
		if (id === '[*]') {
			const pseudo = pseudoId(asStart ? 'start' : 'end', this.scope.key)
			if (!this.graph.nodes.has(pseudo)) {
				const fields = asStart ? { text: '', shape: 'circle', size: { w: 10, h: 10 }, look: { strokeWidth: 10 } } : { text: '', shape: 'circle', size: { w: 26, h: 26 } }
				this.place(noteNode(this.graph, pseudo, fields))
			}
			return pseudo
		}
		if (!this.graph.groups.has(id) && !this.graph.nodes.has(id)) this.place(noteNode(this.graph, id, { shape: 'rounded' }))
		if (classes) this.styleClasses.set(id, [...(this.styleClasses.get(id) ?? []), ...classes.split(',')])
		return id
	}

	/** Puts a node just made into the group of the scope being read. */
	place(node: GraphNode): void {
		if (this.scope.group !== undefined) putInGroup(this.graph, node.id, this.scope.group)
	}

	/** Opens composite state `id`: a group in the scope being read, and the scope of what's inside it. */
	openComposite(id: string): void {
		noteGroup(this.graph, id, id, this.scope.group)
		this.scopes.push({ key: id, group: id, composite: id, region: 1 })
	}

	/**
	 * Starts the next concurrent region of the composite being read (`--`). The first time, what was
	 * read so far moves into a region of its own.
	 */
	nextRegion(): void {
		const scope = this.scope
		if (scope.composite === undefined) {
			this.graph.warnings.add('A concurrency line (--) outside a composite state was skipped.')
			return
		}
		const composite = this.graph.groups.get(scope.composite)!
		if (scope.region === 1) {
			const first = noteGroup(this.graph, regionId(scope.composite, 1), 'Region 1', scope.composite)
			// Everything read so far, but the new region itself, moves into it.
			first.members = composite.members
			first.children = composite.children.filter((child) => child !== first.id)
			for (const child of first.children) this.graph.groups.get(child)!.parent = first.id
			composite.members = []
			composite.children = [first.id]
		}
		scope.region++
		const next = noteGroup(this.graph, regionId(scope.composite, scope.region), `Region ${scope.region}`, scope.composite)
		scope.group = next.id
		scope.key = next.id
	}

	/** Reads a `state …` statement: a described state, a pseudo-state, or a composite state's opening. */
	readState(rest: string): void {
		let found: RegExpExecArray | null
		if ((found = describedState.exec(rest))) {
			const [, description, id, classes, brace] = found
			if (brace) this.openComposite(id)
			this.mention(id, false, classes)
			this.describe(id, description)
			return
		}
		if ((found = markedState.exec(rest))) {
			const id = this.mention(found[1], false)
			this.markers.set(id, found[2].toLowerCase() as Marker)
			return
		}
		if ((found = plainState.exec(rest))) {
			const [, id, classes, brace] = found
			if (brace) this.openComposite(id)
			this.mention(id, false, classes)
			return
		}
		this.skipped(`state ${rest}`)
	}

	/** Adds a description to a state (or a title to a composite state). */
	describe(id: string, raw: string): void {
		const text = labelText(raw)
		if (text) this.descriptions.set(id, [...(this.descriptions.get(id) ?? []), text])
	}

	/** Adds a note: a tinted box joined to its state by a dashed line, before it (left) or after it (right). */
	addNote(text: string, side: 'left' | 'right' | 'floating', target?: string): void {
		const id = `note:${++this.notes}`
		this.place(noteNode(this.graph, id, { text: labelText(text), shape: 'rectangle', look: { fill: noteFill } }))
		if (target === undefined || side === 'floating') return
		const state = this.mention(target, false)
		const [from, to] = side === 'left' ? [id, state] : [state, id]
		this.graph.edges.push({ from, to, line: 'dotted', startHead: 'none', endHead: 'none', length: 1 })
	}

	/**
	 * Reads a styling line (`classDef`, `class`, `style`).
	 * @returns Whether it was one.
	 */
	readStyling(keyword: string, rest: string): boolean {
		if (keyword !== 'classDef' && keyword !== 'class' && keyword !== 'style') return false
		// `class` names its states with blanks allowed after the commas (`class Moving, Crash movement`).
		const found = keyword === 'class' ? /^(.*\S)\s+(\S+)$/s.exec(rest) : /^(\S+)\s+(.*)$/s.exec(rest)
		if (!found) return true
		const names = found[1].split(',').map((part) => part.trim()).filter(Boolean)
		if (keyword === 'class') {
			for (const id of names) this.styleClasses.set(id, [...(this.styleClasses.get(id) ?? []), found[2]])
			return true
		}
		const { colours, leftOut } = coloursOf(found[2])
		if (leftOut) this.graph.warnings.add(styleLeftOutWarning)
		const into = keyword === 'style' ? this.styles : this.graph.classes
		for (const id of names) into.set(id, { ...into.get(id), ...colours })
		return true
	}

	/** Says a statement was skipped. */
	skipped(statement: string): void {
		this.graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}

	/** Reads one line of the code after the header: part of a note, or statements. */
	readLine(line: string): void {
		const text = line.trim()
		if (this.note) {
			if (/^end\s+note$/i.test(text)) {
				this.addNote(this.note.lines.join('\n'), this.note.side, this.note.target)
				this.note = null
			} else this.note.lines.push(text)
			return
		}
		if (this.inDescription) {
			this.inDescription = !text.includes('}')
			return
		}
		for (const statement of statementsOf(line)) this.read(statement)
	}

	/** Reads one statement. */
	read(statement: string): void {
		const keyword = /^[\w-]+/.exec(statement)?.[0] ?? ''
		const rest = statement.slice(keyword.length).trim()
		let found: RegExpExecArray | null

		if ((found = transitionLine.exec(statement))) {
			const [, fromId, fromClasses, toId, toClasses, label] = found
			const from = this.mention(fromId, true, fromClasses)
			const to = this.mention(toId, false, toClasses)
			const text = label !== undefined ? labelText(label) : ''
			this.graph.edges.push({ from, to, line: 'solid', startHead: 'none', endHead: 'arrow', length: 1, ...(text ? { text } : {}) })
			return
		}
		if (statement === '}') {
			if (this.scopes.length > 1) this.scopes.pop()
			else this.graph.warnings.add('A “}” with no composite state open was skipped.')
			return
		}
		if (statement === '--') return this.nextRegion()
		if (keyword === 'direction') {
			const direction = directionAliases[rest.toUpperCase()]
			if (this.scopes.length > 1) this.graph.warnings.add('A composite state’s own direction was ignored: the whole diagram flows one way.')
			else if (direction) this.graph.direction = direction
			return
		}
		if (keyword === 'state' && rest) return this.readState(rest)
		if (keyword === 'note') {
			if ((found = /^(left|right)\s+of\s+([^\s:{}-]+)\s*(?::(.*))?$/i.exec(rest))) {
				const side = found[1].toLowerCase() as 'left' | 'right'
				if (found[3] !== undefined) this.addNote(found[3], side, found[2])
				else this.note = { side, target: found[2], lines: [] }
				return
			}
			if ((found = /^"([^"]*)"\s+as\s+\S+$/.exec(rest))) return this.addNote(found[1], 'floating')
		}
		if (this.readStyling(keyword, rest)) return
		if (keyword === 'click') {
			this.graph.warnings.add('Click actions (click) were left out.')
			return
		}
		if (keyword === 'accTitle' || keyword === 'accDescr') {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			this.inDescription = keyword === 'accDescr' && rest.startsWith('{') && !rest.includes('}')
			return
		}
		// Settings for Mermaid's own drawing, which the canvas has no use for.
		if (/^(?:hide\s+empty\s+description|scale\s+\d+\s+width)$/i.test(statement)) return
		if ((found = descriptionLine.exec(statement))) {
			this.mention(found[1], false)
			this.describe(found[1], found[2])
			return
		}
		if ((found = bareLine.exec(statement)) && found[1] !== '[*]') {
			this.mention(found[1], false, found[2])
			return
		}
		this.skipped(statement)
	}
}

/** The group id of a composite state's concurrent region. */
const regionId = (composite: string, region: number) => `region:${composite}:${region}`

/*
	──────────────────────────────
	      After reading
	──────────────────────────────
*/

/** The groups of a graph reordered so each comes before the groups inside it, siblings in their order. */
function outerFirst(graph: Graph): void {
	const ordered = new Map<string, GraphGroup>()
	const visit = (parent: string | undefined) => {
		const level = [...graph.groups.values()].filter((group) => group.parent === parent).sort((a, b) => a.order - b.order)
		for (const group of level) {
			ordered.set(group.id, group)
			visit(group.id)
		}
	}
	visit(undefined)
	graph.groups = ordered
}

/**
 * A node of composite state `id` to attach its arrows to: its start or end pseudo-state when it has one,
 * else its first (`entry`) or last state, looking into the states and regions inside it in order.
 * @returns The node's id, or undefined for an empty composite.
 */
function endpointOf(graph: Graph, id: string, entry: boolean): string | undefined {
	const own = pseudoId(entry ? 'start' : 'end', id)
	if (graph.nodes.has(own)) return own
	const group = graph.groups.get(id)!
	// Notes and the opposite pseudo-state are no place to attach a transition.
	const unwanted = [pseudoId(entry ? 'end' : 'start', ''), 'note:']
	const items = [
		...group.members.filter((member) => !unwanted.some((prefix) => member.startsWith(prefix))).map((member) => ({ order: graph.nodes.get(member)!.order, node: member as string | undefined, group: undefined as string | undefined })),
		...group.children.map((child) => ({ order: graph.groups.get(child)!.order, node: undefined, group: child }))
	].sort((a, b) => a.order - b.order)
	if (!entry) items.reverse()
	for (const item of items) {
		const found = item.node ?? endpointOf(graph, item.group!, entry)
		if (found) return found
	}
	return undefined
}

/**
 * Turns what was read into the graph to lay out: composite states lose the nodes their first mentions
 * made, take their titles, and have their transitions attached inside them; states get their text,
 * pseudo-states their shapes, and styles are applied.
 * @returns The ids of the end pseudo-states, which become bullseyes once laid out.
 */
function finish(reader: StateReader): string[] {
	const { graph, descriptions } = reader
	const composites = [...graph.groups.values()].filter((group) => !group.id.startsWith('region:'))
	for (const group of composites) {
		group.title = descriptions.get(group.id)?.join(' ') ?? group.id
		graph.nodes.delete(group.id)
		for (const other of graph.groups.values()) other.members = other.members.filter((member) => member !== group.id)
	}

	const attachedInside = new Set<string>()
	const emptyComposites = new Set<string>()
	graph.edges = graph.edges.flatMap((edge) => {
		const ends = ([edge.from, edge.to] as const).map((end, i) => {
			const group = graph.groups.get(end)
			if (!group) return end
			const inside = endpointOf(graph, end, i === 1)
			if (inside) attachedInside.add(group.title)
			else emptyComposites.add(group.title)
			return inside
		})
		return ends[0] && ends[1] ? [{ ...edge, from: ends[0], to: ends[1] }] : []
	})
	if (attachedInside.size) graph.warnings.add(`Transitions to or from a composite state (${[...attachedInside].join(', ')}) were attached to the start or end inside it, or its first or last state, since frames don’t hold arrows.`)
	if (emptyComposites.size) graph.warnings.add(`Transitions to an empty composite state (${[...emptyComposites].join(', ')}) were left out.`)

	const vertical = graph.direction === 'TD' || graph.direction === 'BT'
	const ends: string[] = []
	for (const node of graph.nodes.values()) {
		if (isPseudo(node.id)) {
			if (node.id.startsWith(pseudoId('end', ''))) ends.push(node.id)
			continue
		}
		const marker = reader.markers.get(node.id)
		if (marker === 'choice') Object.assign(node, { text: '', shape: 'diamond', size: { w: 28, h: 28 } })
		else if (marker) Object.assign(node, { text: '', shape: 'rectangle', size: vertical ? { w: bar.long, h: bar.thick } : { w: bar.thick, h: bar.long }, look: { strokeWidth: bar.thick } })
		else if (!node.id.startsWith('note:')) node.text = descriptions.get(node.id)?.join('\n') ?? node.id
	}
	for (const [id, classes] of reader.styleClasses) graph.nodes.get(id)?.classes.push(...classes)
	for (const [id, style] of reader.styles) {
		const node = graph.nodes.get(id)
		if (node) node.style = style
	}
	if (graph.groups.size !== composites.length) graph.warnings.add('Concurrent regions (--) were drawn as frames side by side inside their composite state.')
	outerFirst(graph)
	return ends
}

/**
 * The elements with a dot added inside each end state's ring, grouped with it, so the end reads as a
 * bullseye and moves as one shape.
 * @param endGroups - The group id given to each end state's ring.
 */
function withBullseyes(elements: DrawingElement[], endGroups: Set<string>, random: () => number): DrawingElement[] {
	const used = new Set(elements.map((el) => el.id))
	const fresh = () => {
		let id = newId(random)
		while (used.has(id)) id = newId(random)
		used.add(id)
		return id
	}
	return elements.flatMap((el) => {
		if (!isBox(el) || !el.groups?.some((group) => endGroups.has(group))) return [el]
		const dot = 8
		const centre = { x: el.x + el.w / 2, y: el.y + el.h / 2 }
		const inner: BoxElement = { id: fresh(), type: 'ellipse', x: Math.round(centre.x - dot / 2), y: Math.round(centre.y - dot / 2), w: dot, h: dot, strokeWidth: dot, groups: el.groups, ...(el.stroke ? { stroke: el.stroke } : {}) }
		return [el, inner]
	})
}

/**
 * The canvas elements for Mermaid state diagram code (`stateDiagram` / `stateDiagram-v2`): a rounded box
 * for each state, a frame for each composite state, the start, end, choice, fork and join drawn as UML
 * draws them, a tinted box for each note and an attached arrow for each transition, laid out in layers.
 * @throws MermaidError when the code isn't a state diagram, or has no states.
 * @example stateToElements('stateDiagram-v2\n  [*] --> Still\n  Still --> [*]', { x: 0, y: 0 }, measure, Math.random)
 */
export function stateToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const lines = unwrappedLines(source)
	const first = lines.findIndex((line) => line.trim() && !line.trim().startsWith('%%'))
	if (first < 0 || !/^stateDiagram(?:-v2)?\s*$/.test(lines[first].trim())) {
		throw new MermaidError('This doesn’t look like a Mermaid state diagram: it should start with “stateDiagram” or “stateDiagram-v2”.')
	}
	const reader = new StateReader()
	for (const line of lines.slice(first + 1)) reader.readLine(line)
	const { graph } = reader
	if (reader.note) {
		graph.warnings.add('A note wasn’t closed with “end note”; it was closed at the end of the code.')
		reader.addNote(reader.note.lines.join('\n'), reader.note.side, reader.note.target)
	}
	if (reader.scopes.length > 1) graph.warnings.add('A composite state wasn’t closed with “}”; it was closed at the end of the code.')

	const ends = finish(reader)
	const endGroups = new Set<string>()
	for (const id of ends) {
		const group = newId(random)
		endGroups.add(group)
		const node = graph.nodes.get(id)!
		node.look = { ...node.look, groups: [group] }
	}
	const result = graphToElements(graph, at, measure, random, 'This state diagram has no states to draw.')
	return { ...result, elements: withBullseyes(result.elements, endGroups, random) }
}

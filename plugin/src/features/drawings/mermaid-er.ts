/*
	──────────────────────────────
	  Mermaid ER diagrams to shapes
	──────────────────────────────
	Reads `erDiagram` code into a `Graph` (`mermaid-graph.ts`): each entity becomes one box whose
	Markdown text holds its name in bold and its attributes below, each relationship a line with
	crow's-foot ends attached to both entities, each subgraph a frame.

	→ KEY: Mermaid's cardinalities map onto the canvas's relationship ends one for one: `||` 'one',
	  `|o` 'zero-one', `}|` 'one-many', `}o` 'zero-many' (and their word aliases, either side).
	  Identifying relationships (`--`, `to`) are solid, non-identifying ones (`..`, `optionally to`) dashed.
	→ NOTE: a relationship to a subgraph is attached to its first entity (frames don't hold lines), and
	  a subgraph's own `direction` is ignored; the warnings say so. Styling other than `#rgb` /
	  `#rrggbb` fill, line and text colours is left out.
*/

import type { Point } from './geometry'
import { coloursOf, labelText, MermaidError, plainLabel, quoteOf, statementsOf, styleLeftOutWarning, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, noteGroup, noteNode, putInGroup, type Graph } from './mermaid-graph'
import type { HeadType } from './model'

/** An entity as read so far: what its box will show. */
interface Entity {
	/** Its name as shown (the alias when it has one), ready as Markdown. */
	title: string
	/** Its attribute lines, ready as Markdown. */
	attributes: string[]
}

/** An entity's name: quoted (any characters, Markdown allowed) or a run of letters, digits, `_`, `-`, `*` and `.`. */
const entityName = '("[^"]*"|[\\p{L}\\p{N}_*.-]+)'
/** An entity's alias (`p[Person]`, `a["Customer Account"]`), then its classes (`:::a,b`), both optional. */
const aliasAndClasses = '(?:\\[\\s*("[^"]*"|[^\\]]*?)\\s*\\])?(?::::([\\w-]+(?:,[\\w-]+)*))?'

/** Each way of writing a cardinality, and the line end it draws; longer words first, so they're tried first. */
const cardinalities: [string, HeadType][] = [
	['|o', 'zero-one'],
	['o|', 'zero-one'],
	['}o', 'zero-many'],
	['o{', 'zero-many'],
	['}|', 'one-many'],
	['|{', 'one-many'],
	['||', 'one'],
	['one or zero', 'zero-one'],
	['zero or one', 'zero-one'],
	['one or more', 'one-many'],
	['one or many', 'one-many'],
	['zero or more', 'zero-many'],
	['zero or many', 'zero-many'],
	['only one', 'one'],
	['many(0)', 'zero-many'],
	['many(1)', 'one-many'],
	['many', 'zero-many'],
	['1+', 'one-many'],
	['0+', 'zero-many'],
	['one', 'one'],
	['1', 'one']
]

/** The line end each written cardinality draws. */
const headOf = new Map(cardinalities)

/** A cardinality, as a pattern group. */
const cardinality = `(${cardinalities.map(([written]) => written.replace(/[|{}()+]/g, (c) => `\\${c}`)).join('|')})`

/** How an identifying (solid) or non-identifying (dashed) relationship is written. */
const link = '(--|\\.\\.|\\.-|-\\.|optionally\\s+to|to)'

/** `A ||--o{ B : label`: an entity, a cardinality, the link, a cardinality, an entity, then the label. */
const relationshipLine = new RegExp(`^${entityName}${aliasAndClasses}\\s*${cardinality}\\s*${link}\\s*${cardinality}\\s*${entityName}${aliasAndClasses}\\s*(?::(.*))?$`, 'u')

/** An entity on its own, maybe with an alias, classes and the `{` opening its attributes. */
const entityLine = new RegExp(`^${entityName}${aliasAndClasses}\\s*(\\{.*)?$`, 'u')

/** An attribute: type, name, keys (`PK, FK`), then a quoted comment. */
const attributeLine = /^(\S+)\s+(\S+)(?:\s+((?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+"([^"]*)")?$/

/** A name as it will be shown: quoted, Markdown kept; bare, read as written. */
const shownName = (raw: string) => (raw.startsWith('"') ? labelText(raw) : plainLabel(raw))

/** An entity's name in bold, unless it carries its own bold already (`**…**`, `__…__`: bold can't nest). */
const bold = (text: string) => (/\*\*|__/.test(text) ? text : `**${text}**`)

/** Reads an ER diagram's statements into a graph and the boxes its entities will show. */
class ErReader {
	/** The graph being filled: a node per entity, an edge per relationship, a group per subgraph. */
	readonly graph: Graph = newGraph('TD')
	/** Each entity by its name, in the order first mentioned. */
	readonly entities = new Map<string, Entity>()
	/** The entity whose `{ … }` attributes are open, if any. */
	body: Entity | null = null
	/** The subgraphs open now, innermost last. */
	readonly subgraphs: string[] = []
	/** Entities already in a subgraph: the first subgraph to list an entity keeps it. */
	readonly claimed = new Set<string>()
	/** Colours from `style` lines, applied once every entity is known. */
	readonly styles = new Map<string, Colours>()
	/** Classes given by `class` lines, likewise applied at the end. */
	readonly styleClasses = new Map<string, string[]>()
	/** How many subgraphs without an id so far, for theirs. */
	autoGroups = 0
	/** Whether a multi-line accessible description (`accDescr { … }`) is open, to be skipped. */
	inDescription = false

	/**
	 * The entity `raw` names, made on its first mention, given its alias and classes when this mention
	 * has them, and put in the subgraph open now unless one already holds it.
	 * @returns Its id.
	 */
	mention(raw: string, alias?: string, classes?: string): string {
		const id = raw.startsWith('"') ? raw.slice(1, -1) : raw
		let entity = this.entities.get(id)
		if (!entity) {
			entity = { title: shownName(raw), attributes: [] }
			this.entities.set(id, entity)
			noteNode(this.graph, id)
		}
		if (alias !== undefined && alias.trim()) entity.title = shownName(alias.trim())
		if (classes) this.graph.nodes.get(id)!.classes.push(...classes.split(','))
		const subgraph = this.subgraphs[this.subgraphs.length - 1]
		if (subgraph !== undefined && !this.claimed.has(id)) {
			this.claimed.add(id)
			putInGroup(this.graph, id, subgraph)
		}
		return id
	}

	/** Reads a line of an open attribute block: an attribute, or the `}` that closes it. */
	readBodyLine(text: string): void {
		const entity = this.body!
		const close = text.indexOf('}')
		const attribute = (close < 0 ? text : text.slice(0, close)).trim()
		if (close >= 0) this.body = null
		if (!attribute) return
		const found = attributeLine.exec(attribute)
		if (!found) {
			this.skipped(attribute)
			return
		}
		const [, type, name, keys, comment] = found
		const parts = [plainLabel(`${type} ${name}`)]
		if (keys) parts.push(keys.replace(/\s*,\s*/g, ', '))
		if (comment) parts.push(`*${plainLabel(comment)}*`)
		entity.attributes.push(parts.join(' '))
	}

	/** Reads `subgraph id [title]`, `subgraph "Title"` or `subgraph title`: a group inside the one open now. */
	readSubgraph(rest: string): void {
		let id: string
		let title: string
		const titled = /^([^\s[\]"]+)\s*\[(.*)\]$/s.exec(rest)
		if (titled) {
			id = titled[1]
			title = labelText(titled[2])
		} else if (rest) {
			id = rest.startsWith('"') && rest.endsWith('"') ? rest.slice(1, -1) : rest
			title = labelText(rest)
		} else {
			id = `subgraph-${++this.autoGroups}`
			title = ''
		}
		noteGroup(this.graph, id, title, this.subgraphs[this.subgraphs.length - 1])
		this.subgraphs.push(id)
	}

	/**
	 * Reads a styling line (`style`, `classDef`, `class`).
	 * @returns Whether it was one.
	 */
	readStyling(keyword: string, rest: string): boolean {
		if (keyword !== 'style' && keyword !== 'classDef' && keyword !== 'class') return false
		const found = /^(\S+)\s+(.*)$/s.exec(rest)
		if (!found) return true
		const names = found[1].split(',')
		if (keyword === 'class') {
			for (const id of names) this.styleClasses.set(id, [...(this.styleClasses.get(id) ?? []), ...found[2].trim().split(',')])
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

	/** Reads one statement after the header. */
	read(statement: string): void {
		if (this.inDescription) {
			this.inDescription = !statement.includes('}')
			return
		}
		if (this.body) {
			this.readBodyLine(statement)
			return
		}
		const keyword = /^[\w-]+/.exec(statement)?.[0] ?? ''
		const rest = statement.slice(keyword.length).trim()
		let found: RegExpExecArray | null

		if (keyword === 'direction') {
			const direction = directionAliases[rest.toUpperCase()]
			if (this.subgraphs.length) this.graph.warnings.add('A subgraph’s own direction was ignored: the whole diagram flows one way.')
			else if (direction) this.graph.direction = direction
			return
		}
		if (keyword === 'subgraph') return this.readSubgraph(rest)
		if (keyword === 'end' && !rest) {
			if (this.subgraphs.length) this.subgraphs.pop()
			else this.graph.warnings.add('An “end” with no subgraph open was skipped.')
			return
		}
		if (this.readStyling(keyword, rest)) return
		if (keyword === 'accTitle' || keyword === 'accDescr') {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			this.inDescription = keyword === 'accDescr' && rest.startsWith('{') && !rest.includes('}')
			return
		}
		if ((found = relationshipLine.exec(statement))) {
			const [, fromName, fromAlias, fromClasses, fromCard, how, toCard, toName, toAlias, toClasses, label] = found
			const from = this.mention(fromName, fromAlias, fromClasses)
			const to = this.mention(toName, toAlias, toClasses)
			const text = label !== undefined ? labelText(label) : ''
			this.graph.edges.push({
				from,
				to,
				line: how === '--' || how === 'to' ? 'solid' : 'dotted',
				startHead: headOf.get(fromCard)!,
				endHead: headOf.get(toCard)!,
				length: 1,
				...(text ? { text } : {})
			})
			return
		}
		if ((found = entityLine.exec(statement))) {
			const [, name, alias, classes, block] = found
			const id = this.mention(name, alias, classes)
			if (block === undefined) return
			this.body = this.entities.get(id)!
			this.readBodyLine(block.slice(1))
			return
		}
		this.skipped(statement)
	}
}

/**
 * Relationships to or from a subgraph go to its first entity instead, since frames don't hold lines; the
 * nodes their mentions made under the subgraph's id go. One to an empty subgraph is left out.
 */
function attachGroupEdges(graph: Graph): void {
	for (const id of graph.groups.keys()) {
		if (!graph.nodes.has(id)) continue
		graph.nodes.delete(id)
		for (const group of graph.groups.values()) group.members = group.members.filter((member) => member !== id)
	}
	/** The first entity in a subgraph, its own first, then in the subgraphs inside it in order. */
	const firstIn = (id: string): string | undefined => {
		const group = graph.groups.get(id)!
		return group.members[0] ?? group.children.map(firstIn).find(Boolean)
	}
	const attached = new Set<string>()
	const empty = new Set<string>()
	graph.edges = graph.edges.flatMap((edge) => {
		const ends = [edge.from, edge.to].map((end) => {
			const group = graph.groups.get(end)
			if (!group) return end
			const first = firstIn(end)
			;(first ? attached : empty).add(group.title || end)
			return first
		})
		return ends[0] && ends[1] ? [{ ...edge, from: ends[0], to: ends[1] }] : []
	})
	if (attached.size) graph.warnings.add(`Relationships to or from a subgraph (${[...attached].join(', ')}) were attached to its first entity, since frames don’t hold lines.`)
	if (empty.size) graph.warnings.add(`Relationships to an empty subgraph (${[...empty].join(', ')}) were left out.`)
}

/**
 * Reads an ER diagram's code.
 * @throws MermaidError when it doesn't start with an ER diagram's header.
 */
function parseErDiagram(source: string): Graph {
	const statements = statementsOf(source)
	if (!statements.length || statements[0] !== 'erDiagram') {
		throw new MermaidError('This doesn’t look like a Mermaid entity relationship diagram: it should start with “erDiagram”.')
	}
	const reader = new ErReader()
	for (const statement of statements.slice(1)) reader.read(statement)
	const { graph } = reader
	if (reader.body) graph.warnings.add('An entity’s “{” wasn’t closed with “}”; it was closed at the end of the code.')
	if (reader.subgraphs.length) graph.warnings.add('A subgraph wasn’t closed with “end”; it was closed at the end of the code.')

	for (const [id, entity] of reader.entities) {
		const node = graph.nodes.get(id)!
		node.text = [bold(entity.title), ...(entity.attributes.length ? ['', ...entity.attributes] : [])].join('\n')
		if (entity.attributes.length) node.look = { align: 'left' }
	}
	attachGroupEdges(graph)
	for (const [id, classes] of reader.styleClasses) graph.nodes.get(id)?.classes.push(...classes)
	for (const [id, style] of reader.styles) {
		const node = graph.nodes.get(id)
		if (node) node.style = style
	}
	return graph
}

/**
 * The canvas elements for Mermaid entity relationship code (`erDiagram`): a box for each entity listing its
 * attributes, a frame for each subgraph and a line with crow's-foot ends for each relationship, attached to
 * both entities and laid out in layers.
 * @throws MermaidError when the code isn't an ER diagram, or has no entities.
 * @example erToElements('erDiagram\n  CUSTOMER ||--o{ ORDER : places', { x: 0, y: 0 }, measure, Math.random)
 */
export function erToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const result = graphToElements(parseErDiagram(source), at, measure, random, 'This ER diagram has no entities to draw.')
	return result
}

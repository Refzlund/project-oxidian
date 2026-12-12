/*
	──────────────────────────────
	  Mermaid requirement diagrams to shapes
	──────────────────────────────
	Reads `requirementDiagram` code into a `Graph` (`mermaid-graph.ts`): each requirement and element
	becomes one box whose Markdown text holds its kind in guillemets («Functional Requirement»), its
	name in bold and its fields below (ID, Text, Risk, Verification; Type, Doc Ref), and each
	relationship an attached arrow labelled with its kind («satisfies»).

	→ KEY: the code is read line by line, not split at `;`, since a requirement's text is prose.
	→ NOTE: as Mermaid draws them, `contains` is a solid line marked at the container's end and every
	  other relationship a dashed arrow to its destination. The container's circle-with-a-plus is an
	  open circle here, and the warnings say so. Styling other than `#rgb` / `#rrggbb` fill, line and
	  text colours is left out.
*/

import type { Point } from './geometry'
import { coloursOf, labelText, MermaidError, plainLabel, quoteOf, sourceLines, styleLeftOutWarning, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, noteNode, type Graph } from './mermaid-graph'

/** A requirement or element as read so far: what its box will show. */
interface Block {
	/** Its kind as shown in guillemets: `Requirement`, `Functional Requirement` …, or `Element`. */
	kind: string
	/** Its name as shown, ready as Markdown. */
	name: string
	/** Its fields as shown (`ID: 1`), in the order Mermaid shows them. */
	fields: Map<string, string>
}

/** The kinds of requirement, by keyword (lower case), as Mermaid shows them. */
const requirementKinds: Record<string, string> = {
	requirement: 'Requirement',
	functionalrequirement: 'Functional Requirement',
	interfacerequirement: 'Interface Requirement',
	performancerequirement: 'Performance Requirement',
	physicalrequirement: 'Physical Requirement',
	designconstraint: 'Design Constraint'
}

/** Each field a block may have, by keyword (lower case): its label, in the order shown. */
const fieldLabels: Record<string, string> = { id: 'ID', text: 'Text', risk: 'Risk', verifymethod: 'Verification', type: 'Type', docref: 'Doc Ref' }

/** The fields whose values are one of SysML's words (`high`, `test`), shown capitalised as Mermaid shows them. */
const enumerated = new Set(['risk', 'verifymethod'])

/** The kinds of relationship. */
const relationKinds = ['contains', 'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces']

/** A block's or relationship end's name: quoted, or anything up to blank space, a brace or a colon. */
const blockName = '("[^"]*"|[^\\s{}:"]+)'

/** `<kind> name:::classes {`. */
const blockLine = new RegExp(`^(\\w+)\\s+${blockName}(?::::([\\w-]+(?:,[\\w-]+)*))?\\s*\\{\\s*(\\})?$`)

/** `source - kind -> destination`. */
const forwardLine = new RegExp(`^${blockName}\\s*-\\s*(\\w+)\\s*->\\s*${blockName}$`)

/** `destination <- kind - source`. */
const backwardLine = new RegExp(`^${blockName}\\s*<-\\s*(\\w+)\\s*-\\s*${blockName}$`)

/** `name:::classes` on a line of its own. */
const styledLine = new RegExp(`^${blockName}:::([\\w-]+(?:,[\\w-]+)*)$`)

/** A name or value as it will be shown: quoted, Markdown kept; bare, read as written. */
const shown = (raw: string) => (raw.startsWith('"') ? labelText(raw) : plainLabel(raw.trim()))

/** A name's id: without its quotes. */
const idOf = (raw: string) => (raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw)

/** Reads a requirement diagram's lines into a graph and the boxes its blocks will show. */
class RequirementReader {
	/** The graph being filled: a node per requirement or element, an edge per relationship. */
	readonly graph: Graph = newGraph('TD')
	/** Each requirement and element by id, in the order first mentioned. */
	readonly blocks = new Map<string, Block>()
	/** The block whose `{ … }` fields are open, if any. */
	open: Block | null = null
	/** Colours from `style` lines, applied once every block is known. */
	readonly styles = new Map<string, Colours>()
	/** Classes given by `class` lines and `:::`, likewise applied at the end. */
	readonly styleClasses = new Map<string, string[]>()
	/** Whether some relationship is `contains`, whose mark is drawn as the nearest end. */
	containment = false
	/** Whether a multi-line accessible description (`accDescr { … }`) is open, to be skipped. */
	inDescription = false

	/** Gives classes to block `id`. */
	addClasses(id: string, classes: string): void {
		this.styleClasses.set(id, [...(this.styleClasses.get(id) ?? []), ...classes.split(',')])
	}

	/** The node for name `raw`, made on its first mention (a relationship may name a block before it's defined). */
	mention(raw: string): string {
		const id = idOf(raw)
		noteNode(this.graph, id, { text: `**${shown(raw)}**` })
		return id
	}

	/** Reads a line of an open block: a `key: value` field, or the `}` that closes it. */
	readField(text: string): void {
		if (text === '}') {
			this.open = null
			return
		}
		const found = /^(\w+)\s*:\s*(.*?)\s*(\})?$/.exec(text)
		const key = found?.[1].toLowerCase() ?? ''
		if (!found || !fieldLabels[key]) {
			this.skipped(text)
			return
		}
		const value = enumerated.has(key) ? found[2].charAt(0).toUpperCase() + found[2].slice(1).toLowerCase() : found[2]
		if (value) this.open!.fields.set(key, `${fieldLabels[key]}: ${shown(value)}`)
		if (found[3]) this.open = null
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
			for (const id of names) this.addClasses(id, found[2].trim())
			return true
		}
		const { colours, leftOut } = coloursOf(found[2])
		if (leftOut) this.graph.warnings.add(styleLeftOutWarning)
		const into = keyword === 'style' ? this.styles : this.graph.classes
		for (const id of names) into.set(id, { ...into.get(id), ...colours })
		return true
	}

	/** Adds a relationship from `source` to `destination`. */
	relate(source: string, kind: string, destination: string): void {
		const contains = kind === 'contains'
		if (contains) this.containment = true
		this.graph.edges.push({
			from: this.mention(source),
			to: this.mention(destination),
			line: contains ? 'solid' : 'dotted',
			startHead: contains ? 'circle-open' : 'none',
			endHead: contains ? 'none' : 'arrow',
			length: 1,
			text: `«${kind}»`
		})
	}

	/** Says a line was skipped. */
	skipped(text: string): void {
		this.graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(text)}.`)
	}

	/** Reads one line after the header. */
	read(text: string): void {
		if (this.inDescription) {
			this.inDescription = !text.includes('}')
			return
		}
		if (this.open) return this.readField(text)
		const keyword = /^[\w-]+/.exec(text)?.[0] ?? ''
		const rest = text.slice(keyword.length).trim()
		let found: RegExpExecArray | null

		if (keyword === 'direction') {
			const direction = directionAliases[rest.toUpperCase()]
			if (direction) this.graph.direction = direction
			return
		}
		if (this.readStyling(keyword, rest)) return
		// A title or accessible text is not drawn.
		if (keyword === 'title' || keyword === 'accTitle') return
		if (keyword === 'accDescr') {
			this.inDescription = rest.startsWith('{') && !rest.includes('}')
			return
		}
		if ((found = forwardLine.exec(text)) && relationKinds.includes(found[2].toLowerCase())) return this.relate(found[1], found[2].toLowerCase(), found[3])
		if ((found = backwardLine.exec(text)) && relationKinds.includes(found[2].toLowerCase())) return this.relate(found[3], found[2].toLowerCase(), found[1])
		if ((found = blockLine.exec(text))) {
			const [, word, rawName, classes, closed] = found
			const kind = word.toLowerCase() === 'element' ? 'Element' : requirementKinds[word.toLowerCase()]
			if (kind) {
				const id = this.mention(rawName)
				const block: Block = { kind, name: shown(rawName), fields: new Map() }
				this.blocks.set(id, block)
				if (classes) this.addClasses(id, classes)
				if (!closed) this.open = block
				return
			}
		}
		if ((found = styledLine.exec(text))) {
			this.addClasses(this.mention(found[1]), found[2])
			return
		}
		this.skipped(text)
	}
}

/** The Markdown a block's box shows: its kind in guillemets, its name in bold, then its fields after a blank line. */
function blockText(block: Block): string {
	// A name in bold already (`**…**`, `__…__`) is kept as it is: bold can't nest.
	const head = `«${block.kind}»\n${/\*\*|__/.test(block.name) ? block.name : `**${block.name}**`}`
	const order = Object.keys(fieldLabels).filter((key) => block.fields.has(key))
	return order.length ? `${head}\n\n${order.map((key) => block.fields.get(key)).join('\n')}` : head
}

/**
 * Reads a requirement diagram's code.
 * @throws MermaidError when it doesn't start with a requirement diagram's header.
 */
function parseRequirementDiagram(source: string): Graph {
	const lines = sourceLines(source).map((line) => line.text)
	if (!lines.length || !/^requirementDiagram$/.test(lines[0])) {
		throw new MermaidError('This doesn’t look like a Mermaid requirement diagram: it should start with “requirementDiagram”.')
	}
	const reader = new RequirementReader()
	for (const line of lines.slice(1)) reader.read(line)
	const { graph } = reader
	if (reader.open) graph.warnings.add('A requirement’s or element’s “{” wasn’t closed with “}”; it was closed at the end of the code.')

	for (const [id, block] of reader.blocks) {
		const node = graph.nodes.get(id)!
		node.text = blockText(block)
		if (block.fields.size) node.look = { align: 'left' }
	}
	for (const [id, classes] of reader.styleClasses) graph.nodes.get(id)?.classes.push(...classes)
	for (const [id, style] of reader.styles) {
		const node = graph.nodes.get(id)
		if (node) node.style = style
	}
	if (reader.containment) graph.warnings.add('The “contains” mark (a circle with a plus) was drawn as an open circle at the container’s end.')
	return graph
}

/**
 * The canvas elements for Mermaid requirement diagram code (`requirementDiagram`): a box for each
 * requirement and element listing its fields, and an attached arrow labelled with its kind for each
 * relationship, laid out in layers.
 * @throws MermaidError when the code isn't a requirement diagram, or has nothing to draw.
 * @example requirementToElements('requirementDiagram\n  element e {\n  }\n  e - satisfies -> r', { x: 0, y: 0 }, measure, Math.random)
 */
export function requirementToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const result = graphToElements(parseRequirementDiagram(source), at, measure, random, 'This requirement diagram has no requirements or elements to draw.')
	return result
}

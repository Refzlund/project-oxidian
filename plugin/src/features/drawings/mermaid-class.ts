/*
	──────────────────────────────
	  Mermaid class diagrams to shapes
	──────────────────────────────
	Reads `classDiagram` code into a `Graph` (`mermaid-graph.ts`): each class becomes one box whose
	Markdown text holds its annotations, its name in bold, then its attributes and its methods; each
	relation an attached arrow with UML's ends; each namespace a frame; each note a tinted box.

	→ KEY: members are escaped (`plainLabel`), so `List~int~` shows as `List<int>` and `*`, `$`, `#`
	  and `~` show as written instead of turning into Markdown.
	→ NOTE: what the canvas can't show is swapped for the nearest thing it can, and the warnings say so:
	  a relation's multiplicities go into its one label (`start : end`), a lollipop interface is its
	  name with an open circle where the line meets it, dotted relations are dashed. Styling other than
	  `#rgb` / `#rrggbb` fill, line and text colours is left out, as are clicks, links and callbacks.
*/

import type { Point } from './geometry'
import { coloursOf, labelText, MermaidError, plainLabel, quoteOf, statementsOf, styleLeftOutWarning, type Colours, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { directionAliases, graphToElements, newGraph, noteGroup, noteNode, putInGroup, type Graph } from './mermaid-graph'
import type { HeadType } from './model'

/** A class as read so far: what its box will show. */
interface ClassBox {
	/** The label shown instead of its name (`class A["Label"]`), ready as Markdown. */
	label?: string
	/** Its generic type (`Square~Shape~`), as written between the outer tildes. */
	generic?: string
	/** Its annotations (`<<interface>>`), without the angle brackets, in the order given. */
	annotations: string[]
	/** Its attributes (members without parentheses), as written. */
	attributes: string[]
	/** Its methods (members with parentheses), as written. */
	methods: string[]
	/** Whether the code declared it or described it, rather than only naming it as a lollipop interface. */
	described: boolean
}

/** A class name: a backtick-quoted name, or letters, digits and `_` with single dashes between them. */
const name = '(`[^`]+`|[\\p{L}\\p{N}_]+(?:-[\\p{L}\\p{N}_]+)*)'

/** `class Name~T~["Label"]:::style <<annotation>> {`, every part after the name optional. */
const declaration = new RegExp(`^class\\s+${name}(?:~([^\\s{[:]+)~)?(?:\\s*\\[\\s*("[^"]*"|[^\\]]*)\\s*\\])?(?::::([\\w-]+(?:,[\\w-]+)*))?\\s*(?:<<\\s*(.*?)\\s*>>)?\\s*(\\{.*)?$`, 'u')

/**
 * A relation: a name, an optional quoted multiplicity, the start end, the line (`--` or `..`), the end
 * end, an optional quoted multiplicity, a name, then an optional `: label`. An `o` end stands apart
 * from a name (`o--`, `--o `), as Mermaid reads it.
 */
const relation = new RegExp(
	`^${name}\\s*(?:"([^"]*)"\\s*)?(<\\||\\*|o(?=--|\\.\\.)|<|\\(\\))?(--|\\.\\.)(\\|>|\\*|o(?![\\p{L}\\p{N}_])|>|\\(\\))?\\s*(?:"([^"]*)"\\s*)?${name}\\s*(?::(.*))?$`,
	'u'
)

/** A member given on its own line: `Name : +member`. */
const memberLine = new RegExp(`^${name}\\s*:(?!::)(.*)$`, 'u')

/** Classes given to a class on their own line: `Name:::style`. */
const styledLine = new RegExp(`^${name}:::([\\w-]+(?:,[\\w-]+)*)$`, 'u')

/** An annotation given on its own line: `<<interface>> Name`. */
const annotationLine = new RegExp(`^<<\\s*(.*?)\\s*>>\\s*${name}$`, 'u')

/** A note for a class: `note for Name "text"`. */
const noteForLine = new RegExp(`^note\\s+for\\s+${name}\\s+"(.*)"$`, 'u')

/** `namespace A.B["Label"] {`. */
const namespaceLine = /^namespace\s+([\p{L}\p{N}_.-]+)(?:\s*\[\s*("[^"]*"|[^\]]*)\s*\])?\s*\{$/u

/** What each end mark of a relation draws. */
const endHeads: Record<string, HeadType> = {
	'<|': 'triangle-open',
	'|>': 'triangle-open',
	'*': 'diamond',
	o: 'diamond-open',
	'<': 'arrow',
	'>': 'arrow',
	'()': 'circle-open'
}

/** The tint notes are drawn in: the canvas's own yellow, which suits light and dark themes. */
const noteFill = 'yellow'

/** A name as written, without the backticks that let it hold any character. */
const bareName = (raw: string) => (raw.startsWith('`') && raw.endsWith('`') ? raw.slice(1, -1) : raw)

/**
 * Mermaid's generic types written with tildes (`List~List~int~~`) as angle brackets (`List<List<int>>`).
 * A tilde between two word characters opens one, a tilde after an opened one closes it, and any other
 * tilde (the package visibility mark, `~internal()`) stays a tilde.
 */
function genericsShown(text: string): string {
	let depth = 0
	let shown = ''
	for (let i = 0; i < text.length; i++) {
		const c = text[i]
		if (c !== '~') {
			shown += c
			continue
		}
		const before = /[\p{L}\p{N}_]/u.test(text[i - 1] ?? '')
		const after = /[\p{L}\p{N}_]/u.test(text[i + 1] ?? '')
		if (before && after) {
			depth++
			shown += '<'
		} else if (depth > 0) {
			depth--
			shown += '>'
		} else shown += c
	}
	return shown
}

/**
 * A label as it will be shown: a Markdown string (`` "`**bold**`" ``) stays Markdown, anything else
 * reads as written.
 */
function shownLabel(raw: string): string {
	const trimmed = raw.trim()
	const markdown = /^"`[\s\S]*`"$/.test(trimmed)
	return markdown ? labelText(trimmed) : plainLabel(labelText(trimmed))
}

/** Reads a class diagram's statements into a graph and the boxes its classes will show. */
class ClassReader {
	/** The graph being filled: a node per class and note, an edge per relation, a group per namespace. */
	readonly graph: Graph = newGraph('TD')
	/** Each class by its name, in the order first mentioned. */
	readonly boxes = new Map<string, ClassBox>()
	/** The class whose `{ … }` body is open, if any. */
	body: ClassBox | null = null
	/** The namespaces open now, innermost last, by group id. */
	readonly namespaces: string[] = []
	/** Colours from `style` lines, applied once every class is known (a style may come first). */
	readonly styles = new Map<string, Colours>()
	/** Classes given by `cssClass` lines, likewise applied at the end. */
	readonly styleClasses = new Map<string, string[]>()
	/** How many notes so far, for their ids. */
	notes = 0
	/** Whether some relation had multiplicities folded into its label. */
	multiplicities = false
	/** Whether a multi-line accessible description (`accDescr { … }`) is open, to be skipped. */
	inDescription = false

	/** The class `raw` names (backticks allowed), made with its node when it's the first mention. */
	classOf(raw: string): ClassBox {
		const id = bareName(raw)
		let box = this.boxes.get(id)
		if (!box) {
			box = { annotations: [], attributes: [], methods: [], described: false }
			this.boxes.set(id, box)
			noteNode(this.graph, id)
		}
		return box
	}

	/** Adds one member (or an annotation) to a class: with parentheses a method, else an attribute. */
	addMember(box: ClassBox, raw: string): void {
		const member = raw.trim()
		if (!member) return
		box.described = true
		const annotation = /^<<\s*(.*?)\s*>>$/.exec(member)
		if (annotation) box.annotations.push(annotation[1])
		else if (member.includes('(')) box.methods.push(member)
		else box.attributes.push(member)
	}

	/**
	 * Reads a line of an open class body: a member, or the `}` that closes it (with a member before it
	 * on the same line, as `class A { +x }` writes it).
	 */
	readBodyLine(text: string): void {
		const close = text.indexOf('}')
		if (close < 0) {
			this.addMember(this.body!, text)
			return
		}
		this.addMember(this.body!, text.slice(0, close))
		this.body = null
	}

	/** Reads `class …`: the class, its label, generic type, style classes, annotation and maybe a body. */
	readDeclaration(found: RegExpExecArray): void {
		const [, rawName, generic, label, classes, annotation, body] = found
		const box = this.classOf(rawName)
		const id = bareName(rawName)
		box.described = true
		if (generic) box.generic = generic
		if (label !== undefined && label.trim()) box.label = shownLabel(label)
		if (classes) this.graph.nodes.get(id)!.classes.push(...classes.split(','))
		if (annotation) box.annotations.push(annotation)
		const namespace = this.namespaces[this.namespaces.length - 1]
		if (namespace !== undefined) putInGroup(this.graph, id, namespace)
		if (body !== undefined) {
			this.body = box
			this.readBodyLine(body.slice(1))
		}
	}

	/** Reads a relation: an edge between two classes with its ends, line, label and multiplicities. */
	readRelation(found: RegExpExecArray): void {
		const [, fromName, fromCount, startMark, line, endMark, toCount, toName, rawLabel] = found
		const from = bareName(fromName)
		const to = bareName(toName)
		this.classOf(fromName)
		this.classOf(toName)
		const label = rawLabel !== undefined ? labelText(rawLabel) : ''
		const counts = fromCount !== undefined || toCount !== undefined ? `${fromCount?.trim() || '–'} : ${toCount?.trim() || '–'}` : ''
		if (counts) this.multiplicities = true
		const text = [label, counts].filter(Boolean).join('\n')
		this.graph.edges.push({
			from,
			to,
			line: line === '..' ? 'dotted' : 'solid',
			startHead: endHeads[startMark ?? ''] ?? 'none',
			endHead: endHeads[endMark ?? ''] ?? 'none',
			length: 1,
			...(text ? { text } : {})
		})
	}

	/** Reads `namespace A.B["Label"] {`: a frame for each part of a dotted name, inside the one open now. */
	readNamespace(found: RegExpExecArray): void {
		const [, dotted, label] = found
		let parent = this.namespaces[this.namespaces.length - 1]
		const parts = dotted.split('.').filter(Boolean)
		parts.forEach((part, i) => {
			const id = parent === undefined ? part : `${parent}.${part}`
			const last = i === parts.length - 1
			const title = last && label !== undefined && label.trim() ? labelText(label) : part
			const group = noteGroup(this.graph, id, title, parent)
			if (last && label !== undefined && label.trim()) group.title = title
			parent = id
		})
		this.namespaces.push(parent!)
	}

	/** Reads a note: a tinted box, with a dashed line to the class it's for. */
	readNote(text: string, forName?: string): void {
		const id = `note:${++this.notes}`
		const shown = labelText(text.replace(/\\n/g, '\n'))
		noteNode(this.graph, id, { text: shown, look: { fill: noteFill } })
		const namespace = this.namespaces[this.namespaces.length - 1]
		if (namespace !== undefined) putInGroup(this.graph, id, namespace)
		if (forName === undefined) return
		this.classOf(forName)
		this.graph.edges.push({ from: id, to: bareName(forName), line: 'dotted', startHead: 'none', endHead: 'none', length: 1 })
	}

	/**
	 * Reads a styling line (`style`, `classDef`, `cssClass`).
	 * @returns Whether it was one.
	 */
	readStyling(keyword: string, rest: string): boolean {
		if (keyword === 'style' || keyword === 'classDef') {
			const found = /^(\S+)\s+(.*)$/s.exec(rest)
			if (!found) return true
			const { colours, leftOut } = coloursOf(found[2])
			if (leftOut) this.graph.warnings.add(styleLeftOutWarning)
			for (const id of found[1].split(',')) {
				const into = keyword === 'style' ? this.styles : this.graph.classes
				into.set(id, { ...into.get(id), ...colours })
			}
			return true
		}
		if (keyword === 'cssClass') {
			const found = /^"([^"]*)"\s+(\S+)$/.exec(rest)
			if (!found) return true
			for (const id of found[1].split(',')) {
				const key = bareName(id.trim())
				this.styleClasses.set(key, [...(this.styleClasses.get(key) ?? []), found[2]])
			}
			return true
		}
		return false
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
			if (direction) this.graph.direction = direction
			return
		}
		if (statement === '}') {
			if (this.namespaces.length) this.namespaces.pop()
			else this.graph.warnings.add('A “}” with nothing open was skipped.')
			return
		}
		if (this.readStyling(keyword, rest)) return
		if (keyword === 'click' || keyword === 'link' || keyword === 'callback') {
			this.graph.warnings.add('Click actions and links (click, link, callback) were left out.')
			return
		}
		if (keyword === 'accTitle' || keyword === 'accDescr') {
			// A multi-line description (`accDescr { … }`) runs to its closing brace.
			this.inDescription = keyword === 'accDescr' && rest.startsWith('{') && !rest.includes('}')
			return
		}
		if ((found = namespaceLine.exec(statement))) return this.readNamespace(found)
		if ((found = noteForLine.exec(statement))) return this.readNote(found[2], found[1])
		if (keyword === 'note' && (found = /^"(.*)"$/s.exec(rest))) return this.readNote(found[1])
		if ((found = declaration.exec(statement))) return this.readDeclaration(found)
		if ((found = relation.exec(statement))) return this.readRelation(found)
		if ((found = annotationLine.exec(statement))) {
			const box = this.classOf(found[2])
			box.described = true
			box.annotations.push(found[1])
			return
		}
		if ((found = styledLine.exec(statement))) {
			this.classOf(found[1])
			this.graph.nodes.get(bareName(found[1]))!.classes.push(...found[2].split(','))
			return
		}
		if ((found = memberLine.exec(statement))) {
			this.addMember(this.classOf(found[1]), found[2])
			return
		}
		if ((found = new RegExp(`^${name}$`, 'u').exec(statement))) {
			this.classOf(found[1]).described = true
			return
		}
		this.graph.warnings.add(`A line that couldn’t be read was skipped: ${quoteOf(statement)}.`)
	}
}

/**
 * The Markdown a class's box shows: its annotations in guillemets, its name in bold, then its
 * attributes, then its methods, each part after a blank line.
 */
function classText(id: string, box: ClassBox): string {
	const generic = box.generic ? `<${genericsShown(box.generic)}>` : ''
	const title = box.label ?? plainLabel(`${id}${generic}`)
	const head = [...box.annotations.map((annotation) => `«${plainLabel(annotation)}»`), `**${title}**`].join('\n')
	const members = [box.attributes, box.methods].filter((part) => part.length).map((part) => part.map((member) => plainLabel(genericsShown(member))).join('\n'))
	return [head, ...members].join('\n\n')
}

/**
 * Reads a class diagram's code.
 * @throws MermaidError when it doesn't start with a class diagram's header.
 */
function parseClassDiagram(source: string): Graph {
	const statements = statementsOf(source)
	if (!statements.length || !/^classDiagram(?:-v2)?$/.test(statements[0])) {
		throw new MermaidError('This doesn’t look like a Mermaid class diagram: it should start with “classDiagram”.')
	}
	const reader = new ClassReader()
	for (const statement of statements.slice(1)) reader.read(statement)
	const { graph } = reader
	if (reader.body) graph.warnings.add('A class’s “{” wasn’t closed with “}”; it was closed at the end of the code.')
	if (reader.namespaces.length) graph.warnings.add('A namespace wasn’t closed with “}”; it was closed at the end of the code.')

	// Every edge's lollipop end, to tell an interface named only there from a class.
	const lollipops = new Set<string>()
	for (const edge of graph.edges) {
		if (edge.startHead === 'circle-open') lollipops.add(edge.from)
		if (edge.endHead === 'circle-open') lollipops.add(edge.to)
	}
	for (const [id, box] of reader.boxes) {
		const node = graph.nodes.get(id)!
		if (lollipops.has(id) && !box.described) {
			node.shape = 'text'
			node.text = plainLabel(id)
			continue
		}
		node.text = classText(id, box)
		if (box.attributes.length || box.methods.length) node.look = { align: 'left' }
	}
	for (const [id, classes] of reader.styleClasses) graph.nodes.get(id)?.classes.push(...classes)
	for (const [id, style] of reader.styles) {
		const node = graph.nodes.get(id)
		if (node) node.style = style
	}
	if (reader.multiplicities) graph.warnings.add('Multiplicities (such as “1” and “*”) were written into their relation’s label as “start : end”, since a line has one label.')
	return graph
}

/**
 * The canvas elements for Mermaid class diagram code (`classDiagram`): a box for each class listing its
 * members, a frame for each namespace, a tinted box for each note and an attached arrow for each relation,
 * laid out in layers.
 * @throws MermaidError when the code isn't a class diagram, or has no classes.
 * @example classToElements('classDiagram\n  Animal <|-- Duck', { x: 0, y: 0 }, measure, Math.random)
 */
export function classToElements(source: string, at: Point, measure: MeasureLabel, random: () => number): MermaidResult {
	const result = graphToElements(parseClassDiagram(source), at, measure, random, 'This class diagram has no classes to draw.')
	return result
}

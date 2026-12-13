/*
	──────────────────────────────
	   Mermaid: graphs to shapes
	──────────────────────────────
	A diagram of boxes joined by links (a flowchart, a class, state, entity or requirement diagram, C4,
	an architecture diagram) read into a `Graph` becomes the canvas's own shapes, frames and attached
	arrows here, laid out in layers the way Mermaid draws them, so it stays editable.

	→ KEY: a converter fills a `Graph` (`newGraph`, `noteNode`) and hands it to `graphToElements`.
	→ NOTE: the layout is a plain layered one: ranks by longest path (loops broken where a depth-first
	  walk finds them), a few sweeps to cut crossings, then each node pulled towards its neighbours. A
	  group is laid out on its own and placed as one block, so frames never overlap anything, but a
	  group takes up a whole rank of its parent and arrows into it get no special routing. Arrows get
	  two points (three, bowed apart, when two link the same shapes); the editor routes attached arrows
	  itself once they're on the canvas, so a long arrow may cross a shape until it's moved.
	→ Pure: no DOM. Text is measured through a function the editor passes in.
*/

import { attachPoint, center, withPoints, type Point, type Rect } from './geometry'
import { fontSize, MermaidError, Shapes, type BoxLook, type Colours, type LineLook, type MeasureLabel, type MermaidResult, type Size } from './mermaid-common'
import { isBox, isPath, type BoxElement, type DrawingElement, type HeadType, type PathElement } from './model'

/** Which way a graph flows: top to bottom, bottom to top, left to right or right to left. */
export type FlowDirection = 'TD' | 'BT' | 'LR' | 'RL'

/** Mermaid's ways of writing a direction (the old one-character ones too), as the two-letter ones. */
export const directionAliases: Record<string, FlowDirection> = { TB: 'TD', TD: 'TD', BT: 'BT', LR: 'LR', RL: 'RL', '>': 'LR', '<': 'RL', '^': 'BT', V: 'TD' }

/** A box of the graph. */
export interface GraphNode {
	id: string
	/** Its label as it will be shown (Markdown); its id when it has none. */
	text: string
	/**
	 * Its shape: the canvas's (`rectangle`, `rounded`, `stadium`, `circle`, `double circle`, `diamond`,
	 * `ellipse`, `text`) or another name of Mermaid's, which becomes the nearest (a rectangle) with a warning.
	 */
	shape: string
	/** Classes given with `:::name` or `class`, in the order given. */
	classes: string[]
	/** Colours from its own `style` lines, which win over its classes'. */
	style: Colours
	/** When it was first mentioned, counting nodes and groups: keeps the layout in the order written. */
	order: number
	/** Its size, when it isn't the size its label needs (a state diagram's start dot, a fork bar). */
	size?: Size
	/** More settings for its shape (alignment, font size, line style, a fixed fill …), applied last. */
	look?: BoxLook
}

/** A link between two nodes. */
export interface GraphEdge {
	from: string
	to: string
	/** How it's drawn; an invisible one only steers the layout. */
	line: 'solid' | 'dotted' | 'thick' | 'invisible'
	startHead: HeadType
	endHead: HeadType
	/** The fewest ranks it spans: 1 normally. */
	length: number
	/** Its label (Markdown), if it has one. */
	text?: string
	/** More settings for the arrow, applied last. */
	look?: LineLook
}

/** A group: a named set of nodes and smaller groups, drawn as a frame around them. */
export interface GraphGroup {
	id: string
	/** Its title, the frame's name. */
	title: string
	/** The nodes directly in it (not those of the groups inside it). */
	members: string[]
	/** The groups directly inside it. */
	children: string[]
	/** The group it's inside, if any. */
	parent?: string
	/** When it was first mentioned, on the same count as the nodes' `order`. */
	order: number
}

/** A graph as read from the code. */
export interface Graph {
	direction: FlowDirection
	/** By id, in the order first mentioned. */
	nodes: Map<string, GraphNode>
	edges: GraphEdge[]
	/** By id, outer groups before the groups inside them. */
	groups: Map<string, GraphGroup>
	/** Colours of each class (`classDef`); `default` applies to nodes without a class. */
	classes: Map<string, Colours>
	/** Distinct sentences for the user (see `MermaidResult.warnings`). */
	warnings: Set<string>
	/** The next `order` to give a node or group. */
	nextOrder: number
}

/** An empty graph flowing `direction`. */
export function newGraph(direction: FlowDirection = 'TD'): Graph {
	return { direction, nodes: new Map(), edges: [], groups: new Map(), classes: new Map(), warnings: new Set(), nextOrder: 0 }
}

/**
 * The node `id`, made (a rectangle labelled with its id, in no group) when it's the first mention.
 * @param fields - Settings for a node made now; an existing node is left as it is.
 */
export function noteNode(graph: Graph, id: string, fields: Partial<Omit<GraphNode, 'id' | 'order'>> = {}): GraphNode {
	let node = graph.nodes.get(id)
	if (!node) {
		node = { id, text: id, shape: 'rectangle', classes: [], style: {}, ...fields, order: graph.nextOrder++ }
		graph.nodes.set(id, node)
	}
	return node
}

/**
 * The group `id`, made (titled with its id, inside `parent`) when it's the first mention.
 * @param parent - The group it's inside; a group made inside one is listed among its children.
 */
export function noteGroup(graph: Graph, id: string, title = id, parent?: string): GraphGroup {
	let group = graph.groups.get(id)
	if (!group) {
		group = { id, title, members: [], children: [], order: graph.nextOrder++, ...(parent !== undefined ? { parent } : {}) }
		graph.groups.set(id, group)
		if (parent !== undefined) graph.groups.get(parent)?.children.push(id)
	}
	return group
}

/** Puts node `id` in group `groupId` (taking it out of any other group). */
export function putInGroup(graph: Graph, id: string, groupId: string): void {
	for (const group of graph.groups.values()) group.members = group.members.filter((member) => member !== id)
	graph.groups.get(groupId)?.members.push(id)
}

/*
	──────────────────────────────
	          The shapes
	──────────────────────────────
*/

/** How each shape is drawn on the canvas; `near` names the substitute when it isn't the same shape. */
const canvasShapes: Record<string, { type: 'rectangle' | 'ellipse' | 'diamond' | 'text'; radius?: number; near?: string }> = {
	rectangle: { type: 'rectangle' },
	rounded: { type: 'rectangle', radius: 12 },
	stadium: { type: 'rectangle', radius: 999 },
	circle: { type: 'ellipse' },
	ellipse: { type: 'ellipse' },
	'double circle': { type: 'ellipse', near: 'a circle' },
	diamond: { type: 'diamond' },
	text: { type: 'text' }
}

/** How a shape is drawn here: the same shape when there is one, otherwise the nearest (a rectangle). */
const canvasShapeOf = (shape: string) => canvasShapes[shape] ?? { type: 'rectangle' as const, near: 'a rectangle' }

/**
 * How big a node is drawn: its own size when it has one, else big enough for its label with room
 * around it, and never smaller than a comfortable box. Circles and diamonds are larger, so the label fits
 * inside their curved or slanted sides.
 */
function nodeSize(node: GraphNode, measure: MeasureLabel): Size {
	if (node.size) return node.size
	const label = node.text ? measure(node.text, node.look?.fontSize ?? fontSize) : { w: 0, h: 0 }
	if (node.shape === 'circle' || node.shape === 'double circle') {
		// The label's box fits inside a circle whose diameter is that box's diagonal.
		const side = Math.ceil(Math.max(64, Math.hypot(label.w + 24, label.h + 16)) + (node.shape === 'double circle' ? 12 : 0))
		return { w: side, h: side }
	}
	if (node.shape === 'ellipse') return { w: Math.ceil(Math.max(100, (label.w + 24) * Math.SQRT2)), h: Math.ceil(Math.max(44, (label.h + 12) * Math.SQRT2)) }
	if (node.shape === 'diamond') {
		// A box fits in a diamond twice its width and height (its corners touch the sides).
		return { w: Math.ceil(Math.max(120, 2 * label.w + 24)), h: Math.ceil(Math.max(64, 2 * label.h + 16)) }
	}
	if (node.shape === 'text') return { w: Math.ceil(label.w + 16), h: Math.ceil(Math.max(24, label.h + 8)) }
	const h = Math.ceil(Math.max(44, label.h + 24))
	// A stadium's round ends take half its height each.
	const w = node.shape === 'stadium' ? label.w + h + 8 : label.w + 40
	return { w: Math.ceil(Math.max(100, w)), h }
}

/*
	──────────────────────────────
	          The layout
	──────────────────────────────
	Each subgraph is laid out on its own (`layoutLevel`), innermost first, and then placed in its parent as
	one block the size of its frame. Inside a level, each connected part is laid out in layers
	(`layoutPart`) and the parts are set side by side.
*/

/** Space between ranks, along the flow. */
const rankGap = 80
/** Space between neighbouring shapes in a rank. */
const nodeGap = 40
/** Space next to a long arrow's place-holder in a rank it passes through. */
const passGap = 16
/** How wide a long arrow's place-holder is in a rank it passes through. */
const passWidth = 8
/** Space between parts of a level that nothing links. */
const partGap = 60
/** Space around an arrow's label along the flow, so it doesn't touch the shapes. */
const labelMargin = 16
/** Space inside a frame around what's in it. */
const framePad = 24
/** Space kept above a frame for its name, which the canvas draws just above it. */
const frameLabel = 28
/** The smallest frame inside, for an empty subgraph. */
const emptyFrame: Size = { w: 120, h: 40 }

/** Something placed in one level: a node, or a subgraph as one block. */
interface LevelItem {
	key: string
	w: number
	h: number
}

/** A link between two items of a level, from the edges between what's in them. */
interface LevelEdge {
	from: string
	to: string
	/** The fewest ranks it spans. */
	length: number
	/** Its label's size, which needs room between the ranks. */
	label?: Size
}

/** A level laid out: each item's top-left corner, from the level's own top-left, and the level's size. */
interface LevelLayout {
	at: Map<string, Point>
	w: number
	h: number
}

/** A part laid out on the flow's axes: `a` across the flow, `f` along it, each item's start on both. */
interface PartLayout {
	at: Map<string, { a: number; f: number }>
	across: number
	along: number
}

/**
 * Lays out one level: its connected parts each in layers, set side by side across the flow.
 * @param vertical - Whether the flow runs up or down (TD, BT) rather than sideways.
 * @param reversed - Whether it runs against the axis (BT, RL).
 */
function layoutLevel(items: LevelItem[], edges: LevelEdge[], vertical: boolean, reversed: boolean): LevelLayout {
	const parts = partsOf(items, edges)
	const placed = new Map<string, { a: number; f: number }>()
	let across = 0
	let along = 0
	for (const part of parts) {
		const layout = layoutPart(part.items, part.edges, vertical)
		for (const [key, p] of layout.at) placed.set(key, { a: p.a + across, f: p.f })
		across += layout.across + partGap
		along = Math.max(along, layout.along)
	}
	across = Math.max(0, across - partGap)

	const at = new Map<string, Point>()
	for (const item of items) {
		const p = placed.get(item.key)!
		const extent = vertical ? item.h : item.w
		const f = reversed ? along - p.f - extent : p.f
		at.set(item.key, vertical ? { x: p.a, y: f } : { x: f, y: p.a })
	}
	return { at, w: vertical ? across : along, h: vertical ? along : across }
}

/** A level's items split into the groups that edges connect, in the order their first items come. */
function partsOf(items: LevelItem[], edges: LevelEdge[]): { items: LevelItem[]; edges: LevelEdge[] }[] {
	const root = new Map(items.map((item) => [item.key, item.key]))
	const find = (key: string): string => {
		let at = key
		while (root.get(at) !== at) at = root.get(at)!
		root.set(key, at)
		return at
	}
	for (const edge of edges) root.set(find(edge.from), find(edge.to))
	const parts = new Map<string, { items: LevelItem[]; edges: LevelEdge[] }>()
	for (const item of items) {
		const key = find(item.key)
		if (!parts.has(key)) parts.set(key, { items: [], edges: [] })
		parts.get(key)!.items.push(item)
	}
	for (const edge of edges) parts.get(find(edge.from))!.edges.push(edge)
	return [...parts.values()]
}

/**
 * The edges a depth-first walk finds going back to a node it's still inside of: turning these around
 * leaves no loops. The walk starts from nodes nothing leads to, in order, so the flow reads as written.
 * @returns Their indices in `edges`.
 */
function backEdges(count: number, edges: { u: number; v: number }[]): Set<number> {
	const out: number[][] = Array.from({ length: count }, () => [])
	const hasIncoming = new Array<boolean>(count).fill(false)
	edges.forEach((edge, i) => {
		out[edge.u].push(i)
		hasIncoming[edge.v] = true
	})
	// 0: not seen, 1: on the walk's path now, 2: done.
	const state = new Uint8Array(count)
	const back = new Set<number>()
	const starts = [...Array.from({ length: count }, (_, i) => i).filter((i) => !hasIncoming[i]), ...Array.from({ length: count }, (_, i) => i)]
	for (const start of starts) {
		if (state[start]) continue
		state[start] = 1
		const stack: [number, number][] = [[start, 0]]
		while (stack.length) {
			const top = stack[stack.length - 1]
			const [v, k] = top
			if (k >= out[v].length) {
				state[v] = 2
				stack.pop()
				continue
			}
			top[1]++
			const e = out[v][k]
			const w = edges[e].v
			if (state[w] === 1) back.add(e)
			else if (state[w] === 0) {
				state[w] = 1
				stack.push([w, 0])
			}
		}
	}
	return back
}

/**
 * Lays out one connected part in layers: ranks by longest path, place-holders where an arrow passes a
 * rank, crossings cut by a few barycentre sweeps, then each item pulled towards the items it links to.
 */
function layoutPart(items: LevelItem[], edges: LevelEdge[], vertical: boolean): PartLayout {
	const count = items.length
	const index = new Map(items.map((item, i) => [item.key, i]))
	const linked = edges.map((edge) => ({ u: index.get(edge.from)!, v: index.get(edge.to)!, length: edge.length, label: edge.label }))
	const back = backEdges(count, linked)
	const dag = linked.map((edge, i) => (back.has(i) ? { ...edge, u: edge.v, v: edge.u } : edge))

	const ranks = ranksOf(count, dag)

	/** Each item, then each place-holder: its size across and along the flow, and whether it's real. */
	const vertices = items.map((item) => ({ a: vertical ? item.w : item.h, f: vertical ? item.h : item.w, real: true }))
	const rankOf = [...ranks]
	const into: number[][] = vertices.map(() => [])
	const outOf: number[][] = vertices.map(() => [])
	/** The room each gap between ranks needs for labels, by the rank before it. */
	const labelRoom = new Map<number, number>()
	for (const edge of dag) {
		if (edge.label) labelRoom.set(ranks[edge.u], Math.max(labelRoom.get(ranks[edge.u]) ?? 0, vertical ? edge.label.h : edge.label.w))
		let previous = edge.u
		for (let r = ranks[edge.u] + 1; r < ranks[edge.v]; r++) {
			vertices.push({ a: passWidth, f: 0, real: false })
			rankOf.push(r)
			into.push([])
			outOf.push([])
			const holder = vertices.length - 1
			outOf[previous].push(holder)
			into[holder].push(previous)
			previous = holder
		}
		outOf[previous].push(edge.v)
		into[edge.v].push(previous)
	}

	const layers = orderedLayers(count, rankOf, into, outOf)
	const centres = acrossCentres(layers, vertices, into, outOf)

	const depth = layers.length
	const extent = new Array<number>(depth).fill(0)
	vertices.forEach((vertex, v) => {
		if (vertex.real) extent[rankOf[v]] = Math.max(extent[rankOf[v]], vertex.f)
	})
	const starts = [0]
	for (let r = 1; r < depth; r++) starts.push(starts[r - 1] + extent[r - 1] + Math.max(rankGap, (labelRoom.get(r - 1) ?? 0) + 2 * labelMargin))

	let low = Infinity
	let high = -Infinity
	vertices.forEach((vertex, v) => {
		low = Math.min(low, centres[v] - vertex.a / 2)
		high = Math.max(high, centres[v] + vertex.a / 2)
	})
	const at = new Map<string, { a: number; f: number }>()
	items.forEach((item, v) => {
		const vertex = vertices[v]
		const r = rankOf[v]
		at.set(item.key, { a: centres[v] - vertex.a / 2 - low, f: starts[r] + (extent[r] - vertex.f) / 2 })
	})
	return { at, across: high - low, along: starts[depth - 1] + extent[depth - 1] }
}

/**
 * Each item's rank: the longest path to it from the items nothing leads to, each edge spanning at least
 * its length; then an item that only leads elsewhere moves down to just before what it leads to.
 * @param edges - Without loops (`backEdges` turned around).
 */
function ranksOf(count: number, edges: { u: number; v: number; length: number }[]): number[] {
	const out: number[][] = Array.from({ length: count }, () => [])
	const incoming = new Array<number>(count).fill(0)
	edges.forEach((edge, i) => {
		out[edge.u].push(i)
		incoming[edge.v]++
	})
	const hadIncoming = incoming.map((n) => n > 0)
	const rank = new Array<number>(count).fill(0)
	const queue = Array.from({ length: count }, (_, i) => i).filter((i) => incoming[i] === 0)
	const order: number[] = []
	for (let q = 0; q < queue.length; q++) {
		const u = queue[q]
		order.push(u)
		for (const e of out[u]) {
			const { v, length } = edges[e]
			rank[v] = Math.max(rank[v], rank[u] + length)
			if (--incoming[v] === 0) queue.push(v)
		}
	}
	for (const u of order.reverse()) {
		if (hadIncoming[u] || !out[u].length) continue
		rank[u] = Math.min(...out[u].map((e) => rank[edges[e].v] - edges[e].length))
	}
	const lowest = Math.min(...rank)
	return rank.map((r) => r - lowest)
}

/**
 * The vertices of each rank, in the order with the fewest crossings found: first in the order a
 * depth-first walk meets them, then after barycentre sweeps down and up.
 * @param count - How many vertices are real items (they come first; place-holders after).
 */
function orderedLayers(count: number, rankOf: number[], into: number[][], outOf: number[][]): number[][] {
	const depth = Math.max(...rankOf) + 1
	let layers: number[][] = Array.from({ length: depth }, () => [])
	const seen = new Uint8Array(rankOf.length)
	const visit = (start: number) => {
		const stack = [start]
		while (stack.length) {
			const v = stack.pop()!
			if (seen[v]) continue
			seen[v] = 1
			layers[rankOf[v]].push(v)
			for (let k = outOf[v].length - 1; k >= 0; k--) stack.push(outOf[v][k])
		}
	}
	for (let v = 0; v < count; v++) if (!into[v].length) visit(v)
	for (let v = 0; v < rankOf.length; v++) visit(v)

	const position = new Array<number>(rankOf.length).fill(0)
	const number = () => layers.forEach((layer) => layer.forEach((v, i) => (position[v] = i)))
	number()
	const crossings = () => {
		let total = 0
		for (const layer of layers) {
			const pairs: [number, number][] = []
			for (const u of layer) for (const v of outOf[u]) pairs.push([position[u], position[v]])
			for (let i = 0; i < pairs.length; i++) {
				for (let j = i + 1; j < pairs.length; j++) if ((pairs[i][0] - pairs[j][0]) * (pairs[i][1] - pairs[j][1]) < 0) total++
			}
		}
		return total
	}
	const reorder = (layer: number[], neighbours: number[][]) => {
		const weight = new Map<number, number>()
		layer.forEach((v, i) => {
			const around = neighbours[v]
			weight.set(v, around.length ? around.reduce((sum, n) => sum + position[n], 0) / around.length : i)
		})
		layer.sort((x, y) => weight.get(x)! - weight.get(y)!)
		layer.forEach((v, i) => (position[v] = i))
	}

	let best = layers.map((layer) => [...layer])
	let fewest = crossings()
	for (let sweep = 0; sweep < 8 && fewest > 0; sweep++) {
		if (sweep % 2 === 0) for (let r = 1; r < depth; r++) reorder(layers[r], into)
		else for (let r = depth - 2; r >= 0; r--) reorder(layers[r], outOf)
		const now = crossings()
		if (now < fewest) {
			fewest = now
			best = layers.map((layer) => [...layer])
		}
	}
	layers = best
	return layers
}

/**
 * Where each vertex's centre goes across the flow: each rank first packed and centred, then each vertex
 * pulled towards the average of the vertices it links to in the rank before (then after, then before
 * again). A pull is done twice, pushing clashes one way then the other, and the two averaged: both keep
 * the rank's order and gaps, so their average does too.
 */
function acrossCentres(layers: number[][], vertices: { a: number; real: boolean }[], into: number[][], outOf: number[][]): number[] {
	const centres = new Array<number>(vertices.length).fill(0)
	const gap = (x: number, y: number) => (vertices[x].real && vertices[y].real ? nodeGap : passGap)
	const spacing = (x: number, y: number) => vertices[x].a / 2 + gap(x, y) + vertices[y].a / 2
	for (const layer of layers) {
		let total = 0
		layer.forEach((v, i) => (total += vertices[v].a + (i ? gap(layer[i - 1], v) : 0)))
		let at = -total / 2
		layer.forEach((v, i) => {
			if (i) at += gap(layer[i - 1], v)
			centres[v] = at + vertices[v].a / 2
			at += vertices[v].a
		})
	}
	const pull = (layer: number[], neighbours: number[][]) => {
		const n = layer.length
		const wanted = layer.map((v) => {
			const around = neighbours[v]
			return around.length ? around.reduce((sum, w) => sum + centres[w], 0) / around.length : centres[v]
		})
		const pushedRight = [...wanted]
		for (let i = 1; i < n; i++) pushedRight[i] = Math.max(wanted[i], pushedRight[i - 1] + spacing(layer[i - 1], layer[i]))
		const pushedLeft = [...wanted]
		for (let i = n - 2; i >= 0; i--) pushedLeft[i] = Math.min(wanted[i], pushedLeft[i + 1] - spacing(layer[i], layer[i + 1]))
		layer.forEach((v, i) => (centres[v] = (pushedRight[i] + pushedLeft[i]) / 2))
	}
	const down = () => layers.forEach((layer, r) => r > 0 && pull(layer, into))
	const up = () => {
		for (let r = layers.length - 2; r >= 0; r--) pull(layers[r], outOf)
	}
	down()
	up()
	down()
	return centres
}

/** Where everything goes: each node's box and each subgraph's frame, from the diagram's top-left. */
interface DiagramLayout {
	nodes: Map<string, Rect>
	frames: Map<string, Rect>
}

/** Lays the whole graph out, groups innermost first. */
function layoutDiagram(chart: Graph, sizes: Map<string, Size>, labelSizes: (Size | undefined)[], measure: MeasureLabel): DiagramLayout {
	const vertical = chart.direction === 'TD' || chart.direction === 'BT'
	const reversed = chart.direction === 'BT' || chart.direction === 'RL'
	const nodeKey = (id: string) => `node:${id}`
	const groupKey = (id: string) => `group:${id}`

	const owner = new Map<string, string>()
	for (const group of chart.groups.values()) for (const id of group.members) owner.set(id, group.id)
	/** The item standing for node `id` in a level (`level` undefined: the top): itself or the subgraph it's in there. */
	const standIn = (id: string, level: string | undefined): string | null => {
		let key = nodeKey(id)
		let at = owner.get(id)
		while (at !== level) {
			if (at === undefined) return null
			key = groupKey(at)
			at = chart.groups.get(at)!.parent
		}
		return key
	}

	const itemSizes = new Map<string, Size>()
	const levels = new Map<string | undefined, LevelLayout>()
	const content = new Map<string, Size>()
	const layOut = (level: string | undefined) => {
		const groups = [...chart.groups.values()].filter((group) => group.parent === level)
		for (const group of groups) layOut(group.id)
		const nodes = [...chart.nodes.values()].filter((node) => owner.get(node.id) === level)
		const items = [...nodes.map((node) => ({ order: node.order, key: nodeKey(node.id), ...sizes.get(node.id)! })), ...groups.map((group) => ({ order: group.order, key: groupKey(group.id), ...itemSizes.get(groupKey(group.id))! }))]
			.sort((x, y) => x.order - y.order)
			.map(({ key, w, h }) => ({ key, w, h }))
		const edges: LevelEdge[] = []
		chart.edges.forEach((edge, i) => {
			const from = standIn(edge.from, level)
			const to = standIn(edge.to, level)
			if (!from || !to || from === to) return
			const label = labelSizes[i]
			edges.push({ from, to, length: edge.length, ...(label && from === nodeKey(edge.from) && to === nodeKey(edge.to) ? { label } : {}) })
		})
		const layout = layoutLevel(items, edges, vertical, reversed)
		levels.set(level, layout)
		if (level === undefined) return
		const group = chart.groups.get(level)!
		const inside = { w: Math.max(layout.w, emptyFrame.w), h: Math.max(layout.h, emptyFrame.h) }
		content.set(level, inside)
		const title = group.title ? measure(group.title, fontSize).w + 16 : 0
		itemSizes.set(groupKey(level), { w: Math.ceil(Math.max(inside.w + 2 * framePad, title)), h: Math.ceil(inside.h + 2 * framePad + frameLabel) })
	}
	layOut(undefined)

	const nodes = new Map<string, Rect>()
	const frames = new Map<string, Rect>()
	const place = (level: string | undefined, origin: Point) => {
		const layout = levels.get(level)!
		for (const [key, p] of layout.at) {
			const x = origin.x + p.x
			const y = origin.y + p.y
			const [kind, ...rest] = key.split(':')
			const id = rest.join(':')
			if (kind === 'node') {
				nodes.set(id, { x, y, ...sizes.get(id)! })
				continue
			}
			const size = itemSizes.get(key)!
			const frame = { x, y: y + frameLabel, w: size.w, h: size.h - frameLabel }
			frames.set(id, frame)
			const inner = levels.get(id)!
			const room = content.get(id)!
			place(id, { x: frame.x + (frame.w - inner.w) / 2, y: frame.y + framePad + (room.h - inner.h) / 2 })
		}
	}
	place(undefined, { x: 0, y: 0 })
	return { nodes, frames }
}

/*
	──────────────────────────────
	        Making elements
	──────────────────────────────
*/

/**
 * The canvas elements for a graph: a shape for each node, a frame for each group and an attached arrow
 * (or line) for each visible edge, laid out in layers.
 *
 * @param at - Where the diagram's top-left corner goes, in drawing coordinates.
 * @param measure - Measures a label's text, so each shape is sized to fit its label.
 * @param random - The source of the new elements' ids.
 * @param empty - What to tell the person when the graph has no nodes.
 * @returns The elements (frames first, so they draw behind) and the graph's warnings, plus one naming the
 *   shapes drawn as the nearest the canvas has.
 * @throws MermaidError with `empty` when the graph has no nodes.
 */
export function graphToElements(graph: Graph, at: Point, measure: MeasureLabel, random: () => number, empty: string): MermaidResult {
	if (!graph.nodes.size) throw new MermaidError(empty)
	const shapes = new Shapes(random)
	const sizes = new Map([...graph.nodes.values()].map((node) => [node.id, nodeSize(node, measure)]))
	const labelSizes = graph.edges.map((edge) => (edge.text && edge.line !== 'invisible' ? measure(edge.text, fontSize) : undefined))
	const layout = layoutDiagram(graph, sizes, labelSizes, measure)

	const addFrames = (parent: string | undefined) => {
		for (const group of graph.groups.values()) {
			if (group.parent !== parent) continue
			shapes.frame(layout.frames.get(group.id)!, group.title || group.id)
			addFrames(group.id)
		}
	}
	addFrames(undefined)

	const substitutes: string[] = []
	const made = new Map<string, BoxElement>()
	for (const node of graph.nodes.values()) {
		const shape = canvasShapeOf(node.shape)
		if (shape.near) substitutes.push(`${node.shape} (${node.id}) as ${shape.near}`)
		const colours: Colours = { ...(node.classes.length ? {} : graph.classes.get('default')) }
		for (const name of node.classes) Object.assign(colours, graph.classes.get(name))
		Object.assign(colours, node.style)
		const look: BoxLook = { ...(shape.radius ? { radius: shape.radius } : {}), ...colours, ...node.look }
		made.set(node.id, shapes.box(shape.type, layout.nodes.get(node.id)!, node.text, look))
	}

	for (const edge of graph.edges) {
		if (edge.line === 'invisible') continue
		shapes.connect(made.get(edge.from)!, made.get(edge.to)!, {
			startHead: edge.startHead,
			endHead: edge.endHead,
			...(edge.line === 'dotted' ? { strokeStyle: 'dashed' as const } : {}),
			...(edge.line === 'thick' ? { strokeWidth: 4 } : {}),
			...(edge.text ? { text: edge.text } : {}),
			...edge.look
		})
	}

	const warnings = [...graph.warnings]
	if (substitutes.length) warnings.push(`Shapes the canvas has no match for were drawn as the nearest one: ${substitutes.join(', ')}.`)
	const result = shapes.result(at, empty, warnings)
	return { ...result, elements: spreadTwins(result.elements) }
}

/** How far apart, across the line, links between the same two shapes bow out at their middles. */
const twinSpread = 32

/**
 * The elements with links that join the same two shapes (a toggle's two ways, say) bowed apart
 * through a middle point, so they don't lie on top of each other, and their labels set at different
 * places along them. Attached ends stay attached: the editor routes a 3-point arrow toward its middle point.
 * @param elements - A laid-out diagram's elements, as `graphToElements` returns them.
 * @returns The same elements, the doubled arrows replaced by bowed ones.
 */
function spreadTwins(elements: DrawingElement[]): DrawingElement[] {
	const boxes = new Map(elements.filter(isBox).map((box) => [box.id, box]))
	const pairs = new Map<string, PathElement[]>()
	for (const el of elements) {
		if (!isPath(el) || !el.start || !el.end || el.start.id === el.end.id) continue
		const key = [el.start.id, el.end.id].sort().join(' ')
		pairs.set(key, [...(pairs.get(key) ?? []), el])
	}
	const changed = new Map<string, PathElement>()
	for (const [key, paths] of pairs) {
		if (paths.length < 2) continue
		const [firstId, secondId] = key.split(' ')
		const a = center(boxes.get(firstId)!)
		const b = center(boxes.get(secondId)!)
		const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
		const across = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length }
		paths.forEach((path, k) => {
			const offset = (k - (paths.length - 1) / 2) * twinSpread
			const middle = { x: (a.x + b.x) / 2 + across.x * offset, y: (a.y + b.y) / 2 + across.y * offset }
			const points = [attachPoint(boxes.get(path.start!.id)!, middle), middle, attachPoint(boxes.get(path.end!.id)!, middle)]
			// Labels alternate between a third and two thirds of the way from the first shape, whichever way each runs.
			const along = k % 2 === 0 ? 0.35 : 0.65
			const labelAt = path.start!.id === firstId ? along : 1 - along
			changed.set(path.id, { ...withPoints(path, points), route: 'smooth', ...(path.text ? { labelAt } : {}) })
		})
	}
	return elements.map((el) => changed.get(el.id) ?? el)
}

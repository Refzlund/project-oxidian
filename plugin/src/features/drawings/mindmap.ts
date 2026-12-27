/*
	──────────────────────────────
	          Mind maps
	──────────────────────────────
	A mind map is made of ordinary shapes. Each idea is a rectangle or ellipse whose `mind` field names the
	idea it branches from (`mind.parent`); the one without a parent is the map's root, and its `mind`
	holds the map's look (layout, branches, ideas, colours). Everything a shape has (text, colours,
	undo, copying, embeds) a map's ideas have too.

	→ KEY: nothing here is stored but the links and the look. Where the ideas go (`layoutMindMaps`), how
	  big they are (`settleMindMaps`) and the branches between them (`mindBranches`) are worked out from
	  them, so a map can't get out of step with itself, whatever edited the note.
	→ GOTCHA: links come from files, which anything may have written. A parent that isn't an idea, or a
	  loop of parents, is cut (`mindTrees`): the idea becomes a map of its own.
	→ Pure: no DOM. Text is measured through a function the editor passes in (`MeasureText`).
*/

import type { BranchStyle, CenterStyle, MindColors, MindLayout, MindLink, MindSpacing, NodeStyle } from '@oxidian/drawing/mind'
import { parseColor } from '../../shared/colors'
import { withoutFormatting } from './format'
import type { BoxElement, DrawingElement } from './model'

// The stored fields of `el.mind` are part of the drawing format, so they live in `@oxidian/drawing`.
export type { BranchStyle, CenterStyle, MindColors, MindLayout, MindLink, MindSpacing, NodeStyle } from '@oxidian/drawing/mind'

/** The shape an idea takes: the ideas' look, or (the root only) the roomy pill. */
export type IdeaShape = NodeStyle | 'capsule'

export const mindLayouts: readonly MindLayout[] = ['map', 'right', 'left', 'down', 'radial', 'free']
export const branchStyles: readonly BranchStyle[] = ['curved', 'elbow', 'rounded', 'straight', 'tapered']
export const nodeStyles: readonly NodeStyle[] = ['box', 'pill', 'circle', 'line', 'text']
export const mindColorModes: readonly MindColors[] = ['rainbow', 'single']
export const mindSpacings: readonly MindSpacing[] = ['compact', 'normal', 'roomy']
export const centerStyles: readonly CenterStyle[] = ['capsule', 'pill', 'box', 'circle', 'text']

/** A map's look, read from its root. */
export interface MindLook {
	layout: MindLayout
	branch: BranchStyle
	nodes: NodeStyle
	colors: MindColors
	spacing: MindSpacing
	center: CenterStyle
}

/**
 * A new map's look, unless the settings say otherwise (`MapDefaults`). (New roots write it all down: see
 * `lookOf`.)
 */
export const defaultLook: MindLook = { layout: 'map', branch: 'rounded', nodes: 'text', colors: 'single', spacing: 'normal', center: 'capsule' }

/**
 * The ideas' look of a root that doesn't say: boxes, the first default. Maps made then were made in boxes
 * (their ideas' shapes say so), so they keep reading as boxes whatever new maps start with.
 */
const unwrittenNodes: NodeStyle = 'box'

/**
 * The rest of the look a root that doesn't say has: the first defaults, which maps made then were drawn with.
 * → GOTCHA: never `defaultLook`'s: changing a default would otherwise redraw every map that never wrote it.
 */
const unwritten = { layout: 'map', branch: 'curved', colors: 'rainbow' } as const satisfies Partial<MindLook>

/** The spacing of a root that doesn't say: as tight as maps were laid out before there was a choice, so they don't move. */
const unwrittenSpacing: MindSpacing = 'compact'

/**
 * The centre of a root that doesn't say: as it was drawn before there was a choice, from the ideas' look
 * (a box under ideas on the line, a pill over just text, otherwise the ideas' own shape).
 */
const unwrittenCenter = (nodes: NodeStyle): CenterStyle => (nodes === 'line' ? 'box' : nodes === 'text' ? 'pill' : nodes)

/**
 * The colour a single-coloured map's branches take when its root has none of its own: the text colour, faint
 * (a full-strength text colour reads as stark white lines on a dark theme; a faint one blends into any).
 */
export const singleColour = 'default/40'

/** What new maps start with: a look, and the colour of a one-colour map (both from the settings, or these defaults). */
export interface MapDefaults {
	look: MindLook
	/** A colour as shapes take it (`blue`, `#7b8cff`, `default/40`). */
	colour: string
}

export const mapDefaults: MapDefaults = { look: defaultLook, colour: singleColour }

/** A new root's colour: the one asked for, or the defaults' one-colour colour in place of the plain text colour. */
const rootColour = (stroke: string | undefined, defaults: MapDefaults) =>
	defaults.look.colors === 'single' && (!stroke || stroke === 'default') ? defaults.colour : (stroke ?? 'default')

/** The colours first branches take in turn (theme colours, `shared/colors.ts`). */
export const branchColors = ['blue', 'red', 'green', 'orange', 'purple', 'cyan', 'pink', 'yellow'] as const

/** The look's fields, which only a root keeps. */
const lookKeys = ['layout', 'branch', 'nodes', 'colors', 'spacing', 'center'] as const

/** The shapes that can be ideas. */
const ideaTypes = new Set(['rectangle', 'ellipse', 'diamond', 'text'])

/** Shapes that can join a map (dropped on one of its ideas). */
export const canBeIdea = (el: DrawingElement): el is BoxElement => ideaTypes.has(el.type)

/** An element's place in a mind map; null when it isn't an idea. */
export function mindOf(el: DrawingElement): MindLink | null {
	if (!canBeIdea(el)) return null
	const mind = el.mind
	return mind && typeof mind === 'object' && !Array.isArray(mind) ? (mind as MindLink) : null
}

const isIdea = (el: DrawingElement): el is BoxElement => mindOf(el) !== null

/*
	──────────────────────────────
	          The trees
	──────────────────────────────
*/

/** One map: its root, look, and who branches from whom. */
export interface MindTree {
	root: BoxElement
	look: MindLook
	/** Every idea of the map by id, the root too. */
	byId: Map<string, BoxElement>
	/** Each idea's own ideas, in order. */
	children: Map<string, BoxElement[]>
	/** Each idea's parent (not the root's). */
	parent: Map<string, string>
	/** How far each idea is from the root (the root is 0). */
	depth: Map<string, number>
}

/** The look a root's fields give, anything unknown left at its default. */
export function lookOf(root: DrawingElement): MindLook {
	const mind = mindOf(root) ?? {}
	const pick = <T>(value: unknown, allowed: readonly T[], fallback: T) => (allowed.includes(value as T) ? (value as T) : fallback)
	const nodes = pick(mind.nodes, nodeStyles, unwrittenNodes)
	return {
		layout: pick(mind.layout, mindLayouts, unwritten.layout),
		branch: pick(mind.branch, branchStyles, unwritten.branch),
		nodes,
		colors: pick(mind.colors, mindColorModes, unwritten.colors),
		spacing: pick(mind.spacing, mindSpacings, unwrittenSpacing),
		center: pick(mind.center, centerStyles, unwrittenCenter(nodes))
	}
}

/**
 * The mind maps among the elements. A parent that isn't an idea makes its child a root; of a loop of
 * parents, the idea earliest in the drawing becomes the root.
 */
export function mindTrees(elements: readonly DrawingElement[]): MindTree[] {
	const ideas = new Map<string, BoxElement>()
	const index = new Map<string, number>()
	elements.forEach((el, i) => {
		if (!isIdea(el)) return
		ideas.set(el.id, el)
		index.set(el.id, i)
	})
	if (!ideas.size) return []

	const parentOf = new Map<string, string>()
	for (const [id, el] of ideas) {
		const parent = mindOf(el)!.parent
		if (typeof parent === 'string' && parent !== id && ideas.has(parent)) parentOf.set(id, parent)
	}
	cutLoops(parentOf, index)

	const children = new Map<string, BoxElement[]>()
	for (const [id, parent] of parentOf) {
		const list = children.get(parent) ?? []
		list.push(ideas.get(id)!)
		children.set(parent, list)
	}
	const orderOf = (el: BoxElement) => {
		const order = mindOf(el)!.order
		return typeof order === 'number' && Number.isFinite(order) ? order : index.get(el.id)!
	}
	for (const list of children.values()) list.sort((a, b) => orderOf(a) - orderOf(b) || index.get(a.id)! - index.get(b.id)!)

	const trees: MindTree[] = []
	for (const [id, root] of ideas) {
		if (parentOf.has(id)) continue
		const tree: MindTree = { root, look: lookOf(root), byId: new Map(), children, parent: new Map(), depth: new Map() }
		const visit = (el: BoxElement, depth: number) => {
			tree.byId.set(el.id, el)
			tree.depth.set(el.id, depth)
			for (const child of children.get(el.id) ?? []) {
				tree.parent.set(child.id, el.id)
				visit(child, depth + 1)
			}
		}
		visit(root, 0)
		trees.push(tree)
	}
	return trees
}

/** Cuts every loop of parents, at the idea earliest in the drawing. */
function cutLoops(parentOf: Map<string, string>, index: Map<string, number>) {
	for (const start of [...parentOf.keys()]) {
		const seen: string[] = []
		let at: string | undefined = start
		while (at !== undefined && !seen.includes(at)) {
			seen.push(at)
			at = parentOf.get(at)
		}
		if (at === undefined) continue
		const loop = seen.slice(seen.indexOf(at))
		parentOf.delete(loop.reduce((a, b) => (index.get(a)! <= index.get(b)! ? a : b)))
	}
}

/** The map an idea belongs to. */
export const treeOf = (trees: readonly MindTree[], id: string) => trees.find((t) => t.byId.has(id)) ?? null

/** Every idea branching from `id`, however far down (not `id` itself). */
export function ideasUnder(tree: MindTree, id: string): string[] {
	const out: string[] = []
	const walk = (at: string) => {
		for (const child of tree.children.get(at) ?? []) {
			out.push(child.id)
			walk(child.id)
		}
	}
	walk(id)
	return out
}

/** True when the idea's own ideas are hidden. */
export const isCollapsed = (el: DrawingElement) => mindOf(el)?.collapsed === true

/** An idea's ideas as laid out and shown: none while it's collapsed. */
const kidsOf = (tree: MindTree, id: string): BoxElement[] => (isCollapsed(tree.byId.get(id)!) ? [] : (tree.children.get(id) ?? []))

/** The ideas hidden under collapsed ideas (not drawn, picked or laid out; still saved, moved and copied). */
export function hiddenIdeas(elements: readonly DrawingElement[]): Set<string> {
	const hidden = new Set<string>()
	for (const tree of mindTrees(elements)) {
		for (const [id, el] of tree.byId) if (isCollapsed(el) && !hidden.has(id)) for (const under of ideasUnder(tree, id)) hidden.add(under)
	}
	return hidden
}

/**
 * The ideas that have ideas of their own, each with whether they're collapsed and how many ideas are
 * under it (all the way down): what the fold buttons show.
 */
export function folds(elements: readonly DrawingElement[]): Map<string, { collapsed: boolean; under: number }> {
	const out = new Map<string, { collapsed: boolean; under: number }>()
	for (const tree of mindTrees(elements)) {
		for (const [id, el] of tree.byId) {
			if (!tree.children.get(id)?.length) continue
			out.set(id, { collapsed: isCollapsed(el), under: ideasUnder(tree, id).length })
		}
	}
	return out
}

/** Collapses (or opens) the ideas `ids`; ideas without ideas of their own are left as they are. */
export function setCollapsed(elements: readonly DrawingElement[], ids: ReadonlySet<string>, collapsed: boolean, measure: MeasureText): DrawingElement[] {
	const withKids = new Set(elements.flatMap((el) => mindOf(el)?.parent ?? []))
	const next = elements.map((el) => {
		const mind = mindOf(el)
		if (!ids.has(el.id) || !mind || !withKids.has(el.id) || !!mind.collapsed === collapsed) return el
		const changed: MindLink = { ...mind, collapsed: true }
		if (!collapsed) delete changed.collapsed
		return { ...el, mind: changed }
	})
	return settleMindMaps(next, measure)
}

/** Where an idea's ideas grow out of it (see `outwardPoints`). */
export interface OutwardPoint {
	side: 'left' | 'right' | 'down' | 'out'
	x: number
	y: number
}

/**
 * Where an idea's ideas grow from it, `gap` out from its edge: the points its "+" and fold buttons go.
 * Both sides of the root in the `map` layout; below in the tree; outwards from the root around the
 * middle; else the side its branch grows (right of a root).
 */
export function outwardPoints(elements: readonly DrawingElement[], id: string, gap: number): OutwardPoint[] {
	const tree = treeOf(mindTrees(elements), id)
	return tree ? outwardOf(tree, id, gap) : []
}

/** `outwardPoints`, in a map already worked out. */
function outwardOf(tree: MindTree, id: string, gap: number): OutwardPoint[] {
	const el = tree.byId.get(id)
	if (!el) return []
	const isRoot = tree.root.id === id
	const layout = tree.look.layout
	const mid = { x: el.x + el.w / 2, y: el.y + el.h / 2 }
	const rootMid = { x: tree.root.x + tree.root.w / 2, y: tree.root.y + tree.root.h / 2 }
	if (layout === 'down') return [{ side: 'down', x: mid.x, y: el.y + el.h + gap }]
	const right = { side: 'right' as const, x: el.x + el.w + gap, y: mid.y }
	const left = { side: 'left' as const, x: el.x - gap, y: mid.y }
	if (layout === 'map' && isRoot) return [right, left]
	if (layout === 'radial' && !isRoot) {
		const dx = mid.x - rootMid.x
		const dy = mid.y - rootMid.y
		const length = Math.hypot(dx, dy) || 1
		// (Out to the edge of its box along that line, then the gap.)
		const toEdge = Math.min(Math.abs(el.w / 2 / (dx / length || 1e-9)), Math.abs(el.h / 2 / (dy / length || 1e-9)))
		return [{ side: 'out', x: mid.x + (dx / length) * (toEdge + gap), y: mid.y + (dy / length) * (toEdge + gap) }]
	}
	return [layout === 'left' || (!isRoot && mid.x < rootMid.x) ? left : right]
}

/**
 * The idea a dragged idea would branch from, dropped at `at` but not on an idea: the idea in a laid-out
 * map whose ideas grow nearest to `at` (and towards it), no further than `reach`. Ideas being dragged (and
 * maps in the free layout, where ideas go where they're put) aren't asked.
 * → GOTCHA: nor are the dragged ideas' siblings, and their own parent wins near ties. A dragged idea sits
 *   in its siblings' column, just past a narrower sibling's edge: a drop where it already was (any wobble
 *   of a click) made it that sibling's idea. Dropping right on a sibling still does that, on purpose.
 *
 * @param from - Where the dragged idea was: dropped still over it, it stays where it was (none is asked).
 * @returns Its id, and the point its branch would leave from; null with none near enough.
 */
export function nearestParent(
	elements: readonly DrawingElement[],
	moving: ReadonlySet<string>,
	at: Place,
	reach: number,
	from?: Place & Size
): { id: string; from: Place } | null {
	if (from && at.x >= from.x - 8 && at.x <= from.x + from.w + 8 && at.y >= from.y - 8 && at.y <= from.y + from.h + 8) return null
	let best: { id: string; from: Place } | null = null
	let nearest = reach
	for (const tree of mindTrees(elements)) {
		if (tree.look.layout === 'free') continue
		const rootMid = { x: tree.root.x + tree.root.w / 2, y: tree.root.y + tree.root.h / 2 }
		// The dragged ideas' own parents (not dragged with them), and so their siblings.
		const parents = new Set<string>()
		for (const id of moving) {
			const parent = tree.parent.get(id)
			if (parent && !moving.has(parent)) parents.add(parent)
		}
		for (const id of tree.byId.keys()) {
			const parent = tree.parent.get(id)
			if (moving.has(id) || (parent && parents.has(parent))) continue
			for (const p of outwardOf(tree, id, 0)) {
				// (Only from the side its ideas grow: not from behind it.)
				const towards =
					p.side === 'right' ? at.x >= p.x - 8
					: p.side === 'left' ? at.x <= p.x + 8
					: p.side === 'down' ? at.y >= p.y - 8
					: (at.x - p.x) * (p.x - rootMid.x) + (at.y - p.y) * (p.y - rootMid.y) >= 0
				// (Its own parent counted nearer than it is: it wins anything close.)
				const distance = Math.hypot(at.x - p.x, at.y - p.y) * (parents.has(id) ? 0.6 : 1)
				if (!towards || distance >= nearest) continue
				nearest = distance
				best = { id, from: { x: p.x, y: p.y } }
			}
		}
	}
	return best
}

/** The ids, and every idea branching from any of them: what moves, copies or goes with them. */
export function withIdeas(elements: readonly DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const out = new Set(ids)
	const trees = mindTrees(elements)
	if (!trees.length) return out
	for (const id of ids) {
		const tree = treeOf(trees, id)
		if (tree) for (const under of ideasUnder(tree, id)) out.add(under)
	}
	return out
}

/*
	──────────────────────────────
	          Layout
	──────────────────────────────
	Each layout keeps the root where it is and places every other idea from it. The `free` layout
	places nothing: ideas stay where they're put, and their branches follow them.
*/

interface Place {
	x: number
	y: number
}

interface Size {
	w: number
	h: number
}

/** How much further apart ideas are along their branches, for each spacing (compact is how maps always were). */
const alongScale: Record<MindSpacing, number> = { compact: 1, normal: 1.35, roomy: 1.8 }
/** Space between ideas side by side, for each spacing: on the line (where text sits close) and otherwise. */
const acrossGap: Record<MindSpacing, { line: number; other: number; down: number }> = {
	compact: { line: 6, other: 14, down: 20 },
	normal: { line: 18, other: 22, down: 30 },
	roomy: { line: 30, other: 34, down: 44 }
}

/** Space between an idea and its ideas (along the branches), and between ideas side by side, for a map's look. */
function gaps(look: MindLook) {
	const along = alongScale[look.spacing]
	const across = acrossGap[look.spacing]
	return {
		along: (depth: number) => (depth === 0 ? 64 : 40) * along,
		across: look.nodes === 'line' ? across.line : across.other,
		downAlong: (depth: number) => (depth === 0 ? 60 : 44) * along,
		downAcross: across.down,
		ring: 40 * along
	}
}

/** Ideas drawn as text on their branch's end: all but the root, with the `line` look. */
const isLineIdea = (tree: MindTree, id: string) => tree.look.nodes === 'line' && id !== tree.root.id

/** The shape an idea of a map with this look takes: the centre's for the root, the ideas' for the rest. */
export const shapeOf = (look: MindLook, isRoot: boolean): IdeaShape => (isRoot ? look.center : look.nodes)

/** Ideas drawn without an outline (on the line, or just text; a root as just text too): their line width is their branch's. */
const isBorderless = (tree: MindTree, id: string) => {
	const shape = shapeOf(tree.look, id === tree.root.id)
	return shape === 'line' || shape === 'text'
}

/** The ideas drawn without an outline (`isBorderless`): their shapes' outlines aren't drawn. */
export function borderlessIdeas(elements: readonly DrawingElement[]): Set<string> {
	const out = new Set<string>()
	for (const tree of mindTrees(elements)) for (const id of tree.byId.keys()) if (isBorderless(tree, id)) out.add(id)
	return out
}

/**
 * The width a borderless idea's line is drawn at (`isBorderless`): its own, or else its branch's
 * (`branchWidth`), as `branchBetween` draws it. Null for anything else.
 */
export function drawnLineWidth(elements: readonly DrawingElement[], id: string): number | null {
	const tree = treeOf(mindTrees(elements), id)
	// (Not a root: no branch arrives at it, so it has no line to be wide.)
	if (!tree || id === tree.root.id || !isBorderless(tree, id)) return null
	return tree.byId.get(id)?.strokeWidth || branchWidth(tree.depth.get(id) ?? 1)
}

/**
 * How tall each idea's part of a sideways map is (it and everything branching from it, stacked), as
 * `placeSideways` lays it out. Ideas are centred on their parent's middle, also on the line, where the
 * branch leaves from the line under it: centring on the line would push each level down out of its room.
 */
function columnExtent(tree: MindTree): (id: string) => number {
	const gap = gaps(tree.look).across
	const extents = new Map<string, number>()
	const extent = (id: string): number => {
		const known = extents.get(id)
		if (known !== undefined) return known
		const kids = kidsOf(tree, id)
		const total = kids.reduce((sum, kid) => sum + extent(kid.id), 0) + gap * Math.max(0, kids.length - 1)
		const value = Math.max(tree.byId.get(id)!.h, total)
		extents.set(id, value)
		return value
	}
	return extent
}

/**
 * Which side of the root each first idea goes in the `map` layout: its own `side`, or else the side
 * holding less so far (right first), so earlier ideas never move when later ones come. "Less" is
 * measured as the layout stacks them (`columnExtent`), so pinning sides from this never moves anything.
 */
export function sidesOf(tree: MindTree, extent: (id: string) => number = columnExtent(tree)): Map<string, 1 | -1> {
	const sides = new Map<string, 1 | -1>()
	const kids = kidsOf(tree, tree.root.id)
	let right = 0
	let left = 0
	for (const kid of kids) {
		const own = mindOf(kid)?.side
		const side: 1 | -1 =
			tree.look.layout === 'right' ? 1
			: tree.look.layout === 'left' ? -1
			: own === 'right' ? 1
			: own === 'left' ? -1
			: right <= left ? 1
			: -1
		sides.set(kid.id, side)
		if (side > 0) right += extent(kid.id)
		else left += extent(kid.id)
	}
	return sides
}

/** The places of a map's ideas, by its layout (the root's own place unchanged). */
function placeTree(tree: MindTree, placed: Map<string, Place>) {
	switch (tree.look.layout) {
		case 'map':
		case 'right':
		case 'left':
			return placeSideways(tree, placed)
		case 'down':
			return placeDown(tree, placed)
		case 'radial':
			return placeRadial(tree, placed)
		case 'free':
			return
	}
}

/** Ideas in columns either side of the root, each idea's ideas centred beside it. */
function placeSideways(tree: MindTree, placed: Map<string, Place>) {
	const gap = gaps(tree.look).across
	const extent = columnExtent(tree)
	const placeKids = (parent: Place & Size, kids: BoxElement[], side: 1 | -1, depth: number) => {
		const total = kids.reduce((sum, kid) => sum + extent(kid.id), 0) + gap * Math.max(0, kids.length - 1)
		let cursor = parent.y + parent.h / 2 - total / 2
		for (const kid of kids) {
			const e = extent(kid.id)
			const x = side > 0 ? parent.x + parent.w + gaps(tree.look).along(depth) : parent.x - gaps(tree.look).along(depth) - kid.w
			const at = { x, y: cursor + e / 2 - kid.h / 2 }
			placed.set(kid.id, at)
			placeKids({ ...at, w: kid.w, h: kid.h }, kidsOf(tree, kid.id), side, depth + 1)
			cursor += e + gap
		}
	}
	const root = tree.root
	const sides = sidesOf(tree, extent)
	const kids = kidsOf(tree, root.id)
	placeKids(root, kids.filter((k) => sides.get(k.id) === 1), 1, 0)
	placeKids(root, kids.filter((k) => sides.get(k.id) === -1), -1, 0)
}

/** A tree downwards (an org chart): each idea's ideas in a row below it, centred under it. */
function placeDown(tree: MindTree, placed: Map<string, Place>) {
	const gap = gaps(tree.look).downAcross
	const extents = new Map<string, number>()
	const extent = (id: string): number => {
		const known = extents.get(id)
		if (known !== undefined) return known
		const kids = kidsOf(tree, id)
		const total = kids.reduce((sum, kid) => sum + extent(kid.id), 0) + gap * Math.max(0, kids.length - 1)
		const value = Math.max(tree.byId.get(id)!.w, total)
		extents.set(id, value)
		return value
	}
	const placeKids = (parent: Place & Size, id: string, depth: number) => {
		const kids = kidsOf(tree, id)
		const total = kids.reduce((sum, kid) => sum + extent(kid.id), 0) + gap * Math.max(0, kids.length - 1)
		let cursor = parent.x + parent.w / 2 - total / 2
		for (const kid of kids) {
			const e = extent(kid.id)
			const at = { x: cursor + e / 2 - kid.w / 2, y: parent.y + parent.h + gaps(tree.look).downAlong(depth) }
			placed.set(kid.id, at)
			placeKids({ ...at, w: kid.w, h: kid.h }, kid.id, depth + 1)
			cursor += e + gap
		}
	}
	placeKids(tree.root, tree.root.id, 0)
}

/** Where the radial layout's slices start: the top, going clockwise. */
const radialStart = -Math.PI / 2

/**
 * Rings around the root: each idea gets a slice of the circle as wide as the share of the map's last
 * ideas it holds, and its ideas share that slice on the next ring out. Each ring is far enough out to
 * clear the one inside it, and for every idea on it to fit across its own slice, so neighbours (each
 * kept to its slice) never overlap.
 */
function placeRadial(tree: MindTree, placed: Map<string, Place>) {
	const leaves = new Map<string, number>()
	const leafCount = (id: string): number => {
		const kids = kidsOf(tree, id)
		const n = kids.length ? kids.reduce((sum, kid) => sum + leafCount(kid.id), 0) : 1
		leaves.set(id, n)
		return n
	}
	leafCount(tree.root.id)

	// The slices (angles only: they don't depend on the rings' sizes).
	const slices = new Map<string, { from: number; to: number }>()
	const slice = (id: string, from: number, to: number) => {
		let start = from
		for (const kid of kidsOf(tree, id)) {
			const span = ((to - from) * leaves.get(kid.id)!) / leaves.get(id)!
			slices.set(kid.id, { from: start, to: start + span })
			slice(kid.id, start, start + span)
			start += span
		}
	}
	slice(tree.root.id, radialStart, radialStart + Math.PI * 2)

	// The rings: clear of the ring inside, and wide enough round for each idea across its slice.
	const reach = (el: Size) => Math.hypot(el.w, el.h) / 2
	const widest: number[] = []
	const fits: number[] = []
	for (const [id, depth] of tree.depth) {
		const el = tree.byId.get(id)!
		widest[depth] = Math.max(widest[depth] ?? 0, reach(el))
		const s = slices.get(id)
		if (!s) continue
		// (Its width plus a gap as the chord across its slice.)
		const half = Math.min(Math.PI / 2, (s.to - s.from) / 2)
		fits[depth] = Math.max(fits[depth] ?? 0, (reach(el) * 2 + gaps(tree.look).ring / 2) / (2 * Math.sin(half)))
	}
	const radius = [0]
	for (let d = 1; d < widest.length; d++) radius[d] = Math.max(radius[d - 1] + widest[d - 1] + widest[d] + gaps(tree.look).ring, fits[d] ?? 0)

	const centre = { x: tree.root.x + tree.root.w / 2, y: tree.root.y + tree.root.h / 2 }
	for (const [id, s] of slices) {
		const el = tree.byId.get(id)!
		const angle = (s.from + s.to) / 2
		const r = radius[tree.depth.get(id)!]
		placed.set(id, { x: centre.x + Math.cos(angle) * r - el.w / 2, y: centre.y + Math.sin(angle) * r - el.h / 2 })
	}
}

/** Rounds to hundredths, so files don't fill with long fractions. */
const tidy = (v: number) => Math.round(v * 100) / 100

/**
 * The elements with every map's ideas where its layout puts them; the same array when nothing moved.
 *
 * @param held - Ideas being dragged: they (and their ideas) stay where they are.
 */
export function layoutMindMaps(elements: readonly DrawingElement[], held: ReadonlySet<string> = new Set()): DrawingElement[] {
	const trees = mindTrees(elements)
	if (!trees.length) return elements as DrawingElement[]
	const placed = new Map<string, Place>()
	const stay = new Set<string>()
	for (const tree of trees) {
		placeTree(tree, placed)
		for (const id of held) {
			if (!tree.byId.has(id)) continue
			stay.add(id)
			for (const under of ideasUnder(tree, id)) stay.add(under)
		}
	}
	let moved = false
	const out = elements.map((el) => {
		const at = placed.get(el.id)
		if (!at || stay.has(el.id)) return el
		const x = tidy(at.x)
		const y = tidy(at.y)
		if (Math.abs(x - el.x) < 0.01 && Math.abs(y - el.y) < 0.01) return el
		moved = true
		return { ...el, x, y }
	})
	return moved ? out : (elements as DrawingElement[])
}

/*
	──────────────────────────────
	          Sizes
	──────────────────────────────
*/

/** The width of one line of text at a font size, in drawing units. */
export type MeasureText = (text: string, fontSize: number) => number

/** A guess for where nothing can measure (tests, or no canvas): about half the font size a letter. */
export const estimateText: MeasureText = (text, fontSize) => text.length * fontSize * 0.55

/** How high a line of an idea's text is, for its font size (the drawing's labels' line height, `styles.css`). */
const lineHeight = 1.4

/**
 * The text of a bit of Markdown, as it reads: links as their text, without the marks around words (nor a
 * table's `<o-N>` marks and their rules: `withoutFormatting`).
 */
export function plainText(md: string): string {
	return withoutFormatting(md)
		.replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target: string, alias?: string) => alias || target)
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*|__|~~|==|`/g, '')
		.replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_]/g, '$1$2')
		.replace(/^#+\s+/gm, '')
		.replace(/^\s*[-*+]\s+(\[.\]\s+)?/gm, '')
}

/** The text wrapped at `max` wide, word by word: how wide its widest line is, and how many lines. */
function wrapped(text: string, fontSize: number, max: number, measure: MeasureText): { w: number; lines: number } {
	let widest = 0
	let lines = 0
	for (const paragraph of text.split('\n')) {
		let line = ''
		for (const word of paragraph.split(/\s+/).filter(Boolean)) {
			const next = line ? `${line} ${word}` : word
			if (line && measure(next, fontSize) > max) {
				widest = Math.max(widest, measure(line, fontSize))
				lines++
				line = word
			} else line = next
		}
		widest = Math.max(widest, Math.min(max, measure(line, fontSize)))
		lines++
	}
	return { w: Math.min(max, widest), lines }
}

/** The font size a new idea gets: the root largest, first ideas next. */
export const ideaFontSize = (depth: number) => (depth === 0 ? 22 : depth === 1 ? 18 : 16)

/**
 * The size an idea's shape needs to hold its text with room around it.
 *
 * @param text - Its Markdown; empty while it's new (it's then the size of a short word).
 * @param style - The shape it takes (`shapeOf`: the centre's for a root).
 */
export function ideaSize(text: string, fontSize: number, style: IdeaShape, isRoot: boolean, measure: MeasureText): Size {
	const shown = plainText(text).trim() || 'Idea'
	const text_ = wrapped(shown, fontSize, isRoot ? 260 : 220, measure)
	const tw = text_.w
	const th = text_.lines * fontSize * lineHeight
	let w: number
	let h: number
	// (Labels are padded 4 × 8 inside their shape: `.oxidian-drawing-label`.)
	if (style === 'line' || style === 'text') {
		w = tw + 22
		h = th + 10
	} else if (style === 'circle') {
		w = h = Math.max(tw * 1.1, th) + 28
	} else if (style === 'capsule') {
		// (Its room above and below is what makes it: nearly a font's height each side, as in Miro.)
		h = th + fontSize * 1.8
		w = tw + h + fontSize * 0.6
	} else {
		// → GOTCHA: these sizes are what maps were always drawn at: every commit re-sizes every idea from here,
		//   so changing them moves the ideas of maps already made. A roomier look is a shape of its own (`capsule`).
		h = th + 16
		w = tw + (style === 'pill' ? h : 28)
	}
	const least = isRoot ? 96 : 40
	return { w: tidy(Math.max(least, w)), h: tidy(Math.max(fontSize * lineHeight, h)) }
}

/**
 * The look an idea's shape takes from its map's: its kind of shape, outline and text placing. Its colour
 * is its own (`stroke`), its fill a tint of it, its text the normal text colour.
 *
 * @param style - The shape it takes (`shapeOf`: the centre's for a root).
 */
export function ideaLook(style: IdeaShape, isRoot: boolean): Partial<BoxElement> {
	const text = { textColor: 'default', align: style === 'line' ? 'left' : 'center', valign: style === 'line' ? 'bottom' : 'middle' } as const
	switch (style) {
		case 'circle':
			return { type: 'ellipse', strokeWidth: 2, ...text }
		case 'pill':
			return { type: 'rectangle', radius: 999, strokeWidth: 2, ...text }
		case 'capsule':
			return { type: 'rectangle', radius: 999, strokeWidth: 1.5, ...text }
		// (No outline is drawn: their `strokeWidth`, unset, is their branch's width, `branchWidth`.)
		case 'line':
		case 'text':
			return { type: 'rectangle', radius: 0, ...text }
		default:
			return { type: 'rectangle', radius: isRoot ? 12 : 8, strokeWidth: 2, ...text }
	}
}

/** An idea with its map's look: shape, outline, fill (a tint of its colour; none on the line), text. */
function styled(el: BoxElement, style: IdeaShape, isRoot: boolean): BoxElement {
	const next: Record<string, unknown> = { ...el, ...ideaLook(style, isRoot) }
	if (next.type === 'ellipse') delete next.radius
	const borderless = style === 'line' || style === 'text'
	// (Their line width is their branch's: one from an outline before isn't kept.)
	if (borderless) delete next.strokeWidth
	next.fill = borderless ? 'none' : (el.stroke ?? 'default')
	return next as BoxElement
}

/**
 * Every map sized and laid out: each idea as big as its text needs, then placed by its map's layout.
 * The same array when nothing changed.
 *
 * @param held - Ideas being dragged (see `layoutMindMaps`).
 */
export function settleMindMaps(elements: readonly DrawingElement[], measure: MeasureText, held?: ReadonlySet<string>): DrawingElement[] {
	const trees = mindTrees(elements)
	if (!trees.length) return elements as DrawingElement[]
	const sizes = new Map<string, Size>()
	for (const tree of trees) {
		for (const [id, el] of tree.byId) {
			const depth = tree.depth.get(id)!
			sizes.set(id, ideaSize(el.text ?? '', el.fontSize ?? ideaFontSize(depth), shapeOf(tree.look, depth === 0), depth === 0, measure))
		}
	}
	let resized = false
	const sized = elements.map((el) => {
		const size = sizes.get(el.id)
		if (!size || (Math.abs(size.w - el.w) < 0.01 && Math.abs(size.h - el.h) < 0.01)) return el
		resized = true
		// (Grown about its middle, so ideas in the free layout don't creep to one side.)
		return { ...el, x: tidy(el.x + (el.w - size.w) / 2), y: tidy(el.y + (el.h - size.h) / 2), ...size }
	})
	return layoutMindMaps(resized ? sized : elements, held)
}

/*
	──────────────────────────────
	          Branches
	──────────────────────────────
*/

/** A branch as drawn: from an idea's parent to it. */
export interface Branch {
	/** The idea it leads to. */
	id: string
	/** The branch: a line to stroke, or (tapered) an outline to fill. */
	d: string
	/** True for an outline to fill. */
	filled: boolean
	/** Its stroke width. */
	width: number
	/** Its colour: the idea's (`stroke`). */
	color: string | undefined
	/** The line under an idea that sits on its branch (the `line` look), stroked. */
	under?: string
}

type Axis = 'h' | 'v'

/** How thick a branch is: a little thicker near the root (2.5, 2, then 1.5), kept fine so the map reads light. */
export const branchWidth = (depth: number) => Math.max(1.5, 3 - depth / 2)

/** Every branch of every map, from where the ideas are (as shown). */
export function mindBranches(elements: readonly DrawingElement[]): Branch[] {
	const out: Branch[] = []
	const hidden = hiddenIdeas(elements)
	for (const tree of mindTrees(elements)) {
		for (const [id, parentId] of tree.parent) {
			if (hidden.has(id)) continue
			const branch = branchBetween(tree, tree.byId.get(parentId)!, tree.byId.get(id)!)
			if (branch) out.push(branch)
		}
	}
	return out
}

/** Which way a branch leaves its idea: across for the side layouts, down for the tree, else as it lies. */
function axisOf(tree: MindTree, from: BoxElement, to: BoxElement): Axis {
	if (tree.look.layout === 'down') return 'v'
	if (tree.look.layout === 'map' || tree.look.layout === 'right' || tree.look.layout === 'left') return 'h'
	const dx = to.x + to.w / 2 - (from.x + from.w / 2)
	const dy = to.y + to.h / 2 - (from.y + from.h / 2)
	return Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v'
}

function branchBetween(tree: MindTree, from: BoxElement, to: BoxElement): Branch | null {
	const axis = axisOf(tree, from, to)
	const line = (id: string) => isLineIdea(tree, id)
	const depth = tree.depth.get(to.id)!
	// (An idea without an outline has its line width on its branch, and its line under it: set from the style bar.)
	const width = (isBorderless(tree, to.id) && to.strokeWidth) || branchWidth(depth)
	// (Its ends stop just outside an outline, its round cap touching it: drawn over the outline, a faint line
	// and a faint outline would add up there into a brighter patch.)
	const clear = (el: BoxElement) => (isBorderless(tree, el.id) ? 0 : (el.strokeWidth ?? 2) / 2 + width / 2)
	let a: Place
	let b: Place
	let under: string | undefined
	if (axis === 'h') {
		const side = Math.sign(to.x + to.w / 2 - (from.x + from.w / 2)) || 1
		a = { x: (side > 0 ? from.x + from.w : from.x) + side * clear(from), y: line(from.id) ? from.y + from.h : from.y + from.h / 2 }
		b = { x: (side > 0 ? to.x : to.x + to.w) - side * clear(to), y: line(to.id) ? to.y + to.h : to.y + to.h / 2 }
		if (line(to.id)) under = `M${f(b.x)},${f(b.y)} L${f(side > 0 ? to.x + to.w : to.x)},${f(b.y)}`
	} else {
		const side = Math.sign(to.y + to.h / 2 - (from.y + from.h / 2)) || 1
		a = { x: from.x + from.w / 2, y: (side > 0 ? from.y + from.h : from.y) + side * clear(from) }
		b = { x: to.x + to.w / 2, y: (side > 0 ? to.y : to.y + to.h) - side * clear(to) }
		if (line(to.id)) under = `M${f(to.x)},${f(to.y + to.h)} L${f(to.x + to.w)},${f(to.y + to.h)}`
	}
	if (!Number.isFinite(a.x + a.y + b.x + b.y)) return null
	const style = tree.look.branch
	if (style === 'tapered') return { id: to.id, d: taperedPath(a, b, axis, width * 1.8, width * 0.6), filled: true, width, color: to.stroke, under }
	return { id: to.id, d: branchPath(a, b, axis, style), filled: false, width, color: to.stroke, under }
}

/** Branches of one colour, to be drawn together: in their colour at full strength, the group at its opacity. */
export interface BranchLayer {
	/** Its colour without opacity (`blue`, `#7b8cff`; undefined for the line colour). */
	color: string | undefined
	/** The opacity the group is drawn at, 0–1. */
	opacity: number
	branches: Branch[]
}

/**
 * Branches gathered by colour, so each colour's are faded as one: two faint lines crossing (siblings leaving
 * one point, a curve over its neighbour) then don't add up into a brighter patch, as lines faded one by one do.
 */
export function branchLayers(branches: readonly Branch[]): BranchLayer[] {
	const byColour = new Map<string, BranchLayer>()
	for (const branch of branches) {
		const { base, alpha } = parseColor(branch.color ?? '')
		const key = `${base}|${alpha}`
		let layer = byColour.get(key)
		if (!layer) byColour.set(key, (layer = { color: base || undefined, opacity: alpha / 100, branches: [] }))
		layer.branches.push(branch)
	}
	return [...byColour.values()]
}

/** A number written short. */
const f = (v: number) => String(tidy(v))

/** A point with x and y swapped, for working on downward branches as if they ran across. */
const swap = (p: Place): Place => ({ x: p.y, y: p.x })

/** A branch's line from `a` to `b`, leaving along the axis. */
export function branchPath(a: Place, b: Place, axis: Axis, style: Exclude<BranchStyle, 'tapered'>): string {
	// Worked out as if it ran across (x along it), then turned back for downward branches.
	const [p, q] = axis === 'h' ? [a, b] : [swap(a), swap(b)]
	const put = (pt: Place) => {
		const r = axis === 'h' ? pt : swap(pt)
		return `${f(r.x)},${f(r.y)}`
	}
	const mid = (p.x + q.x) / 2
	switch (style) {
		case 'straight':
			return `M${put(p)} L${put(q)}`
		case 'curved':
			return `M${put(p)} C${put({ x: mid, y: p.y })} ${put({ x: mid, y: q.y })} ${put(q)}`
		case 'elbow':
			return `M${put(p)} L${put({ x: mid, y: p.y })} L${put({ x: mid, y: q.y })} L${put(q)}`
		case 'rounded': {
			const s = Math.sign(q.x - p.x) || 1
			const t = Math.sign(q.y - p.y)
			const r = Math.min(12, Math.abs(q.y - p.y) / 2, Math.abs(q.x - p.x) / 2)
			if (!t || r < 0.5) return `M${put(p)} L${put(q)}`
			return [
				`M${put(p)}`,
				`L${put({ x: mid - s * r, y: p.y })}`,
				`Q${put({ x: mid, y: p.y })} ${put({ x: mid, y: p.y + t * r })}`,
				`L${put({ x: mid, y: q.y - t * r })}`,
				`Q${put({ x: mid, y: q.y })} ${put({ x: mid + s * r, y: q.y })}`,
				`L${put(q)}`
			].join(' ')
		}
	}
}

/** A curved branch as a shape to fill, `w0` wide where it leaves and `w1` where it arrives. */
export function taperedPath(a: Place, b: Place, axis: Axis, w0: number, w1: number): string {
	const [p, q] = axis === 'h' ? [a, b] : [swap(a), swap(b)]
	const mid = (p.x + q.x) / 2
	const c1 = { x: mid, y: p.y }
	const c2 = { x: mid, y: q.y }
	const steps = 20
	const left: Place[] = []
	const right: Place[] = []
	for (let i = 0; i <= steps; i++) {
		const t = i / steps
		const s = 1 - t
		const pt = {
			x: s * s * s * p.x + 3 * s * s * t * c1.x + 3 * s * t * t * c2.x + t * t * t * q.x,
			y: s * s * s * p.y + 3 * s * s * t * c1.y + 3 * s * t * t * c2.y + t * t * t * q.y
		}
		const d = {
			x: 3 * s * s * (c1.x - p.x) + 6 * s * t * (c2.x - c1.x) + 3 * t * t * (q.x - c2.x),
			y: 3 * s * s * (c1.y - p.y) + 6 * s * t * (c2.y - c1.y) + 3 * t * t * (q.y - c2.y)
		}
		const len = Math.hypot(d.x, d.y) || 1
		const half = (w0 + (w1 - w0) * t) / 2
		const n = { x: (-d.y / len) * half, y: (d.x / len) * half }
		left.push({ x: pt.x + n.x, y: pt.y + n.y })
		right.push({ x: pt.x - n.x, y: pt.y - n.y })
	}
	const put = (pt: Place) => {
		const r = axis === 'h' ? pt : swap(pt)
		return `${f(r.x)},${f(r.y)}`
	}
	return `M${[...left, ...right.reverse()].map(put).join(' L')} Z`
}

/*
	──────────────────────────────
	          Editing
	──────────────────────────────
	Each returns the next elements, sized and laid out (`settleMindMaps`).
*/

/** The colour a new idea under `parent` gets: the next unused branch colour under a rainbow root, else its parent's. */
function colourFor(tree: MindTree, parent: BoxElement): string {
	if (parent.id !== tree.root.id || tree.look.colors !== 'rainbow') return parent.stroke ?? 'default'
	const used = new Set((tree.children.get(parent.id) ?? []).map((k) => k.stroke))
	const n = tree.children.get(parent.id)?.length ?? 0
	return branchColors.find((c) => !used.has(c)) ?? branchColors[n % branchColors.length]
}

/** The look fields dropped from an idea that's no longer a root. */
function withoutLook(mind: MindLink): MindLink {
	const next: MindLink = { ...mind }
	for (const key of lookKeys) delete next[key]
	return next
}

/** Gives the ideas under `parent` the orders 0, 1, 2… in the order given. */
function renumber(elements: DrawingElement[], ids: readonly string[]): DrawingElement[] {
	const order = new Map(ids.map((id, i) => [id, i]))
	return elements.map((el) => {
		const at = order.get(el.id)
		const mind = mindOf(el)
		if (at === undefined || !mind || mind.order === at) return el
		return { ...el, mind: { ...mind, order: at } }
	})
}

/**
 * A new, empty idea under `parentId`, placed last (or just after `after`, or just before `before`: two of its ideas).
 *
 * @param side - Which side of the root it goes, for a first idea in the `map` layout; the emptier side otherwise.
 * @returns The elements with it, settled, or null when `parentId` isn't an idea.
 */
export function addIdea(
	elements: readonly DrawingElement[],
	parentId: string,
	id: string,
	measure: MeasureText,
	options: { after?: string; before?: string; side?: 'left' | 'right' } = {}
): DrawingElement[] | null {
	const trees = mindTrees(elements)
	const tree = treeOf(trees, parentId)
	const parent = tree?.byId.get(parentId)
	if (!tree || !parent) return null
	const depth = tree.depth.get(parentId)! + 1
	const siblings = (tree.children.get(parentId) ?? []).map((k) => k.id)
	const at =
		options.after && siblings.includes(options.after) ? siblings.indexOf(options.after) + 1
		: options.before && siblings.includes(options.before) ? siblings.indexOf(options.before)
		: siblings.length
	const color = colourFor(tree, parent)
	const fontSize = ideaFontSize(depth)
	const size = ideaSize('', fontSize, tree.look.nodes, false, measure)

	// A collapsed parent opens, so the new idea shows.
	let next = elements.map((el) => {
		const own = el.id === parentId ? mindOf(el) : null
		if (!own?.collapsed) return el
		const opened: MindLink = { ...own }
		delete opened.collapsed
		return { ...el, mind: opened }
	})

	// A first idea of a map keeps the side it was given, and pins its siblings' sides, so nothing jumps.
	const mind: MindLink = { parent: parentId, order: at }
	if (parentId === tree.root.id && tree.look.layout === 'map') {
		// (Measured as the layout stacks them, so pinning here keeps every idea where it is.)
		const extent = columnExtent(tree)
		const sides = sidesOf(tree, extent)
		next = next.map((el) => {
			const side = sides.get(el.id)
			const own = mindOf(el)
			if (!side || !own || own.side) return el
			return { ...el, mind: { ...own, side: side > 0 ? 'right' : 'left' } }
		})
		// (Beside a sibling, on its side.)
		const after = options.after ? sides.get(options.after) : options.before ? sides.get(options.before) : undefined
		let right = 0
		let left = 0
		for (const [kid, side] of sides) {
			if (side > 0) right += extent(kid)
			else left += extent(kid)
		}
		mind.side = options.side ?? (after ? (after > 0 ? 'right' : 'left') : right <= left ? 'right' : 'left')
	}

	// Where it starts out: beside its parent, below its last idea (where it stays in the free layout).
	const lastKid = tree.children.get(parentId)?.at(-1)
	const leftward = mind.side === 'left' || (parentId !== tree.root.id && parent.x + parent.w / 2 < tree.root.x + tree.root.w / 2)
	const x = tree.look.layout === 'down' ? parent.x + parent.w / 2 - size.w / 2 : leftward ? parent.x - 56 - size.w : parent.x + parent.w + 56
	const y = tree.look.layout === 'down' ? parent.y + parent.h + 48 : lastKid ? lastKid.y + lastKid.h + 16 : parent.y + parent.h / 2 - size.h / 2
	const idea = styled(
		{ id, type: 'rectangle', x: tidy(x), y: tidy(y), ...size, text: '', fontSize, stroke: color, mind } as BoxElement,
		tree.look.nodes,
		false
	)
	next.push(idea)
	next = renumber(next, [...siblings.slice(0, at), id, ...siblings.slice(at)])
	return settleMindMaps(next, measure)
}

/**
 * Starts a mind map from a shape: it becomes a root, with the default look.
 *
 * @param defaults - The look (and one-colour colour) new maps start with.
 * @returns Null when the element can't be an idea, or already is one.
 */
export function startMap(elements: readonly DrawingElement[], id: string, measure: MeasureText, defaults: MapDefaults = mapDefaults): DrawingElement[] | null {
	const el = elements.find((x) => x.id === id)
	if (!el || !canBeIdea(el) || mindOf(el)) return null
	const { look } = defaults
	const root = styled({ ...el, stroke: rootColour(el.stroke, defaults), mind: { ...look }, fontSize: el.fontSize ?? ideaFontSize(0) } as BoxElement, look.center, true)
	return settleMindMaps(
		elements.map((x) => (x.id === id ? root : x)),
		measure
	)
}

/** A new map: an empty root at `at` (its middle), with the default look. */
export function newRoot(id: string, at: Place, measure: MeasureText, stroke = 'default', defaults: MapDefaults = mapDefaults): BoxElement {
	const { look } = defaults
	const fontSize = ideaFontSize(0)
	const size = ideaSize('', fontSize, look.center, true, measure)
	return styled({ id, type: 'rectangle', x: tidy(at.x - size.w / 2), y: tidy(at.y - size.h / 2), ...size, text: '', fontSize, stroke: rootColour(stroke, defaults), mind: { ...look } } as BoxElement, look.center, true)
}

/**
 * Changes a map's look (from any of its ideas): its layout, branches, ideas' shapes, centre, spacing or colours.
 *
 * @param oneColour - The colour a map turned to one colour takes when its root has only the text colour.
 */
export function setLook(elements: readonly DrawingElement[], ideaId: string, change: Partial<MindLook>, measure: MeasureText, oneColour = singleColour): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), ideaId)
	if (!tree) return elements as DrawingElement[]
	const look = { ...tree.look, ...change }
	const rootId = tree.root.id
	// New colours: each first branch its own (rainbow), or everything the root's (`singleColour` when the
	// root is in the text colour, which reads as stark white lines on a dark theme).
	const colours = new Map<string, string>()
	if (change.colors) {
		const own = tree.root.stroke
		const single = own && own !== 'default' ? own : oneColour
		if (look.colors === 'single') colours.set(rootId, single)
		// (Back to a colour per branch: a root one colour made blue goes back to the text colour it had.)
		// (Either one-colour colour: the built-in one, or the settings' one now, which may have changed since.)
		else if (own === oneColour || own === singleColour) colours.set(rootId, 'default')
		const firsts = tree.children.get(rootId) ?? []
		firsts.forEach((kid, i) => {
			const colour = look.colors === 'rainbow' ? branchColors[i % branchColors.length] : single
			for (const id of [kid.id, ...ideasUnder(tree, kid.id)]) colours.set(id, colour)
		})
	}
	const next = elements.map((el) => {
		if (!tree.byId.has(el.id) || !isIdea(el)) return el
		const isRoot = el.id === rootId
		let out: BoxElement = el
		const colour = colours.get(el.id)
		// (A new colour changes only colours, `recoloured`; a new shape restyles the idea afresh.)
		if (colour) out = recoloured(out, colour)
		if (change.nodes || (isRoot && change.center)) out = styled(out, shapeOf(look, isRoot), isRoot)
		// (The whole look is written: a part the root didn't say, worked out from the rest, would otherwise
		// change with it, as an older map's centre follows its ideas' look.)
		if (isRoot) out = { ...out, mind: { ...mindOf(el), ...look } }
		return out
	})
	return settleMindMaps(next, measure)
}

/**
 * Puts a whole map (from any of its ideas) in one colour: its branches, outlines and the centre's. Only
 * colours change (`recoloured`): widths, text colours and fills set on ideas are kept.
 *
 * @param colour - A colour as shapes take it (a name, `#rrggbb`, with an opacity or not).
 */
export function colourMap(elements: readonly DrawingElement[], ideaId: string, colour: string, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), ideaId)
	if (!tree) return elements as DrawingElement[]
	const next = elements.map((el) => {
		if (!tree.byId.has(el.id) || !isIdea(el)) return el
		return recoloured(el, colour)
	})
	return settleMindMaps(next, measure)
}

/** An idea in another colour: its line, and its fill where that was the tint of its old colour (as `styled` makes it). */
function recoloured(el: BoxElement, colour: string): BoxElement {
	const old = el.stroke ?? 'default'
	return { ...el, stroke: colour, ...(el.fill === old ? { fill: colour } : {}) }
}

/**
 * Makes the ideas `ids` (and what branches from them) ideas of `targetId`. Shapes that weren't ideas
 * join with the map's look; roots of other maps bring their whole map. An idea can't go under its own.
 *
 * @param at - Where they were dropped: picks the side of the root in the `map` layout.
 */
export function attach(elements: readonly DrawingElement[], ids: readonly string[], targetId: string, measure: MeasureText, at?: Place): DrawingElement[] {
	const trees = mindTrees(elements)
	const tree = treeOf(trees, targetId)
	const target = tree?.byId.get(targetId)
	if (!tree || !target) return elements as DrawingElement[]
	const blocked = new Set([targetId])
	// (Its own parents, which can't go under it.)
	for (let up = tree.parent.get(targetId); up; up = tree.parent.get(up)) blocked.add(up)
	const moving = ids.filter((id) => !blocked.has(id))
	if (!moving.length) return elements as DrawingElement[]

	const kids = (tree.children.get(targetId) ?? []).map((k) => k.id).filter((id) => !moving.includes(id))
	const rootMiddle = tree.root.x + tree.root.w / 2
	const side = targetId === tree.root.id && tree.look.layout === 'map' && at ? (at.x < rootMiddle ? 'left' : 'right') : undefined
	// (Each joiner under a rainbow root in the next colour its siblings don't have, as new ideas get.)
	const used = new Set((tree.children.get(targetId) ?? []).map((k) => k.stroke))
	const nextColour = () => {
		const colour = branchColors.find((c) => !used.has(c)) ?? branchColors[used.size % branchColors.length]
		used.add(colour)
		return colour
	}
	// Under a root in the map layout, its first ideas' sides are pinned as they are now: sides not given
	// are handed out in order, so a new order could send some across.
	const pinned = targetId === tree.root.id && tree.look.layout === 'map' ? sidesOf(tree) : new Map<string, 1 | -1>()
	const next = elements.map((el) => {
		if (!moving.includes(el.id)) {
			const own = mindOf(el)
			const pin = own && !own.side ? pinned.get(el.id) : undefined
			return pin ? { ...el, mind: { ...own, side: pin > 0 ? ('right' as const) : ('left' as const) } } : el
		}
		if (!canBeIdea(el)) return el
		const own = mindOf(el)
		const mind: MindLink = { ...withoutLook(own ?? {}), parent: targetId }
		delete mind.side
		if (side) mind.side = side
		let out = { ...el, mind } as BoxElement
		// A shape joining (not an idea before) takes the map's look, and the colour its branch gets.
		if (!own) {
			const colour = targetId === tree.root.id && tree.look.colors === 'rainbow' ? nextColour() : (target.stroke ?? 'default')
			out = styled({ ...out, stroke: colour, fontSize: el.fontSize ?? ideaFontSize((tree.depth.get(targetId) ?? 0) + 1) }, tree.look.nodes, false)
		} else if (!own.parent) {
			// A root joining: its ideas keep their shapes, it takes an idea's.
			out = styled(out, tree.look.nodes, false)
		}
		return out
	})
	return settleMindMaps(renumber(next, [...kids, ...moving]), measure)
}

/** Takes an idea (with what branches from it) out of its map, as a map of its own with the same look. */
export function detach(elements: readonly DrawingElement[], id: string, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	if (!tree || id === tree.root.id) return elements as DrawingElement[]
	const look = tree.look
	const next = elements.map((el) => {
		if (el.id !== id || !isIdea(el)) return el
		// (Its folded state goes with it: only the link to its parent is dropped.)
		const collapsed = mindOf(el)?.collapsed
		return styled({ ...el, mind: { ...look, ...(collapsed ? { collapsed } : {}) } } as BoxElement, look.center, true)
	})
	return settleMindMaps(next, measure)
}

/** Removes an idea, its ideas moving up to its parent in its place. The root can't be removed this way. */
export function removeKeepingIdeas(elements: readonly DrawingElement[], id: string, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	const parentId = tree?.parent.get(id)
	if (!tree || !parentId) return elements as DrawingElement[]
	const siblings = (tree.children.get(parentId) ?? []).map((k) => k.id)
	const kids = (tree.children.get(id) ?? []).map((k) => k.id)
	const side = mindOf(tree.byId.get(id)!)?.side
	const order = siblings.flatMap((s) => (s === id ? kids : [s]))
	const next = elements
		.filter((el) => el.id !== id)
		.map((el) => {
			if (!kids.includes(el.id)) return el
			const mind = { ...mindOf(el)!, parent: parentId }
			if (side) mind.side = side
			return { ...el, mind }
		})
	return settleMindMaps(renumber(next, order), measure)
}

/**
 * An idea dropped at `at` among its siblings: its new place among them (and side of the root, in the
 * `map` layout), by where it was dropped. Ideas in the free layout stay where they were dropped.
 */
export function reorder(elements: readonly DrawingElement[], id: string, at: Place, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	const parentId = tree?.parent.get(id)
	if (!tree || !parentId || tree.look.layout === 'free') return settleMindMaps(elements, measure)
	const parent = tree.byId.get(parentId)!
	const centre = { x: parent.x + parent.w / 2, y: parent.y + parent.h / 2 }
	let side = mindOf(tree.byId.get(id)!)?.side
	if (parentId === tree.root.id && tree.look.layout === 'map') side = at.x < centre.x ? 'left' : 'right'

	// Placed among the siblings (on its side) by where it lies along them. Around the middle, that's
	// clockwise round the root (where the layout puts them), from the top for the first ideas, else from
	// either side of their parent's own angle.
	const rootMid = { x: tree.root.x + tree.root.w / 2, y: tree.root.y + tree.root.h / 2 }
	const angle = (p: Place) => Math.atan2(p.y - rootMid.y, p.x - rootMid.x)
	const turn = (a: number, from: number) => (((a - from) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
	const key = (p: Place) =>
		tree.look.layout === 'down' ? p.x
		: tree.look.layout === 'radial' ?
			parentId === tree.root.id ? turn(angle(p), radialStart)
			: turn(angle(p), angle(centre) + Math.PI)
		: p.y
	const sides = sidesOf(tree)
	const sideOf = (kid: string) => (kid === id ? (side === 'left' ? -1 : 1) : sides.get(kid))
	const others = (tree.children.get(parentId) ?? []).filter((k) => k.id !== id)
	const sameSide = (k: BoxElement) => parentId !== tree.root.id || tree.look.layout !== 'map' || sideOf(k.id) === sideOf(id)

	// In the map layout, every first idea's side is pinned (as on screen now), so a new order can't send
	// one across: sides not given are handed out in order. The one dropped takes the side it was dropped on.
	const pinSides = parentId === tree.root.id && tree.look.layout === 'map'
	const next = elements.map((el) => {
		const own = mindOf(el)
		if (!own) return el
		if (el.id === id) return side ? { ...el, mind: { ...own, side } } : el
		const pinned = pinSides && !own.side ? sides.get(el.id) : undefined
		return pinned ? { ...el, mind: { ...own, side: pinned > 0 ? ('right' as const) : ('left' as const) } } : el
	})

	// (Against the siblings as they're laid out now, with it in its old place among them.)
	const before = others.filter((k) => sameSide(k) && key({ x: k.x + k.w / 2, y: k.y + k.h / 2 }) < key(at)).at(-1)
	const order = others.map((k) => k.id)
	// After the last sibling before it; or else before the first on its side (or last, with none).
	const first = others.find(sameSide)
	const index = before ? order.indexOf(before.id) + 1 : first ? order.indexOf(first.id) : order.length
	order.splice(index, 0, id)
	return settleMindMaps(renumber(next, order), measure)
}

/**
 * Recolours the branches of ideas whose colour changed: what branches from them in the old colour (and
 * their fills of it) follow, as their own fills do.
 *
 * @param before - The elements before the change; `after`, with it.
 */
export function followColours(before: readonly DrawingElement[], after: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	const trees = mindTrees(before)
	if (!trees.length) return after as DrawingElement[]
	const oldById = new Map(before.map((el) => [el.id, el]))
	const changes = new Map<string, { from: string; to: string }>()
	for (const el of after) {
		if (!ids.has(el.id)) continue
		const old = oldById.get(el.id)
		const tree = old && treeOf(trees, el.id)
		if (!old || !tree) continue
		const from = old.stroke ?? 'default'
		const to = el.stroke ?? 'default'
		if (from === to) continue
		changes.set(el.id, { from, to })
		for (const under of ideasUnder(tree, el.id)) if (!ids.has(under) && (oldById.get(under)?.stroke ?? 'default') === from) changes.set(under, { from, to })
	}
	if (!changes.size) return after as DrawingElement[]
	return after.map((el) => {
		const change = changes.get(el.id)
		if (!change) return el
		const next = { ...el, stroke: change.to }
		if ((el.fill ?? 'none') === change.from) next.fill = change.to
		return next
	})
}

/** The idea nearest `id` in a direction, in the same map (for moving between ideas with the arrow keys). */
export function ideaToward(elements: readonly DrawingElement[], id: string, direction: 'left' | 'right' | 'up' | 'down'): string | null {
	const tree = treeOf(mindTrees(elements), id)
	const from = tree?.byId.get(id)
	if (!tree || !from) return null
	const c = (el: BoxElement) => ({ x: el.x + el.w / 2, y: el.y + el.h / 2 })
	const a = c(from)
	const dir = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } }[direction]
	let best: string | null = null
	let score = Infinity
	for (const [other, el] of tree.byId) {
		if (other === id) continue
		const b = c(el)
		const along = (b.x - a.x) * dir.x + (b.y - a.y) * dir.y
		if (along <= 1) continue
		const across = Math.abs((b.x - a.x) * dir.y - (b.y - a.y) * dir.x)
		const s = along + across * 2
		if (s < score) {
			score = s
			best = other
		}
	}
	return best
}

/*
	──────────────────────────────
	          Restructuring
	──────────────────────────────
	What the keyboard does to a map's shape (Alt+arrows, Tab and Shift+Tab, Delete). Each returns the
	elements settled, or the same array when there's nothing to do (first of its siblings, the root…).
*/

/** The elements with every first idea of the map's root given the side it shows on now (`map` layout only). */
function pinRootSides(elements: readonly DrawingElement[], tree: MindTree): DrawingElement[] {
	if (tree.look.layout !== 'map') return elements as DrawingElement[]
	const sides = sidesOf(tree)
	return elements.map((el) => {
		const own = mindOf(el)
		const side = own && !own.side ? sides.get(el.id) : undefined
		return side ? { ...el, mind: { ...own, side: side > 0 ? ('right' as const) : ('left' as const) } } : el
	})
}

/** An idea's siblings in order, itself included: on its own side of the root, for the map layout's first ideas. */
export function siblingsOf(tree: MindTree, id: string): string[] {
	const parentId = tree.parent.get(id)
	if (!parentId) return [id]
	const all = (tree.children.get(parentId) ?? []).map((k) => k.id)
	if (parentId !== tree.root.id || tree.look.layout !== 'map') return all
	const sides = sidesOf(tree)
	return all.filter((k) => sides.get(k) === sides.get(id))
}

/** Moves an idea one place earlier (`by` -1) or later (1) among its siblings (Alt+↑/↓). */
export function moveAmongSiblings(elements: readonly DrawingElement[], id: string, by: -1 | 1, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	const parentId = tree?.parent.get(id)
	if (!tree || !parentId) return elements as DrawingElement[]
	const near = siblingsOf(tree, id)
	const other = near[near.indexOf(id) + by]
	if (!other) return elements as DrawingElement[]
	const order = (tree.children.get(parentId) ?? []).map((k) => k.id)
	const a = order.indexOf(id)
	const b = order.indexOf(other)
	;[order[a], order[b]] = [order[b], order[a]]
	return settleMindMaps(renumber(pinRootSides(elements, tree), order), measure)
}

/** Moves an idea up a level (Shift+Tab): it branches from its parent's parent, just after its old parent. */
export function outdent(elements: readonly DrawingElement[], id: string, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	const parentId = tree?.parent.get(id)
	const grandId = parentId ? tree?.parent.get(parentId) : undefined
	if (!tree || !parentId || !grandId) return elements as DrawingElement[]
	const order = (tree.children.get(grandId) ?? []).map((k) => k.id)
	order.splice(order.indexOf(parentId) + 1, 0, id)
	// Under the root in the map layout, on its old parent's side.
	const side = grandId === tree.root.id && tree.look.layout === 'map' ? sidesOf(tree).get(parentId) : undefined
	const next = pinRootSides(elements, tree).map((el) => {
		if (el.id !== id) return el
		const mind: MindLink = { ...mindOf(el)!, parent: grandId }
		delete mind.side
		if (side) mind.side = side > 0 ? 'right' : 'left'
		return { ...el, mind }
	})
	return settleMindMaps(renumber(next, order), measure)
}

/**
 * Moves an idea down a level (Alt+→ away from the root): it branches from the sibling before it, last
 * among that one's ideas. The first of its siblings has none before it, so it stays.
 */
export function indent(elements: readonly DrawingElement[], id: string, measure: MeasureText): DrawingElement[] {
	const tree = treeOf(mindTrees(elements), id)
	if (!tree || !tree.parent.has(id)) return elements as DrawingElement[]
	const near = siblingsOf(tree, id)
	const before = near[near.indexOf(id) - 1]
	if (!before) return elements as DrawingElement[]
	const order = [...(tree.children.get(before) ?? []).map((k) => k.id), id]
	const next = pinRootSides(elements, tree).map((el) => {
		const own = mindOf(el)
		if (!own) return el
		// (A collapsed new parent opens, so the idea stays in sight.)
		if (el.id === before && own.collapsed) {
			const opened: MindLink = { ...own }
			delete opened.collapsed
			return { ...el, mind: opened }
		}
		if (el.id !== id) return el
		const mind: MindLink = { ...own, parent: before }
		delete mind.side
		return { ...el, mind }
	})
	return settleMindMaps(renumber(next, order), measure)
}

/** The idea to go to once `id` is deleted: the sibling after it, else the one before, else its parent. */
export function neighbourOf(elements: readonly DrawingElement[], id: string): string | null {
	const tree = treeOf(mindTrees(elements), id)
	if (!tree) return null
	const near = siblingsOf(tree, id)
	const at = near.indexOf(id)
	return near[at + 1] ?? near[at - 1] ?? tree.parent.get(id) ?? null
}

/** The idea just before `id`: the sibling before it, else its parent (Backspace in an empty idea goes there). */
export function ideaBefore(elements: readonly DrawingElement[], id: string): string | null {
	const tree = treeOf(mindTrees(elements), id)
	if (!tree) return null
	const near = siblingsOf(tree, id)
	return near[near.indexOf(id) - 1] ?? tree.parent.get(id) ?? null
}

/** An idea's siblings in order, itself included (on its own side of the root, in the map layout). */
export function siblingsInOrder(elements: readonly DrawingElement[], id: string): string[] {
	const tree = treeOf(mindTrees(elements), id)
	return tree ? siblingsOf(tree, id) : [id]
}

import { attachedEnd, boundsOf, center, withPoints, type Point, type Rect } from './geometry'
import { isBox, isPath, type Attachment, type BoxElement, type DrawingElement, type PathElement } from './model'

/*
	──────────────────────────────
	    Flowcharting by keyboard
	──────────────────────────────
	With a shape selected, a key adds the next step of a flowchart on one side of it (a copy of the shape
	and an arrow to it), and another moves the selection along the arrows already drawn. As `ideaToward`
	(`mindmap.ts`) moves between a mind map's ideas.

	→ A turned shape's next step is placed beside its UNTURNED box, and its arrow leaves the middle of
	  that box's side (which turns with the shape, as every fixed attachment does).
	→ Only shapes (not lines, strokes or frames) are in the new shape's way: a line's or a frame's box
	  covers far more than it draws, and the new shape usually belongs inside the frame anyway.
*/

/** The ways a step can go from a shape. */
export type FlowDirection = 'up' | 'down' | 'left' | 'right'

/** The shapes a flowchart step can be made from. */
const flowShapes = new Set(['rectangle', 'ellipse', 'diamond'])

/** A unit step each way, in drawing coordinates (y grows downwards). */
const unit: Record<FlowDirection, Point> = {
	up: { x: 0, y: -1 },
	down: { x: 0, y: 1 },
	left: { x: -1, y: 0 },
	right: { x: 1, y: 0 }
}

/** The middle of a box's side facing each way, as an attachment's fractions of the unturned box. */
const sideMiddle: Record<FlowDirection, [number, number]> = {
	up: [0.5, 0],
	down: [0.5, 1],
	left: [0, 0.5],
	right: [1, 0.5]
}

const opposite: Record<FlowDirection, FlowDirection> = { up: 'down', down: 'up', left: 'right', right: 'left' }

/** The looks a new step copies from the shape it follows; its words, groups, map, lock and link it doesn't. */
const copiedLooks = ['stroke', 'fill', 'strokeWidth', 'strokeStyle', 'strokeEdges', 'radius', 'opacity'] as const

/** How many places either side the new shape may slide to before it gives up and takes the first. */
const maxSlides = 12

/** Whether two boxes overlap by more than an edge (shapes put side by side don't count). */
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** What a new step was made of: the shape, and the arrow to it from the one it follows. */
export interface FlowStep {
	/** The new shape. */
	shape: BoxElement
	/** The arrow from the selected shape to the new one, both ends attached. */
	arrow: PathElement
}

/**
 * The next step of a flowchart from shape `id`: a shape like it `gap` beyond it on one side, and an arrow
 * between the middles of their facing sides. Where that spot is taken by another shape, the new one slides
 * sideways (across the direction, alternately one way and the other, a shape's size plus 20 each time)
 * until it's free; after `maxSlides` each way it takes the first spot anyway.
 * @param elements - the drawing's elements as the canvas shows them
 * @param id - the selected shape: a rectangle, ellipse or diamond (anything else makes no step)
 * @param direction - which side of it the new shape goes
 * @param ids - ids for the new shape and the arrow (the caller makes them, as for any new element)
 * @param arrowLook - the arrow's look (the drawing's current line settings); an `endHead` in it wins over
 *   the default arrowhead. Its id, type, points and ends are always the step's own.
 * @param gap - from the shape's side to the new shape's, in drawing units
 * @returns the step, or null when `id` isn't such a shape
 */
export function nextShapeFrom(
	elements: readonly DrawingElement[],
	id: string,
	direction: FlowDirection,
	ids: { shape: string; arrow: string },
	arrowLook: Partial<PathElement>,
	gap = 80
): FlowStep | null {
	const source = elements.find((el) => el.id === id)
	if (!source || !isBox(source) || !flowShapes.has(source.type)) return null

	const shape = placed(elements, copyLooks(source, ids.shape), source, direction, gap)

	const start: Attachment = { id: source.id, at: sideMiddle[direction] }
	const end: Attachment = { id: shape.id, at: sideMiddle[opposite[direction]] }
	const from = attachedEnd(source, start, center(shape))
	const to = attachedEnd(shape, end, center(source))
	const arrow = withPoints<PathElement>({ ...arrowLook, endHead: arrowLook.endHead ?? 'arrow', id: ids.arrow, type: 'arrow', x: 0, y: 0, w: 0, h: 0, points: [], start, end }, [from, to])
	return { shape, arrow }
}

/** A new shape of `source`'s type, size and looks (only those it has), at its place, unturned. */
function copyLooks(source: BoxElement, id: string): BoxElement {
	const shape: BoxElement = { id, type: source.type, x: source.x, y: source.y, w: source.w, h: source.h }
	for (const key of copiedLooks) if (source[key] !== undefined) shape[key] = source[key] as never
	return shape
}

/**
 * `shape` moved `gap` beyond `source` towards `direction`, then slid across that direction to the
 * nearest spot no other shape (bar frames) overlaps.
 */
function placed(elements: readonly DrawingElement[], shape: BoxElement, source: BoxElement, direction: FlowDirection, gap: number): BoxElement {
	const d = unit[direction]
	const x = d.x > 0 ? source.x + source.w + gap : d.x < 0 ? source.x - gap - shape.w : source.x
	const y = d.y > 0 ? source.y + source.h + gap : d.y < 0 ? source.y - gap - shape.h : source.y
	const obstacles = elements.filter((el) => isBox(el) && el.type !== 'frame').map(boundsOf)
	// Across the direction: down for a step left or right, right for one up or down.
	const across = d.x ? { x: 0, y: shape.h + 20 } : { x: shape.w + 20, y: 0 }
	for (let i = 0; i <= maxSlides * 2; i++) {
		// 0, +1, −1, +2, −2…
		const k = i === 0 ? 0 : i % 2 ? (i + 1) / 2 : -i / 2
		const spot = { x: x + across.x * k, y: y + across.y * k, w: shape.w, h: shape.h }
		if (!obstacles.some((r) => overlap(r, spot))) return { ...shape, x: spot.x, y: spot.y }
	}
	return { ...shape, x, y }
}

/**
 * The shape joined to `id` by a line or an arrow (one end attached to each) that lies most nearly
 * `direction` from it: among those whose centre is within 60° either side of that direction from its
 * centre, the nearest. For moving the selection along a flowchart with the keyboard.
 * @param elements - the drawing's elements as the canvas shows them
 * @param id - the selected shape
 * @param direction - which way to move
 * @returns the joined shape's id, or null when none lies that way
 */
export function connectedNeighbour(elements: readonly DrawingElement[], id: string, direction: FlowDirection): string | null {
	const from = elements.find((el) => el.id === id)
	if (!from) return null
	const byId = new Map(elements.map((el) => [el.id, el]))
	const joined = new Set<string>()
	for (const el of elements) {
		if (!isPath(el) || !el.start || !el.end) continue
		if (el.start.id === id && el.end.id !== id) joined.add(el.end.id)
		if (el.end.id === id && el.start.id !== id) joined.add(el.start.id)
	}

	const a = center(from)
	const d = unit[direction]
	let best: string | null = null
	let bestDistance = Infinity
	for (const other of joined) {
		const el = byId.get(other)
		if (!el || !isBox(el)) continue
		const b = center(el)
		const distance = Math.hypot(b.x - a.x, b.y - a.y)
		const along = (b.x - a.x) * d.x + (b.y - a.y) * d.y
		// Within 60° of the direction: cos 60° = ½ of the way there lies along it.
		if (distance === 0 || along < distance / 2) continue
		if (distance < bestDistance) {
			bestDistance = distance
			best = other
		}
	}
	return best
}

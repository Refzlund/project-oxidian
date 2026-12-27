import { absolutePoints, center, type Point } from './geometry'
import { mindOf, mindTrees, siblingsOf, treeOf, type MindTree } from './mindmap'
import { isComment, isPath, type Attachment, type DrawingElement, type PathElement } from './model'

/*
	──────────────────────────────
	   What only followed a change
	──────────────────────────────
	Changing one element changes others nobody touched: a line goes along with the shape it is on, a map lays its
	other ideas out again and sizes them in this device's fonts, a comment's pin stays on its shape. Those are in
	what is saved and in the undo step like what was changed by hand. They are told apart here, so somebody's
	deletion of one stands when this person takes the change back (`remote-rebase.ts`).

	→ KEY: worked out from two versions of the drawing alone: undo steps are whole drawings, without a word of who changed what.
	→ NOTE: two ideas that swapped places both count as moved: which one was isn't to be told, and what somebody moved isn't lost.
*/

/** How far a place may be off and still be the same (drawing units): saved numbers are rounded, and an idea's size with them. */
const hair = 0.1
const sameSpot = (a: Point, b: Point) => Math.abs(a.x - b.x) <= hair && Math.abs(a.y - b.y) <= hair

/** The fields two versions of something differ in, as written to the note. */
const differing = (a: object, b: object): string[] => {
	const [one, other] = [a, b] as Record<string, unknown>[]
	return [...new Set([...Object.keys(one), ...Object.keys(other)])].filter((key) => JSON.stringify(one[key]) !== JSON.stringify(other[key]))
}
const onlyIn = (fields: readonly string[], of: readonly string[]) => fields.every((key) => of.includes(key))

/**
 * The maps of a drawing, worked out once for each.
 * → GOTCHA: kept by the list itself, which must not change after: the editor's never do.
 */
const mapsOf = new WeakMap<readonly DrawingElement[], MindTree[]>()
function mapWith(elements: readonly DrawingElement[], id: string): MindTree | null {
	let maps = mapsOf.get(elements)
	if (!maps) mapsOf.set(elements, (maps = mindTrees(elements)))
	return treeOf(maps, id)
}

/**
 * @description Whether an element differs from another version of it only by what follows from changes to others:
 *   a line by where its ends on things are, a map's idea by where its layout has it and the size its text was
 *   measured at, a pin by where what it is on has it. Everything else is what somebody did to it.
 * @param among - the elements of the drawing `el` is in
 * @param wasAmong - those of the drawing `was` is in
 * @example onlyFollowed(arrow, savedArrow, undoStep, saved) // true: only the shape it is on was dragged
 */
export function onlyFollowed(el: DrawingElement, was: DrawingElement, among: readonly DrawingElement[], wasAmong: readonly DrawingElement[]): boolean {
	const fields = differing(el, was)
	if (isComment(el)) return !!el.on && onlyIn(fields, ['x', 'y'])
	if (isPath(el) && isPath(was)) return onlyIn(fields, ['x', 'y', 'w', 'h', 'points', 'start', 'end']) && onlyRouted(el, was, among, wasAmong)
	return !!mindOf(el) && !!mindOf(was) && onlyIn(fields, ['x', 'y', 'w', 'h', 'mind']) && onlyLaidOut(el, was, among, wasAmong)
}

/** The element whose place decides where this one is (`onlyFollowed`): what a pin is on, the idea an idea branches from. */
export function followedBy(el: DrawingElement, among: readonly DrawingElement[]): string | undefined {
	return isComment(el) ? el.on?.id : mapWith(among, el.id)?.parent.get(el.id)
}

/** Whether a line has the same ends on things, and is where it was but for those ends. */
function onlyRouted(line: PathElement, was: PathElement, among: readonly DrawingElement[], wasAmong: readonly DrawingElement[]): boolean {
	const holds = (elements: readonly DrawingElement[], on: Attachment) => elements.some((el) => el.id === on.id)
	/** An end is on nothing in both, on the same thing (one that is deleted lets it go), or was put somewhere else by hand. */
	const end = (which: 'start' | 'end'): 'free' | 'on' | 'moved' => {
		const [now, then] = [line[which], was[which]]
		if (!now && !then) return 'free'
		const same = now && then ? !differing(now, then).length : now ? holds(among, now) && !holds(wasAmong, now) : holds(wasAmong, then!) && !holds(among, then!)
		return same ? 'on' : 'moved'
	}
	const [first, last] = [end('start'), end('end')]
	const [points, wasPoints] = [absolutePoints(line), absolutePoints(was)]
	if (first === 'moved' || last === 'moved' || points.length !== wasPoints.length) return false
	return points.every((p, i) => (i === 0 && first === 'on') || (i === points.length - 1 && last === 'on') || sameSpot(p, wasPoints[i]))
}

/** Whether an idea has the same place in its map, and in the drawing too where the map doesn't give it one. */
function onlyLaidOut(el: DrawingElement, was: DrawingElement, among: readonly DrawingElement[], wasAmong: readonly DrawingElement[]): boolean {
	const [mind, wasMind] = [mindOf(el)!, mindOf(was)!]
	const fields = differing(mind, wasMind)
	// (A side is written down for ideas that had none as another is added beside them.)
	if (!onlyIn(fields, ['order', 'side']) || (fields.includes('side') && mind.side && wasMind.side)) return false
	const [map, wasMap] = [mapWith(among, el.id), mapWith(wasAmong, el.id)]
	if (!map || !wasMap || (fields.includes('order') && movedAmongSiblings(el.id, map, wasMap))) return false
	// (A root, and any idea of a free map, is where somebody put it: sized anew it grows about its middle.)
	return (wasMap.parent.has(el.id) && wasMap.look.layout !== 'free') || sameSpot(center(el), center(was))
}

/** Whether an idea was put elsewhere among the others beside it, rather than numbered anew as one of them was. */
function movedAmongSiblings(id: string, map: MindTree, wasMap: MindTree): boolean {
	const [now, then] = [siblingsOf(map, id), siblingsOf(wasMap, id)]
	const both = [now.filter((other) => then.includes(other)), then.filter((other) => now.includes(other))]
	const same = ([a, b]: string[][]) => a.every((other, i) => other === b[i])
	return !same(both) && same(both.map((ids) => ids.filter((other) => other !== id)))
}

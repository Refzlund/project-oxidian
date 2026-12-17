import { movingIds } from './edit'
import { absolutePoints, boundsOf, hits, unionOf, withPoints, type Point, type Rect } from './geometry'
import { isBox, isComment, isPath, isStroke, splitOwnRules, type BoxElement, type DrawingElement, type PathElement, type StrokeElement } from './model'
import type { InkPoint } from './ink'

/*
	──────────────────────────────
	        Arranging elements
	──────────────────────────────
	Align, distribute, flip, one step in z-order, lock, switch a shape's type, number duplicates, and the
	stack of elements under the pointer (Alt-click cycling). Each takes the drawing's elements and returns
	them changed; elements that don't change are the same objects, and an arrangement that changes nothing
	returns the very array it was given, so the editor can skip an undo step by identity.

	→ KEY: nothing here re-routes arrows. Align, distribute and flip move shapes without the attached lines
	  following; the editor runs `reroute` (with its attach targets) on what these return.
	→ Comment pins never move or turn here: a pin on an element follows it (`comment-pins.ts`).
*/

/** Where `alignElements` lines the selection up: an edge or the centre line of the selection's box. */
export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/** Which way something is spread or mirrored: along x (`horizontal`) or along y (`vertical`). */
export type Axis = 'horizontal' | 'vertical'

/** The shape types `switchShapeType` turns into one another. */
export type ShapeType = 'rectangle' | 'ellipse' | 'diamond'

const shapeTypes: ReadonlySet<string> = new Set<ShapeType>(['rectangle', 'ellipse', 'diamond'])

/*
	──────────────────────────────
	       Align and distribute
	──────────────────────────────
*/

/** What align and distribute place as one: the selected elements sharing their outermost group, or one element alone. */
interface Unit {
	/** The selected elements in it, in drawing order. */
	members: DrawingElement[]
	/** The box around its members, turns included: what is lined up. */
	bounds: Rect
	/** Every id that moves when it moves: its members, what's in its frames and what branches from its ideas (`movingIds`), never a pin. */
	carries: Set<string>
}

/**
 * Whether a line hangs between two things by both its ends: it isn't placed on its own, it follows them
 * (`reroute`).
 */
const hangsBetween = (el: DrawingElement) => isPath(el) && !!el.start?.id && !!el.end?.id

/**
 * The units align and distribute place, from the selection: comment pins and lines attached at both ends
 * left out. A unit wholly carried by another (an element selected with the frame it's in) is left out too, or
 * it would be placed twice.
 */
function placedUnits(elements: DrawingElement[], ids: ReadonlySet<string>): Unit[] {
	const byKey = new Map<string, DrawingElement[]>()
	for (const el of elements) {
		if (!ids.has(el.id) || isComment(el) || hangsBetween(el)) continue
		// (Prefixed so a group id can never meet an element id.)
		const outer = el.groups?.at(-1)
		const key = outer ? `g:${outer}` : `e:${el.id}`
		const members = byKey.get(key)
		if (members) members.push(el)
		else byKey.set(key, [el])
	}
	const units: Unit[] = [...byKey.values()].map((members) => {
		const carries = movingIds(elements, new Set(members.map((el) => el.id)))
		for (const el of elements) if (isComment(el)) carries.delete(el.id)
		return { members, bounds: unionOf(members.map(boundsOf))!, carries }
	})
	const carried = (unit: Unit, by: Unit) => unit !== by && unit.members.every((el) => by.carries.has(el.id))
	// (Two units carrying each other both stay: neither is the other's passenger.)
	return units.filter((unit) => !units.some((by) => carried(unit, by) && !carried(by, unit)))
}

/** A move of one unit, by `dx` across and `dy` down. */
interface UnitMove {
	unit: Unit
	dx: number
	dy: number
}

/**
 * The elements with each unit moved by its move. A line that moves while what it's attached to stays lets
 * go of it, as dragging it would (`moveBy`); lines attached to moving shapes keep hold and are re-routed by
 * the editor. The same array when nothing moves.
 */
function applyMoves(elements: DrawingElement[], moves: UnitMove[]): DrawingElement[] {
	const deltas = new Map<string, Point>()
	for (const { unit, dx, dy } of moves) {
		if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue
		// (A unit's passenger is moved by the first unit that carries it, once.)
		for (const id of unit.carries) if (!deltas.has(id)) deltas.set(id, { x: dx, y: dy })
	}
	if (!deltas.size) return elements
	return elements.map((el) => {
		const delta = deltas.get(el.id)
		if (!delta) return el
		const moved = { ...el, x: el.x + delta.x, y: el.y + delta.y }
		if (!isPath(moved)) return moved
		if (moved.start && !deltas.has(moved.start.id)) delete moved.start
		if (moved.end && !deltas.has(moved.end.id)) delete moved.end
		return moved
	})
}

/** The start (left or top) of a box along an axis. */
const startOf = (r: Rect, axis: Axis) => (axis === 'horizontal' ? r.x : r.y)
/** The size (width or height) of a box along an axis. */
const sizeOf = (r: Rect, axis: Axis) => (axis === 'horizontal' ? r.w : r.h)

/**
 * @description Lines the selection up along one edge, or one centre line, of its overall box (the box around
 *   the units). Units are the selected elements sharing their outermost group (moved together) and each other
 *   element alone; a frame carries what's in it and an idea what branches from it. A line attached at both
 *   ends is not placed (it follows its shapes once the editor re-routes); a line attached at one end, or free,
 *   is. Comment pins never move.
 * @param ids - the selection
 * @param edge - which edge, or centre line, everything lines up on
 * @returns the elements with the units moved (run `reroute` on it); `elements` itself with fewer than two units
 * @example alignElements(els, new Set(['a', 'b']), 'left') // b's left edge moved to a's, a being further left
 */
export function alignElements(elements: DrawingElement[], ids: ReadonlySet<string>, edge: AlignEdge): DrawingElement[] {
	const units = placedUnits(elements, ids)
	if (units.length < 2) return elements
	const all = unionOf(units.map((unit) => unit.bounds))!
	return applyMoves(
		elements,
		units.map((unit) => {
			const r = unit.bounds
			const dx = edge === 'left' ? all.x - r.x : edge === 'right' ? all.x + all.w - (r.x + r.w) : edge === 'center' ? all.x + all.w / 2 - (r.x + r.w / 2) : 0
			const dy = edge === 'top' ? all.y - r.y : edge === 'bottom' ? all.y + all.h - (r.y + r.h) : edge === 'middle' ? all.y + all.h / 2 - (r.y + r.h / 2) : 0
			return { unit, dx, dy }
		})
	)
}

/**
 * @description Spreads the selection's units (as `alignElements` makes them) along an axis with equal gaps
 *   between neighbours, as Figma and Excalidraw do: ordered by their centres, the first and the last stay where
 *   they are and those between are placed in turn, each a gap after the one before. Units wider than the room
 *   between the first and last overlap evenly (the gap goes negative).
 * @param ids - the selection
 * @param axis - spread across (`horizontal`) or down (`vertical`)
 * @returns the elements with the middle units moved (run `reroute` on it); `elements` itself with fewer than three units
 */
export function distributeElements(elements: DrawingElement[], ids: ReadonlySet<string>, axis: Axis): DrawingElement[] {
	const units = placedUnits(elements, ids)
	if (units.length < 3) return elements
	const middleOf = (unit: Unit) => startOf(unit.bounds, axis) + sizeOf(unit.bounds, axis) / 2
	// (A stable sort: units with the same centre keep their drawing order.)
	const sorted = [...units].sort((a, b) => middleOf(a) - middleOf(b))
	const first = sorted[0].bounds
	const last = sorted[sorted.length - 1].bounds
	const middles = sorted.slice(1, -1)

	const room = startOf(last, axis) - (startOf(first, axis) + sizeOf(first, axis))
	const filled = middles.reduce((sum, unit) => sum + sizeOf(unit.bounds, axis), 0)
	const gap = (room - filled) / (sorted.length - 1)

	let at = startOf(first, axis) + sizeOf(first, axis) + gap
	const moves = middles.map((unit) => {
		const by = at - startOf(unit.bounds, axis)
		at += sizeOf(unit.bounds, axis) + gap
		return axis === 'horizontal' ? { unit, dx: by, dy: 0 } : { unit, dx: 0, dy: by }
	})
	return applyMoves(elements, moves)
}

/*
	──────────────────────────────
	              Flip
	──────────────────────────────
	Mirroring across the centre line of the selection's box. Shapes mirror their outline (a turned one turns
	the other way); what draws a picture or words (text, images, icons, charts, plots, embeds, PDF parts) only
	moves, because no field mirrors a picture and mirrored words can't be read.
*/

/** Box types whose outline is all there is to mirror (their labels are laid out afresh, unmirrored). */
const outlineTypes: ReadonlySet<string> = new Set(['rectangle', 'ellipse', 'diamond', 'frame'])

/** Degrees within 0–360. */
const normalised = (degrees: number) => ((degrees % 360) + 360) % 360

/** Rounded to 4 decimals, as attachment places are kept (`attachmentAt`). */
const round4 = (v: number) => Math.round(v * 10000) / 10000

/**
 * The element turned the other way (`angle → -angle`): what mirroring does to a turn. No `angle` at all when
 * that comes to none.
 */
function turnedBack<T extends DrawingElement>(el: T): T {
	if (!el.angle) return el
	const angle = normalised(-el.angle)
	const next = { ...el }
	if (Math.min(angle, 360 - angle) < 1e-9) delete next.angle
	else next.angle = angle
	return next
}

/**
 * The ids a flip mirrors: the selection with the rest of each selected element's outermost group, then what
 * those carry (`movingIds`: what's in a frame, what branches from an idea). Never a pin.
 */
function flippedIds(elements: DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const chosen = withGroups(elements, ids)
	const out = movingIds(elements, chosen)
	for (const el of elements) if (isComment(el)) out.delete(el.id)
	return out
}

/**
 * The selection (but pins) with everything sharing a selected element's outermost group: what clicking it
 * would have selected (`selectionFor`), for selections built otherwise.
 */
function withGroups(elements: DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const chosen = elements.filter((el) => ids.has(el.id) && !isComment(el))
	const outer = new Set(chosen.flatMap((el) => el.groups?.at(-1) ?? []))
	const out = new Set(chosen.map((el) => el.id))
	if (outer.size) for (const el of elements) if (!isComment(el) && el.groups?.some((g) => outer.has(g))) out.add(el.id)
	return out
}

/**
 * @description Mirrors the selection (whole groups, with what frames hold and ideas branch to) across the
 *   centre line of its overall box. Rectangles, ellipses, diamonds and frames mirror their box and turn the
 *   other way; an ellipse cut to an arc shows the same part of its outline, mirrored. Lines and pen strokes
 *   mirror every point (a turned one turns the other way, so it is drawn mirrored), keep their heads, and a
 *   line's fixed place on a shape that flips with it (`at`) mirrors too. Text, images, icons, charts, plots,
 *   embeds and PDF parts only move: the model has no field that mirrors a picture, and labels must stay
 *   readable. Comment pins don't move.
 * @param ids - the selection
 * @param axis - `horizontal` mirrors left and right (across a vertical line); `vertical` top and bottom
 * @returns the elements with the selection mirrored (run `reroute` on it: a line attached to something that
 *   didn't flip keeps hold and is pulled back to it); `elements` itself when nothing is selected
 */
export function flipElements(elements: DrawingElement[], ids: ReadonlySet<string>, axis: Axis): DrawingElement[] {
	const flipped = flippedIds(elements, ids)
	if (!flipped.size) return elements
	const bounds = unionOf(elements.filter((el) => flipped.has(el.id)).map(boundsOf))!
	const line = startOf(bounds, axis) + sizeOf(bounds, axis) / 2
	return elements.map((el) => (flipped.has(el.id) ? mirrored(el, axis, line, flipped) : el))
}

/**
 * One element mirrored across `line` (an x for `horizontal`, a y for `vertical`).
 * @param flipped - every id flipped with it: a line's fixed place on one of those mirrors with it
 */
function mirrored(el: DrawingElement, axis: Axis, line: number, flipped: ReadonlySet<string>): DrawingElement {
	if (isPath(el)) return mirroredLine(el, axis, line, flipped)
	if (isStroke(el)) return mirroredStroke(el, axis, line)
	// (Pins never get here: `flippedIds` leaves them out.)
	if (!isBox(el)) return el
	const box: BoxElement = axis === 'horizontal' ? { ...el, x: 2 * line - el.x - el.w } : { ...el, y: 2 * line - el.y - el.h }
	if (!outlineTypes.has(el.type)) return box
	const next = turnedBack(box)
	if (typeof next.arcSweep !== 'number') return next
	// The arc runs clockwise from `arcFrom` (degrees from 3 o'clock, y down). Mirrored left–right an angle t
	// becomes 180 − t, top–bottom −t; the mirrored arc runs from where the old one ended. In the shape's own
	// (unturned) frame, so this holds for a turned ellipse as well: its turn is negated beside it.
	const from = typeof next.arcFrom === 'number' ? next.arcFrom : 0
	const sweep = next.arcSweep
	return { ...next, arcFrom: normalised(axis === 'horizontal' ? 180 - from - sweep : -from - sweep) }
}

/**
 * A line mirrored: every point (its box re-derived from them, `withPoints`), its turn negated. A fixed place
 * on a shape that flips with it mirrors on the flipped axis; one on a line (`along`) stays, as the line it's on
 * keeps its length order.
 *
 * → NOTE: mirroring the unturned points across `line` is the same as mirroring them about the line's own
 *   centre and the centre across `line`, which is what drawing it turned the other way needs.
 */
function mirroredLine(el: PathElement, axis: Axis, line: number, flipped: ReadonlySet<string>): PathElement {
	const points = absolutePoints(el).map((p) => (axis === 'horizontal' ? { x: 2 * line - p.x, y: p.y } : { x: p.x, y: 2 * line - p.y }))
	const next = turnedBack(withPoints(el, points))
	for (const end of ['start', 'end'] as const) {
		const attachment = next[end]
		const at = attachment?.at
		if (!attachment || !flipped.has(attachment.id) || !Array.isArray(at) || at.length !== 2) continue
		next[end] = { ...attachment, at: axis === 'horizontal' ? [round4(1 - at[0]), at[1]] : [at[0], round4(1 - at[1])] }
	}
	return next
}

/**
 * A pen stroke mirrored: its points mirrored within its own box (keeping each point's width and corner
 * mark), its box across `line`, its turn negated. The box keeps its size, so the turn's centre is exactly
 * the old one mirrored.
 */
function mirroredStroke(el: StrokeElement, axis: Axis, line: number): StrokeElement {
	const points = el.points.map((p) => {
		const q = [...p] as InkPoint
		if (axis === 'horizontal') q[0] = el.w - p[0]
		else q[1] = el.h - p[1]
		return q
	})
	const box = axis === 'horizontal' ? { x: 2 * line - el.x - el.w } : { y: 2 * line - el.y - el.h }
	return turnedBack({ ...el, ...box, points })
}

/*
	──────────────────────────────
	      One step in z-order
	──────────────────────────────
*/

/** Whether two boxes overlap; touching counts (a level line has no height). */
const overlaps = (a: Rect, b: Rect) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h

/**
 * The selection's z-order units: the selected elements (groups made whole, pins left out) sharing their
 * outermost group, or alone; each unit's members in drawing order.
 */
function orderUnits(elements: DrawingElement[], chosen: ReadonlySet<string>): DrawingElement[][] {
	const byKey = new Map<string, DrawingElement[]>()
	for (const el of elements) {
		if (!chosen.has(el.id)) continue
		const outer = el.groups?.at(-1)
		const key = outer ? `g:${outer}` : `e:${el.id}`
		const members = byKey.get(key)
		if (members) members.push(el)
		else byKey.set(key, [el])
	}
	return [...byKey.values()]
}

/**
 * Moves each selected unit one step in z-order: past the nearest unselected element that way whose box
 * overlaps one of the unit's, or past the nearest unselected element when none overlaps. Units are taken in
 * turn from the one furthest that way, and none passes the one taken before it, so the selection keeps its
 * own order.
 * @param direction - 1 towards the top (the end of the list, drawn last), -1 towards the bottom
 */
function stepped(elements: DrawingElement[], ids: ReadonlySet<string>, direction: 1 | -1): DrawingElement[] {
	const chosen = withGroups(elements, ids)
	if (!chosen.size) return elements
	let order = [...elements]
	const indexIn = (list: DrawingElement[]) => new Map(list.map((el, i) => [el, i]))
	const first = indexIn(order)
	const units = orderUnits(elements, chosen)
	const lead = (members: DrawingElement[], at: Map<DrawingElement, number>) => {
		const places = members.map((el) => at.get(el)!)
		return direction === 1 ? Math.max(...places) : Math.min(...places)
	}
	units.sort((a, b) => direction * (lead(b, first) - lead(a, first)))

	// The place no later unit may reach: the trailing end of the unit taken before it.
	let fence = direction === 1 ? order.length : -1
	let moved = false
	for (const members of units) {
		const at = indexIn(order)
		const places = members.map((el) => at.get(el)!)
		const trailing = direction === 1 ? Math.min(...places) : Math.max(...places)
		const boxes = members.map(boundsOf)
		let past = -1
		let nearest = -1
		for (let i = lead(members, at) + direction; direction === 1 ? i < fence : i > fence; i += direction) {
			const el = order[i]
			// (Pins aren't drawn on the canvas: there's no stepping past them.)
			if (chosen.has(el.id) || isComment(el)) continue
			if (nearest < 0) nearest = i
			const box = boundsOf(el)
			if (boxes.some((b) => overlaps(b, box))) {
				past = i
				break
			}
		}
		if (past < 0) past = nearest
		if (past < 0) {
			fence = trailing
			continue
		}
		const taking = new Set(members)
		const passed = order[past]
		const rest = order.filter((el) => !taking.has(el))
		const insertAt = rest.indexOf(passed) + (direction === 1 ? 1 : 0)
		order = [...rest.slice(0, insertAt), ...members, ...rest.slice(insertAt)]
		fence = direction === 1 ? insertAt : insertAt + members.length - 1
		moved = true
	}
	return moved ? order : elements
}

/**
 * @description Brings the selection one step forward: each selected element (a group as one) goes just above
 *   the nearest unselected element above it that overlaps it, or above the next unselected element when none
 *   does, so the step is one you can see. The selection keeps its own order.
 * @param ids - the selection (groups are made whole; pins are left out)
 * @returns the elements reordered; `elements` itself when nothing moves (already on top)
 */
export const bringForward = (elements: DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] => stepped(elements, ids, 1)

/**
 * @description Sends the selection one step backward: as `bringForward`, downwards.
 * @returns the elements reordered; `elements` itself when nothing moves (already at the bottom)
 */
export const sendBackward = (elements: DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] => stepped(elements, ids, -1)

/*
	──────────────────────────────
	              Lock
	──────────────────────────────
*/

/** Whether an element is locked: it can't be selected, moved or erased until unlocked. */
export const isLocked = (el: DrawingElement): boolean => el.locked === true

/**
 * @description Locks or unlocks elements: `locked: true`, or no `locked` field at all. Comment pins are never
 *   locked (they're never selected).
 * @param ids - the elements to lock or unlock
 * @param locked - lock them (true) or unlock them (false)
 * @returns the elements with the change; `elements` itself when every one was already so
 */
export function setLocked(elements: DrawingElement[], ids: ReadonlySet<string>, locked: boolean): DrawingElement[] {
	let changed = false
	const next = elements.map((el) => {
		if (!ids.has(el.id) || isComment(el)) return el
		if (locked ? isLocked(el) : !('locked' in el)) return el
		changed = true
		if (locked) return { ...el, locked: true }
		const unlocked = { ...el }
		delete unlocked.locked
		return unlocked
	})
	return changed ? next : elements
}

/**
 * @description The ids in `ids` but those of locked elements: what an action may change. Ids of elements not
 *   found are kept.
 */
export function unlockedIds(elements: readonly DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const locked = new Set(elements.filter(isLocked).map((el) => el.id))
	return new Set([...ids].filter((id) => !locked.has(id)))
}

/*
	──────────────────────────────
	       Switch shape type
	──────────────────────────────
*/

/**
 * @description Turns the selected rectangles, ellipses and diamonds into `type`, keeping everything else: id
 *   (so lines stay attached), box, turn, label, style, groups. Drops what only the old type has: a corner
 *   `radius` and `sticky` unless a rectangle, an arc (`arcFrom`, `arcSweep`, `arcOpen`) unless an ellipse.
 *   Other elements in `ids` are left as they are.
 * @param ids - the selection
 * @param type - the type they become
 * @returns the elements with the change; `elements` itself when nothing changed
 */
export function switchShapeType(elements: DrawingElement[], ids: ReadonlySet<string>, type: ShapeType): DrawingElement[] {
	let changed = false
	const next = elements.map((el) => {
		if (!ids.has(el.id) || !shapeTypes.has(el.type) || el.type === type) return el
		changed = true
		const switched = { ...el, type } as DrawingElement
		if (type !== 'rectangle') {
			delete switched.radius
			delete switched.sticky
		}
		if (type !== 'ellipse') {
			delete switched.arcFrom
			delete switched.arcSweep
			delete switched.arcOpen
		}
		return switched
	})
	return changed ? next : elements
}

/*
	──────────────────────────────
	   Numbering duplicates
	──────────────────────────────
*/

/**
 * What a number is never taken from: a formatting mark (`<o-12>`, a comment's `<oc-…>`, as `withoutFormatting`
 * knows them), a wikilink (`[[Note 2#^ab12]]`), a Markdown link's address (`](https://…/2)`), inline maths
 * (`$r^2$`), inline code, a value or cell reference (`{{Budget:A1}}`) and a bare web address. Changing one
 * of those would break the formatting, the maths or the link, not number the text.
 */
const notCounted = /(?<!\\)<\/?(?:o-\d{1,6}|oc-[a-z0-9]{8})>|\[\[[^\]]*\]\]|\]\([^)]*\)|\$[^$\n]*\$|`[^`\n]*`|\{\{[^}]*\}\}|https?:\/\/\S+/g

/**
 * @description The text with its last number one higher, its zero padding kept: what a duplicate is named.
 *   The last run of digits counts, whatever surrounds it, so `v1.9` becomes `v1.10` and `Q4 2025` becomes
 *   `Q4 2026` (the year is the last number). Digits in formatting marks, links and the rules section ending a
 *   text are left alone. A text without a number comes back as it is.
 * @param text - a label, a text box's Markdown or a frame's name
 * @example nextNumbered('A-09') // 'A-10'
 * @example nextNumbered('Step 99') // 'Step 100'
 */
export function nextNumbered(text: string): string {
	const { body, rules } = splitOwnRules(text)
	const kept = [...body.matchAll(notCounted)].map((m) => [m.index, m.index + m[0].length])
	let last: RegExpMatchArray | null = null
	for (const m of body.matchAll(/\d+/g)) if (!kept.some(([from, to]) => m.index! < to && m.index! + m[0].length > from)) last = m
	if (!last) return text
	const digits = last[0]
	// (BigInt: a long run of digits, an id or a date written together, stays exact.)
	const next = (BigInt(digits) + BigInt(1)).toString().padStart(digits.length, '0')
	return body.slice(0, last.index) + next + body.slice(last.index! + digits.length) + rules
}

/**
 * @description Duplicates numbered on from their originals (`nextNumbered`): each copy's text and a frame's
 *   name. A quote's text is a source's words and stays as it is. Call it on what `copies` made for a
 *   duplicate, not a paste.
 * @param copiesMade - the copies
 * @returns the copies, those without a number the same objects
 */
export function numberedCopies(copiesMade: DrawingElement[]): DrawingElement[] {
	return copiesMade.map((el) => {
		let next = el
		if (el.type !== 'quote' && typeof el.text === 'string') {
			const text = nextNumbered(el.text)
			if (text !== el.text) next = { ...next, text }
		}
		if (el.type === 'frame' && typeof el.name === 'string') {
			const name = nextNumbered(el.name)
			if (name !== el.name) next = { ...next, name }
		}
		return next
	})
}

/*
	──────────────────────────────
	   The stack under the pointer
	──────────────────────────────
*/

/**
 * @description Every element a click at `point` could pick, top first (`hits`, as `elementAt` picks the
 *   first of them): what Alt-click cycles through. Comment pins and locked elements are left out (neither can
 *   be selected).
 * @param point - where the click is, in the drawing
 * @param tolerance - how near counts, in drawing units (as for `hits`)
 */
export function stackAt(elements: readonly DrawingElement[], point: Point, tolerance = 6): DrawingElement[] {
	const stack: DrawingElement[] = []
	for (let i = elements.length - 1; i >= 0; i--) {
		const el = elements[i]
		if (isComment(el) || isLocked(el)) continue
		if (hits(el, point, tolerance)) stack.push(el)
	}
	return stack
}

/**
 * @description What Alt-click picks next: the first element below the topmost selected one in the stack that
 *   isn't selected already, wrapping round to the top; the top one when nothing in the stack is selected.
 *   Skipping selected ones matters for groups: two of a group's elements under the pointer both select the
 *   whole group, and stepping from one to the other would never get past it.
 * @param stack - what `stackAt` found, top first
 * @param selected - the selection now
 * @returns null for an empty stack
 */
export function nextInStack(stack: readonly DrawingElement[], selected: ReadonlySet<string>): DrawingElement | null {
	if (!stack.length) return null
	const topmost = stack.findIndex((el) => selected.has(el.id))
	for (let step = 1; step <= stack.length; step++) {
		const el = stack[(topmost + step + stack.length) % stack.length]
		if (!selected.has(el.id)) return el
	}
	return stack[(topmost + 1) % stack.length]
}

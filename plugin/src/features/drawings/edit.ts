import { nestedTooDeep } from '@oxidian/metadata'
import { absolutePoints, boundsOf, contains, routeArrow, type LineOf, type Rect } from './geometry'
import { routeLine } from './routing'
import { hiddenIdeas, mindOf, withIdeas } from './mindmap'
import { isComment, isPath, newId, type CommentElement, type DrawingElement, type PathElement } from './model'

/** Pure changes to a drawing's elements. Each returns a new array; elements are never changed in place. */

/**
 * The elements the canvas draws and works with: all but comment pins. Pins are kept and saved with the
 * rest, but nothing that takes shapes (drawing, picking, the marquee, snapping, arrows, fitting the view,
 * pictures and export) takes them; the editor's `shown` starts from this.
 *
 * @example canvasElements([rect, pin]) // [rect]
 */
export const canvasElements = (elements: readonly DrawingElement[]): DrawingElement[] => elements.filter((el) => !isComment(el))

/**
 * @description What the canvas draws: the elements but comment pins (`canvasElements`), with their values
 *   worked out (`bind`), mind maps laid out (`layout`), ideas under folded ideas and what the host hides
 *   (`hides`) left out, and arrows routed to their shapes as drawn (`route`, only when some arrow is attached).
 *   The editor's `shown` is this: what is drawn, picked, fitted, exported and snapped to, and what the marquee
 *   and arrows reach.
 * @param steps.bind - an element with a binding, as its values make it; absent while values are off
 * @param steps.hides - whether the host hides an element now (`DrawingHost.hides`, a PDF's ink turned off);
 *   absent where it hides nothing
 */
export function drawnElements(
	elements: readonly DrawingElement[],
	steps: {
		bind?: (el: DrawingElement) => DrawingElement
		layout: (els: DrawingElement[]) => DrawingElement[]
		hides?: (el: DrawingElement) => boolean
		route: (els: DrawingElement[]) => DrawingElement[]
	}
): DrawingElement[] {
	let out = canvasElements(elements)
	if (steps.bind) out = out.map((el) => (el.bind ? steps.bind!(el) : el))
	out = steps.layout(out)
	const hidden = hiddenIdeas(out)
	if (hidden.size) out = out.filter((el) => !hidden.has(el.id))
	if (steps.hides) out = out.filter((el) => !steps.hides!(el))
	return out.some((el) => isPath(el) && (el.start || el.end)) ? steps.route(out) : out
}

/** What Select all selects (Ctrl+A and the menu's): every element but comment pins, which are never selected, and locked ones. */
export const selectableIds = (elements: readonly DrawingElement[]): Set<string> => new Set(canvasElements(elements).filter((el) => !el.locked).map((el) => el.id))

/**
 * @description A selection without locked elements: the same set when none in it is locked, so keeping a
 *   selection up to date changes nothing until something in it is locked (by this person's undo, or another's
 *   change). The one rule that keeps every key, menu and panel from acting on a locked element, however it
 *   came to be selected.
 */
export function withoutLocked(selected: Set<string>, elements: readonly DrawingElement[]): Set<string> {
	if (!selected.size) return selected
	const locked = elements.filter((el) => el.locked && selected.has(el.id))
	if (!locked.length) return selected
	const out = new Set(selected)
	for (const el of locked) out.delete(el.id)
	return out
}

/** What copying, cutting or duplicating takes of `ids`: those elements, never a pin (pins come along by `copiesWithPins`). */
export const copiedElements = (elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] => canvasElements(elements).filter((el) => ids.has(el.id))

/**
 * @description What a move snaps with: the boxes of the shapes moving, and those of the shapes standing still
 *   to line up with. Pins are neither (a pin carried in a frame, or one standing still, is no edge). Nor is
 *   the end of a line that is on something: a shape brought back to where it was would be drawn to its own arrow's end beside it. Of
 *   a line on something that moves, only its bends and a loose end stand still.
 * @param ids - what's moving (`movingIds`)
 */
export function moveSnapping(before: readonly DrawingElement[], ids: ReadonlySet<string>): { moving: DrawingElement[]; others: Rect[] } {
	const shapes = canvasElements(before)
	const comesAlong = (on: { id: string } | undefined) => !!on && ids.has(on.id)
	const still = (el: DrawingElement): Rect[] => {
		if (!isPath(el) || !(comesAlong(el.start) || comesAlong(el.end))) return [boundsOf(el)]
		const points = absolutePoints(el)
		return points.slice(el.start ? 1 : 0, el.end ? -1 : undefined).map((p) => ({ ...p, w: 0, h: 0 }))
	}
	return { moving: shapes.filter((el) => ids.has(el.id)), others: shapes.flatMap((el) => (ids.has(el.id) ? [] : still(el))) }
}

/**
 * @description The elements after the eraser has passed: each element but a comment pin is offered to `erase`,
 *   which answers null to leave it, or what's left of it (nothing, or a stroke's pieces). Null when nothing was
 *   erased. Pins are never offered: they aren't drawn on the canvas, and as a 0×0 box one would be hit wherever
 *   it sits. Locked elements aren't either: locking is how something is kept safe from the eraser.
 */
export function eraseElements(elements: readonly DrawingElement[], erase: (el: DrawingElement) => DrawingElement[] | null): DrawingElement[] | null {
	let changed = false
	const next: DrawingElement[] = []
	for (const el of elements) {
		const left = isComment(el) || el.locked ? null : erase(el)
		if (left === null) next.push(el)
		else {
			changed = true
			next.push(...left)
		}
	}
	return changed ? next : null
}

export function byId(elements: readonly DrawingElement[]) {
	const map = new Map(elements.map((el) => [el.id, el]))
	return (id: string) => map.get(id)
}

/**
 * What else an arrow's end may be attached to, by id, beside the elements (a PDF's highlights,
 * `DrawingHost.attachTargets`), as a box (`targetShape`). Undefined where there's no such thing.
 */
export type AttachTargets = (id: string) => DrawingElement | undefined

/**
 * Re-routes every attached arrow, and drops attachments to shapes that are gone.
 *
 * @param targets - things beside the elements arrows stay attached to (a PDF's highlights)
 */
export function reroute(elements: readonly DrawingElement[], targets?: AttachTargets): DrawingElement[] {
	const finder = (list: readonly DrawingElement[]): AttachTargets => {
		const own = byId(list)
		return targets ? (id) => own(id) ?? targets(id) : own
	}
	const find = finder(elements)
	let out = elements.map((el) => {
		if (!isPath(el) || (!el.start && !el.end)) return el
		let next: PathElement = el
		if (el.start && !find(el.start.id)) next = { ...next, start: undefined }
		if (el.end && !find(el.end.id)) next = { ...next, end: undefined }
		next = clean(next)
		return routeArrow(next, notHungOn(next, find), linesIn(elements, find))
	})
	// Lines on lines follow the lines they're on once those have moved: a chain a few deep (a loop of lines
	// on each other stops there rather than going round for ever).
	for (let round = 0; round < 4; round++) {
		const now = finder(out)
		// (A line on a line that is itself on the first keeps where it is: two lines hung on each other would
		// otherwise pull each other in round by round.)
		const onLines = (el: PathElement, end: { id: string } | undefined) => {
			const target = end ? notHungOn(el, now)(end.id) : undefined
			return !!target && isPath(target)
		}
		let moved = false
		const lineOf = linesIn(out, now)
		out = out.map((el) => {
			if (!isPath(el) || !(onLines(el, el.start) || onLines(el, el.end))) return el
			const next = routeArrow(el, notHungOn(el, now), lineOf)
			if (next.points.some((p, i) => p[0] !== el.points[i]?.[0] || p[1] !== el.points[i]?.[1]) || next.x !== el.x || next.y !== el.y) moved = true
			return next
		})
		if (!moved) break
	}
	return out.map((el, i) => (isPath(el) && isWhereItWas(el, elements[i] as PathElement) ? elements[i] : el))
}

/**
 * How far an attached arrow may be from where it is routed to before it is put there (drawing units). A saved drawing's coordinates are
 * rounded, the shapes' too, so an arrow worked out anew from them comes out a little beside itself: a change that nobody made, and that
 * would bring the arrow back where somebody else had just deleted it.
 */
const routeTolerance = 0.1

/** Whether an arrow routed anew has its ends on the same things, and its points where they were (`routeTolerance`). */
function isWhereItWas(now: PathElement, was: PathElement): boolean {
	if (now === was) return true
	if (now.start !== was.start || now.end !== was.end || now.points.length !== was.points.length) return false
	return now.points.every(([x, y], i) => Math.abs(now.x + x - was.x - was.points[i][0]) <= routeTolerance && Math.abs(now.y + y - was.y - was.points[i][1]) <= routeTolerance)
}

/**
 * `find`, without the lines that are themselves on `line`: two lines hung on each other (only a merge of
 * two devices' edits makes that) would pull each other in at every edit, so those ends stay where they are.
 */
function notHungOn(line: PathElement, find: AttachTargets): AttachTargets {
	return (id) => {
		const target = find(id)
		return target && isPath(target) && (target.start?.id === line.id || target.end?.id === line.id) ? undefined : target
	}
}

/** Lines' points as drawn among `all` (their routes: elbows, curves, around shapes), for ends attached to them. */
function linesIn(all: readonly DrawingElement[], find: AttachTargets): LineOf {
	return (line) => ((line.route ?? 'straight') === 'straight' && !line.avoid ? absolutePoints(line) : routeLine(line, all, find).points)
}

function clean<T extends DrawingElement>(el: T): T {
	const out = { ...el }
	for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
	return out
}

/** Elements inside a frame (entirely within its box), which move with it. */
export function insideFrame(elements: readonly DrawingElement[], frame: DrawingElement): DrawingElement[] {
	const box = boundsOf(frame)
	return elements.filter((el) => el.id !== frame.id && el.type !== 'frame' && contains(box, boundsOf(el)))
}

/**
 * The ids moved when `ids` are dragged: frames take what's inside them (comment pins on the bare canvas too),
 * a mind map's ideas what branches from them, and a group the canvas pins it holds. (Pins on an element
 * follow it without moving: `comment-pins.ts`.)
 */
export function movingIds(elements: readonly DrawingElement[], ids: ReadonlySet<string>): Set<string> {
	const out = withIdeas(elements, ids)
	for (const el of elements) if (ids.has(el.id) && el.type === 'frame') for (const inner of insideFrame(elements, el)) out.add(inner.id)
	const groups = new Set(elements.filter((el) => out.has(el.id) && !isComment(el)).flatMap((el) => el.groups ?? []))
	if (groups.size) for (const el of elements) if (isComment(el) && !el.on && el.groups?.some((g) => groups.has(g))) out.add(el.id)
	return out
}

/**
 * Moves elements. An arrow that moves while a shape it's attached to stays behind lets go of that
 * shape (or of a target beside the elements, which never moves with them); arrows attached to moving
 * shapes follow them.
 *
 * @param targets - things beside the elements arrows stay attached to (`reroute`)
 */
export function moveBy(elements: readonly DrawingElement[], ids: ReadonlySet<string>, dx: number, dy: number, targets?: AttachTargets): DrawingElement[] {
	const moved = elements.map((el) => {
		if (!ids.has(el.id)) return el
		let next: DrawingElement = { ...el, x: el.x + dx, y: el.y + dy }
		if (isPath(next)) {
			const path = next
			if (path.start && !ids.has(path.start.id)) next = clean({ ...path, start: undefined })
			const p2 = next as PathElement
			if (p2.end && !ids.has(p2.end.id)) next = clean({ ...p2, end: undefined })
		}
		return next
	})
	return reroute(moved, targets)
}

/** The elements without `ids`; arrows attached to them let go. @param targets - as for `reroute` */
export function remove(elements: readonly DrawingElement[], ids: ReadonlySet<string>, targets?: AttachTargets): DrawingElement[] {
	return reroute(elements.filter((el) => !ids.has(el.id)), targets)
}

/**
 * The elements with `ids` changed by `change`, those it gives null for deleted; arrows follow, or let go.
 * @param targets - as for `reroute`
 */
export function update(elements: readonly DrawingElement[], ids: ReadonlySet<string>, change: (el: DrawingElement) => DrawingElement | null, targets?: AttachTargets): DrawingElement[] {
	const changed = elements.flatMap((el) => {
		if (!ids.has(el.id)) return [el]
		const next = change(el)
		return next ? [clean(next)] : []
	})
	return reroute(changed, targets)
}

export function bringToFront(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	return [...elements.filter((el) => !ids.has(el.id)), ...elements.filter((el) => ids.has(el.id))]
}

export function sendToBack(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	return [...elements.filter((el) => ids.has(el.id)), ...elements.filter((el) => !ids.has(el.id))]
}

/** Groups the shapes among `ids` (a comment pin there stays out: a pin is never selected). */
export function group(elements: readonly DrawingElement[], ids: ReadonlySet<string>, id = newId()): DrawingElement[] {
	const members = new Set(canvasElements(elements).filter((el) => ids.has(el.id)).map((el) => el.id))
	if (members.size < 2) return [...elements]
	return elements.map((el) => (members.has(el.id) ? { ...el, groups: [...(el.groups ?? []), id] } : el))
}

/** Undoes the outermost group of each selected element. */
export function ungroup(elements: readonly DrawingElement[], ids: ReadonlySet<string>): DrawingElement[] {
	const outer = new Set(elements.filter((el) => ids.has(el.id) && el.groups?.length).map((el) => el.groups!.at(-1)!))
	return elements.map((el) => {
		if (!el.groups?.length || !outer.has(el.groups.at(-1)!)) return el
		const groups = el.groups.slice(0, -1)
		const next = { ...el, groups }
		if (!groups.length) delete (next as Record<string, unknown>).groups
		return next
	})
}

/**
 * What clicking an element selects: everything in its outermost group, but no comment pin. A pin can sit
 * in a group, and selecting the group would otherwise take it along (to be moved, deleted or copied).
 */
export function selectionFor(elements: readonly DrawingElement[], el: DrawingElement): Set<string> {
	if (isComment(el)) return new Set()
	const outer = el.groups?.at(-1)
	if (!outer) return new Set([el.id])
	return new Set(canvasElements(elements).filter((e) => e.groups?.includes(outer)).map((e) => e.id))
}

/**
 * Copies of elements with new ids, moved by an offset. Attachments and groups among the copies point to
 * the copies; attachments to shapes that weren't copied are dropped. Comment pins aren't copied: copying
 * them with their threads is `copiesWithPins`.
 */
export function copies(all: readonly DrawingElement[], dx = 0, dy = 0, random?: () => number): DrawingElement[] {
	return copyShapes(canvasElements(all), dx, dy, random).made
}

/** `copies`, with the copies' ids by the originals' ids. */
function copyShapes(source: readonly DrawingElement[], dx: number, dy: number, random?: () => number): { made: DrawingElement[]; ids: Map<string, string> } {
	const ids = new Map(source.map((el) => [el.id, newId(random)]))
	const groupIds = new Map<string, string>()
	const groupFor = (g: string) => {
		if (!groupIds.has(g)) groupIds.set(g, newId(random))
		return groupIds.get(g)!
	}
	const made = reroute(
		source.map((el) => {
			const next: Record<string, unknown> = { ...el, id: ids.get(el.id)!, x: el.x + dx, y: el.y + dy }
			if (el.groups) next.groups = el.groups.map(groupFor)
			// A copied idea branches from the copy of its parent; with its parent left behind, from the same
			// parent (a duplicate is its sibling). Pasted where that parent isn't, it's a map of its own.
			const mind = mindOf(el)
			if (mind?.parent && ids.has(mind.parent)) next.mind = { ...mind, parent: ids.get(mind.parent)! }
			if (isPath(el)) {
				// (Where on the shape or line it was attached goes along with it.)
				next.start = el.start && ids.has(el.start.id) ? { ...el.start, id: ids.get(el.start.id)! } : undefined
				next.end = el.end && ids.has(el.end.id) ? { ...el.end, id: ids.get(el.end.id)! } : undefined
			}
			return clean(next as DrawingElement)
		})
	)
	return { made, ids }
}

/** What `copiesWithPins` did with the comment threads of the pins it took along. */
export interface PinCopies {
	/** The copies: the shapes in the order given, then the pins. */
	elements: DrawingElement[]
	/** Old thread id → new thread id, for pins copied under a new thread: its lines must be copied too. */
	threads: Map<string, string>
	/** Threads whose pin kept its own id and thread (a cut's first paste): its lines move as they are. */
	kept: Set<string>
}

/**
 * @description Copies of shapes (as `copies`) with the comment pins on them (Docs/Comments (design).md → Cut and
 *   copy). A pin on a copied shape is copied onto the shape's copy: under a new pin id and a new thread id, or,
 *   where `keep` says so for its thread (the first paste of a cut), keeping both. Pins on shapes not copied,
 *   and pins on the bare canvas, are left out.
 * @param all - the shapes to copy and any pins among them (pins on other shapes are ignored)
 * @param options.keep - whether a pin keeps its pin id and thread (a cut's first paste, when the thread isn't
 *   already anchored where it's pasted); copied otherwise
 * @returns the copies (shapes first, in the order given, so `elements[i]` is the copy of the i-th shape), and
 *   which threads were copied or kept
 * @example copiesWithPins([rect, pinOnRect], 20, 20).threads // Map { 'k3a9x2m1' => '<new id>' }
 */
export function copiesWithPins(all: readonly DrawingElement[], dx = 0, dy = 0, options: { keep?: (thread: string) => boolean; random?: () => number } = {}): PinCopies {
	const { made, ids } = copyShapes(canvasElements(all), dx, dy, options.random)
	const threads = new Map<string, string>()
	const kept = new Set<string>()
	const pins: DrawingElement[] = []
	for (const el of all) {
		if (!isComment(el) || !el.on || !ids.has(el.on.id)) continue
		const keep = options.keep?.(el.thread) ?? false
		let thread = el.thread
		if (keep) kept.add(thread)
		else {
			if (!threads.has(el.thread)) threads.set(el.thread, newId(options.random))
			thread = threads.get(el.thread)!
		}
		const pin: CommentElement = { ...el, id: keep ? el.id : newId(options.random), x: el.x + dx, y: el.y + dy, thread, on: { ...el.on, id: ids.get(el.on.id)! } }
		// (A copy's groups would name the originals' groups, which the shapes' copies no longer share.)
		delete pin.groups
		pins.push(pin)
	}
	return { elements: [...made, ...pins], threads, kept }
}

/** A frame by its name, ignoring case and spaces at the ends. */
export function frameNamed(elements: readonly DrawingElement[], name: string): DrawingElement | null {
	const wanted = name.trim().toLowerCase()
	return elements.find((el) => el.type === 'frame' && typeof el.name === 'string' && el.name.trim().toLowerCase() === wanted) ?? null
}

/**
 * A change a host made outside the states a `History` holds (a PDF's text highlights, which aren't the editor's
 * elements), kept in the history's order so one undo order covers both (`History.pushStep`).
 */
export interface HostStep {
	/** Takes the change back (see `HostStepOutcome`). */
	undo(): HostStepOutcome
	/** Does the change again (see `HostStepOutcome`). */
	redo(): HostStepOutcome
}

/**
 * What became of a host's step undone or redone: `done`; `stale`, it can't be any more (what it changed was
 * changed again elsewhere, or is gone), so it is dropped and the undo goes on to the step before it (the redo to
 * the next); `refused`, not now (the host turns changes away for a while), so it stays where it is and nothing
 * is undone, to be tried again.
 */
export type HostStepOutcome = 'done' | 'stale' | 'refused'

/**
 * A host's step as the history holds it: told apart from a state, whatever a state is. `joined`: it is one action
 * with the change recorded just before it (`History.pushStep`).
 */
class HostEntry {
	constructor(
		readonly step: HostStep,
		readonly joined: boolean
	) {}
}

/**
 * Undo and redo, as a list of whole states (drawings are small enough), with the host's steps among them
 * (`pushStep`).
 *
 * → KEY: undoing or redoing a host's step returns `current` itself: the states didn't change, the host did.
 */
export class History<T> {
	#past: (T | HostEntry)[] = []
	#future: (T | HostEntry)[] = []
	constructor(private limit = 200) {}

	/** Records the state before a change. */
	push(before: T) {
		this.#keep(before)
	}

	/**
	 * Records a change the host made (see `HostStep`), after the changes before it: nothing is left to redo.
	 * @param joined - the change is part of the one recorded just before it (the editor deleting its selection
	 *   and the host the marks of its own selected with it): one undo takes both back and one redo does both
	 *   again. A joined step found stale is dropped and the change before it still goes back; one refused holds both.
	 */
	pushStep(step: HostStep, joined = false) {
		this.#keep(new HostEntry(step, joined))
	}

	#keep(entry: T | HostEntry) {
		this.#past.push(entry)
		if (this.#past.length > this.limit) this.#past.shift()
		this.#future = []
	}

	undo(current: T): T | null {
		for (;;) {
			const previous = this.#past.pop()
			if (previous === undefined) return null
			if (!(previous instanceof HostEntry)) {
				this.#future.push(current)
				return previous
			}
			const outcome = previous.step.undo()
			if (outcome === 'refused') {
				this.#past.push(previous)
				return null
			}
			if (outcome === 'done') this.#future.push(previous)
			// (Joined: the change before it is the same action and goes back with it, whatever became of this one.)
			if (previous.joined) return this.undo(current) ?? current
			if (outcome === 'done') return current
			// (Stale: dropped, and the one before it is next.)
		}
	}

	redo(current: T): T | null {
		for (;;) {
			const next = this.#future.pop()
			if (next === undefined) return null
			if (!(next instanceof HostEntry)) {
				this.#past.push(current)
				this.#redoJoined()
				return next
			}
			const outcome = next.step.redo()
			if (outcome === 'done') {
				this.#past.push(next)
				return current
			}
			if (outcome === 'refused') {
				this.#future.push(next)
				return null
			}
		}
	}

	/** A state was done again: the host's step joined to it (`pushStep`), next in line, is done again with it. */
	#redoJoined() {
		const next = this.#future.at(-1)
		if (!(next instanceof HostEntry) || !next.joined) return
		this.#future.pop()
		const outcome = next.step.redo()
		if (outcome === 'done') this.#past.push(next)
		// (Refused for now: it waits at the front of the redo, alone.)
		else if (outcome === 'refused') this.#future.push(next)
	}

	/**
	 * Changes every state held for undo and redo, keeping their order: what moved under the elements (a PDF's
	 * pages making room) moves them too, so undoing puts things back where they now belong. The host's steps
	 * stay as they are.
	 * @param change - returns the state as it is now; may return the same state when nothing in it moved
	 */
	map(change: (state: T) => T) {
		const each = (entry: T | HostEntry) => (entry instanceof HostEntry ? entry : change(entry))
		this.#past = this.#past.map(each)
		this.#future = this.#future.map(each)
	}

	/**
	 * Takes a step out of the undo history, wherever it stands among the steps after it, and leaves the redo
	 * alone: for a step that turned out to change nothing (a text box placed, then left empty: `TextEditStep`).
	 * @param state - the step itself (the same object pushed), not one equal to it: after `map` moved the steps it
	 *   is no longer there, and nothing is dropped
	 * @returns whether it was found and dropped
	 */
	drop(state: T): boolean {
		const at = this.#past.lastIndexOf(state)
		if (at < 0) return false
		this.#past.splice(at, 1)
		return true
	}

	get canUndo() {
		return this.#past.length > 0
	}
	get canRedo() {
		return this.#future.length > 0
	}

	clear() {
		this.#past = []
		this.#future = []
	}
}

/** The host's marks as Delete reaches them (`DrawingHost.marks`, in `session.svelte.ts`). */
export interface DeletableMarks {
	/** Whether some of the host's marks are selected now. */
	selected(): boolean
	/** Deletes the host's selected marks; returns the step that takes that back, or null when nothing was deleted. */
	deleteSelected(): HostStep | null
}

/**
 * Delete (Backspace, the menu's *Delete*) of the editor's selection and the host's marks selected with it: the
 * editor's own first, then the host's, whose step joins the editor's deletion as ONE undo step only when the
 * editor deleted something too. With the host's marks alone selected, joining it would take back, with the same
 * Ctrl+Z, whatever change was recorded before: an unrelated edit of the user's, undone unseen.
 * @param history - where the host's step is recorded
 * @param deleteOwn - deletes the editor's own selection (recording its state step); returns whether it had one
 * @param marks - the host's marks; undefined when it has none, or they can't be changed now (read-only)
 * @returns whether the host's step was recorded (the history changed)
 */
export function deleteWithHostMarks(history: Pick<History<unknown>, 'pushStep'>, deleteOwn: () => boolean, marks: DeletableMarks | undefined): boolean {
	const ownToo = deleteOwn()
	if (!marks?.selected()) return false
	const step = marks.deleteSelected()
	if (!step) return false
	history.pushStep(step, ownToo)
	return true
}

/** What the editor holds besides its undo history that moving what's under the elements moves too. */
export interface HeldElements {
	/** The elements shown. */
	elements: DrawingElement[]
	/** The drawing as editing a text began (`Drawing.svelte`'s `editBefore`, the edit's undo step), or null. */
	editBefore: DrawingElement[] | null
}

/**
 * `DrawingSession.relocate`'s work: every element the editor holds is passed through `move`, wherever it is
 * held (shown, in the undo and redo history, and in the undo step of a text being edited), so undoing puts
 * things back where they now belong. A list in which nothing moved stays the same object.
 * Changes `history` in place; returns what's shown and the edit's undo step, moved.
 */
export function relocateHeld(held: HeldElements, history: History<DrawingElement[]>, move: (el: DrawingElement) => DrawingElement): HeldElements {
	const moveAll = (list: DrawingElement[]) => {
		let moved = false
		const next = list.map((el) => {
			const out = move(el)
			if (out !== el) moved = true
			return out
		})
		return moved ? next : list
	}
	history.map(moveAll)
	return { elements: moveAll(held.elements), editBefore: held.editBefore && moveAll(held.editBefore) }
}

/**
 * How editing a text ended, for its undo step: its text left as it was; changed (typed, turned into an embed,
 * a label cleared); or a text box emptied, which removes it.
 */
export type TextEditOutcome = 'same' | 'changed' | 'emptied'

/** What ending an edit asks of the editor (`TextEditStep.end`). */
export interface TextEditEnd {
	/** The undo step to record now (the drawing as editing began), or null for none. */
	step: DrawingElement[] | null
	/** A box placed for this edit and left empty: it goes as if never placed, with no step at all. */
	vanished: boolean
	/** An existing text left as it was: no step, and nothing to save. */
	untouched: boolean
}

/**
 * The undo step of a text being edited (`Drawing.svelte`), which waits until editing ends: reading a text
 * shouldn't fill the history or clear redo, and a text box placed and left empty goes as if it had never been
 * placed, with no step to undo and redo kept.
 *
 * → KEY: while a box placed for this edit is typed in, a change to it alone (a colour picked) is part of
 *   placing it and takes no step of its own. Any other step (a host's, a change to something else) takes the
 *   placement's step first (`settle`), so the steps stay in the order they happened; left empty after that,
 *   the step taken is dropped again (`History.drop`).
 * → GOTCHA: `before` is moved from outside as the history is (`relocateHeld`, `takeRemote`). A step taken and then
 *   moved isn't the object `drop` looks for any more: it stays, as a step that changes nothing.
 */
export class TextEditStep {
	/** The drawing as editing began: the step not taken yet; null once taken, or when there's none to take. */
	before: DrawingElement[] | null = null
	/** The text box placed for this edit (`begin`'s `placed`), or null. */
	#placed: string | null = null
	/** The placement's step, taken early by `settle` (it's dropped if the box is left empty), or null. */
	#taken: DrawingElement[] | null = null

	/** @param history - where the steps go (the editor's undo history) */
	constructor(private readonly history: Pick<History<DrawingElement[]>, 'push' | 'drop'>) {}

	/**
	 * Editing a text begins.
	 * @param id - the element edited
	 * @param before - the drawing as it began, its step taken only if the text changes; null when the step was
	 *   taken already (an idea added, a label made)
	 * @param placed - `id` is a text box placed for this edit, with `before` the drawing without it
	 */
	begin(id: string, before: DrawingElement[] | null, placed = false) {
		this.before = before
		this.#placed = placed ? id : null
		this.#taken = null
	}

	/** Whether `editing` is a box placed for this edit (its step held back or taken early). */
	placing(editing: string | null): boolean {
		return editing !== null && editing === this.#placed
	}

	/** Whether `editing` is a box placed for this edit whose step is still held back. */
	holds(editing: string | null): boolean {
		return this.placing(editing) && this.before !== null
	}

	/** Another step is about to be recorded: a held placement's step goes in first, so the steps keep their order. */
	settle(editing: string | null) {
		if (!this.holds(editing)) return
		this.#taken = this.before
		this.history.push(this.before!)
		this.before = null
	}

	/** Records `before` as a step (after a held placement's, `settle`). */
	record(editing: string | null, before: DrawingElement[]) {
		this.settle(editing)
		this.history.push(before)
	}

	/**
	 * A change from `from` to `to` while `editing` is edited: recorded as a step, unless it changes nothing but the
	 * box placed for this edit, which makes it part of the placement.
	 * @returns whether a step was recorded
	 */
	change(editing: string | null, from: readonly DrawingElement[], to: readonly DrawingElement[]): boolean {
		if (this.placing(editing) && changesOnly(editing!, from, to)) return false
		this.record(editing, from as DrawingElement[])
		return true
	}

	/**
	 * Editing `id` ends; the edit is over either way.
	 * @param outcome - what became of the text
	 * @returns the step to record, and whether the box went as if never placed or the text was left untouched
	 */
	end(id: string, outcome: TextEditOutcome): TextEditEnd {
		const before = this.before
		const placed = this.placing(id)
		const taken = this.#taken
		this.before = this.#taken = this.#placed = null
		if (placed && outcome === 'emptied') {
			if (taken) this.history.drop(taken)
			return { step: null, vanished: true, untouched: false }
		}
		if (outcome === 'same') return { step: null, vanished: false, untouched: before !== null }
		return { step: before, vanished: false, untouched: false }
	}
}

/** Whether `to` is `from` with only the element `id` changed: the same elements, in the same order, all others the same objects. */
function changesOnly(id: string, from: readonly DrawingElement[], to: readonly DrawingElement[]): boolean {
	if (from.length !== to.length) return false
	return from.every((el, i) => el === to[i] || (el.id === id && to[i].id === id))
}

/** Clipboard text for elements, recognised when pasted into a drawing. */
export const clipboardKey = 'oxidian-drawing-clipboard'

/** The comments a copy carries beside its elements (Docs/Comments (design).md → Cut and copy). */
export interface ClipboardComments {
	/** The pins on the copied shapes. */
	pins: CommentElement[]
	/** Their threads' lines, as written in the comments section, for a paste into another file. */
	lines: string[]
	/** A cut: which one (each cut is its own, so its second paste copies) and from which file. */
	cut?: { token: string; from: string }
}

/**
 * The clipboard's text for `elements`: their shapes, and the pins on them with their threads' lines when
 * `comments` are given (pins aren't elements to the paste: `copies` makes none of them).
 */
export function toClipboard(elements: readonly DrawingElement[], comments?: ClipboardComments): string {
	const data: Record<string, unknown> = { [clipboardKey]: 1, elements: canvasElements(elements) }
	if (comments?.pins.length) data.comments = comments
	return JSON.stringify(data)
}

/** The clipboard's own form, read; null for any other text, and for one nested too deep: pasted, nothing of the drawing could be saved. */
function readClipboard(text: string): Record<string, unknown> | null {
	if (nestedTooDeep(text)) return null
	try {
		const data = JSON.parse(text) as Record<string, unknown>
		return data && data[clipboardKey] === 1 && Array.isArray(data.elements) ? data : null
	} catch {
		// RECOVER: any other text on the clipboard is pasted as text.
		return null
	}
}

export function fromClipboard(text: string): DrawingElement[] | null {
	return (readClipboard(text)?.elements as DrawingElement[] | undefined) ?? null
}

/** The comments a copy carried (`toClipboard`); null when it carried none, or isn't the drawing's own form. */
export function commentsFromClipboard(text: string): ClipboardComments | null {
	const comments = readClipboard(text)?.comments as Partial<ClipboardComments> | undefined
	if (!comments || !Array.isArray(comments.pins) || !Array.isArray(comments.lines)) return null
	const pins = comments.pins.filter((pin): pin is CommentElement => !!pin && typeof pin === 'object' && isComment(pin) && typeof pin.thread === 'string')
	const lines = comments.lines.filter((line): line is string => typeof line === 'string')
	const cut = comments.cut && typeof comments.cut.token === 'string' && typeof comments.cut.from === 'string' ? { token: comments.cut.token, from: comments.cut.from } : undefined
	return cut ? { pins, lines, cut } : { pins, lines }
}

export function boundsOfAll(elements: readonly DrawingElement[]): Rect | null {
	if (!elements.length) return null
	const rects = elements.map(boundsOf)
	const x1 = Math.min(...rects.map((r) => r.x))
	const y1 = Math.min(...rects.map((r) => r.y))
	const x2 = Math.max(...rects.map((r) => r.x + r.w))
	const y2 = Math.max(...rects.map((r) => r.y + r.h))
	return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

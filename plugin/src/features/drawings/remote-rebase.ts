/*
	──────────────────────────────
	  A change from elsewhere, mid-edit
	──────────────────────────────
	Bound live, another person's changes reach the editor many times a second, often while this person is in
	the middle of something: a stroke, a drag, an arrow, a text being typed. Each change from elsewhere is
	taken as the DIFFERENCE between the drawing the editor last saved and the one that arrived, and that
	difference is played onto everything the editor holds (what's shown, a gesture's starting point, the undo
	history), so the gesture carries on and ends on top of the other person's work.

	→ KEY: the editor's own saved work is already in what arrived (the view merges it in, `view.ts#takeIn`), so
	  `saved` → `incoming` is the other side's change alone. What the editor has NOT saved yet (a gesture, a new
	  text) is only in what it holds, and is kept by the same rules as sync's merge (`merge.ts`): a change wins
	  over a deletion, and a field both sides changed keeps this side's.
	→ KEY: what the gesture in hand is changing (`pinned`) stays as this side has it until the gesture ends:
	  the shape being dragged doesn't jump when someone else moves it, and the drag wins when it's dropped.
*/

import { followedBy, onlyFollowed } from './followed'
import { asSaved } from './format'
import { mergeDrawings } from './merge'
import { mindOf } from './mindmap'
import { isPath, type DrawingElement } from './model'
import type { History } from './edit'
import { measuredAs } from './text-size'

/** One change from elsewhere: what differs between the drawing as this editor last saved it and as it arrived. */
export interface RemoteChange {
	/** The elements as this editor last saved them, by id: the base both sides started from. */
	saved: ReadonlyMap<string, DrawingElement>
	/** Those, in their order. */
	savedOrder: readonly DrawingElement[]
	/** The elements as they arrived, by id. */
	incoming: ReadonlyMap<string, DrawingElement>
	/** The elements as they arrived, in their order there. */
	order: readonly DrawingElement[]
	/** Ids the other side added, changed or deleted. */
	touched: ReadonlySet<string>
	/** Whether it added or changed any (not only deleted): those reach a list even where it doesn't hold them. */
	arrives: boolean
	/** Whether it put what both have in another order (a shape brought to the front). */
	reordered: boolean
	/**
	 * The ids it added or changed, each once, in `order`'s order, with where each first is there: worked out once
	 * here, so a list that doesn't hold one gets it (`rebased`) without looking through all of `order`.
	 */
	arriving: readonly { id: string; index: number }[]
}

/**
 * @description Whether two elements write the same JSON (`JSON.stringify(a) === JSON.stringify(b)`), worked out
 *   without writing either: a change from elsewhere compares every element of the drawing, several times a
 *   second while someone draws, and writing a stroke's every point as text is most of that cost.
 * @remarks Exactly as JSON writes it: keys in their order, a key whose value is undefined (or a function) left
 *   out, in an array written `null`, as a number that isn't finite is. Anything but a plain object or array
 *   (one with `toJSON`, a `Date`) is compared by writing it.
 * @param a - a value read from a note or made by the editor (an element, or a field of one)
 * @param b - the value it is compared with
 */
export function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true
	// (A Date is written as its `toJSON`, a `new Number(1)` as 1: either may equal a string or a number.)
	if (!plain(a) || !plain(b)) return JSON.stringify(a) === JSON.stringify(b)
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return (leftOut(a) && leftOut(b)) || jsonNumber(a) === jsonNumber(b)
	const listA = Array.isArray(a)
	if (listA || Array.isArray(b)) {
		if (!listA || !Array.isArray(b) || a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !sameJson(inArray(a[i]), inArray(b[i]))) return false
		return true
	}
	const left = a as Record<string, unknown>
	const right = b as Record<string, unknown>
	const keysA = Object.keys(left)
	const keysB = Object.keys(right)
	// Key by key in their order, each side passing over the keys JSON leaves out.
	let i = 0
	let j = 0
	for (;;) {
		while (i < keysA.length && leftOut(left[keysA[i]])) i++
		while (j < keysB.length && leftOut(right[keysB[j]])) j++
		if (i === keysA.length || j === keysB.length) return i === keysA.length && j === keysB.length
		if (keysA[i] !== keysB[j] || !sameJson(left[keysA[i]], right[keysB[j]])) return false
		i++
		j++
	}
}

/** What JSON leaves out of an object (and writes `null` for in an array). */
const leftOut = (v: unknown) => v === undefined || typeof v === 'function' || typeof v === 'symbol'
/** An array's item as JSON has it. */
const inArray = (v: unknown) => (leftOut(v) ? null : v)
/** A number as JSON has it (`null` when it isn't finite); anything else as it is. */
const jsonNumber = (v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? null : v)
/** Anything but an object, an array, or an object JSON writes key by key (no `toJSON`, no class of its own). */
function plain(v: unknown): boolean {
	if (typeof v !== 'object' || v === null) return true
	if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return false
	if (Array.isArray(v)) return true
	const proto = Object.getPrototypeOf(v)
	return proto === Object.prototype || proto === null
}

/** Two elements with the same fields, as written to the note (`sameJson`). */
const same = (a: DrawingElement, b: DrawingElement) => sameJson(a, b)

/**
 * @description What another side changed: `incoming` against `saved`, element by element.
 * @param saved - the elements as this editor last saved them (or as it last took them in)
 * @param incoming - the elements as they arrived, this editor's saved work already merged in
 * @returns the change, or null when no element differs, nor their order (only the note around the drawing changed)
 */
export function remoteChange(saved: readonly DrawingElement[], incoming: readonly DrawingElement[]): RemoteChange | null {
	const savedById = new Map(saved.map((el) => [el.id, el]))
	const incomingById = new Map(incoming.map((el) => [el.id, el]))
	const touched = new Set<string>()
	for (const [id, t] of incomingById) {
		const b = savedById.get(id)
		if (!b || !same(b, t)) touched.add(id)
	}
	const arrives = touched.size > 0
	for (const id of savedById.keys()) if (!incomingById.has(id)) touched.add(id)
	const kept = [...incomingById.keys()].filter((id) => savedById.has(id))
	const reordered = [...savedById.keys()].filter((id) => incomingById.has(id)).some((id, i) => id !== kept[i])
	if (!touched.size && !reordered) return null
	const arriving: { id: string; index: number }[] = []
	const listed = new Set<string>()
	incoming.forEach((el, index) => {
		if (!touched.has(el.id) || listed.has(el.id)) return
		listed.add(el.id)
		arriving.push({ id: el.id, index })
	})
	return { saved: savedById, savedOrder: saved, incoming: incomingById, order: incoming, touched, arrives, reordered, arriving }
}

/** How a list held by the editor takes a change from elsewhere (`rebased`). */
export interface RebaseOptions {
	/**
	 * Whose order the result follows. `incoming` for what's shown and a gesture's start (so the other side's
	 * bring-to-front shows), with this side's new elements after the element they followed; `list` for undo
	 * steps (undoing a bring-to-front puts the order back), with the other side's new elements after theirs.
	 */
	order: 'incoming' | 'list'
	/** Ids whose state in the list stands, whatever the other side did: what the gesture in hand is changing. */
	pinned?: ReadonlySet<string>
	/** Ids the other side's deletion doesn't take from the list (a text being typed in): any change of theirs still lands. */
	kept?: ReadonlySet<string>
}

/**
 * @description A list of elements the editor holds (shown, a gesture's start, an undo step), with the change
 *   from elsewhere played onto it. Elements the other side didn't touch stay exactly as the list has them; one
 *   it changed takes its version where the list has this editor's saved version, and is merged field by field
 *   (this side's fields winning) where the list differs; one it deleted goes, unless this person changed
 *   it (not when it only followed a change of theirs to something else, `followed.ts`) or it's `kept`; one it added, or
 *   changed where the list has none, is added. `pinned` ids stay as the list has them, present or not.
 * @returns the same list when the change only deleted what the list doesn't hold, or gave an order it doesn't take
 * @example rebased(shown, change, { order: 'incoming', pinned: new Set([dragged.id]) })
 */
export function rebased(list: readonly DrawingElement[], change: RemoteChange, options: RebaseOptions): DrawingElement[] {
	// (Only deletions, of nothing it holds: it stays as it is, without a lookup built for every undo step.)
	if (!change.arrives && !(change.reordered && options.order === 'incoming') && !list.some((el) => change.touched.has(el.id))) return list as DrawingElement[]
	const pinned = options.pinned ?? new Set<string>()
	const kept = options.kept ?? new Set<string>()

	/**
	 * Whether `o` is otherwise than this editor saved it (`b`) by what this person did to it. Or to what it follows, where they
	 * deleted that too: a map that was moved here comes back with its ideas.
	 */
	const changedHere = (o: DrawingElement, b: DrawingElement): boolean => {
		// (Another device's fonts give a text another size: nobody changed that.)
		if (same(measuredAs(o, b), b)) return false
		if (!onlyFollowed(o, b, list, change.savedOrder)) return true
		const id = followedBy(b, change.savedOrder)
		const leader = id !== undefined && !change.incoming.has(id) ? change.saved.get(id) : undefined
		const here = leader && list.find((el) => el.id === id)
		return !!here && changedHere(here, leader)
	}

	/** The element `id` takes in the result, or null for none, where the list has it as `o` (null: not at all). */
	const decide = (id: string, o: DrawingElement | null): DrawingElement | null => {
		if (pinned.has(id) || !change.touched.has(id)) return o
		const b = change.saved.get(id)
		const t = change.incoming.get(id)
		// Added over there (the same id added here too: this side's; a text being typed in that they deleted before: put back as theirs).
		if (!b) return (kept.has(id) ? t : null) ?? o ?? t ?? null
		// Deleted over there: gone, unless changed here or kept.
		if (!t) return o && (kept.has(id) || changedHere(o, b)) ? o : null
		// Changed over there and deleted here: the change wins, as in sync's merge.
		if (!o) return t
		if (same(o, b)) return t
		// (Of a line that only went along with what it is on, still on the same things here, the way is theirs once they changed it, say
		// by a bend: where its ends on things are is worked out as it's shown.)
		const isTheirWay = isPath(o) && isPath(b) && isPath(t) && !sameJson(t.points, b.points) && sameJson(o.start, b.start) && sameJson(o.end, b.end)
		if (isTheirWay && onlyFollowed(o, b, list, change.savedOrder)) return t
		return mergeDrawings({ version: 1, elements: [b] }, { version: 1, elements: [o] }, { version: 1, elements: [t] }).drawing.elements[0] ?? o
	}

	if (options.order === 'list' && uniqueIds(list)) return markedUnique(inListOrder(list, change, decide))
	const listById = new Map(list.map((el) => [el.id, el]))
	const decideHeld = (id: string) => decide(id, listById.get(id) ?? null)
	const [primary, secondary] = options.order === 'incoming' ? [change.order, list] : [list, change.order]
	return markedUnique(interleaved(primary, secondary, decideHeld))
}

/*
	Lists known to hold each id once. An undo step is taken through every change from elsewhere (up to 200 steps,
	several changes a second while someone draws), and building a lookup of a 2,000-element step costs about ten
	times walking it (measured: 0.16 ms against 0.014 ms). A list whose ids are known to be unique is taken
	through without one (`inListOrder`), with the result `interleaved` would give. What `rebased` returns holds
	each id once by construction, so each step is checked once, when it's first taken through.

	→ NOTE: the steps are still all taken through each change as it arrives, not when undone: a log of the
	  changes since each step would cost the same in the end whenever the steps outlive the changes (someone
	  drawing while this person doesn't undo), and would hold a whole drawing per change until then.

	→ GOTCHA: a list is marked by identity, so it must not change after: the editor's lists never do (each
	  change makes a new one), and a list changed in place would keep a mark it may no longer deserve.
*/
const knownUnique = new WeakSet<readonly DrawingElement[]>()

/** Marks `list` as holding each id once (what `rebased` returns does); returns it. */
function markedUnique(list: DrawingElement[]): DrawingElement[] {
	knownUnique.add(list)
	return list
}

/** Whether `list` holds each id once (remembered for the list, `knownUnique`). */
function uniqueIds(list: readonly DrawingElement[]): boolean {
	if (knownUnique.has(list)) return true
	const ids = new Set<string>()
	for (const el of list) {
		if (ids.has(el.id)) return false
		ids.add(el.id)
	}
	knownUnique.add(list)
	return true
}

/**
 * `interleaved(list, change.order, …)` for a list holding each id once, without a lookup of either: what the
 * list holds keeps its place (decided where the change touched it), then what the change added or changed that
 * the list doesn't hold goes after the nearest element before it in `order` that's in the result. Untouched
 * elements the list doesn't hold are never added (`decide` gives what the list has: nothing), so only the
 * change's `arriving` are looked at.
 */
function inListOrder(list: readonly DrawingElement[], change: RemoteChange, decide: (id: string, o: DrawingElement | null) => DrawingElement | null): DrawingElement[] {
	const result: DrawingElement[] = []
	const held = new Set<string>()
	for (const el of list) {
		// (Untouched: as the list has it, which is all `decide` would say, without asking it 2,000 times.)
		if (!change.touched.has(el.id)) {
			result.push(el)
			continue
		}
		held.add(el.id)
		const out = decide(el.id, el)
		if (out) result.push(out)
	}
	for (const { id, index } of change.arriving) {
		if (held.has(id)) continue
		const out = decide(id, null)
		if (!out) continue
		result.splice(placeAfter(result, change.order, index) + 1, 0, out)
	}
	return result
}

/** Where in `result` the element at `index` of `order` goes after: the nearest before it in `order` that's in `result` (-1: none). */
function placeAfter(result: readonly DrawingElement[], order: readonly DrawingElement[], index: number): number {
	let at = -1
	for (let i = index - 1; i >= 0 && at === -1; i--) {
		const before = order[i].id
		at = result.findIndex((x) => x.id === before)
	}
	return at
}

/**
 * The decided elements of `primary` in its order, then those only `secondary` has, each after the nearest
 * element before it in `secondary` that's in the result (at the start when there's none). Each id once.
 */
function interleaved(primary: readonly DrawingElement[], secondary: readonly DrawingElement[], decide: (id: string) => DrawingElement | null): DrawingElement[] {
	const result: DrawingElement[] = []
	const seen = new Set<string>()
	for (const el of primary) {
		if (seen.has(el.id)) continue
		seen.add(el.id)
		const out = decide(el.id)
		if (out) result.push(out)
	}
	secondary.forEach((el, index) => {
		if (seen.has(el.id)) return
		seen.add(el.id)
		const out = decide(el.id)
		if (!out) return
		result.splice(placeAfter(result, secondary, index) + 1, 0, out)
	})
	return result
}

/** What the editor holds that a change from elsewhere is played onto, besides its undo history. */
export interface HeldForRemote {
	/** The elements shown, a gesture in progress drawn in. */
	elements: DrawingElement[]
	/** The drawing as the gesture in progress began (what it's worked out from, and its undo step), or null. */
	gestureBefore: DrawingElement[] | null
	/** The drawing as editing a text began (the edit's undo step), or null. */
	editBefore: DrawingElement[] | null
}

/**
 * @description `Drawing.svelte`'s work when the drawing changes elsewhere while it's shown (the same note): the
 *   change from `saved` to `incoming` played onto what's shown, the gesture's start, the text edit's undo step
 *   and every undo and redo step, so a gesture or a text in hand carries on and undo keeps working. As
 *   `relocateHeld`, for a change made by someone else rather than a host moving things.
 * @param saved - the elements as the editor last saved them
 * @param incoming - the elements as they arrived
 * @param holding - what's in hand: the ids the gesture is changing (`pinned`), and the shape whose text or name is being typed in
 * @returns what's shown and the two undo steps, changed; the same `held` when no element differs, nor their order. `passed`: those the gesture holds that
 *   changed elsewhere, for `letGo` as it ends
 * @remarks Changes `history` in place.
 */
export function takeRemote(
	held: HeldForRemote,
	history: History<DrawingElement[]>,
	saved: readonly DrawingElement[],
	incoming: readonly DrawingElement[],
	holding: { pinned: ReadonlySet<string>; editing: string | null }
): HeldForRemote & { passed?: string[] } {
	const change = remoteChange(saved, incoming)
	if (!change) return held
	history.map((step) => rebased(step, change, { order: 'list' }))
	const kept = new Set(holding.editing ? [holding.editing] : [])
	const gestureBefore = held.gestureBefore && rebased(held.gestureBefore, change, { order: 'incoming', pinned: holding.pinned })
	// → GOTCHA: a gesture that hasn't changed anything yet (a handle pressed, not dragged) shows its start
	//   itself, and must still: it ends with a save only when what's shown is no longer its start.
	const unchanged = held.elements === held.gestureBefore && !kept.size
	// (What the gesture only takes along, a line on the shape being dragged, isn't changed here: deleted there, it goes.)
	const start = new Set(gestureBefore?.map((el) => el.id))
	const gone = new Set(held.gestureBefore?.flatMap((el) => (start.has(el.id) || kept.has(el.id) ? [] : [el.id])))
	const shown = gone.size ? held.elements.filter((el) => !gone.has(el.id)) : held.elements
	return {
		elements: unchanged ? gestureBefore! : rebased(shown, change, { order: 'incoming', pinned: holding.pinned, kept }),
		gestureBefore,
		// (Its order is from before this person did anything with the text: one they gave it meanwhile isn't undone with the edit.)
		editBefore: held.editBefore && rebased(held.editBefore, change, { order: change.reordered ? 'incoming' : 'list' }),
		passed: [...holding.pinned].filter((id) => change.touched.has(id))
	}
}

/** The fields that say where an element is and its shape, a line's ends with them: one thing, so never taken half from each side. */
const placeFields = ['x', 'y', 'w', 'h', 'points', 'angle', 'crop', 'start', 'end']
/** A text box's: its size follows its words, so moving it says nothing about that (`onTopOf`). */
const textPlaceFields = placeFields.filter((key) => key !== 'w' && key !== 'h')

/**
 * @description What a gesture held while it changed elsewhere, as the gesture ends: one it left as it was is as the others have it by now,
 *   gone if they deleted it. One it changed has its change on top of theirs, field by field (`mergeDrawings`), but for where it is and its
 *   shape: those are this side's as soon as it changed any of them (not a text's size, `onTopOf`). In the undo step each is as the others have it, so undo takes back only the gesture.
 *   A line that only went along with what it is on is as it was too: where that is now is for the caller to route.
 * @param held - the elements shown, and as the gesture began
 * @param passed - the ids that changed elsewhere meanwhile (`takeRemote`)
 * @param saved - the elements as last saved or taken in
 * @returns both, one list where nothing is left of the gesture (it changed nothing, and is told by that)
 */
export function letGo(held: { elements: DrawingElement[]; before: DrawingElement[] }, passed: ReadonlySet<string>, saved: readonly DrawingElement[]): { elements: DrawingElement[]; before: DrawingElement[] } {
	const began = new Map(held.before.map((el) => [el.id, el]))
	const now = new Map(saved.filter((el) => passed.has(el.id)).map((el) => [el.id, el]))
	const left = new Map<string, DrawingElement>()
	const changed = new Set<string>()
	const elements = held.elements.flatMap((el) => {
		const was = began.get(el.id)
		if (!was) return [el]
		if (!passed.has(el.id)) return [el !== was && isPath(el) && onlyFollowed(el, was, held.elements, held.before) ? was : el]
		const theirs = now.get(el.id)
		if (leftAsWas(was, el)) {
			if (!theirs) return []
			left.set(el.id, measuredAs(theirs, el))
			return [left.get(el.id)!]
		}
		changed.add(el.id)
		return [theirs ? onTopOf(theirs, was, el) : el]
	})
	// (Deleted by them and changed here: it is there again, and undo puts it back as it was.)
	const before = held.before.flatMap((el) => (passed.has(el.id) ? (left.get(el.id) ?? now.get(el.id) ?? (changed.has(el.id) ? el : [])) : [el]))
	const nothing = elements.length === before.length && elements.every((el, i) => el === before[i])
	return { elements: nothing ? before : elements, before }
}

/**
 * What this side made of `was` (`mine`), on top of what the others made of it meanwhile (`letGo`). A text's size is whose words
 * those are, but for a width somebody set by hand.
 */
function onTopOf(theirs: DrawingElement, was: DrawingElement, mine: DrawingElement): DrawingElement {
	const text = was.type === 'text' && !mindOf(was)
	const fields = text ? textPlaceFields : placeFields
	const placed = fields.some((key) => !sameJson(was[key], mine[key]))
	const there = placed ? { ...theirs, ...Object.fromEntries(fields.map((key) => [key, mine[key]])) } : theirs
	const one = (el: DrawingElement) => ({ version: 1, elements: [el] })
	// (How tall their words are, this side can't say.)
	const made = text && theirs.text !== was.text ? { ...measuredAs(mine, was), h: was.h } : measuredAs(mine, was)
	return measuredAs(mergeDrawings(one(was), one(made), one(there)).drawing.elements[0], mine)
}

/** Whether an element is what it was, as it's saved (dragged there and back, it's a hair off), whatever its text was measured at meanwhile. */
function leftAsWas(was: DrawingElement, el: DrawingElement): boolean {
	return sameSaved(was, measuredAs(el, was))
}

/** Whether two elements are written to the note alike. */
function sameSaved(a: DrawingElement, b: DrawingElement): boolean {
	return a === b || same(...(asSaved([a, b]) as [DrawingElement, DrawingElement]))
}

/** Whether two lists hold the same elements in the same order, as they're saved: a drag there and back, a hair off, changed nothing. */
export function sameOnceSaved(a: readonly DrawingElement[], b: readonly DrawingElement[]): boolean {
	return a === b || (a.length === b.length && a.every((el, i) => sameSaved(el, b[i])))
}

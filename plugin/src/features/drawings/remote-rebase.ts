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

import { mergeDrawings } from './merge'
import type { DrawingElement } from './model'
import type { History } from './edit'

/** One change from elsewhere: what differs between the drawing as this editor last saved it and as it arrived. */
export interface RemoteChange {
	/** The elements as this editor last saved them, by id: the base both sides started from. */
	saved: ReadonlyMap<string, DrawingElement>
	/** The elements as they arrived, by id. */
	incoming: ReadonlyMap<string, DrawingElement>
	/** The elements as they arrived, in their order there. */
	order: readonly DrawingElement[]
	/** Ids the other side added, changed or deleted. */
	touched: ReadonlySet<string>
	/** Whether it added or changed any (not only deleted): those reach a list even where it doesn't hold them. */
	arrives: boolean
}

/** Two elements with the same fields (as written to the note: key order aside, values compared as JSON). */
const same = (a: DrawingElement, b: DrawingElement) => a === b || JSON.stringify(a) === JSON.stringify(b)

/**
 * @description What another side changed: `incoming` against `saved`, element by element.
 * @param saved - the elements as this editor last saved them (or as it last took them in)
 * @param incoming - the elements as they arrived, this editor's saved work already merged in
 * @returns the change, or null when no element differs (only the note around the drawing changed)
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
	if (!touched.size) return null
	return { saved: savedById, incoming: incomingById, order: incoming, touched, arrives }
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
 *   (this side's fields winning) where the list differs; one it deleted goes, unless the list changed it or
 *   it's `kept`; one it added, or changed where the list has none, is added. `pinned` ids stay as the list has
 *   them, present or not.
 * @returns the same list when the change only deleted what the list doesn't hold
 * @example rebased(shown, change, { order: 'incoming', pinned: new Set([dragged.id]) })
 */
export function rebased(list: readonly DrawingElement[], change: RemoteChange, options: RebaseOptions): DrawingElement[] {
	// (Only deletions, of nothing it holds: it stays as it is, without a lookup built for every undo step.)
	if (!change.arrives && !list.some((el) => change.touched.has(el.id))) return list as DrawingElement[]
	const pinned = options.pinned ?? new Set<string>()
	const kept = options.kept ?? new Set<string>()
	const listById = new Map(list.map((el) => [el.id, el]))

	/** The element `id` takes in the result, or null for none. */
	const decide = (id: string): DrawingElement | null => {
		const o = listById.get(id) ?? null
		if (pinned.has(id) || !change.touched.has(id)) return o
		const b = change.saved.get(id)
		const t = change.incoming.get(id)
		// Added over there (the same id added here too: this side's).
		if (!b) return o ?? t ?? null
		// Deleted over there: gone, unless changed here or kept.
		if (!t) return o && (kept.has(id) || !same(o, b)) ? o : null
		// Changed over there and deleted here: the change wins, as in sync's merge.
		if (!o) return t
		if (same(o, b)) return t
		return mergeDrawings({ version: 1, elements: [b] }, { version: 1, elements: [o] }, { version: 1, elements: [t] }).drawing.elements[0] ?? o
	}

	const [primary, secondary] = options.order === 'incoming' ? [change.order, list] : [list, change.order]
	return interleaved(primary, secondary, decide)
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
		let at = -1
		for (let i = index - 1; i >= 0 && at === -1; i--) {
			const before = secondary[i].id
			at = result.findIndex((x) => x.id === before)
		}
		result.splice(at + 1, 0, out)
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
 * @param holding - what's in hand: the ids the gesture is changing (`pinned`), and the text being typed in
 * @returns what's shown and the two undo steps, changed; the same `held` when no element differs
 * @remarks Changes `history` in place.
 */
export function takeRemote(
	held: HeldForRemote,
	history: History<DrawingElement[]>,
	saved: readonly DrawingElement[],
	incoming: readonly DrawingElement[],
	holding: { pinned: ReadonlySet<string>; editing: string | null }
): HeldForRemote {
	const change = remoteChange(saved, incoming)
	if (!change) return held
	history.map((step) => rebased(step, change, { order: 'list' }))
	const kept = new Set(holding.editing ? [holding.editing] : [])
	const gestureBefore = held.gestureBefore && rebased(held.gestureBefore, change, { order: 'incoming', pinned: holding.pinned })
	// → GOTCHA: a gesture that hasn't changed anything yet (a handle pressed, not dragged) shows its start
	//   itself, and must still: it ends with a save only when what's shown is no longer its start.
	const unchanged = held.elements === held.gestureBefore && !kept.size
	return {
		elements: unchanged ? gestureBefore! : rebased(held.elements, change, { order: 'incoming', pinned: holding.pinned, kept }),
		gestureBefore,
		editBefore: held.editBefore && rebased(held.editBefore, change, { order: 'list' })
	}
}

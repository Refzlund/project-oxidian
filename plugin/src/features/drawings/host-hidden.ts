import { selectableIds as selectableAnywhere } from './edit'
import type { DrawingElement } from './model'

/*
	──────────────────────────────
	   Elements the host hides
	──────────────────────────────
	What the editor (`Drawing.svelte`) does with `DrawingHost.hides`: the elements it shows (and so picks and
	boxes with a marquee), selects and erases are only those the host doesn't hide, and a selection loses what
	becomes hidden. Pure, so the rules are tested without the editor; the editor filters what it shows itself,
	beside the collapsed mind-map ideas it also leaves out.
*/

/** A host's test for a hidden element (`DrawingHost.hides`); missing, nothing is hidden. */
export type HidesElement = ((el: DrawingElement) => boolean) | undefined

/** The elements the host doesn't hide, in their order; the same list when it hides nothing (or has no test). */
function notHidden<T extends DrawingElement>(elements: readonly T[], hides: HidesElement): readonly T[] {
	if (!hides) return elements
	const shown = elements.filter((el) => !hides(el))
	return shown.length === elements.length ? elements : shown
}

/**
 * The ids of the elements *Select all* and the host's `select` may choose: those the host doesn't hide, and of
 * those what *Select all* selects anywhere (`edit.ts` `selectableIds`: never a comment pin).
 * @param ids - the ids asked for; all the elements' when missing (*Select all*)
 */
export function selectableIds(elements: readonly DrawingElement[], hides: HidesElement, ids?: readonly string[]): Set<string> {
	const allowed = selectableAnywhere(notHidden(elements, hides))
	if (!ids) return allowed
	return new Set(ids.filter((id) => allowed.has(id)))
}

/**
 * A selection without what the host hides now: the same set when nothing in it is hidden, so keeping a
 * selection up to date changes nothing (and wakes nothing) until something in it is hidden.
 */
export function withoutHidden(selected: Set<string>, elements: readonly DrawingElement[], hides: HidesElement): Set<string> {
	if (!hides || !selected.size) return selected
	const hidden = elements.filter((el) => selected.has(el.id) && hides(el))
	if (!hidden.length) return selected
	const gone = new Set(hidden.map((el) => el.id))
	return new Set([...selected].filter((id) => !gone.has(id)))
}

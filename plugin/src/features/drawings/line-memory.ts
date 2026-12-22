import type { DrawingElement, PathElement } from './model'

/*
	──────────────────────────────
	   The last line's look, kept
	──────────────────────────────
	A new line or arrow takes the look of the last one made or restyled (its colour, width, dashes, edges, ends,
	route, label style…), so a diagram's arrows come out alike without restyling each. Lines and arrows
	are remembered apart: an arrow's ends aren't a plain line's.

	→ NOTE: kept in the app's local storage, so it lasts across drawings and restarts on this device;
	  it isn't synced (a look is a habit of the hand, not part of any note).
*/

/** The fields that make a line's look (not where it is, what it's attached to, or its label's text). */
export const lineLookKeys = ['stroke', 'strokeWidth', 'strokeStyle', 'strokeEdges', 'flow', 'opacity', 'route', 'avoid', 'jump', 'startHead', 'endHead', 'labelStyle', 'labelFill', 'fontSize', 'textColor'] as const

/** A line's look: some of `lineLookKeys`, as a line holds them (a missing one is that field's default). */
export type LineLook = Partial<Pick<PathElement, (typeof lineLookKeys)[number]>>

/** What's remembered, by kind of line. */
export type LineLooks = Partial<Record<'line' | 'arrow', LineLook>>

/** The look of a line or arrow: the look fields it has. */
export function lineLookOf(el: PathElement): LineLook {
	const look: Record<string, unknown> = {}
	for (const key of lineLookKeys) if (el[key] !== undefined) look[key] = el[key]
	return look as LineLook
}

/** Whether two looks are the same, field by field. */
function sameLook(a: LineLook, b: LineLook): boolean {
	return lineLookKeys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
}

/**
 * The line or arrow made or restyled in a change from `before` to `after`. Lines only moved (or re-routed
 * as their shapes moved) don't count. One new line counts; several new ones (a pasted or inserted diagram)
 * teach nothing. Several restyled count when they all look alike (one restyle of several selected). A closed
 * line (a polygon) never counts: it has no ends or route, and the next line drawn isn't one. Null otherwise.
 */
export function touchedLine(before: readonly DrawingElement[], after: readonly DrawingElement[]): PathElement | null {
	const old = new Map(before.map((el) => [el.id, el]))
	const found: PathElement[] = []
	let made = 0
	for (const el of after) {
		if ((el.type !== 'line' && el.type !== 'arrow') || el.closed) continue
		const was = old.get(el.id)
		if (was === el) continue
		if (!was || was.type !== el.type || !sameLook(lineLookOf(was as PathElement), lineLookOf(el as PathElement))) found.push(el as PathElement)
		if (!was) made++
	}
	const last = found.at(-1)
	if (!last || (made > 0 && found.length > 1)) return null
	return found.every((el) => el.type === last.type && sameLook(lineLookOf(el), lineLookOf(last))) ? last : null
}

/** The local-storage key the looks are kept under. */
const storageKey = 'oxidian-drawing-line-looks'

/** The remembered looks; none when nothing was kept (or what's kept can't be read). */
export function loadLineLooks(storage: Pick<Storage, 'getItem'> | undefined): LineLooks {
	const raw = storage?.getItem(storageKey)
	if (!raw) return {}
	try {
		const data = JSON.parse(raw) as unknown
		if (!data || typeof data !== 'object') return {}
		const out: LineLooks = {}
		for (const kind of ['line', 'arrow'] as const) {
			const look = (data as Record<string, unknown>)[kind]
			if (look && typeof look === 'object') out[kind] = pickLook(look as Record<string, unknown>)
		}
		return out
	} catch {
		// (Recovered: a kept value that isn't JSON is as if nothing were kept; the next line made replaces it.)
		return {}
	}
}

/** Keeps `looks` for the next time. */
export function saveLineLooks(storage: Pick<Storage, 'setItem'> | undefined, looks: LineLooks): void {
	storage?.setItem(storageKey, JSON.stringify(looks))
}

/** Only the look fields of a stored object (anything else a file or older version put there is dropped). */
function pickLook(raw: Record<string, unknown>): LineLook {
	const look: Record<string, unknown> = {}
	for (const key of lineLookKeys) if (raw[key] !== undefined) look[key] = raw[key]
	return look as LineLook
}

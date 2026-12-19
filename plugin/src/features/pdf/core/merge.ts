import { applyRemaps, remapConflict, remapCrops, type RemapConflict } from './remap'
import type { Annotation, Companion, CompanionHeader, PageRemap } from './types'

/*
	──────────────────────────────
	   Merging two companion notes
	──────────────────────────────
	Three-way merge of two edited copies of a companion block against the version both started from, element by
	element and field by field, as `mergeDrawings` (`@oxidian/drawing/merge`) merges drawings, so two edits of
	one block's JSON aren't merged line by line. The open PDF merges its note this way (`store/outside.ts`), and
	so does sync, for a note no editor holds (`note-merge.ts`). Two devices' changes to one note's document
	still meet in Yjs first, merged letter by letter (`note-merge.ts`'s GOTCHA).

	→ KEY: before comparing anything, base, ours and theirs are all brought forward to the merged page
	  numbering through the recorded remaps. Only then are fields compared, with `page`, `map` and `unplaced`
	  as ONE field, so one side's page never pairs with the other side's map, and a move made on a phone in the
	  old numbering isn't mistaken for a conflict with the desktop's renumbering.
	→ KEY: an annotation whose page a remap deleted isn't dropped: it goes to `unplaced` (`page-deleted`), and
	  the ones that got there in this merge are returned so the view can say so.
	→ KEY: two remaps from the same version (two page tools at once) aren't merged at all: the result is `ours`
	  unchanged with `remapConflict` set, and the caller keeps the side whose PDF sync kept (`remapWinner`) and
	  writes the other to a conflict copy.
*/

/** What a merge gives back. */
export interface AnnotationMergeResult {
	/** The merged companion (just `ours` when `remapConflict` is set). */
	companion: Companion
	/** Ids where both sides' changes couldn't all be kept: `ours` won the fields both changed differently. */
	conflicts: string[]
	/** Annotations that became *Couldn't place* in this merge (also in `companion.unplaced`). */
	unplaced: Annotation[]
	/** Ids left in an older numbering because a remap between is missing: shown where they were, for a look. */
	stale: string[]
	/** Set when both sides renumbered pages from the same version; nothing was merged. */
	remapConflict?: RemapConflict
}

/** The one key `page`, `map` and `unplaced` are merged under. */
const placeKey = '\u0000place'

/** Whether a value is a plain JSON object (not an array or null). */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** A value as JSON with object keys sorted, so the order fields happen to be in never counts as a change. */
export const canonical = (value: unknown): string =>
	JSON.stringify(value, (_key, v: unknown) =>
		isRecord(v)
			? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
			: v
	)

/** Whether two values are the same JSON, whatever order their fields are in. */
export const sameJson = (a: unknown, b: unknown) => canonical(a) === canonical(b)

/**
 * Three-way merge of one object's fields: each takes the side that changed it; a field both sides changed
 * differently takes `ours` and counts as a conflict.
 * @param nested - fields whose objects are merged key by key in turn (one level deep)
 */
function mergeFields(base: Record<string, unknown>, ours: Record<string, unknown>, theirs: Record<string, unknown>, nested: ReadonlySet<string> = new Set()): { value: Record<string, unknown>; conflict: boolean } {
	const value: Record<string, unknown> = {}
	let conflict = false
	for (const key of new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])) {
		const b = base[key]
		const o = ours[key]
		const t = theirs[key]
		let merged: unknown
		if (sameJson(o, t)) merged = o
		else if (sameJson(o, b)) merged = t
		else if (sameJson(t, b)) merged = o
		else if (nested.has(key) && isRecord(b) && isRecord(o) && isRecord(t)) {
			const inner = mergeFields(b, o, t)
			merged = inner.value
			conflict ||= inner.conflict
		} else {
			merged = o
			conflict = true
		}
		if (merged !== undefined) value[key] = merged
	}
	return { value, conflict }
}

/** An annotation with `page`, `map` and `unplaced` folded into one field. */
function folded(annotation: Annotation): Record<string, unknown> {
	const { page, map, unplaced, ...rest } = annotation
	return { ...rest, [placeKey]: [page, map, unplaced ?? null] }
}

/** The annotation back from its folded form. */
function unfolded(record: Record<string, unknown>): Annotation {
	const { [placeKey]: place, id, type, ...rest } = record
	const [page, map, unplaced] = place as [number, number, string | null]
	return { id, type, page, map, ...rest, ...(unplaced ? { unplaced } : {}) } as Annotation
}

/** One side's annotations, placed and unplaced, in its own order, brought forward to `pageMap`. */
function forwarded(companion: Companion, remaps: readonly PageRemap[], pageMap: number): Annotation[] {
	const out: Annotation[] = []
	for (const annotation of companion.annotations) {
		const outcome = applyRemaps(annotation, remaps, pageMap)
		out.push(outcome.status === 'page-deleted' ? { ...annotation, unplaced: 'page-deleted' } : outcome.annotation)
	}
	return [...out, ...(companion.unplaced ?? [])]
}

/** Every remap either side recorded, each once, in numbering order. */
function unionRemaps(ours: readonly PageRemap[], theirs: readonly PageRemap[]): PageRemap[] {
	const ids = new Set(ours.map((r) => r.id))
	return [...ours, ...theirs.filter((r) => !ids.has(r.id))].sort((a, b) => a.from - b.from)
}

/** The merged header: remaps united, numbering the newest, crops followed into it, other fields field by field. */
function mergeHeaders(base: CompanionHeader, ours: CompanionHeader, theirs: CompanionHeader): CompanionHeader {
	const remaps = unionRemaps(ours.remaps, theirs.remaps)
	const pageMap = Math.max(ours.pageMap, theirs.pageMap)
	const rest = (header: CompanionHeader) => {
		const { remaps: _remaps, pageMap: _pageMap, crops, ...fields } = header
		const moved = remapCrops(crops, remaps, header.pageMap, pageMap)
		return moved ? { ...fields, crops: moved } : fields
	}
	const { value } = mergeFields(rest(base), rest(ours), rest(theirs), new Set(['crops']))
	return { ...value, version: (value.version ?? 1) as 1, pageMap, remaps }
}

/** Broken lines: ours, plus lines theirs added (a line either side removed stays removed). */
function mergeBroken(base: readonly string[], ours: readonly string[], theirs: readonly string[]): string[] {
	const known = new Set([...base, ...ours])
	return [...ours, ...theirs.filter((line) => !known.has(line))]
}

/**
 * Three-way merge of two edited copies of a companion block.
 * - Changed on one side only: that side's version. Changed on both: field by field; a field both changed
 *   differently takes `ours` and is reported in `conflicts`.
 * - Deleted on one side and changed on the other: kept (the change wins), reported.
 * - Added on either side: kept; order follows `ours`, with their additions after what they followed there.
 * @param base - the version both started from (an empty companion when there was none)
 */
export function mergeAnnotations(base: Companion, ours: Companion, theirs: Companion): AnnotationMergeResult {
	const conflict = remapConflict(base.header, ours.header, theirs.header)
	if (conflict) return { companion: ours, conflicts: [], unplaced: [], stale: [], remapConflict: conflict }

	const header = mergeHeaders(base.header, ours.header, theirs.header)
	const baseList = forwarded(base, header.remaps, header.pageMap)
	const oursList = forwarded(ours, header.remaps, header.pageMap)
	const theirsList = forwarded(theirs, header.remaps, header.pageMap)
	const baseById = new Map(baseList.map((a) => [a.id, a]))
	const oursById = new Map(oursList.map((a) => [a.id, a]))
	const theirsById = new Map(theirsList.map((a) => [a.id, a]))
	const conflicts: string[] = []
	const result: Annotation[] = []

	for (const o of oursList) {
		const b = baseById.get(o.id)
		const t = theirsById.get(o.id)
		if (!b) {
			// Added by us (or by both under one id: ours wins).
			result.push(o)
			if (t && !sameJson(t, o)) conflicts.push(o.id)
		} else if (!t) {
			// They deleted it: gone, unless we changed it.
			if (sameJson(o, b)) continue
			result.push(o)
			conflicts.push(o.id)
		} else {
			const merged = mergeFields(folded(b), folded(o), folded(t))
			if (merged.conflict) conflicts.push(o.id)
			result.push(unfolded(merged.value))
		}
	}

	// What we deleted and they changed comes back; what they added goes after what it followed in theirs.
	theirsList.forEach((t, index) => {
		if (oursById.has(t.id)) return
		const b = baseById.get(t.id)
		if (b && sameJson(b, t)) return
		if (b) conflicts.push(t.id)
		let at = -1
		for (let i = index - 1; i >= 0 && at === -1; i--) at = result.findIndex((a) => a.id === theirsList[i].id)
		result.splice(at + 1, 0, t)
	})

	const wasUnplaced = new Set((ours.unplaced ?? []).map((a) => a.id))
	const annotations = result.filter((a) => !a.unplaced)
	const unplaced = result.filter((a) => a.unplaced)
	return {
		companion: { header, annotations, unplaced, broken: mergeBroken(base.broken, ours.broken, theirs.broken) },
		conflicts,
		unplaced: unplaced.filter((a) => !wasUnplaced.has(a.id)),
		stale: annotations.filter((a) => a.map !== header.pageMap).map((a) => a.id)
	}
}

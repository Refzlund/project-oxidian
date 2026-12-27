/*
	──────────────────────────────
	   A note's file, as this device saw it
	──────────────────────────────
	Obsidian tells every pane of a note of every write of its file, the saves of the note's other panes too. Bound live, all
	that a pane saves or takes in is in the note, and so in the other panes: a pane takes only what somebody else wrote there,
	and no other pane has taken in, for an edit.

	→ GOTCHA: told by what each pane last knew itself, a save of one pane that landed late was an edit from outside to the
	  other: what had been taken out since came back, and what had been put back went, for everybody. So did a program's
	  edit that one pane read later than the other: taken in once more, it brought back what had been taken out since.
	→ KEY: whatever the file holds that isn't in the note is a change from the last text of it that is (`inNote`). Told from the
	  last text a pane has read, what it hadn't put into the note yet was lost as another pane read the next one.
	→ KEY: what a read gave may be old by the time it is made use of, as another pane went on meanwhile. So a pane that
	  finds `turnsOf` changed since it began to read reads again.
	→ NOTE: kept by the note's awareness, which all its panes on this device share. It follows a rename, and may stay longer
	  than the views that ask here (a Markdown pane has it too): the first view after them begins anew (`boundHere`).
*/

/** What this device knows of a note's file. */
interface Seen {
	/** The views bound to the note that ask here, or that have its last save to make still; and as of which of `turns` each knows the file. */
	views: Map<object, number>
	/** What a pane is just saving into it, by its view. */
	saving: Map<object, string>
	/** Its last text that is in the note: a pane saved it, or took it in. */
	inNote: string
	/** How often `inNote` was set. */
	turns: number
}
const diskSeen = new WeakMap<object, Seen>()

/**
 * `view` is bound live to the note whose awareness `awareness` is.
 * @param own - the file's text as the view loaded it
 * @returns whether the note has that. If not, the view has to read the file: no other pane may be able to take it in
 */
export function boundHere(awareness: object, view: object, own: string): boolean {
	const seen = diskSeen.get(awareness)
	if (!seen?.views.size) diskSeen.set(awareness, { views: new Map([[view, 0]]), saving: seen?.saving ?? new Map(), inNote: own, turns: 0 })
	else seen.views.set(view, seen.inNote === own ? seen.turns : -1)
	return hasHere(awareness, own)
}

/** `view` isn't bound to it any more, and has nothing of it to save. */
export function letGoHere(awareness: object, view: object): void {
	diskSeen.get(awareness)?.views.delete(view)
}

/**
 * A pane of the note is about to save `text`: a read of it is that save.
 * → KEY: `endSaving` follows, whatever came of it: left marked, that text put there later by somebody else would pass unseen.
 */
export function savingHere(awareness: object, view: object, text: string): void {
	diskSeen.get(awareness)?.saving.set(view, text)
}

/** `view`'s save is over, or failed. */
export function endSaving(awareness: object, view: object): void {
	diskSeen.get(awareness)?.saving.delete(view)
}

/** The note has the file's text `text`: `view` saved it, put it into the note, or found it there. */
export function tookHere(awareness: object, view: object, text: string): void {
	const seen = diskSeen.get(awareness)
	if (!seen) return
	if (seen.inNote !== text) seen.turns++
	seen.inNote = text
	if (seen.views.has(view)) seen.views.set(view, seen.turns)
}

/** Whether another pane has saved or taken in anything since `view` last knew what the file holds. */
export function newerHere(awareness: object, view: object): boolean {
	const seen = diskSeen.get(awareness)
	return !!seen?.views.has(view) && seen.views.get(view) !== seen.turns
}

/**
 * What the file held once it held `before` again, which `view` has just written over: another pane has taken that in, and
 * nobody that it went. Null where there was nothing such.
 */
export function missedHere(awareness: object, view: object, before: string, text: string): string | null {
	const inNote = diskSeen.get(awareness)?.inNote
	return inNote !== undefined && newerHere(awareness, view) && inNote !== before && inNote !== text ? inNote : null
}

/** Whether the file's text `text` is in the note already, though a pane may not have read it yet, or it is just being saved. */
export function hasHere(awareness: object, text: string): boolean {
	const seen = diskSeen.get(awareness)
	return !!seen && (seen.inNote === text || [...seen.saving.values()].includes(text))
}

/** The file's last text that is in the note, whichever pane saved it or took it in. None where no view of the note asks here. */
export const lastHere = (awareness: object): string | undefined => diskSeen.get(awareness)?.inNote

/** Another number than before: a pane of the note has saved, or taken something in. */
export const turnsOf = (awareness: object): number => diskSeen.get(awareness)?.turns ?? 0

/**
 * The text that the note's file changed from, read as `text` (`#diskChange` of the views): the last one the note has. `text`
 * itself where the note has it already. An outside edit that puts back an earlier text is a change from the last one, never
 * taken for that earlier save.
 * @param own - this view's own last text of the file, for a note that isn't known here
 */
export const changedFrom = (awareness: object, text: string, own: string): string => (hasHere(awareness, text) ? text : (diskSeen.get(awareness)?.inNote ?? own))

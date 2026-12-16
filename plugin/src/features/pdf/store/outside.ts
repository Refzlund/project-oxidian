import { mergeAnnotations } from '../core/merge'
import { remapWinner } from '../core/remap'
import type { Annotation, Companion } from '../core/types'

/*
	──────────────────────────────
	  The companion changed on disk
	──────────────────────────────
	What the open PDF does when its companion note changes elsewhere (sync, another pane, a hand edit), as the
	drawing view does (`drawings/view.ts` `onModify`): with no unsaved changes here it takes the note as it is
	now; with some, the two are merged annotation by annotation (`core/merge.ts`) against the version both
	started from, and the merge is written back.

	→ KEY: when both sides renumbered pages from the same version (two page tools at once), nothing is merged:
	  the side whose PDF this device has stays the note, and the other side goes to a conflict copy beside it
	  (design → When the PDF and its note disagree). When neither side's PDF is here yet, the note on disk
	  stands and ours goes to the copy: this device never overwrites another's renumbering without its PDF.
*/

/** What to do after the companion changed on disk. */
export interface OutsideChange {
	/** The companion to show now. */
	companion: Companion
	/** It differs from the note on disk (our unsaved changes merged in, or kept over theirs): write it. */
	write: boolean
	/** Ids changed on both sides: ours won the fields both changed. */
	conflicts: string[]
	/** Annotations that became *Couldn't place* in this merge. */
	unplaced: Annotation[]
	/** Two renumberings at once: the side NOT kept, for a conflict copy; null without one. */
	conflictCopy: Companion | null
}

/**
 * Decides what the companion is after it changed on disk.
 * @param base - the companion as last read from or written to disk (empty when there was no note)
 * @param ours - the companion now shown, with any unsaved changes
 * @param theirs - the companion now on disk
 * @param pending - whether `ours` has changes not yet written
 * @param pdfSha256 - the local PDF's SHA-256, or null when unknown (a placeholder, or not worked out)
 */
export function outsideChange(base: Companion, ours: Companion, theirs: Companion, pending: boolean, pdfSha256: string | null): OutsideChange {
	if (!pending) return { companion: theirs, write: false, conflicts: [], unplaced: [], conflictCopy: null }
	const merged = mergeAnnotations(base, ours, theirs)
	if (!merged.remapConflict) return { companion: merged.companion, write: true, conflicts: merged.conflicts, unplaced: merged.unplaced, conflictCopy: null }
	const keepOurs = remapWinner(merged.remapConflict, pdfSha256) === 'ours'
	return keepOurs
		? { companion: ours, write: true, conflicts: [], unplaced: [], conflictCopy: theirs }
		: { companion: theirs, write: false, conflicts: [], unplaced: [], conflictCopy: ours }
}

/**
 * Where a conflict copy of a companion note goes: beside it, named so it is NOT a companion note (it shows
 * in the file explorer, where the person can compare and delete it).
 * @param companionPath - `Papers/Paper.pdf.annotations.md`
 * @param stamp - what tells copies apart (`2026-12-12 1405`)
 * @example conflictCopyPath('P/Paper.pdf.annotations.md', '2026-12-12 1405') // 'P/Paper.pdf.annotations (conflict 2026-12-12 1405).md'
 */
export function conflictCopyPath(companionPath: string, stamp: string): string {
	return companionPath.replace(/\.md$/i, '') + ` (conflict ${stamp}).md`
}

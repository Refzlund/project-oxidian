import { merge3 } from '@oxidian/content'
import { companionBlock, companionTextSection, findFencedBlocks, hasOtherVersions, parseCompanion, textSectionPattern } from './companion'
import { mergeAnnotations } from './merge'
import type { Companion } from './types'

/*
	──────────────────────────────
	  Sync's merge of a companion note
	──────────────────────────────
	A companion note (a main note or one of its parts) that changed on this disk and in sync's document at once,
	with no editor holding it, is merged by sync (`features/sync` `merges`). Line by line, annotations the two
	sides added or changed on neighbouring lines of the block clash, and one side goes to a conflict copy. So the PDF feature registers
	this merge for companion notes: the block annotation by annotation, as the open PDF merges it
	(`core/merge.ts`), and the rest of the note line by line, as sync would.

	→ KEY: a pure function of the three texts: no store, no file read. What it can't decide alone, it returns
	  null for, and sync falls back to its line merge (a conflict copy when lines clash): a side with no closed
	  `oxidian-pdf` block (a placeholder is its frontmatter alone), two renumberings of the pages at once
	  (the open PDF keeps the side whose PDF this device has, which needs the PDF; a part note, which keeps no
	  remaps, shows them as its numbering moved on in both), a clash in the rest of the note, or the block or
	  text section moved by hand to two different places.
	→ KEY: a note only one side changed is that side's text exactly, not written again.
	→ KEY: the companion is the note's FIRST `oxidian-pdf` block, as the store reads it. A later one (the store's
	  write into a placeholder, put below the server's text when it came down) is the person's text here, merged
	  line by line and kept as it is.
	→ KEY: the disk is `ours`: a field both sides changed differently keeps this device's value, as the open
	  PDF keeps its unsaved one.
	→ NOTE: the text section is written again from the merged annotations, never merged: it is generated.
	→ GOTCHA: sync asks this only in its own three-way merge: this disk's change against what its document holds.
	  Changes that both reach the document (two devices' edits to it) are merged there by Yjs, and never come
	  here: two edits of one annotation leave both its lines, whole, and the first is shown (`companion.ts`).
	  Only letters put into the line itself (typed in the note open as text, or by the server restoring an earlier
	  version, or by an older Oxidian) can still leave one that no longer reads (then kept as a broken line).
*/

/** Where the block stands in a note's rest while the rest is merged: a line no note holds (NUL can't be typed). */
const blockMark = '\u0000oxidian-pdf-block\u0000'
/** Where the text section stands in a note's rest while the rest is merged. */
const sectionMark = '\u0000oxidian-pdf-text\u0000'

/** One side of the merge: its companion, and the note's text around the block. */
interface Side {
	companion: Companion
	/** Its block's content, between the fences. */
	source: string
	/** The note with its block and the text section after it each replaced by their mark. */
	rest: string
}

/**
 * Takes a companion note apart, as `writeCompanionNote` finds the parts it writes: the first `oxidian-pdf` block,
 * and the first text section after it.
 * @returns null when the note has no closed block (a placeholder, a block cut short) or holds a mark already
 */
function sideOf(text: string): Side | null {
	if (text.includes('\u0000')) return null
	const block = findFencedBlocks(text)[0]
	if (!block?.closed) return null
	const after = text.slice(block.to).replace(textSectionPattern, () => sectionMark)
	return { companion: parseCompanion(block.source), source: block.source, rest: text.slice(0, block.from) + blockMark + after }
}

/**
 * Whether a part note was renumbered on both sides since the base. A part keeps no remaps of its own (the main note
 * does: `layoutCompanion`), so `mergeAnnotations` can't see two page tools at once in one; its numbering version
 * (`pageMap`) moving on in both is the sign. Merged anyway, each annotation's page would be this device's while
 * the main note, which gives null for the same two tools, keeps the other device's.
 */
function bothRenumbered(base: Companion, disk: Companion, doc: Companion): boolean {
	const isPart = [base, disk, doc].some((c) => c.header.part !== undefined)
	return isPart && disk.header.pageMap > base.header.pageMap && doc.header.pageMap > base.header.pageMap
}

/** Whether a side holds another version of an annotation (`hasOtherVersions`) that the base has none of. */
function addsVersions(base: Side, side: Side): boolean {
	const withOthers = ({ companion }: Side) => [...companion.annotations, ...(companion.unplaced ?? [])].filter(hasOtherVersions).map((annotation) => annotation.id)
	const before = new Set(withOthers(base))
	return withOthers(side).some((id) => !before.has(id))
}

/** How many times `mark` occurs in `text`. */
const occurrences = (text: string, mark: string) => text.split(mark).length - 1

/**
 * Merges a companion note three ways for sync: its annotations one by one (`mergeAnnotations`, the disk as
 * `ours`), the rest of the note line by line (`merge3`), and the text section written again from the result.
 * @param base - the text both sides started from
 * @param disk - what this device's disk holds now
 * @param doc - what sync's document holds now (the server's changes)
 * @returns the merged note; null when it can't merge alone (see the banner), so sync merges line by line
 * @example companionNoteMerge(base, diskWithH3, docWithH4) // the note with both h3 and h4 in its block
 */
export function companionNoteMerge(base: string, disk: string, doc: string): string | null {
	// Only one side changed (or both alike): that side as it is, never written again in the store's form.
	if (disk === base || disk === doc) return doc
	if (doc === base) return disk

	const sides = [sideOf(base), sideOf(disk), sideOf(doc)]
	if (sides.some((side) => !side)) return null
	const [b, d, s] = sides as Side[]
	if (bothRenumbered(b.companion, d.companion, s.companion)) return null

	// Another version of an annotation that only the disk has (a line pasted by hand): line by line, it's kept.
	if (addsVersions(b, d)) return null

	const merged = mergeAnnotations(b.companion, d.companion, s.companion)
	if (merged.remapConflict) return null
	const rest = merge3(b.rest, d.rest, s.rest)
	if (!('text' in rest)) return null

	// Each side holds one block, but two sides that moved it to different places each add it there: not a note this
	// merge can put back together.
	const text = rest.text
	if (occurrences(text, blockMark) !== 1 || occurrences(text, sectionMark) > 1) return null
	return text.replace(blockMark, () => companionBlock(merged.companion, s.source)).replace(sectionMark, () => companionTextSection(merged.companion))
}

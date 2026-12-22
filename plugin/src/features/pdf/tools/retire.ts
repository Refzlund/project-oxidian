/*
	──────────────────────────────
	  May the original go to the trash?
	──────────────────────────────
	Merge and split can trash the originals once their pages are in the new files. That is only safe
	when nothing is left behind: every page is in a new file, and the original's companion note holds
	nothing but what the new notes carry (`companionForPages`: each annotation it can place on the PDF's
	current pages, and crops). Comment threads, text the person wrote in the note, properties of their
	own, annotations that couldn't be placed, read or brought forward to the current pages, and remaps
	set aside unread stay only in the old note, so such an original is refused rather than trashed.
*/

import { hasOtherVersions, holdsOwnText, readCompanionNote, unreadRemapsKey } from '../core/companion'
import { applyRemaps } from '../core/remap'
import type { CompanionHeader, PageNumber } from '../core/types'
import type { PageMap } from './map'
import { pageListText } from './naming'

/** Old pages (from 1) that no new file holds. */
export function uncoveredPages(map: PageMap): PageNumber[] {
	return map.flatMap((page, i) => (page === null ? [i + 1] : []))
}

/**
 * One map from several maps of the same PDF's pages (merged more than once, or split into parts): each
 * page goes where its first appearance went.
 *
 * @param pages - the PDF's page count: the map's length, so a page no map has stays uncovered
 * @example firstCover([[1, null], [null, 5]], 2) // [1, 5]
 */
export function firstCover(maps: readonly PageMap[], pages: number): PageMap {
	return Array.from({ length: pages }, (_, i) => maps.find((map) => map[i] != null)?.[i] ?? null)
}

/**
 * Whether a companion note holds anything the new files' notes won't get: anything outside its
 * properties (only `oxidian-pdf`), its annotations block and its text section; annotations in the block
 * that couldn't be placed or read, or that its remaps can't bring to the current pages (another
 * device's newer numbering, a gap in the remaps); or remaps set aside unread.
 *
 * @param mainHeader - for a part of a note split by pages, the main note's header: its remaps bring the
 *   part's annotations forward
 */
export function noteKeepsMore(text: string, mainHeader?: CompanionHeader): boolean {
	const { companion } = readCompanionNote(text)
	const header = mainHeader ?? companion.header
	if (companion.unplaced?.length || companion.broken.length || unreadRemapsKey in companion.header) return true
	if (companion.annotations.some((annotation) => applyRemaps(annotation, header.remaps, header.pageMap).status !== 'placed')) return true
	return holdsOwnText(text)
}

/**
 * The pages (as they are now) of annotations a companion note holds more than one version of, of which the new files'
 * notes get the one shown.
 * @param mainHeader - as for `noteKeepsMore`
 */
function pagesOfTwoVersions(text: string, mainHeader?: CompanionHeader): PageNumber[] {
	const { companion } = readCompanionNote(text)
	const header = mainHeader ?? companion.header
	return companion.annotations.filter(hasOtherVersions).map((annotation) => applyRemaps(annotation, header.remaps, header.pageMap).annotation.page)
}

/**
 * Why an original can't go to the trash, one sentence per reason; empty when it may.
 *
 * @param map - each of its pages' number in the new files (null: in none of them)
 * @param noteText - its companion note's text, or null when it has none
 * @param partTexts - the texts of its note's parts, when the note is split by pages (`core/companion-parts.ts`)
 */
export function retireBlockers(name: string, map: PageMap, noteText: string | null, partTexts: readonly string[] = []): string[] {
	const out: string[] = []
	const missing = uncoveredPages(map)
	if (missing.length) out.push(`${name} can’t go to the trash: ${missing.length === 1 ? 'page' : 'pages'} ${pageListText(missing)} ${missing.length === 1 ? 'isn’t' : 'aren’t'} in the new files.`)
	const mainHeader = noteText === null ? undefined : readCompanionNote(noteText).companion.header
	if ((noteText !== null && noteKeepsMore(noteText)) || partTexts.some((text) => noteKeepsMore(text, mainHeader))) {
		out.push(`${name} can’t go to the trash: its annotations note holds comments, text or annotations the new notes wouldn’t get.`)
	}
	const inTwo = [...(noteText === null ? [] : pagesOfTwoVersions(noteText)), ...partTexts.flatMap((text) => pagesOfTwoVersions(text, mainHeader))]
	const twice = [...new Set(inTwo)].sort((a, b) => a - b)
	if (twice.length) {
		out.push(`${name} can’t go to the trash: its annotations note holds two versions of an annotation on ${twice.length === 1 ? 'page' : 'pages'} ${pageListText(twice)}, and the new notes would only get the one shown. Changing that annotation drops the other.`)
	}
	return out
}

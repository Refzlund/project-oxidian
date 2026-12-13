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

import { frontmatterEnd } from '@oxidian/drawing/format'
import { companionProperty, companionTextEnd, companionTextStart, readCompanionNote, unreadRemapsKey } from '../core/companion'
import { applyRemaps } from '../core/remap'
import type { PageNumber } from '../core/types'
import type { PageMap } from './map'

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
 */
export function noteKeepsMore(text: string): boolean {
	const { companion, block } = readCompanionNote(text)
	const { header } = companion
	if (companion.unplaced?.length || companion.broken.length || unreadRemapsKey in header) return true
	if (companion.annotations.some((annotation) => applyRemaps(annotation, header.remaps, header.pageMap).status !== 'placed')) return true

	const end = frontmatterEnd(text)
	// Only the companion's own property (and lines continuing it): any other is the person's.
	const properties = text.slice(0, end).replace(/\r?\n$/, '').split(/\r?\n/).slice(1, -1)
	if (properties.some((line) => line.trim() && !/^[ \t]/.test(line) && !line.startsWith(`${companionProperty}:`))) return true

	let rest = text.slice(end)
	if (block) rest = text.slice(end, block.from) + text.slice(block.to)
	const sectionStart = rest.indexOf(companionTextStart)
	const sectionEnd = rest.indexOf(companionTextEnd, sectionStart)
	if (sectionStart >= 0 && sectionEnd >= 0) rest = rest.slice(0, sectionStart) + rest.slice(sectionEnd + companionTextEnd.length)
	return rest.trim() !== ''
}

/** Pages as a reader says them: `4`, `4 and 6`, `2–5, 9 and 12`. */
export function pageListText(pages: readonly PageNumber[]): string {
	const runs: string[] = []
	for (let i = 0; i < pages.length; i++) {
		let last = i
		while (last + 1 < pages.length && pages[last + 1] === pages[last] + 1) last++
		runs.push(last > i ? `${pages[i]}–${pages[last]}` : `${pages[i]}`)
		i = last
	}
	return runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs.at(-1)}` : (runs[0] ?? '')
}

/**
 * Why an original can't go to the trash, one sentence per reason; empty when it may.
 *
 * @param map - each of its pages' number in the new files (null: in none of them)
 * @param noteText - its companion note's text, or null when it has none
 */
export function retireBlockers(name: string, map: PageMap, noteText: string | null): string[] {
	const out: string[] = []
	const missing = uncoveredPages(map)
	if (missing.length) out.push(`${name} can’t go to the trash: ${missing.length === 1 ? 'page' : 'pages'} ${pageListText(missing)} ${missing.length === 1 ? 'isn’t' : 'aren’t'} in the new files.`)
	if (noteText !== null && noteKeepsMore(noteText)) {
		out.push(`${name} can’t go to the trash: its annotations note holds comments, text or annotations the new notes wouldn’t get.`)
	}
	return out
}

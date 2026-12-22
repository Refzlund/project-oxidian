/*
	──────────────────────────────
	   What a lane changes, shown
	──────────────────────────────
	Turns a lane file's three texts (`LaneTexts`) into what the lanes view draws: lines added and removed, with a few
	unchanged ones around them.

	→ KEY: what the lane changed is measured from the text it was TAKEN from, not from the folder as it is now: the folder's
	  own later changes would otherwise read as if the lane took them back. On a conflict both sides are shown.
*/

import { matchLines, splitLines } from '@oxidian/content'
import type { LaneTexts } from '@oxidian/protocol'

/** One line of a shown change; `gap`: unchanged lines left out (`text` is how many). */
export interface DiffLine {
	kind: 'same' | 'added' | 'removed' | 'gap'
	text: string
}

/** One change to show, under a heading of its own. */
export interface DiffPart {
	title: string
	/** Null: too different to show line by line. */
	lines: DiffLine[] | null
}

/** Unchanged lines kept on each side of a change. */
const AROUND = 2
/** Lines drawn at most: past it the file is better opened. */
export const DIFF_LINES_MAX = 600

const withoutEnd = (line: string) => line.replace(/\r?\n$/, '')

/**
 * @description The lines between two texts, removed ones before the added ones that replace them, and long unchanged
 *   stretches folded into a gap.
 * @returns null when the texts are too different to compare cheaply
 */
export function diffLines(before: string, after: string): DiffLine[] | null {
	const a = splitLines(before)
	const b = splitLines(after)
	const matched = matchLines(a, b, 2000)
	if (!matched) return null
	const all: DiffLine[] = []
	let j = 0
	for (let i = 0; i <= a.length; i++) {
		const next = i < a.length ? matched[i] : b.length
		if (next === -1) {
			all.push({ kind: 'removed', text: withoutEnd(a[i]) })
			continue
		}
		while (j < next) all.push({ kind: 'added', text: withoutEnd(b[j++]) })
		if (i < a.length) {
			all.push({ kind: 'same', text: withoutEnd(a[i]) })
			j++
		}
	}
	return folded(all)
}

/** Leaves out unchanged lines further than `AROUND` from any change. */
function folded(lines: readonly DiffLine[]): DiffLine[] {
	const near = new Array<boolean>(lines.length).fill(false)
	lines.forEach((line, i) => {
		if (line.kind === 'same') return
		for (let k = Math.max(0, i - AROUND); k <= Math.min(lines.length - 1, i + AROUND); k++) near[k] = true
	})
	const out: DiffLine[] = []
	let skipped: DiffLine[] = []
	const gap = () => {
		// One line left out would take as much room as the line itself.
		if (skipped.length > 1) out.push({ kind: 'gap', text: String(skipped.length) })
		else out.push(...skipped)
		skipped = []
	}
	lines.forEach((line, i) => {
		if (!near[i]) return void skipped.push(line)
		gap()
		out.push(line)
	})
	gap()
	return out
}

/**
 * @description What to show for one file of a lane.
 * @param base - the folder the lane changes, for the headings
 * @param conflict - the folder changed too: its own side is shown as well
 * @returns nothing when there are no texts to show (a picture, a file kept whole)
 */
export function laneParts(texts: Omit<LaneTexts, 'version'>, base: string, conflict: boolean): DiffPart[] {
	const { taken, lane } = texts
	const now = texts.base
	if (taken === null && lane === null && now === null) return []
	// Made in the lane where the folder has a file of that name too: there is no text both came from.
	if (taken === null && now !== null) return [{ title: `The lane's, compared with what's in ${base}`, lines: capped(diffLines(now, lane ?? '')) }]
	const parts: DiffPart[] = [{ title: conflict ? 'What the lane changed' : '', lines: capped(diffLines(taken ?? '', lane ?? '')) }]
	if (conflict && now !== null) parts.push({ title: `What changed in ${base} meanwhile`, lines: capped(diffLines(taken ?? '', now)) })
	if (conflict && now === null) parts.push({ title: `It was deleted in ${base} meanwhile`, lines: [] })
	return parts
}

const capped = (lines: DiffLine[] | null) => (lines && lines.length > DIFF_LINES_MAX ? null : lines)

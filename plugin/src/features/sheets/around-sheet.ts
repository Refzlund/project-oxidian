/*
	──────────────────────────────
	       Around the sheet
	──────────────────────────────
	A spreadsheet note holds more than its sheet: its properties (frontmatter), prose written above or below the
	sheet, its comments section. Bound live, the view merges the sheet cell by cell when a text arrives while it has
	changes not sent yet (`SheetView.#takeIn`); this merges what is around the sheet, so a property edited on disk
	while the view holds its sends (`barrier.ts`) isn't dropped when the change it waits for arrives.

	→ KEY: properties merge key by key: each side's change to a property is kept unless both changed the same one
	  differently (theirs is kept, and ours named lost). Two properties added at the end on two sides are both kept.
	→ KEY: the rest merges line by line (`mergeLines`): a line either side deleted goes, and what each side wrote is
	  kept, theirs first, unless both replaced the same lines differently: then theirs is kept, and ours named lost.
	→ KEY: what is named lost is a line of ours left out where both replaced lines, counted there (one they wrote there
	  too isn't lost): the same edit made on both sides names nothing. A line we removed that they changed: their
	  change is kept, and the line named (`overruled`).
	→ KEY: the sheet block stands as one fixed line, the same on every side, so nothing merges into it; the values
	  section is left out, as the view writes it afresh from the sheet (`writeSheetNote`).
	→ KEY: lines are compared without their line breaks, and the result has theirs's: a program may have written all of
	  one side's anew with others, and each would be another line then, the sheet block's too.
*/

import { matchLines, splitLines } from '@oxidian/content'
import { plainBreaks, withBreaksOf } from '../../shared/line-breaks'
import { frontmatterEnd } from '../drawings/format'
import { findSheetBlocks, valuesSectionPattern } from './format'

/** What `mergeAroundSheet` made of the three texts. */
export interface AroundSheetMerge {
	/** `theirs`, with what ours changed around the sheet merged in; without a values section unless it is `theirs` whole. */
	text: string
	/** What of ours clashed with theirs and isn't in `text`, in words: `property tags`, or a line (trimmed). */
	lost: string[]
	/** Lines we removed that they changed, so their change was kept (trimmed). */
	overruled: string[]
}

/** The line the sheet block stands as while merging: the same on every side. */
const sheetMark = '\u0000oxidian-sheet-block\u0000'
/** The values section, with the line breaks before it. */
const valuesWithGap = new RegExp(`\\n*${valuesSectionPattern.source}`)

/** A note as merged around its sheet: its frontmatter (null: none), and the rest, the sheet block as `sheetMark`. */
interface Around {
	/** The frontmatter's opening line, its lines between, and its closing line, endings kept; null without one. */
	front: { open: string; body: string[]; close: string } | null
	rest: string
}

/** `text` split for merging (see `Around`), each line ending with `\n`: its first sheet block as one line, its values section left out. */
function around(text: string): Around {
	const block = findSheetBlocks(text)[0]
	const marked = plainBreaks(block ? text.slice(0, block.from) + sheetMark + text.slice(block.to) : text).replace(valuesWithGap, '')
	const end = frontmatterEnd(marked)
	if (!end) return { front: null, rest: marked }
	const lines = splitLines(marked.slice(0, end))
	return { front: { open: lines[0], body: lines.slice(1, -1), close: lines.at(-1)! }, rest: marked.slice(end) }
}

/**
 * A frontmatter's lines by property: each top-level key with the lines under it (indented, or list items), in order.
 * Lines before the first key go under `''`; a key met again gets `#2`, `#3`… so nothing is lost.
 */
function properties(body: readonly string[]): Map<string, string> {
	const out = new Map<string, string>()
	let key = ''
	for (const line of body) {
		const named = /^([^\s#:-][^:]*):/.exec(line)
		if (named) {
			key = named[1].trim()
			for (let n = 2; out.has(key); n++) key = `${named[1].trim()}#${n}`
		}
		out.set(key, (out.get(key) ?? '') + line)
	}
	return out
}

/** Three frontmatters' lines merged property by property (see the section note): theirs's order, ours's new ones after. */
function mergeProperties(base: readonly string[], ours: readonly string[], theirs: readonly string[], lost: string[]): string[] {
	const [was, mine, other] = [base, ours, theirs].map(properties)
	const out: string[] = []
	for (const key of new Set([...other.keys(), ...mine.keys()])) {
		const [b, m, t] = [was.get(key), mine.get(key), other.get(key)]
		const kept = m === b || t === m ? t : t === b ? m : (lost.push(key ? `property ${key.replace(/#\d+$/, '')}` : 'the lines before the first property'), t)
		if (kept !== undefined) out.push(kept)
	}
	return out
}

/**
 * Each side's lines written since `base`, by the base line they stand before (`base.length`: at the end): those of
 * the side's lines that match no base line (`match`), each put before the next base line the side kept. `pure` says,
 * per place, that the side deleted no base line there (they are inserted between lines it kept).
 */
function writtenBefore(base: readonly string[], side: readonly string[], match: Int32Array): { lines: Map<number, string[]>; pure: Set<number> } {
	const lines = new Map<number, string[]>()
	const pure = new Set<number>()
	let at = 0
	let previous = -1
	for (let i = 0; i <= base.length; i++) {
		if (i < base.length && match[i] < 0) continue
		const upTo = i < base.length ? match[i] : side.length
		if (upTo > at) lines.set(i, side.slice(at, upTo))
		if (i - previous === 1) pure.add(i)
		at = upTo + 1
		previous = i
	}
	return { lines, pure }
}

/**
 * Three texts merged line by line (see the section note): a base line goes where either side deleted it; what each
 * side wrote before a base line is kept, theirs first, but where both replaced lines there, differently: theirs, and
 * ours lost (`lost`: each of ours not written by them there too). A base line we removed that they replaced is gone,
 * their replacement kept: named in `overruled`. `null` when they differ too much to diff cheaply.
 */
function mergeLines(base: string, ours: string, theirs: string, lost: string[], overruled: string[]): string | null {
	const o = splitLines(base)
	const a = splitLines(ours)
	const b = splitLines(theirs)
	const ma = matchLines(o, a)
	const mb = matchLines(o, b)
	if (!ma || !mb) return null
	const mine = writtenBefore(o, a, ma)
	const other = writtenBefore(o, b, mb)
	const out: string[] = []
	for (let i = 0; i <= o.length; i++) {
		const [ours, theirs] = [mine.lines.get(i) ?? [], other.lines.get(i) ?? []]
		const same = ours.join('') === theirs.join('')
		// (Both replaced lines here, differently: a clash. Else what both wrote stays.)
		if (same || !ours.length) out.push(...theirs)
		else if (!theirs.length || mine.pure.has(i) || other.pure.has(i)) out.push(...theirs, ...ours)
		else {
			out.push(...theirs)
			// (Lost by count, here: a line of ours they wrote here too isn't, one that only matches text elsewhere is.)
			const written = theirs.map((line) => line.trim())
			for (const line of ours.map((one) => one.trim())) {
				const at = written.indexOf(line)
				if (at >= 0) written.splice(at, 1)
				else if (line && line !== sheetMark) lost.push(line)
			}
		}
		if (i < o.length && ma[i] >= 0 && mb[i] >= 0) out.push(o[i])
	}
	// A base line both removed, where they wrote a replacement and we wrote none: we removed a line they changed.
	const next = (match: Int32Array, from: number) => {
		for (let i = from + 1; i < o.length; i++) if (match[i] >= 0) return i
		return o.length
	}
	for (let j = 0; j < o.length; j++) {
		if (ma[j] >= 0 || mb[j] >= 0 || !o[j].trim() || o[j].trim() === sheetMark) continue
		const theirsAt = next(mb, j)
		if (other.lines.get(theirsAt)?.length && !other.pure.has(theirsAt) && !mine.lines.get(next(ma, j))?.length) overruled.push(o[j].trim())
	}
	return out.join('')
}

/**
 * `theirs` (a note's text that arrived), with what `ours` changed around its sheet since `base` merged in (see the
 * section note). Its sheet block is `theirs`'s, and it has no values section: the caller merges the sheet cell by cell
 * and writes it in, values section and all. When ours changed nothing around the sheet, `theirs` as it is.
 */
export function mergeAroundSheet(base: string, ours: string, theirs: string): AroundSheetMerge {
	const [was, mine, other] = [base, ours, theirs].map(around)
	const lost: string[] = []
	const overruled: string[] = []
	const sameFront = JSON.stringify(mine.front) === JSON.stringify(was.front)
	if (sameFront && mine.rest === was.rest) return { text: theirs, lost, overruled }
	const front = sameFront ? other.front : (other.front ?? mine.front)
	const body = sameFront ? (other.front?.body ?? []) : mergeProperties(was.front?.body ?? [], mine.front?.body ?? [], other.front?.body ?? [], lost)
	// (A frontmatter left with nothing in it, where a side took it out whole, goes.)
	const dropped = !body.length && (!mine.front || !other.front)
	const head = front && !dropped ? front.open + body.join('') + front.close : ''
	const rest = mergeLines(was.rest, mine.rest, other.rest, lost, overruled)
	if (rest === null && mine.rest !== was.rest) lost.push('what you wrote around the sheet')
	const block = findSheetBlocks(theirs)[0]
	return { text: withBreaksOf(theirs, head + (rest ?? other.rest)).replace(sheetMark, () => (block ? theirs.slice(block.from, block.to) : '')), lost, overruled }
}

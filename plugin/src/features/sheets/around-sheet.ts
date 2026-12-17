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
	→ KEY: the rest merges hunk by hunk: only lines both sides changed differently clash (theirs kept, ours named
	  lost); two insertions at one place are both kept, theirs first; everything else of ours is kept.
	→ KEY: the sheet block stands as one fixed line, the same on every side, so nothing merges into it; the values
	  section is left out, as the view writes it afresh from the sheet (`writeSheetNote`).
*/

import { matchLines, splitLines } from '@oxidian/content'
import { frontmatterEnd } from '../drawings/format'
import { findSheetBlocks, valuesSectionPattern } from './format'

/** What `mergeAroundSheet` made of the three texts. */
export interface AroundSheetMerge {
	/** `theirs`, with what ours changed around the sheet merged in; without a values section unless it is `theirs` whole. */
	text: string
	/** What of ours clashed with theirs and was left out, in words: `property tags`, or a line (trimmed). */
	lost: string[]
}

/** The line the sheet block stands as while merging: the same on every side. */
const sheetMark = '\u0000oxidian-sheet-block\u0000'
/** The values section, with the line breaks before it (`\n` or `\r\n`). */
const valuesWithGap = new RegExp(`(?:\\r?\\n)*${valuesSectionPattern.source}`)

/** A note as merged around its sheet: its frontmatter (null: none), and the rest, the sheet block as `sheetMark`. */
interface Around {
	/** The frontmatter's opening line, its lines between, and its closing line, endings kept; null without one. */
	front: { open: string; body: string[]; close: string } | null
	rest: string
}

/** `text` split for merging (see `Around`): its first sheet block as one line, its values section left out. */
function around(text: string): Around {
	const block = findSheetBlocks(text)[0]
	const marked = (block ? text.slice(0, block.from) + sheetMark + text.slice(block.to) : text).replace(valuesWithGap, '')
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

/** One property (or hunk) of three: theirs where ours didn't change it, ours where theirs didn't, else theirs, ours lost. */
function pick<T>(base: T, ours: T, theirs: T, lose: () => void): T {
	if (ours === base || theirs === ours) return theirs
	if (theirs === base) return ours
	lose()
	return theirs
}

/** Three frontmatters' lines merged property by property (see the section note): theirs's order, ours's new ones after. */
function mergeProperties(base: readonly string[], ours: readonly string[], theirs: readonly string[], lost: string[]): string[] {
	const [was, mine, other] = [base, ours, theirs].map(properties)
	const out: string[] = []
	for (const key of new Set([...other.keys(), ...mine.keys()])) {
		const kept = pick(was.get(key), mine.get(key), other.get(key), () => lost.push(key ? `property ${key.replace(/#\d+$/, '')}` : 'the frontmatter’s first lines'))
		if (kept !== undefined) out.push(kept)
	}
	return out
}

/** Three texts merged hunk by hunk (see the section note); `null` when they differ too much to diff cheaply. */
function mergeHunks(base: string, ours: string, theirs: string, lost: string[]): string | null {
	const o = splitLines(base)
	const a = splitLines(ours)
	const b = splitLines(theirs)
	const ma = matchLines(o, a)
	const mb = matchLines(o, b)
	if (!ma || !mb) return null
	const out: string[] = []
	let [i, j, k] = [0, 0, 0]
	while (i < o.length || j < a.length || k < b.length) {
		if (i < o.length && ma[i] === j && mb[i] === k) {
			out.push(o[i++])
			j++
			k++
			continue
		}
		let s = i
		while (s < o.length && !(ma[s] >= j && mb[s] >= k)) s++
		const [ja, kb] = s < o.length ? [ma[s], mb[s]] : [a.length, b.length]
		const [was, mine, other] = [o.slice(i, s).join(''), a.slice(j, ja).join(''), b.slice(k, kb).join('')]
		// (Two insertions at one place clash with nothing: both are kept, theirs first.)
		if (!was && mine && other && mine !== other) out.push(other, mine)
		else out.push(pick(was, mine, other, () => lost.push(...a.slice(j, ja).map((line) => line.trim()).filter((line) => line && line !== sheetMark))))
		;[i, j, k] = [s, ja, kb]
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
	const sameFront = JSON.stringify(mine.front) === JSON.stringify(was.front)
	if (sameFront && mine.rest === was.rest) return { text: theirs, lost }
	const front = sameFront ? other.front : (other.front ?? mine.front)
	const body = sameFront ? other.front?.body : mergeProperties(was.front?.body ?? [], mine.front?.body ?? [], other.front?.body ?? [], lost)
	const rest = mergeHunks(was.rest, mine.rest, other.rest, lost)
	if (rest === null && mine.rest !== was.rest) lost.push('what you wrote around the sheet')
	const head = front ? front.open + (body ?? []).join('') + front.close : ''
	const block = findSheetBlocks(theirs)[0]
	const merged = head + (rest ?? other.rest)
	return { text: merged.replace(sheetMark, () => (block ? theirs.slice(block.from, block.to) : '')), lost }
}

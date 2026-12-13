/*
	──────────────────────────────
	   Marks and the formatting section
	──────────────────────────────
	Oxidian's own styling in a Markdown note (see `Docs/Formatting section (design).md`): the styled words
	are wrapped in a short HTML tag, `<o-1>words</o-1>`, and what each mark looks like is written once, at the
	end of the note, in an HTML comment:

		<!-- oxidian-format
		o-1: red
		o-2: highlight yellow; underline
		-->

	Standard Markdown formatting (bold, italic, strikethrough, code, links, …) stays Markdown. Pure: no
	Obsidian or CodeMirror APIs, so it runs in tests, in the converter and on any text.

	→ KEY: a mark's number means nothing on its own; only the section says what it looks like. Two notes
	  can use `o-1` for different styles, so moving text between notes must renumber (see `renumberMarks`).
	→ GOTCHA: `<o-N>` is valid CommonMark raw HTML, but Obsidian's sanitiser (DOMPurify) drops tags it
	  doesn't know. Reading view keeps them only because Oxidian adds a hook (`reading-view.ts`).
*/
import {
	findStyledSpans,
	fonts,
	obsidianHighlightColors,
	parseSpec,
	sizes,
	themeColors,
	underlines,
	type Font,
	type Size,
	type StyledSpan,
	type TextStyle,
	type Underline
} from './extended'
import { imageStyleParts, readImagePart } from '../image-bar/image-look'
import { cellStyleParts, readCellPart, splitRuleParts } from './cell-look'
import { anyMarkTag, hasMarkTag, tagPattern, threadOf } from './mark-tags'

/** A mark's opening tag. */
export const markOpen = (id: number) => `<o-${id}>`
/** A mark's closing tag. */
export const markClose = (id: number) => `</o-${id}>`

/** The id of an opening or closing tag as written (`<o-3>`, `</o-3>`), or null. */
export function markId(tag: string): number | null {
	const m = /^<\/?o-(\d{1,6})>$/.exec(tag)
	return m ? Number(m[1]) : null
}

/**
 * Text with its tags taken out, marks' and comment anchors' alike (an escaped `\<o-1>` is text and stays):
 * what a styled or commented table cell's value is to anything reading it as data (a chart, say),
 * `<o-3>1234.5</o-3>` being 1234.5.
 */
export const withoutMarkTags = (text: string) => text.replace(new RegExp(`(?<!\\\\)</?${tagPattern}>`, 'g'), '')

/** A pair of tags of either family in a line (see `mark-tags.ts`): a mark or a comment anchor. */
export interface TagSpan extends StyledSpan {
	/** The tags' name: `o-3`, `oc-k3a9x2m1`. Pairing compares names. */
	tag: string
	/** A mark's number; null for an anchor. */
	id: number | null
	/** An anchor's thread id; null for a mark. */
	thread: string | null
}

/** A mark in a line: a styled span whose look comes from the formatting section. */
export interface MarkSpan extends TagSpan {
	id: number
	thread: null
}

/** A comment anchor in a line: the text a thread is about. Never styled (its `style` is empty). */
export interface AnchorSpan extends TagSpan {
	id: null
	thread: string
}

const tagAt = new RegExp(`<(\\/?)${tagPattern}>`, 'y')

/**
 * The marks in `text` (one line), in the order they open. A closing tag closes the innermost open mark with
 * its name; tags without a partner aren't marks. `styleOf(id)`: the mark's look (missing: unstyled, but
 * still a mark). `skip(i)`: true where the text isn't Markdown (code, maths), so tags there don't count.
 * `families`: 'style' (the default) gives formatting marks only, so comment anchors never take part in
 * style matching; 'all' gives anchors too, paired and nested by the same rules.
 */
export function findMarkSpans(text: string, styleOf: (id: number) => TextStyle | undefined, skip?: (i: number) => boolean, families?: 'style'): MarkSpan[]
export function findMarkSpans(text: string, styleOf: (id: number) => TextStyle | undefined, skip: ((i: number) => boolean) | undefined, families: 'all'): (MarkSpan | AnchorSpan)[]
export function findMarkSpans(
	text: string,
	styleOf: (id: number) => TextStyle | undefined,
	skip: (i: number) => boolean = () => false,
	families: 'style' | 'all' = 'style'
): (MarkSpan | AnchorSpan)[] {
	const spans: (MarkSpan | AnchorSpan)[] = []
	const open: { tag: string; from: number; openTo: number; index: number }[] = []
	if (!hasMarkTag(text)) return spans
	for (let i = 0; i < text.length; ) {
		if (skip(i)) {
			i++
			continue
		}
		if (text[i] === '\\') {
			i += 2
			continue
		}
		if (text[i] !== '<') {
			i++
			continue
		}
		tagAt.lastIndex = i
		const m = tagAt.exec(text)
		if (!m) {
			i++
			continue
		}
		const tag = m[2]
		const end = i + m[0].length
		if (m[1]) {
			// Innermost open tag with this name (a tag can't close a different mark).
			let k = open.length - 1
			while (k >= 0 && open[k].tag !== tag) k--
			if (k >= 0) {
				const o = open.splice(k, 1)[0]
				const at = { from: o.from, openTo: o.openTo, closeFrom: i, to: end, tag, spec: tag }
				const thread = threadOf(tag)
				spans[o.index] = thread ? { ...at, id: null, thread, style: {} } : { ...at, id: Number(tag.slice(2)), thread: null, style: styleOf(Number(tag.slice(2))) ?? {} }
			}
		} else {
			open.push({ tag, from: i, openTo: end, index: spans.length })
			spans.length++
		}
		i = end
	}
	const found = spans.filter(Boolean)
	return families === 'all' ? found : found.filter((s) => s.thread === null)
}

/** A tag without its partner on the line: an opening tag never closed, or a closing tag never opened. */
interface LoneTag {
	/** Its name: `o-3`, `oc-k3a9x2m1`. */
	tag: string
	/** Where the tag is in the line. */
	from: number
	to: number
	closing: boolean
}

/** The tags in `text` (one line) without a partner, read as `findMarkSpans` reads marks. */
function loneTags(text: string, skip: (i: number) => boolean): LoneTag[] {
	const lone: LoneTag[] = []
	const open: LoneTag[] = []
	for (let i = 0; i < text.length; ) {
		if (skip(i) || text[i] !== '<') {
			i += !skip(i) && text[i] === '\\' ? 2 : 1
			continue
		}
		tagAt.lastIndex = i
		const m = tagAt.exec(text)
		if (!m) {
			i++
			continue
		}
		const tag = { tag: m[2], from: i, to: i + m[0].length, closing: !!m[1] }
		if (!tag.closing) open.push(tag)
		else {
			let k = open.length - 1
			while (k >= 0 && open[k].tag !== tag.tag) k--
			if (k >= 0) open.splice(k, 1)
			else lone.push(tag)
		}
		i = tag.to
	}
	return [...lone, ...open].sort((a, b) => a.from - b.from)
}

/**
 * The edits that give lone tags in `text` (one line) a partner again, so no mark is left broken: a lone
 * opening tag is closed at the first of `cuts` after it (where an edit cut the line), or at the line's end; a
 * lone closing tag is opened at the last cut before it, or where the line's text starts (after its quote
 * marks, list marker, heading marker or indentation). A tag whose mark would hold no text is removed instead.
 * `broken(tag)`: which lone tags to mend (those an edit just left alone; a tag written by hand is left).
 * The edits are in `text`'s offsets, sorted. Tags added at one spot nest with each other and with the tags
 * already there: an opening tag goes after closing tags at its spot, a closing tag before opening tags.
 * Comment anchors (`<oc-…>`) are mended the same way, each piece keeping the thread's name.
 */
export function mendMarks(
	text: string,
	cuts: readonly number[],
	skip: (i: number) => boolean = () => false,
	broken: (tag: { from: number; to: number; closing: boolean }) => boolean = () => true
): LineEdit[] {
	const lone = loneTags(text, skip).filter(broken)
	if (!lone.length) return []
	const textStart = /^(\s*(?:>\s*)*)((?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?|#{1,6}\s+)?/.exec(text)![0].length
	/** Whether a stretch holds no text but tags and spaces. */
	const blank = (from: number, to: number) => !text.slice(from, to).replace(anyMarkTag, '').trim()
	/** Past the closing tags starting at `at` (an added opening tag goes after what closes there). */
	const afterClosers = (at: number) => {
		for (let m = closersAt.exec(text.slice(at)); m; m = closersAt.exec(text.slice(at))) at += m[0].length
		return at
	}
	/** Before the opening tags ending at `at` (an added closing tag goes before what opens there). */
	const beforeOpeners = (at: number) => {
		for (let m = openersBefore.exec(text.slice(0, at)); m; m = openersBefore.exec(text.slice(0, at))) at -= m[0].length
		return at
	}
	const removed: LineEdit[] = []
	const added: (LineEdit & { closer: boolean; partner: number })[] = []
	for (const tag of lone) {
		if (tag.closing) {
			const at = Math.min(afterClosers([...cuts].reverse().find((c) => c <= tag.from) ?? Math.min(textStart, tag.from)), tag.from)
			if (blank(at, tag.from)) removed.push({ from: tag.from, to: tag.to, insert: '' })
			else added.push({ from: at, to: at, insert: `<${tag.tag}>`, closer: false, partner: tag.from })
		} else {
			const at = Math.max(beforeOpeners(cuts.find((c) => c >= tag.to) ?? text.length), tag.to)
			if (blank(tag.to, at)) removed.push({ from: tag.from, to: tag.to, insert: '' })
			else added.push({ from: at, to: at, insert: `</${tag.tag}>`, closer: true, partner: tag.from })
		}
	}
	// Where several land on one spot, they nest: closers before openers, the mark opened last closed first, and
	// the mark closed last opened first.
	added.sort((a, b) => a.from - b.from || Number(b.closer) - Number(a.closer) || b.partner - a.partner)
	const edits: LineEdit[] = []
	for (const e of added) {
		const last = edits.at(-1)
		if (last && last.from === e.from) last.insert += e.insert
		else edits.push({ from: e.from, to: e.from, insert: e.insert })
	}
	// (An insertion at a removed tag's start goes before the removal.)
	return [...edits, ...removed].sort((a, b) => a.from - b.from || a.to - b.to)
}

const closersAt = new RegExp(`^</${tagPattern}>`)
const openersBefore = new RegExp(`<${tagPattern}>$`)

/** The tags of one line that have no partner on it, as `mendMarks` reads them (positions in the line). */
export function loneTagsOf(text: string, skip: (i: number) => boolean = () => false): { from: number; to: number; closing: boolean }[] {
	return loneTags(text, skip)
}

/** Every mark number used in `text` (opening tags), wherever it is. */
export function usedMarkIds(text: string): Set<number> {
	const ids = new Set<number>()
	for (const m of text.matchAll(/<o-(\d{1,6})>/g)) ids.add(Number(m[1]))
	return ids
}

/*
	──────────────────────────────
	   Keeping marks well nested
	──────────────────────────────
	In the editor two marks (or a mark and `**bold**`) may cross, but rendered HTML can't: an end tag closes
	everything opened inside it, so Reading view and PDF would end a style early. So after every edit a mark
	that crosses another stretch is split around that stretch's edge (closed before it, opened again after).
	Comment anchors (`<oc-…>`) are split the same way, and an anchor left holding nothing is removed, which
	detaches its thread.
*/

/** A stretch a mark must nest with: its opening marker is `from`–`openTo`, its closing `closeFrom`–`to`. */
export interface Stretch {
	from: number
	openTo: number
	closeFrom: number
	to: number
}

/** An edit to a line's text, in the text's offsets before it. */
export interface LineEdit {
	from: number
	to: number
	insert: string
}

/** Where `pos` ends up after sorted, non-overlapping edits; `assoc` 1 stays after text inserted at `pos`. */
function mapThrough(pos: number, edits: readonly LineEdit[], assoc: 1 | -1): number {
	let shift = 0
	for (const edit of edits) {
		if (edit.from > pos || (edit.from === pos && edit.to === pos && assoc < 0)) break
		if (edit.to <= pos) shift += edit.insert.length - (edit.to - edit.from)
		else return edit.from + shift + (assoc > 0 ? edit.insert.length : 0)
	}
	return pos + shift
}

/** A stretch moved through edits that only add or remove marks around it (its markers stay its own). */
export const mapStretch = (s: Stretch, edits: readonly LineEdit[]): Stretch => ({
	from: mapThrough(s.from, edits, 1),
	openTo: mapThrough(s.openTo, edits, -1),
	closeFrom: mapThrough(s.closeFrom, edits, 1),
	to: mapThrough(s.to, edits, -1)
})

const applyLineEdits = (text: string, edits: readonly LineEdit[]) => {
	let out = ''
	let at = 0
	for (const e of edits) {
		out += text.slice(at, e.from) + e.insert
		at = e.to
	}
	return out + text.slice(at)
}

/**
 * `text` (one line) with its marks split wherever they cross each other or one of `others` (Markdown
 * emphasis around them), and marks left empty removed. `map` takes a position in `text` to the result.
 */
export function nestMarks(
	text: string,
	others: readonly Stretch[],
	skip: (i: number) => boolean = () => false
): { text: string; map: (pos: number, assoc: 1 | -1) => number } {
	const batches: LineEdit[][] = []
	let current = text
	let foreign = [...others]
	let codeShift: LineEdit[][] = []
	const skipNow = (i: number) => {
		// Back to the original text's offsets, for `skip`.
		let pos = i
		for (let k = codeShift.length - 1; k >= 0; k--) pos = unmap(pos, codeShift[k])
		return skip(pos)
	}
	const apply = (edits: LineEdit[]) => {
		edits.sort((a, b) => a.from - b.from || a.to - b.to)
		current = applyLineEdits(current, edits)
		foreign = foreign.map((s) => mapStretch(s, edits))
		batches.push(edits)
		codeShift = [...codeShift, edits]
	}
	let settled = false
	for (let guard = 0; guard < 200; guard++) {
		// (Stretches an edit took apart, e.g. a `==highlight==` that became a mark, are no longer stretches.)
		foreign = foreign.filter(isStretch)
		const marks = findMarkSpans(current, () => ({}), skipNow, 'all')
		const split = findCrossing(marks, [...marks, ...foreign], current)
		if (!split) {
			settled = true
			break
		}
		apply(split)
	}
	if (!settled) {
		// → NOTE: a safety net no known line reaches (each split nests one crossing for good). Never write a half-split line: keep the line as it was given, and say so.
		console.error('[Oxidian] Formatting: could not nest the marks on a line, so they were left as they are.', { text })
		return { text, map: (pos) => pos }
	}
	for (let guard = 0; guard < 50; guard++) {
		const empty = findMarkSpans(current, () => ({}), skipNow, 'all').filter((m) => m.openTo === m.closeFrom)
		if (!empty.length) break
		apply(empty.flatMap((m) => [{ from: m.from, to: m.openTo, insert: '' }, { from: m.closeFrom, to: m.to, insert: '' }]))
	}
	return {
		text: current,
		map: (pos, assoc) => batches.reduce((p, edits) => mapThrough(p, edits, assoc), pos)
	}
}

/** The position before edits for a position after them (inside inserted text: where it was inserted). */
function unmap(pos: number, edits: readonly LineEdit[]): number {
	let shift = 0
	for (const e of edits) {
		const start = e.from + shift
		if (pos < start) break
		const end = start + e.insert.length
		if (pos < end) return e.from
		shift += e.insert.length - (e.to - e.from)
	}
	return pos - shift
}

/** Whether a stretch is whole: its markers in order, and something (or nothing) between them. */
const isStretch = (s: Stretch) => s.from < s.openTo && s.openTo <= s.closeFrom && s.closeFrom < s.to

/** The edits that split the first mark found crossing another stretch, or null when none cross. */
function findCrossing(marks: readonly TagSpan[], all: readonly Stretch[], text: string): LineEdit[] | null {
	for (const m of marks) {
		const open = text.slice(m.from, m.openTo)
		const close = text.slice(m.closeFrom, m.to)
		for (const x of all) {
			if (x === m || (x.from === m.from && x.to === m.to)) continue
			// The other opens inside the mark and closes after it: the mark closes before it and opens again inside it.
			if (x.from >= m.openTo && x.from < m.closeFrom && x.closeFrom > m.closeFrom) {
				return [
					{ from: x.from, to: x.from, insert: close },
					{ from: x.openTo, to: x.openTo, insert: open }
				]
			}
			// The other closes inside the mark, having opened before it: the mark closes inside it and opens again after.
			if (x.closeFrom >= m.openTo && x.closeFrom < m.closeFrom && x.openTo <= m.from && x.from < m.from) {
				return [
					{ from: x.closeFrom, to: x.closeFrom, insert: close },
					{ from: x.to, to: x.to, insert: open }
				]
			}
		}
	}
	return null
}

/**
 * `marker` stretches (`**`, `~~`, `==`, `*`) on a line, paired left to right; for nesting marks after an edit
 * changed them. A run of a longer length (`***`) counts for both `*` and `**`. Approximate: a wrong pair
 * can split a mark where it didn't have to (which looks the same), or miss a split.
 */
export function markerPairs(text: string, marker: string, skip: (i: number) => boolean = () => false): Stretch[] {
	const char = marker[0]
	const at: number[] = []
	for (let i = 0; i < text.length; ) {
		if (skip(i) || text[i] !== char) {
			i += text[i] === '\\' ? 2 : 1
			continue
		}
		let run = 0
		while (text[i + run] === char) run++
		const fits = marker.length === 1 ? run === 1 || run === 3 : run === marker.length || (marker === '**' && run === 3)
		if (fits) at.push(marker.length === 1 && run === 3 ? i + 2 : i)
		i += run
	}
	const pairs: Stretch[] = []
	for (let k = 0; k + 1 < at.length; k += 2) {
		pairs.push({ from: at[k], openTo: at[k] + marker.length, closeFrom: at[k + 1], to: at[k + 1] + marker.length })
	}
	return pairs
}

/*
	──────────────────────────────
	   Styles as written in the section
	──────────────────────────────
	One rule per line: `o-1: red; underline; highlight yellow`. A fixed list of styles rather than CSS, so
	a note can't load anything from the web or cover the page, and theme colours follow light and dark.
*/

const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

/** A colour as written: a theme colour, one of Obsidian's highlight colours, or `#rgb` / `#rrggbb`, with an optional opacity (`red/50`). */
function parseColor(word: string): string | null {
	// (An opacity may follow, as the style bars' colour pickers write it: `red/50`.)
	const [w, alpha, ...extra] = word.toLowerCase().split('/')
	if (extra.length || (alpha !== undefined && !/^(?:[1-9]\d?)$/.test(alpha))) return null
	const known = (themeColors as readonly string[]).includes(w) || (obsidianHighlightColors as readonly string[]).includes(w) || hex.test(w)
	return known ? word.toLowerCase() : null
}

/** A rule's styles, and the parts that aren't a known style (they're kept as written, but do nothing). */
export function parseStyleText(text: string): { style: TextStyle; unknown: string[] } {
	const style: TextStyle = {}
	const unknown: string[] = []
	for (const part of splitRuleParts(text)) {
		const [word, ...rest] = part.split(/\s+/)
		const key = word.toLowerCase()
		// (A quoted number code keeps its spaces as written; elsewhere runs of spaces are one.)
		const arg = key === 'number' ? part.slice(word.length).trim() : rest.join(' ')
		const color = !arg ? parseColor(key) : null
		if (color) style.color = color
		else if ((underlines as readonly string[]).includes(key) && !arg) style.underline = key as Underline
		else if (key === 'highlight' && !arg) style.highlight = true
		else if (key === 'highlight' && parseColor(arg)) style.highlight = parseColor(arg)!
		else if (key === 'background' && /^\S+(?:\/\d{1,3})?$/.test(arg)) {
			const [name, strength] = arg.split('/')
			const c = parseColor(name)
			const n = strength === undefined ? 100 : Number(strength)
			if (c && n >= 1 && n <= 100) {
				style.background = c
				if (n < 100) style.backgroundStrength = n
			} else unknown.push(part)
		} else if (key === 'font' && (fonts as readonly string[]).includes(arg.toLowerCase())) style.font = arg.toLowerCase() as Font
		else if (key === 'size' && (sizes as readonly string[]).includes(arg.toLowerCase())) style.size = arg.toLowerCase() as Size
		else if (!readImagePart(style, key, arg) && !readCellPart(style, key, arg)) unknown.push(part)
	}
	return { style, unknown }
}

/** A style as a rule's text (`red; highlight yellow; underline`), in a fixed order; '' when it has none. */
export function styleText(style: TextStyle): string {
	const parts: string[] = []
	if (style.color) parts.push(style.color)
	if (style.highlight) parts.push(style.highlight === true ? 'highlight' : `highlight ${style.highlight}`)
	if (style.background) parts.push(`background ${style.background}${style.backgroundStrength && style.backgroundStrength < 100 ? `/${style.backgroundStrength}` : ''}`)
	if (style.underline) parts.push(style.underline)
	if (style.font) parts.push(`font ${style.font}`)
	if (style.size) parts.push(`size ${style.size}`)
	parts.push(...imageStyleParts(style))
	parts.push(...cellStyleParts(style))
	return parts.join('; ')
}

/** Whether two styles look the same. */
export const sameStyle = (a: TextStyle, b: TextStyle) => styleText(a) === styleText(b)

/** Whether a style has only the given attributes set (and at least one of them). */
export function onlyHas(style: TextStyle, ...keys: (keyof TextStyle)[]): boolean {
	const set = (Object.keys(style) as (keyof TextStyle)[]).filter((k) => style[k] !== undefined)
	return set.length > 0 && set.every((k) => keys.includes(k) || (k === 'backgroundStrength' && keys.includes('background')))
}

/*
	──────────────────────────────
	   The section
	──────────────────────────────
*/

export const sectionStartLine = '<!-- oxidian-format'
export const sectionEndLine = '-->'

/** One rule as read from the section. */
export interface Rule {
	style: TextStyle
	/** The rule's text after `o-N:`, as written. */
	text: string
}

/** The formatting section of a note. Positions are offsets in the note's text. */
export interface FormatSection {
	/** Where the section's first line starts. */
	from: number
	/** Where its last line (`-->`) ends. */
	to: number
	/**
	 * Where hiding it starts, and where removing it starts: before the one blank line that separates it from
	 * the note's text (Oxidian writes that line with it). Blank lines above that are the note's own and stay.
	 */
	hideFrom: number
	rules: Map<number, Rule>
}

/** Reads a note's lines, so the section can be found in a string or in CodeMirror's text alike. */
export interface LineSource {
	readonly lines: number
	/** Line `n` (1-based): its text and where it starts. */
	line(n: number): { text: string; from: number }
}

/** Lines of a string. */
export function stringLines(text: string): LineSource {
	const starts = [0]
	for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
	return {
		lines: starts.length,
		line: (n) => {
			const from = starts[n - 1]
			const end = n < starts.length ? starts[n] - 1 : text.length
			return { text: text.slice(from, end).replace(/\r$/, ''), from }
		}
	}
}

const ruleLine = /^\s*o-(\d{1,6})\s*:(.*)$/

/** What a line of a note is, as far as Markdown text goes. */
export type LineKind = 'text' | 'code' | 'maths' | 'frontmatter'

const listItem = /^\s*(?:[-*+]|\d+[.)])\s/
/** A fence, also after list and quote marks (`- ```js`, `> ~~~`); the marks before it are group 1. */
const fenceLine = /^(\s*(?:(?:[-*+]|\d+[.)])\s+|>\s?)*)(`{3,}|~{3,})(.*)$/

/**
 * Each line's kind: inside a fenced or indented code block, a `$$` maths block, or the frontmatter, or
 * Markdown text. Like Obsidian's parser in the common cases; an indented line counts as code only after a
 * blank line that doesn't continue a list.
 */
export function lineKinds(source: LineSource): LineKind[] {
	const kinds: LineKind[] = ['text']
	let fence: { char: string; length: number; quotes: number } | null = null
	let maths = false
	let frontmatter = false
	let indented = false
	let lastText = ''
	let blankBefore = true
	for (let n = 1; n <= source.lines; n++) {
		const text = source.line(n).text
		const trimmed = text.trim()
		let kind: LineKind = 'text'
		// A code block in a quote ends with the quote.
		if (fence && quoteDepth(text) < fence.quotes) fence = null
		if (n === 1 && trimmed === '---') {
			frontmatter = true
			kind = 'frontmatter'
		} else if (frontmatter) {
			kind = 'frontmatter'
			if (trimmed === '---' || trimmed === '...') frontmatter = false
		} else if (fence) {
			kind = 'code'
			const m = fenceLine.exec(text)
			if (m && m[2][0] === fence.char && m[2].length >= fence.length && !m[3].trim()) fence = null
		} else if (maths) {
			kind = 'maths'
			if (/\$\$\s*$/.test(trimmed)) maths = false
		} else if (fenceLine.test(text) && !(fenceLine.exec(text)![2][0] === '`' && fenceLine.exec(text)![3].includes('`'))) {
			const m = fenceLine.exec(text)!
			fence = { char: m[2][0], length: m[2].length, quotes: quoteDepth(m[1]) }
			kind = 'code'
		} else if (/^\s*(?:>\s*)*\$\$/.test(text) && !/^\s*(?:>\s*)*\$\$.*\$\$/.test(text)) {
			maths = true
			kind = 'maths'
		} else if (/^( {4}|\t)/.test(text) && trimmed && (indented || (blankBefore && !listItem.test(lastText) && !/^( {2,}|\t)/.test(lastText)))) {
			kind = 'code'
		}
		indented = kind === 'code' && !fence && /^( {4}|\t)/.test(text)
		if (trimmed) {
			if (kind === 'text') lastText = text
			blankBefore = false
		} else blankBefore = true
		kinds[n] = kind
	}
	return kinds
}

/** How many quote levels a line (or a line's start) is in: its leading `>` marks. */
const quoteDepth = (text: string) => (/^\s*((?:>\s?)*)/.exec(text)![1].match(/>/g) ?? []).length

const startLine = /^ {0,3}<!-- oxidian-format\s*$/

/**
 * The note's formatting section: the last `<!-- oxidian-format` line in the note's Markdown text (not in a
 * code block, maths block or the frontmatter), up to the first `-->` line after it. A section example in a
 * code block isn't one, and text after the section (another comment, say) isn't part of it.
 */
export function findSection(source: LineSource): FormatSection | null {
	const kinds = lineKinds(source)
	let found: [number, number] | null = null
	for (let n = 1; n <= source.lines; n++) {
		if (kinds[n] !== 'text' || !startLine.test(source.line(n).text)) continue
		let end = n + 1
		while (end <= source.lines && source.line(end).text.trim() !== sectionEndLine) end++
		if (end > source.lines) break
		found = [n, end]
		n = end
	}
	return found ? readSection(source, ...found) : null
}

/**
 * The section starting on line `first`, read without asking whether that line is ordinary text: for a section
 * already known to the editor that a code block left open above it has swallowed for now. Null when the line
 * no longer starts a section, or it has no end.
 */
export function sectionStartingAt(source: LineSource, first: number): FormatSection | null {
	if (first < 1 || first > source.lines || !startLine.test(source.line(first).text)) return null
	let end = first + 1
	while (end <= source.lines && source.line(end).text.trim() !== sectionEndLine) end++
	return end > source.lines ? null : readSection(source, first, end)
}

function readSection(source: LineSource, first: number, last: number): FormatSection {
	const rules = new Map<number, Rule>()
	for (let n = first + 1; n < last; n++) {
		const m = ruleLine.exec(source.line(n).text)
		if (!m) continue
		const text = m[2].trim()
		rules.set(Number(m[1]), { style: parseStyleText(text).style, text })
	}
	const start = source.line(first)
	const endLine = source.line(last)
	return { from: start.from, to: endLine.from + endLine.text.length, hideFrom: hideStartIn(source, first), rules }
}

/**
 * Where a section starting on line `first` is hidden from: the end of the line before its separating blank
 * line (the end of the line just before it, if there's no blank line; 0 at the note's start). Only that one
 * blank line goes with the section: blank lines the note ends with above it stay visible.
 */
export function hideStartIn(source: LineSource, first: number): number {
	const before = first - 1
	if (before < 1) return 0
	const lineEnd = (n: number) => source.line(n).from + source.line(n).text.length
	if (source.line(before).text.trim()) return lineEnd(before)
	return before > 1 ? lineEnd(before - 1) : 0
}

/** The section's text for `rules` (by number). */
export function sectionText(rules: ReadonlyMap<number, string>): string {
	const lines = [...rules.entries()].sort((a, b) => a[0] - b[0]).map(([id, text]) => `o-${id}: ${text}`)
	return [sectionStartLine, ...lines, sectionEndLine].join('\n')
}

/** An edit to a note's text. */
export interface TextEdit {
	from: number
	to: number
	insert: string
}

/**
 * The edit that gives a note of `length` characters (whose last characters are `tail`) the rules `rules`:
 * the section rewritten, added at the end (after a blank line), or removed when there are none left.
 * Null when nothing changes.
 */
export function sectionEdit(section: FormatSection | null, length: number, tail: string, rules: ReadonlyMap<number, string>): TextEdit | null {
	if (!rules.size) {
		if (!section) return null
		// With its separating blank lines; a line break that ended the note before it stays.
		return { from: section.hideFrom, to: section.to, insert: '' }
	}
	const text = sectionText(rules)
	if (section) {
		const current = new Map([...section.rules].map(([id, rule]) => [id, rule.text]))
		if (sectionText(current) === text) return null
		return { from: section.from, to: section.to, insert: text }
	}
	// Its own blank line before it, after whatever the note ends with (blank lines there are the note's).
	const gap = length === 0 ? '' : '\n\n'
	return { from: length, to: length, insert: gap + text }
}

/** The section's rules as text, by number. */
export const rulesText = (section: FormatSection | null): Map<number, string> =>
	new Map(section ? [...section.rules].map(([id, rule]) => [id, rule.text]) : [])

/*
	──────────────────────────────
	   Choosing a mark for a style
	──────────────────────────────
*/

/**
 * Hands out marks for styles: a mark that already looks exactly like that (in the section, or handed out
 * earlier and not written yet) is reused, else the next number after every one in use. What it handed out
 * new is in `created`, for the section.
 */
export class MarkAllocator {
	/** New marks handed out, by number. */
	readonly created = new Map<number, TextStyle>()
	#next: number

	constructor(
		/** The section's rules, and marks handed out but not yet in the section, by number. */
		private readonly known: ReadonlyMap<number, TextStyle>,
		/** Every number used in the note (with or without a rule). */
		used: Iterable<number>
	) {
		this.#next = Math.max(0, ...known.keys(), ...used) + 1
	}

	/** The mark number for `style`. */
	idFor(style: TextStyle): number {
		const text = styleText(style)
		for (const [id, s] of this.created) if (styleText(s) === text) return id
		for (const [id, s] of this.known) if (styleText(s) === text) return id
		const id = this.#next++
		this.created.set(id, style)
		return id
	}

	/** The opening and closing tags for `style`. */
	markersFor(style: TextStyle): [string, string] {
		const id = this.idFor(style)
		return [markOpen(id), markClose(id)]
	}
}

/**
 * `text` with every mark number replaced through `map` (numbers not in it are left), e.g. to paste text
 * from one note into another whose numbers mean other styles.
 */
export function renumberMarks(text: string, map: ReadonlyMap<number, number>): string {
	return text.replace(/<(\/?)o-(\d{1,6})>/g, (tag, slash: string, n: string) => {
		const to = map.get(Number(n))
		return to === undefined ? tag : `<${slash}o-${to}>`
	})
}

/*
	──────────────────────────────
	   Highlights as Obsidian writes them
	──────────────────────────────
	`==text==` and Obsidian 1.15's coloured `==🔴text==`, found on one line without the syntax tree: for
	reading them in existing notes, and for converting them. (In the editor, Obsidian's parser finds them.)
*/

/** The emoji Obsidian's coloured highlights start with, and their colours (it reads square ones too). */
export const highlightEmoji: Record<string, (typeof obsidianHighlightColors)[number]> = {
	'🔴': 'red', '🟥': 'red', '🟠': 'orange', '🟧': 'orange', '🟡': 'yellow', '🟨': 'yellow',
	'🟢': 'green', '🟩': 'green', '🔵': 'blue', '🟦': 'blue', '🟣': 'purple', '🟪': 'purple'
}

/** A `==highlight==` on a line; `color` from its emoji, if it has one (the emoji is part of its opener). */
export interface HighlightSpan extends StyledSpan {
	color: (typeof obsidianHighlightColors)[number] | null
}

/**
 * `==…==` stretches on one line, paired left to right. As in Obsidian, a stretch can't be empty and can't
 * start or end with a space; `skip(i)`: true where the text isn't Markdown.
 */
export function findHighlightSpans(text: string, skip: (i: number) => boolean = () => false): HighlightSpan[] {
	const spans: HighlightSpan[] = []
	if (!text.includes('==')) return spans
	let open: { from: number; openTo: number; color: HighlightSpan['color'] } | null = null
	for (let i = 0; i < text.length; ) {
		if (skip(i)) {
			i++
			continue
		}
		if (text[i] === '\\') {
			i += 2
			continue
		}
		if (!text.startsWith('==', i)) {
			i++
			continue
		}
		// A run of more than two `=` isn't a marker.
		let run = 0
		while (text[i + run] === '=') run++
		if (run !== 2) {
			i += run
			continue
		}
		if (open && i > open.openTo && !/\s/.test(text[i - 1])) {
			spans.push({ from: open.from, openTo: open.openTo, closeFrom: i, to: i + 2, color: open.color, spec: '==', style: { highlight: open.color ?? true } })
			open = null
			i += 2
			continue
		}
		const emoji = [...text.slice(i + 2, i + 6)][0]
		const color = emoji && emoji in highlightEmoji ? highlightEmoji[emoji] : null
		const openTo = i + 2 + (color ? emoji.length : 0)
		if (text[openTo] !== undefined && !/\s/.test(text[openTo])) open = { from: i, openTo, color }
		i += 2
	}
	return spans
}

/*
	──────────────────────────────
	   Converting older notes
	──────────────────────────────
*/

/** What converting a note's text did. */
export interface Conversion {
	text: string
	/** How many stretches became marks. */
	converted: number
	/**
	 * The note ends inside an unclosed code or maths block, so a section written at its end would be read as
	 * part of the block: nothing was converted.
	 */
	unclosedBlock?: true
}

/**
 * Where a line isn't text to convert: inline code, `$maths$`, link destinations (`](…)`, `<https://…>`),
 * wikilinks, and comments (`%%…%%`, `<!--…-->`). `open`: a comment still open from an earlier line, which
 * is updated for the next one.
 */
export function inlineSkips(line: string, open: { comment: '%%' | '<!--' | null }): (i: number) => boolean {
	const ranges: [number, number][] = []
	let at = 0
	if (open.comment) {
		const close = open.comment === '%%' ? '%%' : '-->'
		const end = line.indexOf(close)
		if (end === -1) return () => true
		at = end + close.length
		ranges.push([0, at])
		open.comment = null
	}
	const pattern = /(`+)[^`]*?\1|\$[^$\s][^$]*?\$|\]\((?:[^()\\]|\\.|\([^()]*\))*\)|<[a-z][a-z0-9+.-]*:[^>\s]*>|!?\[\[[^\]]*\]\]|%%|<!--/gi
	pattern.lastIndex = at
	for (let m = pattern.exec(line); m; m = pattern.exec(line)) {
		const from = m.index
		if (m[0] === '%%' || m[0] === '<!--') {
			const close = m[0] === '%%' ? '%%' : '-->'
			const end = line.indexOf(close, from + m[0].length)
			if (end === -1) {
				ranges.push([from, line.length])
				open.comment = m[0] as '%%' | '<!--'
				break
			}
			ranges.push([from, end + close.length])
			pattern.lastIndex = end + close.length
			continue
		}
		ranges.push([from, from + m[0].length])
	}
	return (i) => ranges.some(([a, b]) => a <= i && i < b)
}

/**
 * Turns Oxidian's older `~={red}text=~` and Obsidian's `==text==` / `==🔴text==` into marks, with their rules
 * in the section. Code (fenced and indented), maths blocks, frontmatter, comments and link destinations are
 * left as they are; each line keeps its own line ending.
 */
export function convertToMarks(text: string): Conversion {
	const source = stringLines(text)
	const section = findSection(source)
	const kinds = lineKinds(source)
	const known = new Map([...(section?.rules ?? [])].map(([id, rule]) => [id, rule.style]))
	const allocator = new MarkAllocator(known, usedMarkIds(text))
	const out: string[] = []
	let converted = 0
	const comment: { comment: '%%' | '<!--' | null } = { comment: null }
	for (let n = 1; n <= source.lines; n++) {
		const { text: line, from } = source.line(n)
		const inSection = section !== null && from >= section.from && from <= section.to
		if (kinds[n] !== 'text' || inSection) {
			out.push(line)
			continue
		}
		const result = convertLine(line, allocator, inlineSkips(line, comment))
		converted += result.converted
		out.push(result.text)
	}
	if (!converted) return { text, converted: 0 }
	// Each line with the line ending it had.
	let body = ''
	for (let n = 1; n <= source.lines; n++) {
		const { text: line, from } = source.line(n)
		const end = n < source.lines ? source.line(n + 1).from : text.length
		body += out[n - 1] + text.slice(from + line.length, end)
	}
	const eol = text.includes('\r\n') ? '\r\n' : '\n'
	const rules = rulesText(section)
	for (const [id, style] of allocator.created) rules.set(id, styleText(style))
	const after = findSection(stringLines(body))
	const edit = sectionEdit(after, body.length, body.slice(-2), rules)
	if (edit) body = body.slice(0, edit.from) + edit.insert.replace(/\n/g, eol) + body.slice(edit.to)
	if (edit && !findSection(stringLines(body))) return { text, converted: 0, unclosedBlock: true }
	return { text: body, converted }
}

/** One line converted; nested stretches convert from the inside out. */
function convertLine(line: string, allocator: MarkAllocator, skipOriginal: (i: number) => boolean): Conversion {
	let text = line
	let converted = 0
	// Positions in `text` as it's rewritten, mapped back to the original line for `skipOriginal`.
	let shifts: { at: number; by: number }[] = []
	const toOriginal = (i: number) => {
		let pos = i
		for (let k = shifts.length - 1; k >= 0; k--) if (pos >= shifts[k].at) pos -= shifts[k].by
		return pos
	}
	for (let guard = 0; guard < 500; guard++) {
		const skip = (i: number) => skipOriginal(toOriginal(i))
		const styled = findStyledSpans(text, skip)
		const highlights = findHighlightSpans(text, skip)
		const all: { span: StyledSpan; style: TextStyle }[] = [
			...styled.map((span) => ({ span, style: span.style })),
			...highlights.map((span) => ({ span, style: { highlight: span.color ?? true } as TextStyle }))
		]
		if (!all.length) break
		// An innermost one: none of the others lies inside it.
		const inner = all.find((a) => !all.some((b) => b !== a && b.span.from >= a.span.openTo && b.span.to <= a.span.closeFrom))!
		const [open, close] = allocator.markersFor(inner.style)
		const s = inner.span
		text = text.slice(0, s.from) + open + text.slice(s.openTo, s.closeFrom) + close + text.slice(s.to)
		// (The closer first: its shift applies after the opener's.)
		shifts = [...shifts, { at: s.from, by: open.length - (s.openTo - s.from) }, { at: s.closeFrom + open.length - (s.openTo - s.from), by: close.length - (s.to - s.closeFrom) }]
		converted++
	}
	return { text, converted }
}

/** Whether a style can be written with the older `~={…}` syntax (only colours and underlines can). */
export const legacyCanWrite = (style: TextStyle) => onlyHas(style, 'color', 'underline') && !!parseSpec([style.color, style.underline].filter(Boolean).join(','))

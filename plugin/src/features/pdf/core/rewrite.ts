import { isPageRun, isPdfLinkpath, readPageList, scanLinks, writePageList, type FoundLink } from './link'
import { noteJson } from './markdown-escape'
import type { PageNumber } from './types'

/*
	──────────────────────────────
	   Links follow page changes
	──────────────────────────────
	When a page tool renumbers a PDF (or merge/split moves pages into other files), every link to it is
	rewritten in the same step (design → When pages change, links follow). This is the pure part: given a
	text and the page table, the edits to make, and the links whose page is gone. The plugin finds the files
	and writes them; each place PDF links live has a function here (Markdown, JSON strings, a bare subpath).

	→ KEY: only the `page=` (and `to=`) values, `selection=` when a page's text runs were renumbered (`runs`),
	  and, when pages move to another file, the path are touched. The rest of a link — other parameters in
	  their order, the alias, `\|` in tables, angle brackets, encoding — stays byte for byte. `rect=` therefore
	  follows its page and nothing else, as crops and rotations never change user space.
	→ GOTCHA: `selection=` is not in user space: it counts the page's text runs as PDF.js reads them, and PDF.js
	  leaves out text outside the crop box. So a crop that hides text (or *Remove crop* showing it again)
	  renumbers the runs after it, and its links follow through `runs`. Rotating changes no run.
	→ KEY: a link whose selected text a crop hid is left exactly as it was and reported (`selection-lost`): it
	  now marks other text, or none.
	→ KEY: a link whose page was deleted is left exactly as it was and reported, never pointed elsewhere.
	→ NOTE: links inside code (fenced blocks, inline code) aren't links and are left alone; blocks that hold
	  links as data (drawings, sheets, companion notes) are rewritten through `rewriteJsonLinks`.
	→ NOTE: a link to the whole PDF (`[[Paper.pdf]]`, `#id=…`) has no page and is never changed, unless the
	  PDF itself goes away (merge and split trashing it): then it follows `wholeFile`.
*/

/** What a page tool did to the pages, as links need it. */
export interface LinkRemap {
	/** For each old page (index 0 = page 1), its new page, or null when deleted. A `PageRemap` fits. */
	pages: readonly (PageNumber | null)[]
	/**
	 * For merge and split: for each old page, the linkpath of the file it moved to (as links in the text being
	 * rewritten should name it); null or missing when it stayed in this PDF.
	 */
	files?: readonly (string | null | undefined)[]
	/**
	 * When the PDF itself goes away (merge or split trashing it): the linkpath a link with no page moves to,
	 * the file its first page went to. Such a link is `split` when `files` name several files (it now names
	 * the first part only). Missing: links with no page are left as they are.
	 */
	wholeFile?: string
	/**
	 * For a crop (or *Remove crop*): for each old page whose text runs changed, each old run's new index, or
	 * null when the crop hid it (`selection=` counts runs); missing for a page whose runs are as they were.
	 */
	runs?: readonly (readonly (number | null)[] | undefined)[]
}

/** What happened to one link. */
export type LinkChange =
	/** Its pages didn't move (or it names no page). */
	| 'unchanged'
	/** Rewritten to the pages' new numbers (and file). */
	| 'changed'
	/** Every page it names was deleted: left as it was. */
	| 'deleted'
	/** Some pages it names were deleted: rewritten to the rest. */
	| 'partly-deleted'
	/** Its pages went to different files: rewritten to the part in the first page's file. */
	| 'split'
	/** Text its `selection=` names is hidden now (a crop): left as it was, so it marks other text, or none. */
	| 'selection-lost'

/** Whether a link is left exactly as it was (and reported): its pages were all deleted, or its selected text hidden. */
export const leftAsItWas = (status: LinkChange): boolean => status === 'deleted' || status === 'selection-lost'

/** A subpath after a remap. */
export interface SubpathChange {
	/** The subpath to write, with its `#` (the old one when `unchanged` or `deleted`). */
	subpath: string
	/** The linkpath of the file its pages moved to, when they moved to another file. */
	file?: string
	status: LinkChange
}

/** One replacement in a text. */
export interface TextEdit {
	/** Start offset of the replaced stretch. */
	from: number
	/** End offset of the replaced stretch. */
	to: number
	/** The text written there. */
	insert: string
	/** The text that was there (what undo puts back, and how a moved stretch is found again). */
	original: string
}

/** A link the notice lists: its page is gone, or only part of it could follow. */
export interface LinkProblem {
	/** Where the link is (for JSON: the string value holding it). */
	from: number
	to: number
	/** The link as written before the change. */
	text: string
	status: Exclude<LinkChange, 'unchanged' | 'changed'>
}

/** A rewritten text. */
export interface RewriteResult {
	/** The text with the edits made. */
	text: string
	/** The edits, by offset in the original text, in order. */
	edits: TextEdit[]
	/** Links left as they were or only partly rewritten, for the notice. */
	problems: LinkProblem[]
}

/** Decodes a percent-encoded value, keeping it as written when it isn't valid encoding. */
function decode(value: string): string {
	try {
		return decodeURIComponent(value)
	} catch {
		// A lone `%`: read as written, as Obsidian does.
		return value
	}
}

/** One `key=value` part of a subpath. */
const splitPart = (part: string) => {
	const eq = part.indexOf('=')
	return eq < 0 ? { key: part, value: '' } : { key: part.slice(0, eq), value: part.slice(eq + 1) }
}

/**
 * A subpath with its pages followed through a remap. Reads `page=` the way `parseTarget` does (the first
 * readable one; `to=` applies to a single page).
 * @param subpath - with its `#`, as written (Markdown links' values may be percent-encoded)
 */
export function remapSubpath(subpath: string, remap: LinkRemap): SubpathChange {
	const unchanged: SubpathChange = { subpath, status: 'unchanged' }
	// A link with no page follows the PDF only when it goes away (`wholeFile`), keeping its subpath (`#id=…`).
	const whole = (): SubpathChange => {
		if (remap.wholeFile === undefined) return unchanged
		const several = new Set(remap.files?.filter((file) => file)).size > 1
		return { subpath, file: remap.wholeFile, status: several ? 'split' : 'changed' }
	}
	const body = subpath.startsWith('#') ? subpath.slice(1) : subpath
	if (!body) return whole()
	const parts = body.split('&')

	const pageAt = parts.findIndex((part) => {
		const { key, value } = splitPart(part)
		return key === 'page' && readPageList(decode(value)) !== null
	})
	if (pageAt < 0) return whole()
	let pages = readPageList(decode(splitPart(parts[pageAt]).value))!

	// The fallback range form: `page=3&to=5`.
	let toAt = -1
	if (pages.length === 1) {
		toAt = parts.findIndex((part) => splitPart(part).key === 'to')
		const last = toAt < 0 ? NaN : Number(decode(splitPart(parts[toAt]).value))
		const range = toAt >= 0 && /^\d+$/.test(decode(splitPart(parts[toAt]).value)) ? readPageList(`${pages[0]}-${last}`) : null
		if (range) pages = range
		else toAt = -1
	}

	// A page the remap doesn't know: the link was already wrong; leave it.
	if (pages.some((p) => p > remap.pages.length)) return unchanged
	const moved = pages.map((p) => ({ page: remap.pages[p - 1], file: remap.files?.[p - 1] ?? undefined }))
	const surviving = moved.filter((m): m is { page: number; file: string | undefined } => m.page !== null)
	if (!surviving.length) return { subpath, status: 'deleted' }
	// `selection=` counts the runs of the first page the link names.
	const selection = followSelection(parts, remap.runs?.[pages[0] - 1])
	if (selection === 'lost') return { subpath, status: 'selection-lost' }
	const file = surviving[0].file
	const kept = surviving.filter((m) => m.file === file).map((m) => m.page)
	const status: LinkChange = kept.length < surviving.length ? 'split' : surviving.length < pages.length ? 'partly-deleted' : 'changed'
	const samePages = status === 'changed' && file === undefined && kept.every((p, i) => p === pages[i])
	if (samePages && !selection) return unchanged

	const out = [...parts]
	// Before the page parts: removing `to=` below shifts the parts after it.
	if (selection) out[selection.at] = selection.part
	if (samePages) return { subpath: `#${out.join('&')}`, status }
	if (kept.length > 1 && toAt >= 0 && isPageRun(kept)) {
		out[pageAt] = `page=${kept[0]}`
		out[toAt] = `to=${kept.at(-1)}`
	} else {
		out[pageAt] = `page=${kept.length > 1 ? writePageList(kept) : kept[0]}`
		if (toAt >= 0) out.splice(toAt, 1)
	}
	return { subpath: `#${out.join('&')}`, ...(file !== undefined ? { file } : {}), status }
}

/**
 * A link's `selection=` (the first readable one, as `parseTarget` reads it) followed through its page's runs.
 *
 * @param runs - for each old run of the page, its new index or null (`LinkRemap.runs`); missing when its runs
 *   didn't change
 * @returns the part to write and where; `lost` when the crop hid a run it spans; null when there is nothing to
 *   follow: no selection, runs as they were, or a selection past the page's runs (already wrong: left alone)
 */
function followSelection(parts: readonly string[], runs: readonly (number | null)[] | undefined): { at: number; part: string } | 'lost' | null {
	if (!runs) return null
	const at = parts.findIndex((part) => {
		const { key, value } = splitPart(part)
		return key === 'selection' && /^\d+,\d+,\d+,\d+$/.test(decode(value))
	})
	if (at < 0) return null
	const before = decode(splitPart(parts[at]).value).split(',').map(Number) as [number, number, number, number]
	const after = mapSelection(before, runs)
	if (after === 'lost') return after
	if (!after || after.every((value, i) => value === before[i])) return null
	return { at, part: `selection=${after.join(',')}` }
}

/**
 * A text selection (begin run, begin offset, end run, end offset: `selection=`, and highlights' stored one)
 * through a page's run map (`LinkRemap.runs`).
 *
 * @returns the selection after; `lost` when the crop hid a run it spans; null when it reaches past the page's
 *   runs (already wrong: left alone)
 */
export function mapSelection([begin, beginOffset, end, endOffset]: readonly [number, number, number, number], runs: readonly (number | null)[]): [number, number, number, number] | 'lost' | null {
	if (end >= runs.length || begin > end) return null
	// Every run between its ends too: one hidden in the middle takes text out of what it marks.
	if (runs.slice(begin, end + 1).some((run) => run === null)) return 'lost'
	return [runs[begin]!, beginOffset, runs[end]!, endOffset]
}

/** A path as a link path compares: forward slashes, no leading `./`, `../` or `/`, without case. */
const comparable = (path: string) =>
	path
		.trim()
		.replace(/\\/g, '/')
		.replace(/^(?:\.{1,2}\/)+|^\/+/g, '')
		.toLowerCase()

/**
 * A test for "this link path names the PDF": the same path, or its shortest form (the file name, or a tail of
 * folders), without case. Callers with Obsidian's link resolver should pass their own test instead, since
 * two PDFs with one name in different folders can't be told apart by text.
 * @param pdfPath - the PDF's path in the vault
 */
export function linkpathMatcher(pdfPath: string): (linkpath: string) => boolean {
	const full = comparable(pdfPath)
	return (linkpath) => {
		const path = comparable(linkpath)
		return !!path && (path === full || full.endsWith(`/${path}`))
	}
}

/** Where code is in Markdown (fenced blocks, inline code), where links aren't links. */
export function codeRanges(markdown: string): [number, number][] {
	const ranges: [number, number][] = []
	let offset = 0
	let fence: { marker: string; from: number } | null = null
	for (const line of markdown.split('\n')) {
		const lineStart = offset
		offset += line.length + 1
		const content = line.replace(/\r$/, '')
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`)
			if (close.test(content)) {
				ranges.push([fence.from, lineStart + content.length])
				fence = null
			}
			continue
		}
		// A backtick fence's info string can't hold a backtick (CommonMark), so such a line is no fence.
		const open = /^\s{0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(content)
		if (open) fence = { marker: open[1], from: lineStart }
	}
	if (fence) ranges.push([fence.from, markdown.length])
	const inFence = (at: number) => ranges.some(([from, to]) => at >= from && at < to)
	// A code span: a run of backticks closed by a run of the same length, not across a blank line.
	for (const m of markdown.matchAll(/(?<!`)(`+)(?!`)((?:(?!\n[ \t]*\n)[\s\S])*?[^`])\1(?!`)/g)) {
		if (!inFence(m.index)) ranges.push([m.index, m.index + m[0].length])
	}
	return ranges.sort((a, b) => a[0] - b[0])
}

/** A path written into a Markdown link's destination: encoded, unless the destination is in angle brackets. */
function destinationPath(path: string, angled: boolean): string {
	if (angled) return path
	return encodeURI(path).replace(/[#()]/g, (c) => ({ '#': '%23', '(': '%28', ')': '%29' })[c]!)
}

/** The end of a Markdown link's bare destination starting at `from`: at whitespace or an unmatched `)`. */
function destinationEnd(text: string, from: number): number {
	let depth = 0
	for (let i = from; i < text.length; i++) {
		const c = text[i]
		if (c === '\\') i++
		else if (/\s/.test(c)) return i
		else if (c === '(') depth++
		else if (c === ')') {
			if (!depth) return i
			depth--
		}
	}
	return text.length
}

/** A found link rewritten with a new subpath (and file), everything else as written. */
function rewriteLink(link: FoundLink, change: SubpathChange): string {
	const text = link.text
	if (link.form === 'wiki') {
		const open = link.embed ? 3 : 2
		const inside = text.slice(open, -2)
		const pipe = inside.indexOf('|')
		const targetEnd = pipe < 0 ? inside.length : link.escapedPipe ? pipe - 1 : pipe
		const target = inside.slice(0, targetEnd)
		const hash = target.indexOf('#')
		const path = change.file ?? (hash < 0 ? target : target.slice(0, hash))
		return text.slice(0, open) + path + change.subpath + inside.slice(targetEnd) + ']]'
	}
	// The text before the destination is `![alias](`; its alias may hold an escaped `\]`, so count, don't search.
	let start = (link.embed ? 1 : 0) + 1 + (link.alias?.length ?? 0) + 2
	const angled = text[start] === '<'
	if (angled) start++
	const end = angled ? text.indexOf('>', start) : destinationEnd(text, start)
	const destination = text.slice(start, end)
	const hash = destination.indexOf('#')
	const path = change.file !== undefined ? destinationPath(change.file, angled) : hash < 0 ? destination : destination.slice(0, hash)
	return text.slice(0, start) + path + change.subpath + text.slice(end)
}

/**
 * Rewrites every link to the PDF in a Markdown text: wikilinks and Markdown links, embeds too, frontmatter
 * included, code left alone.
 * @param pdf - the PDF's vault path (see `linkpathMatcher`), or a test for whether a link path names it
 * @returns the new text, the edits (for undo) and the links the notice should list
 */
export function rewriteMarkdownLinks(text: string, pdf: string | ((linkpath: string) => boolean), remap: LinkRemap): RewriteResult {
	const names = typeof pdf === 'string' ? linkpathMatcher(pdf) : pdf
	const code = codeRanges(text)
	const edits: TextEdit[] = []
	const problems: LinkProblem[] = []
	for (const link of scanLinks(text)) {
		if (code.some(([from, to]) => link.from >= from && link.from < to)) continue
		if (!isPdfLinkpath(link.linkpath) || !names(link.linkpath)) continue
		const change = remapSubpath(link.subpath, remap)
		if (change.status !== 'unchanged' && change.status !== 'changed') problems.push({ from: link.from, to: link.to, text: link.text, status: change.status })
		if (change.status === 'unchanged' || leftAsItWas(change.status)) continue
		const insert = rewriteLink(link, change)
		if (insert !== link.text) edits.push({ from: link.from, to: link.to, insert, original: link.text })
	}
	return { text: applyEdits(text, edits).text, edits, problems }
}

/**
 * Rewrites links to the PDF inside every string of a JSON text (a drawing's or sheet's line, a text box in a
 * companion note): each string is read as Markdown. Only changed strings are re-written, so the rest of the
 * JSON stays as it was. (A `.canvas` file node keeps its `file` and `subpath` apart, with no link text: use
 * `remapSubpath` on its `subpath` there.)
 * @param pdf - as for `rewriteMarkdownLinks`
 * @returns the new JSON, the edits (each a whole string literal) and the problem links (at their string)
 */
export function rewriteJsonLinks(json: string, pdf: string | ((linkpath: string) => boolean), remap: LinkRemap): RewriteResult {
	const edits: TextEdit[] = []
	const problems: LinkProblem[] = []
	for (const m of json.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
		let value: unknown
		try {
			value = JSON.parse(m[0])
		} catch {
			// Not a valid JSON string (a bad escape): it holds no link we could write back safely.
			continue
		}
		if (typeof value !== 'string' || !/\.pdf/i.test(value)) continue
		const inner = rewriteMarkdownLinks(value, pdf, remap)
		for (const problem of inner.problems) problems.push({ ...problem, from: m.index, to: m.index + m[0].length })
		if (!inner.edits.length) continue
		// Written the way companion lines write it, so a section marker can't appear raw in a block.
		const insert = noteJson(inner.text)
		edits.push({ from: m.index, to: m.index + m[0].length, insert, original: m[0] })
	}
	return { text: applyEdits(json, edits).text, edits, problems }
}

/**
 * Makes edits, each where its `original` text still is: at its offset, or (when the text around it changed
 * since) at the nearest place that text occurs, never overlapping another edit. Edits whose text is gone are
 * skipped, not forced.
 * @returns the new text, the edits as made (offsets in the input text) and the skipped ones
 */
export function applyEdits(text: string, edits: readonly TextEdit[]): { text: string; applied: TextEdit[]; skipped: TextEdit[] } {
	const applied: TextEdit[] = []
	const skipped: TextEdit[] = []
	const overlaps = (from: number, to: number) => applied.some((e) => from < e.to && to > e.from && !(from === to && (from === e.from || from === e.to)))
	for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
		const length = edit.original.length
		let at = text.slice(edit.from, edit.from + length) === edit.original && !overlaps(edit.from, edit.from + length) ? edit.from : -1
		if (at < 0 && length) {
			let best = Infinity
			for (let i = text.indexOf(edit.original); i >= 0; i = text.indexOf(edit.original, i + 1)) {
				if (!overlaps(i, i + length) && Math.abs(i - edit.from) < best) {
					best = Math.abs(i - edit.from)
					at = i
				}
			}
		}
		if (at < 0) skipped.push(edit)
		else applied.push({ ...edit, from: at, to: at + length })
	}
	applied.sort((a, b) => a.from - b.from)
	let out = ''
	let cursor = 0
	for (const edit of applied) {
		out += text.slice(cursor, edit.from) + edit.insert
		cursor = edit.to
	}
	return { text: out + text.slice(cursor), applied, skipped }
}

/**
 * The edits that undo `edits`, with offsets in the text they produced: *Undo link changes*. Give it the
 * edits as made (`applyEdits`'s `applied`, or a rewrite's `edits`); apply the result with `applyEdits`, which
 * finds each link again if the note changed in between.
 */
export function invertEdits(edits: readonly TextEdit[]): TextEdit[] {
	let shift = 0
	return [...edits]
		.sort((a, b) => a.from - b.from)
		.map((edit) => {
			const from = edit.from + shift
			shift += edit.insert.length - (edit.to - edit.from)
			return { from, to: from + edit.insert.length, insert: edit.original, original: edit.insert }
		})
}

/*
	──────────────────────────────
	   Links in each kind of file
	──────────────────────────────
	The pure half of "links follow page changes" for the places Oxidian itself knows: a note's Markdown
	links, the JSON lines of fenced blocks (drawings, sheets, other PDFs' companion notes), an Obsidian
	Canvas file and the core Bookmarks list. Each returns edits (for *Undo link changes*) and the links
	the notice lists; `link-holders.ts` reads and writes the files.

	→ KEY: the shared comments system's `<!-- oxidian-comments -->` sections are left alone in every note:
	  their links are rewritten by the comments code's own holder (Docs/PDFs (design).md → When pages
	  change, links follow), and two writers in one section would fight.
	→ NOTE: fenced blocks are code to the Markdown pass (`rewriteMarkdownLinks` skips them), so a link in
	  a drawing's JSON line is rewritten once, by its block pass, never twice.
*/

import { findFencedBlocks } from '../core/companion'
import { applyEdits, remapSubpath, rewriteJsonLinks, rewriteMarkdownLinks, type LinkChange, type LinkProblem, type LinkRemap, type TextEdit } from '../core/rewrite'

/** A test for whether a link path, as written in the file being rewritten, names the PDF. */
export type NamesPdf = (linkpath: string) => boolean

/** A rewritten text: the edits made (offsets in the old text) and the links the notice lists. */
export interface TextRewrite {
	text: string
	edits: TextEdit[]
	problems: LinkProblem[]
}

/** The shared comments system's section markers (Docs/Comments (design).md). */
const commentsSection = /<!-- oxidian-comments -->[\s\S]*?(?:<!-- \/oxidian-comments -->|$)/g

/** Where a note's comments sections are, as [from, to) ranges. */
export function commentRanges(text: string): [number, number][] {
	return [...text.matchAll(commentsSection)].map((m) => [m.index, m.index + m[0].length])
}

/** Whether [from, to) lies inside one of the ranges. */
const inside = (ranges: readonly [number, number][], from: number, to: number) => ranges.some(([start, end]) => from >= start && to <= end)

/**
 * A note's Markdown links and embeds to the PDF rewritten (frontmatter included, code and comments
 * sections left alone).
 *
 * @param namesPdf - whether a link path names the PDF, as resolved from this note
 * @param remap - with `files` as link paths written from this note
 */
export function rewriteNoteLinks(text: string, namesPdf: NamesPdf, remap: LinkRemap): TextRewrite {
	const result = rewriteMarkdownLinks(text, namesPdf, remap)
	const skip = commentRanges(text)
	if (!skip.length) return result
	const edits = result.edits.filter((edit) => !inside(skip, edit.from, edit.to))
	return { text: applyEdits(text, edits).text, edits, problems: result.problems.filter((p) => !inside(skip, p.from, p.to)) }
}

/**
 * The links in every fenced block of one language rewritten, each JSON line's strings read as Markdown
 * (a drawing's `pdf` and `quote` elements' `link` and `text`, a sheet cell's `input`, a text box in a
 * companion note).
 *
 * @param language - the fence's info word: `oxidian-drawing`, `oxidian-sheet`, `oxidian-pdf`
 */
export function rewriteBlockLinks(text: string, language: string, namesPdf: NamesPdf, remap: LinkRemap): TextRewrite {
	const edits: TextEdit[] = []
	const problems: LinkProblem[] = []
	for (const block of findFencedBlocks(text, language)) {
		const inner = rewriteJsonLinks(block.source, namesPdf, remap)
		for (const edit of inner.edits) edits.push({ ...edit, from: edit.from + block.contentFrom, to: edit.to + block.contentFrom })
		for (const problem of inner.problems) problems.push({ ...problem, from: problem.from + block.contentFrom, to: problem.to + block.contentFrom })
	}
	return { text: edits.length ? applyEdits(text, edits).text : text, edits, problems }
}

/**
 * Whether a file's text mentions a file name, as written or percent-encoded (Markdown links encode
 * spaces): the cheap test that decides which files are parsed at all, since fenced blocks aren't in
 * Obsidian's metadata cache.
 *
 * @param name - the file's name with extension (`Paper One.pdf`)
 */
export function mentionsFile(text: string, name: string): boolean {
	const lower = text.toLowerCase()
	const forms = new Set([name, encodeURI(name), encodeURIComponent(name), name.replace(/ /g, '%20')].map((form) => form.toLowerCase()))
	for (const form of forms) if (lower.includes(form)) return true
	return false
}

/*
	──────────────────────────────
	        Obsidian Canvas
	──────────────────────────────
*/

/** A JSON string literal's place in a text and its value. */
interface StringSpan {
	value: string
	from: number
	to: number
}

/** The string-valued members of each JSON object, with their places: enough to edit a value in place. */
type ObjectSpans = Map<string, StringSpan>

/**
 * Every JSON object in a text, with its string members' places, in document order. A tiny reader of
 * its own because a canvas file is rewritten by editing two values in place: re-serialising the whole
 * file would rewrite every line, and *Undo* finds edits again by their text.
 *
 * @returns the objects, or null when the text isn't JSON
 */
export function jsonObjects(text: string): ObjectSpans[] | null {
	const objects: ObjectSpans[] = []
	// Sticky patterns match at `lastIndex` only, so the reader never copies the rest of the text.
	const stringAt = /"(?:[^"\\\n]|\\.)*"/y
	const literalAt = /-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null/y
	let at = 0
	const space = () => {
		while (at < text.length && /\s/.test(text[at])) at++
	}
	const string = (): StringSpan => {
		stringAt.lastIndex = at
		const match = stringAt.exec(text)
		if (!match) throw new SyntaxError('string')
		const from = at
		at += match[0].length
		return { value: JSON.parse(match[0]) as string, from, to: at }
	}
	const value = (depth: number): StringSpan | undefined => {
		if (depth > 64) throw new SyntaxError('depth')
		space()
		const c = text[at]
		if (c === '"') return string()
		if (c === '{') {
			at++
			const members: ObjectSpans = new Map()
			objects.push(members)
			space()
			if (text[at] === '}') return (at++, undefined)
			for (;;) {
				space()
				const key = string().value
				space()
				if (text[at++] !== ':') throw new SyntaxError(':')
				const member = value(depth + 1)
				if (member) members.set(key, member)
				space()
				if (text[at] === ',') at++
				else if (text[at] === '}') return (at++, undefined)
				else throw new SyntaxError('}')
			}
		}
		if (c === '[') {
			at++
			space()
			if (text[at] === ']') return (at++, undefined)
			for (;;) {
				value(depth + 1)
				space()
				if (text[at] === ',') at++
				else if (text[at] === ']') return (at++, undefined)
				else throw new SyntaxError(']')
			}
		}
		literalAt.lastIndex = at
		const literal = literalAt.exec(text)
		if (!literal) throw new SyntaxError('value')
		at += literal[0].length
		return undefined
	}
	try {
		value(0)
		space()
		return at === text.length ? objects : null
	} catch {
		// Not JSON (a canvas mid-write, or another tool's file): nothing in it is rewritten.
		return null
	}
}

/**
 * A canvas file's links to the PDF rewritten: file nodes (`file` and `subpath`, kept apart in a canvas)
 * and the Markdown of text nodes.
 *
 * @param pdfPath - the PDF's vault path, as file nodes name it
 * @param pathRemap - the remap with `files` as VAULT paths (file nodes hold paths, not links)
 * @param linkRemap - the remap with `files` as link paths written from this canvas (text nodes)
 */
export function rewriteCanvasLinks(text: string, pdfPath: string, namesPdf: NamesPdf, pathRemap: LinkRemap, linkRemap: LinkRemap): TextRewrite {
	const objects = jsonObjects(text)
	if (!objects) return { text, edits: [], problems: [] }
	const edits: TextEdit[] = []
	const problems: LinkProblem[] = []
	for (const node of objects) {
		const file = node.get('file')
		const subpath = node.get('subpath')
		if (node.get('type')?.value !== 'file' || file?.value !== pdfPath || !subpath) continue
		const change = remapSubpath(subpath.value, pathRemap)
		if (change.status === 'unchanged') continue
		if (change.status !== 'changed') problems.push({ from: subpath.from, to: subpath.to, text: `${file.value}${subpath.value}`, status: change.status })
		if (change.status === 'deleted') continue
		edits.push({ from: subpath.from, to: subpath.to, insert: JSON.stringify(change.subpath), original: text.slice(subpath.from, subpath.to) })
		if (change.file !== undefined && change.file !== file.value) edits.push({ from: file.from, to: file.to, insert: JSON.stringify(change.file), original: text.slice(file.from, file.to) })
	}
	// Text nodes hold Markdown; their strings are the only others that can hold a link with a page.
	const inText = rewriteJsonLinks(text, namesPdf, linkRemap)
	const taken = (edit: TextEdit) => edits.some((e) => edit.from < e.to && edit.to > e.from)
	for (const edit of inText.edits) if (!taken(edit)) edits.push(edit)
	problems.push(...inText.problems)
	return { text: edits.length ? applyEdits(text, edits).text : text, edits, problems }
}

/*
	──────────────────────────────
	        Core Bookmarks
	──────────────────────────────
*/

/** A core Bookmarks entry, as far as it is read here (its other fields are kept as they are). */
export interface BookmarkItem {
	type: string
	path?: string
	subpath?: string
	title?: string
	items?: BookmarkItem[]
	[key: string]: unknown
}

/** One bookmark changed: the entry and its path and subpath before, for *Undo*. */
export interface BookmarkChange {
	item: BookmarkItem
	path: string
	subpath: string
}

/**
 * The core Bookmarks entries to the PDF rewritten in place (groups included).
 *
 * @param pathRemap - with `files` as vault paths, as bookmarks name files
 * @returns what changed (to put back on *Undo*) and the bookmarks the notice lists
 */
export function rewriteBookmarks(items: BookmarkItem[], pdfPath: string, pathRemap: LinkRemap): { changes: BookmarkChange[]; problems: { text: string; status: Exclude<LinkChange, 'unchanged' | 'changed'> }[] } {
	const changes: BookmarkChange[] = []
	const problems: { text: string; status: Exclude<LinkChange, 'unchanged' | 'changed'> }[] = []
	const walk = (list: BookmarkItem[], depth: number) => {
		for (const item of list) {
			if (item.type === 'group' && Array.isArray(item.items) && depth < 32) walk(item.items, depth + 1)
			if (item.type !== 'file' || item.path !== pdfPath || !item.subpath) continue
			const change = remapSubpath(item.subpath, pathRemap)
			if (change.status === 'unchanged') continue
			if (change.status !== 'changed') problems.push({ text: item.title || `${item.path}${item.subpath}`, status: change.status })
			if (change.status === 'deleted') continue
			changes.push({ item, path: item.path, subpath: item.subpath })
			item.subpath = change.subpath
			if (change.file !== undefined) item.path = change.file
		}
	}
	walk(items, 0)
	return { changes, problems }
}

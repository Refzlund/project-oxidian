import { holdsCut } from '../../shared/held-work'
import { chartBlock } from '../charts/block-source'
import { calloutWithSource } from '../pdf/core/source'
import { plotBlock } from '../plots/plot-source'
import { canvasElements, commentsFromClipboard, fromClipboard, insideFrame, toClipboard, type ClipboardComments } from './edit'
import { boundsOf, contains } from './geometry'
import { withoutFormatting } from './format'
import { embedMarkdown, isWebSrc } from './embed'
import { isEmoji } from './icon-search'
import { mindOf, mindTrees, type MindTree } from './mindmap'
import { isChart, isPath, isPdf, isPiece, isPlot, isQuote, isStroke, type BoxElement, type DrawingElement } from './model'

/*
	──────────────────────────────
	   Copied elements as Markdown
	──────────────────────────────
	What a copy from a drawing pastes into a note: each element as a note would hold it. Images and
	frames as embeds, texts, labels and tables as their Markdown, emoji icons as the emoji, charts as
	chart blocks, plots as plot blocks, a mind map as a nested list, and a PDF's parts as a note holds them (a
	quote as its callout with its source line, a region or page as its embed). Shapes and ink with no text have
	no Markdown, so they're left out.

	→ The clipboard's text is this Markdown, so a note gets what it can show. The elements themselves
	  (every field, for pasting into a drawing) go beside it under their own type (`drawingClipboardType`),
	  and are remembered here too (`copyText`, `pastedFrom`).
	→ GOTCHA: the remembered copy is for text that comes back without that type: `navigator.clipboard`
	  (the menu's Paste) reads plain text only. It's matched with line endings evened out, since Windows'
	  clipboard hands text back with `\r\n`.
*/

/** How the drawing writes links to files; both follow the vault's link settings. */
export interface MarkdownLinks {
	/** `![[Photo.png]]` for an image's vault path. */
	embed(path: string): string
	/**
	 * `![[Drawing#Frame]]` for a frame; missing where the drawing isn't a note of its own, and empty for a
	 * frame that can't be embedded (its contents are written instead).
	 */
	frame?(name: string): string
}

/** One element's (or one mind map's) Markdown, with where it sits, for putting them in reading order. */
interface Piece {
	x: number
	y: number
	markdown: string
}

/** Rows closer than this (drawing units) are read as one row, left to right. */
const sameRow = 12

/**
 * The elements as Markdown for a note, in reading order (top to bottom, then left to right), separated
 * by blank lines. Empty when none of them has any. Comment pins bring nothing: a drawing pasted into a
 * note (or a sheet) brings no comments along.
 */
export function elementsAsMarkdown(all: readonly DrawingElement[], links: MarkdownLinks): string {
	const elements = canvasElements(all)
	const pieces: Piece[] = []
	const covered = new Set<string>()

	// A frame embedded shows what's in it (frames inside it too), so that isn't written again. Biggest
	// first, so a frame in an embedded one isn't embedded a second time.
	const frames = elements.filter((el) => el.type === 'frame').sort((a, b) => b.w * b.h - a.w * a.h)
	for (const el of frames) {
		const link = el.type === 'frame' && !covered.has(el.id) && el.name?.trim() ? (links.frame?.(el.name.trim()) ?? '') : ''
		if (!link) continue
		const box = boundsOf(el)
		pieces.push({ x: box.x, y: box.y, markdown: link })
		covered.add(el.id)
		for (const inner of insideFrame(elements, el)) covered.add(inner.id)
		for (const inner of frames) if (inner !== el && contains(box, boundsOf(inner))) covered.add(inner.id)
	}

	const open = elements.filter((el) => !covered.has(el.id))
	for (const tree of mindTrees(open)) {
		const { x, y } = boundsOf(tree.root)
		const markdown = mindMapList(tree)
		if (markdown) pieces.push({ x, y, markdown })
	}

	for (const el of open) {
		if (mindOf(el)) continue
		const markdown = elementMarkdown(el, links)
		if (!markdown) continue
		const { x, y } = boundsOf(el)
		pieces.push({ x, y, markdown })
	}

	pieces.sort((a, b) => (Math.abs(a.y - b.y) < sameRow ? a.x - b.x : a.y - b.y))
	return pieces.map((p) => p.markdown).join('\n\n')
}

/** One element that isn't an idea of a mind map; empty when it has nothing a note could hold. */
function elementMarkdown(el: DrawingElement, links: MarkdownLinks): string {
	if (isStroke(el)) return ''
	if (isChart(el)) return chartBlock(el.chart)
	if (isPlot(el)) return typeof el.plot === 'string' ? plotBlock(el.plot) : ''
	if (el.type === 'image') return typeof el.src === 'string' && el.src ? links.embed(el.src) : ''
	// An embed: its note or block embedded the same way (`![[Note#^id|caption]]`); a video Obsidian embeds in
	// notes too as `![caption](url)`; any other site as its link (a note would draw `![](…)` as a broken picture).
	if (el.type === 'embed') {
		if (typeof el.src !== 'string' || !el.src) return ''
		const embed = { src: el.src, caption: typeof el.caption === 'string' ? el.caption : undefined }
		if (!isWebSrc(el.src) || notesEmbed(el.src)) return embedMarkdown(embed)
		const caption = embed.caption?.replace(/[\[\]\n]/g, ' ').trim()
		return caption ? `[${caption}](${el.src.trim()})` : el.src.trim()
	}
	if (el.type === 'icon') return typeof el.icon === 'string' && isEmoji(el.icon) ? el.icon : ''
	// A PDF's parts as *Copy quote* and a region's embed write them, their links as they were pasted (a vault's
	// Markdown links stay Markdown links): the source is what a quote exists to keep, and the same text pastes
	// back into a drawing as the same part (`pdf-element.ts` `pdfPartFromPaste`).
	if (isQuote(el)) return calloutWithSource(el.text, el.link)
	if (isPdf(el)) return el.link.startsWith('!') ? el.link : `!${el.link}`
	// A moved part of a page, as the part of the PDF it is (`piece-element.ts` `copiedPieces` gave it the link).
	if (isPiece(el)) return typeof el.link === 'string' ? `!${el.link}` : ''
	// A frame here wasn't embedded (no name, or no note to embed it from): its contents are written instead.
	if (el.type === 'frame') return ''
	// Texts, shapes' labels and lines' labels (a table is a text holding a Markdown table). Without a table's
	// marks and rules: in a note, the note's own rules would decide what its `<o-N>` look like.
	return withoutFormatting((isPath(el) ? el.text : (el as BoxElement).text) ?? '').trim()
}

/** A mind map as a nested list, its root first and each idea under its parent. */
function mindMapList(tree: MindTree): string {
	const lines: string[] = []
	const walk = (idea: BoxElement, depth: number) => {
		const text = oneLine(idea.text ?? '')
		lines.push(`${'\t'.repeat(depth)}- ${text}`)
		for (const child of tree.children.get(idea.id) ?? []) walk(child, depth + 1)
	}
	walk(tree.root, 0)
	return lines.every((line) => /^\t*- $/.test(line)) ? '' : lines.join('\n')
}

/** An idea's text on one line, as a list item holds it (its own lines joined by spaces). */
function oneLine(text: string): string {
	return withoutFormatting(text)
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
		.join(' ')
}

/*
	──────────────────────────────
	        What was copied
	──────────────────────────────
	The last copy from any drawing (in this Obsidian), to know its text again when it's pasted.
*/

/** The elements' own clipboard type, beside the Markdown, which only drawings read. */
export const drawingClipboardType = 'application/x-oxidian-drawing'

/** The last copy: the text put on the clipboard (line endings evened out), the elements it was made from, and their comments. */
let lastCopy: { text: string; elements: readonly DrawingElement[]; comments: ClipboardComments | null } | null = null
/** That one, while it is of a cut that hasn't been pasted: the menu's Paste gets only its text from the clipboard. */
let unpasted: object | null = null
holdsCut('shapes that were cut', () => unpasted)

/**
 * The clipboard text for copied elements, remembered so pasting it into a drawing gives the elements
 * back. Their Markdown; where they have none (shapes, ink), the drawing's own form of them, which only
 * drawings read. Comment pins are left out of both; `comments` (the pins on them, with their threads'
 * lines) are remembered with the copy, for a paste into a drawing that only gets the text back.
 * @param isCut - they go from the drawing with it
 */
export function copyText(all: readonly DrawingElement[], links: MarkdownLinks, comments?: ClipboardComments, isCut = false): string {
	const elements = canvasElements(all)
	const text = elementsAsMarkdown(elements, links) || toClipboard(elements, comments)
	lastCopy = { text: evenLines(text), elements, comments: comments?.pins.length ? comments : null }
	unpasted = isCut ? lastCopy : null
	return text
}

/**
 * The elements a paste stands for: those under the drawing's own type (`own`), when it came with one;
 * else the last copy's when the text is that copy's, or those written in the text when it's the drawing's
 * own form (as copies without Markdown are). Null for any other text.
 */
export function pastedFrom(text: string, own?: string): DrawingElement[] | null {
	const isLast = !!lastCopy && !!text && evenLines(text) === lastCopy.text
	if (isLast) unpasted = null
	const fromOwn = own ? fromClipboard(own) : null
	if (fromOwn) return fromOwn
	return isLast ? [...lastCopy!.elements] : fromClipboard(text)
}

/** The comments the same paste carries (`pastedFrom`'s elements' pins and their threads' lines), or null. */
export function pastedComments(text: string, own?: string): ClipboardComments | null {
	if (own && fromClipboard(own)) return commentsFromClipboard(own)
	if (lastCopy && text && evenLines(text) === lastCopy.text) return lastCopy.comments
	return commentsFromClipboard(text)
}

/** The cuts pasted once already (by their token), in any drawing: a second paste of the same cut copies. */
const pastedCuts = new Set<string>()

/**
 * @description Which of a paste's comment threads keep their ids (Docs/Comments (design).md → Cut and copy): on
 *   a cut's first paste, every thread not already anchored where it's pasted (in the same drawing, that's the
 *   thread moving); on a copy, or a cut pasted before, none. Records the cut as pasted.
 * @param anchored - the threads anchored in the file pasted into
 * @returns undefined when every thread is copied
 */
export function keptByPaste(comments: ClipboardComments, anchored: ReadonlySet<string>): ((thread: string) => boolean) | undefined {
	const cut = comments.cut
	if (!cut || pastedCuts.has(cut.token)) return undefined
	pastedCuts.add(cut.token)
	return (thread) => !anchored.has(thread)
}

/** Text with `\r\n` (and lone `\r`) line endings as `\n`, and no line breaks at the end. */
const evenLines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\n+$/, '')

/**
 * Whether text is selected inside an element (a host's background: a PDF's pages). Copying and cutting are
 * that text's then, not the selected elements': the text is what the person sees selected.
 */
export function textSelectedIn(el: Node | null | undefined, selection: Selection | null): boolean {
	if (!el || !selection || selection.isCollapsed || !selection.rangeCount) return false
	return el.contains(selection.getRangeAt(0).commonAncestorContainer)
}

/** Web addresses a note embeds itself when written `![](url)`: YouTube's and X's (Obsidian 1.15). */
function notesEmbed(src: string): boolean {
	try {
		const host = new URL(src.trim()).hostname.replace(/^(www|m)\./, '')
		return ['youtube.com', 'youtu.be', 'twitter.com', 'x.com'].includes(host)
	} catch {
		// (Recovered: an address the browser can't read isn't one a note would embed.)
		return false
	}
}

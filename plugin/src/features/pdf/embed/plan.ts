import { displayMatrix, displaySize, rectToDisplay, type DisplayBox } from '../core/coords'
import { scanLinks } from '../core/link'
import { codeRanges } from '../core/rewrite'
import { embedLayers, type Annotation, type EmbedKind, type EmbedLayer, type PageGeometry, type PageNumber, type PdfTarget, type UserRect } from '../core/types'
import { annotationBoxes } from '../view/targets'

/*
	──────────────────────────────
	      What an embed shows
	──────────────────────────────
	The pure decisions behind `![[Paper.pdf#…]]` (design → Rectangles, pages and page ranges): a region or
	pages, which annotation layers, where a region sits on its page as shown, how big a canvas draws it sharp,
	and how the `annotations=` parameter is written back into the note when the embed's menu changes it.
	A link to a passage (`id=`, else `selection=`: design → Links, "Resolving a link") shows the page it's on
	with the passage marked, scrolled into a hover preview's view ("Hovering shows the passage, the way
	Obsidian previews headings").

	→ KEY: a region is clipped in DISPLAY space (y down, after `/Rotate`), the space PDF.js renders in, so the
	  canvas shift that draws only the region is exact for every rotation (`core/coords.ts`).
	→ KEY: writing `annotations=` back touches that one parameter of that one link and nothing else, byte for
	  byte, so Obsidian's and PDF++'s parameters keep their order and spelling.
*/

/** A passage a link names, to mark on its page: an annotation found by `id=`, or Obsidian's `selection=`. */
export type EmbedPassage = { page: PageNumber; annotation: Annotation } | { page: PageNumber; selection: [number, number, number, number] }

/** What an embed draws: one region of a page, or pages (one, a range, a list, or the whole PDF). */
export type EmbedPlan =
	| { kind: 'region'; page: PageNumber; rect: UserRect }
	/**
	 * `whole`: no page was named (`![[Paper.pdf]]`); `scroll`: more than one page, shown in a scrolling box;
	 * `passage`: a passage to mark on the one page shown.
	 */
	| { kind: 'pages'; pages: PageNumber[]; whole: boolean; scroll: boolean; passage?: EmbedPassage }

/**
 * What a link's target asks an embed to show, within a PDF of `numPages` pages. Pages past the end are
 * dropped (an empty `pages` means none of the named pages exist); a `rect=` without a page is on page 1, as
 * PDF++ reads it. A passage is the page it's on, marked: `id=` first (it follows the passage when the PDF
 * changes, so its page may not be the link's), then `selection=` on the link's page (as `view/targets.ts`).
 * @param annotations - the companion note's annotations, for `id=`
 */
export function embedPlan(target: PdfTarget, numPages: number, annotations: readonly Annotation[] = []): EmbedPlan {
	if (target.rect) {
		const page = target.page ?? 1
		if (page <= numPages) return { kind: 'region', page, rect: target.rect }
		return { kind: 'pages', pages: [], whole: false, scroll: false }
	}
	const byId = target.id ? annotations.find((a) => a.id === target.id && !a.unplaced) : undefined
	if (byId && byId.page >= 1 && byId.page <= numPages) return { kind: 'pages', pages: [byId.page], whole: false, scroll: false, passage: { page: byId.page, annotation: byId } }
	const page = target.page
	if (target.selection && page !== undefined && page >= 1 && page <= numPages) return { kind: 'pages', pages: [page], whole: false, scroll: false, passage: { page, selection: target.selection } }
	const named = target.pages ?? (target.page !== undefined ? [target.page] : null)
	if (!named) {
		const pages = Array.from({ length: numPages }, (_, i) => i + 1)
		return { kind: 'pages', pages, whole: true, scroll: true }
	}
	const pages = named.filter((p) => p >= 1 && p <= numPages)
	return { kind: 'pages', pages, whole: false, scroll: named.length > 1 }
}

/**
 * A region's box within its page as shown (points, y down from the shown page's top-left), clipped to the
 * page; null when the rectangle misses the page entirely.
 * @param viewRotate - an extra turn (embeds use none)
 */
export function regionBox(geometry: PageGeometry, rect: UserRect, viewRotate = 0): DisplayBox | null {
	const shown = rectToDisplay(displayMatrix(geometry, viewRotate), rect)
	const page = displaySize(geometry, viewRotate)
	const x1 = Math.max(0, shown.x)
	const y1 = Math.max(0, shown.y)
	const x2 = Math.min(page.w, shown.x + shown.w)
	const y2 = Math.min(page.h, shown.y + shown.h)
	return x2 > x1 && y2 > y1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null
}

/**
 * Where a passage is on its page as shown (points, display space): the annotation's boxes, or the rectangles
 * `selection=` names (read from the page's text by the embed).
 * @param selection - for a `selection=` passage, its rectangles in user space; null when they couldn't be read
 */
export function passageBoxes(passage: EmbedPassage, geometry: PageGeometry, selection: readonly UserRect[] | null): DisplayBox[] {
	const matrix = displayMatrix(geometry)
	if ('annotation' in passage) return annotationBoxes(passage.annotation, matrix, geometry)
	return (selection ?? []).map((rect) => rectToDisplay(matrix, rect))
}

/** A box as shares (percent) of the part of the page shown, for marks that scale with the picture. */
export function percentOf(box: DisplayBox, shown: DisplayBox): { left: number; top: number; width: number; height: number } {
	return { left: ((box.x - shown.x) / shown.w) * 100, top: ((box.y - shown.y) / shown.h) * 100, width: (box.w / shown.w) * 100, height: (box.h / shown.h) * 100 }
}

/**
 * The scroll position that brings a mark to the middle of a scrolling view (as Obsidian centres a heading it
 * previews), never before the top.
 * @param scrollTop - the view's scroll position now
 * @param view - the view's top and height (client pixels)
 * @param mark - the mark's top and height (client pixels)
 */
export function centredScroll(scrollTop: number, view: { top: number; height: number }, mark: { top: number; height: number }): number {
	return Math.max(0, scrollTop + mark.top - view.top - (view.height - mark.height) / 2)
}

/** How a canvas draws a part of a page: its pixel size, and PDF.js's `scale` and `transform` for that part. */
export interface CanvasPlan {
	/** Canvas pixels per point. */
	scale: number
	width: number
	height: number
	/** Shifts the page so the part's top-left lands on the canvas's (PDF.js's `render({ transform })`). */
	transform: [number, number, number, number, number, number]
}

/**
 * The canvas that draws `box` (points, display space) at `pixelsPerPoint`, lowered when it would hold more
 * than `maxPixels` (phones kill a web view holding too many canvases).
 * @param pixelsPerPoint - device pixels per point: shown CSS pixels per point × the device pixel ratio
 */
export function canvasPlan(box: DisplayBox, pixelsPerPoint: number, maxPixels = canvasBudget.desktop): CanvasPlan {
	const wanted = Math.max(0.01, pixelsPerPoint)
	const area = box.w * box.h * wanted * wanted
	const scale = area > maxPixels ? Math.sqrt(maxPixels / (box.w * box.h)) : wanted
	return {
		scale,
		width: Math.max(1, Math.ceil(box.w * scale)),
		height: Math.max(1, Math.ceil(box.h * scale)),
		transform: [1, 0, 0, 1, -box.x * scale, -box.y * scale]
	}
}

/** Pixels a canvas may hold, on a computer and on a phone (as the view's own budget). */
export const canvasBudget = { desktop: 16_777_216, mobile: 4_194_304 }

/** How each layer is named to people (the embed's menu, the settings page). */
export const layerNames: Record<EmbedLayer, string> = {
	highlights: 'Highlights',
	ink: 'Ink',
	shapes: 'Shapes',
	text: 'Text and snippets',
	comments: 'Comments',
	bookmarks: 'Bookmarks',
	covers: 'Cleared areas and moved parts'
}

/** Each kind of embed as the settings name it, with the link that makes one. */
export const embedKindNames: Record<EmbedKind, { name: string; example: string }> = {
	region: { name: 'Regions', example: '![[Paper.pdf#page=3&rect=…]]' },
	page: { name: 'Pages', example: '![[Paper.pdf#page=3]]' },
	range: { name: 'Page ranges', example: '![[Paper.pdf#page=3-5]] or #page=3,5,9' },
	whole: { name: 'Whole PDFs', example: '![[Paper.pdf]]' }
}

/** Layers as the `embedLayers` setting writes them: a comma list in the canonical order, or `none`. */
export function layersSetting(layers: readonly EmbedLayer[]): string {
	const ordered = embedLayers.filter((layer) => layers.includes(layer))
	return ordered.length ? ordered.join(',') : 'none'
}

/**
 * The layers a setting names (`highlights,ink`, `none`); unknown names are ignored, and an empty or unreadable
 * setting means every layer (the design's default).
 */
export function layersFromSetting(setting: string): EmbedLayer[] {
	const text = setting.trim().toLowerCase()
	if (text === 'none') return []
	const named = text
		.split(',')
		.map((part) => part.trim())
		.filter((part): part is EmbedLayer => (embedLayers as readonly string[]).includes(part))
	return named.length ? embedLayers.filter((layer) => named.includes(layer)) : [...embedLayers]
}

/**
 * Which kind of embed a link makes, for its default layers: a region (`rect=`), one page (a page, or a passage:
 * `id=`, or `selection=` on a page, shows the one page it's on), several (a range or a list), or the whole PDF
 * (no page named).
 * → NOTE: decided from the link alone, before the companion is read: an `id=` whose annotation is gone shows
 *   what the rest of the link names (`embedPlan`), with one page's layers still.
 */
export function embedKindOf(target: PdfTarget): EmbedKind {
	if (target.rect) return 'region'
	if (target.id || (target.selection && target.page !== undefined)) return 'page'
	if (target.pages && target.pages.length > 1) return 'range'
	return target.page !== undefined || target.pages?.length ? 'page' : 'whole'
}

/** The layers an embed shows: its link's `annotations=`, else the setting's default for its kind. */
export function shownLayers(target: PdfTarget, setting: string): Set<EmbedLayer> {
	return new Set(target.annotations ?? layersFromSetting(setting))
}

/** The layers with one switched on or off, in the canonical order. */
export function toggledLayers(layers: ReadonlySet<EmbedLayer>, layer: EmbedLayer): EmbedLayer[] {
	return embedLayers.filter((l) => (l === layer ? !layers.has(l) : layers.has(l)))
}

/**
 * A subpath with its `annotations=` set to `layers`, or removed when they are the default (so a link only
 * says what differs from the setting). Every other parameter stays as written, in its place.
 * @param subpath - with its `#`, or `''`
 * @returns the new subpath, with its `#` (or `''` when nothing is left)
 * @example withLayers('#page=3&rect=1,2,3,4', ['highlights'], 'highlights,ink') === '#page=3&rect=1,2,3,4&annotations=highlights'
 */
export function withLayers(subpath: string, layers: readonly EmbedLayer[], setting: string): string {
	const ordered = embedLayers.filter((l) => layers.includes(l))
	const fallback = layersFromSetting(setting)
	const isDefault = ordered.length === fallback.length && ordered.every((l, i) => fallback[i] === l)
	const value = ordered.length ? ordered.join(',') : 'none'
	const parts = (subpath.startsWith('#') ? subpath.slice(1) : subpath).split('&').filter(Boolean)
	const at = parts.findIndex((part) => part.split('=')[0] === 'annotations')
	if (isDefault) {
		if (at >= 0) parts.splice(at, 1)
	} else if (at >= 0) parts[at] = `annotations=${value}`
	else parts.push(`annotations=${value}`)
	return parts.length ? `#${parts.join('&')}` : ''
}

/** Where an embed sits in its note, as far as its host can tell. */
export interface EmbedHint {
	/** An offset in the note at or inside the embed (Live Preview's `posAtDOM`). */
	pos?: number
	/** The first line of the section holding it (Reading view's section info), and its order among the same embeds there. */
	line?: number
	ordinal?: number
}

/** One embed found in a note's text. */
export interface LocatedEmbed {
	from: number
	to: number
	/** The subpath as written, with its `#` (`''` when the link has none). */
	subpath: string
	/** Where the subpath starts in the note, or where one would go when there's none: right after the path. */
	subpathFrom: number
	form: 'wiki' | 'markdown'
}

/** Offset of the start of each line. */
function lineStarts(text: string): number[] {
	const starts = [0]
	for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
	return starts
}

/**
 * Where a found link's path ends inside its text (where its subpath starts, or would): after a wikilink's
 * path; at the end of a Markdown link's destination path, which may hold balanced brackets
 * (`Paper (1).pdf`) or be written `<in angle brackets>`, and is followed by an optional title.
 */
function pathEnd(link: { text: string; form: 'wiki' | 'markdown' }): number {
	const { text } = link
	if (link.form === 'wiki') return text.search(/#|\\?\||\]\]/)
	const start = text.indexOf('](') + 2
	if (text[start] === '<') return start + 1 + text.slice(start + 1).search(/[#>]/)
	let depth = 0
	for (let i = start; i < text.length; i++) {
		const ch = text[i]
		if (ch === '\\') i++
		else if (ch === '#' || /\s/.test(ch)) return i
		else if (ch === '(') depth++
		else if (ch === ')') {
			if (!depth) return i
			depth--
		}
	}
	return text.length - 1
}

/**
 * Finds the embed `![[src]]` (or `![…](src)`) in a note: the one at `hint.pos`, else the `ordinal`-th from
 * `hint.line`, else the only one. Links inside code are never it (Reading view draws them as text). Null when
 * it can't be told apart from another of the same text.
 * @param src - the embed's link text as Obsidian gives it (`Papers/Paper.pdf#page=3`), compared without alias
 */
export function locateEmbed(text: string, src: string, hint: EmbedHint = {}): LocatedEmbed | null {
	const wanted = src.trim()
	const code = codeRanges(text)
	const same = scanLinks(text).filter((link) => link.embed && `${link.linkpath}${link.subpath}` === wanted && !code.some(([from, to]) => link.from >= from && link.from < to))
	if (!same.length) return null
	let found = null as (typeof same)[number] | null
	// (A position at a link's very end is the next one's start when two are written back to back.)
	if (hint.pos !== undefined) found = same.find((link) => hint.pos! >= link.from && hint.pos! < link.to) ?? null
	if (!found && hint.line !== undefined) {
		const start = lineStarts(text)[hint.line] ?? Infinity
		found = same.filter((link) => link.from >= start)[hint.ordinal ?? 0] ?? null
	}
	if (!found && same.length === 1) found = same[0]
	if (!found) return null
	return { from: found.from, to: found.to, subpath: found.subpath, subpathFrom: found.from + pathEnd(found), form: found.form }
}

/**
 * The note with one embed's subpath replaced, or added right after its path (its alias, size, title and
 * everything else kept as written). In a Markdown link's destination, spaces are written `%20`.
 */
export function replaceEmbedSubpath(text: string, embed: LocatedEmbed, subpath: string): string {
	const written = embed.form === 'markdown' ? subpath.replace(/ /g, '%20') : subpath
	return text.slice(0, embed.subpathFrom) + written + text.slice(embed.subpathFrom + embed.subpath.length)
}

import { parseColor } from '../../shared/colors'
import type { HighlightPaper } from '../../shared/highlight-colors'
import { boundsOf, type Rect } from './geometry'
import { headSize } from './line-style'
import { isPath, isStroke, type DrawingElement } from './model'

/*
	──────────────────────────────
	   Ink split at the paper's edge
	──────────────────────────────
	An element over a host's paper (a PDF's pages) takes its named colours from that paper; beside the pages
	it follows the app's theme (`paper.ts`). One that crosses a page's edge is drawn once per paper it lies
	on, each drawing clipped to its part: on the page in the paper's colours, beside it in the app's. Only
	the drawing is split; the element stays one element (undo, the eraser, selection and moving see one).

	→ KEY: an element drawn once (most of them) is exactly as before: `splitOf` returns null unless the
	  element's reach overlaps a page AND lies on more than one paper, or partly beside every page.
	→ NOTE: elements with text (a text box, a label) aren't split: their text is laid out and measured in
	  the DOM, which drawing it twice would do twice. They keep the paper under their centre.
	→ GOTCHA: a clip on a group isolates it, and the highlighter's blend then mixes with nothing (measured
	  in Obsidian 1.15.1: green over red stayed green under `multiply`). So a highlighter's clip goes on its
	  own path, inside its turned group, so its clip is turned back by the element's angle (`Drawing.svelte`).
*/

/** A page's paper in world units: where it lies, and which paper it is (as highlights' palettes tell them apart). */
export interface PaperArea extends Rect {
	paper: HighlightPaper
}

/** One drawing of a split element: the paper it shows on, and the clip that keeps it there. */
export interface PaperPart {
	/** The paper this part lies on; null for the part beside every page, which follows the app's theme. */
	paper: HighlightPaper | null
	/**
	 * The clip as a path in world units: the overlapped pages of that paper; beside, the element's reach
	 * with every overlapped page cut out (to be filled `evenodd`).
	 */
	clip: string
}

/** The theme a paper's named colours come from: sepia is a light paper. */
export const themeOf = (paper: HighlightPaper | null): 'light' | 'dark' | null => (paper ? (paper === 'dark' ? 'dark' : 'light') : null)

/** Whether a colour value is one of the theme's (a name, or missing), so it looks different on other paper. */
const themed = (value: string): boolean => {
	const { base } = parseColor(value)
	return base !== 'none' && !base.startsWith('#')
}

/**
 * Whether an element would look different over paper than beside it, and can be drawn twice: a highlighter
 * (its palette and blend follow the paper), or a stroke, shape or line without text whose line or fill is a
 * named colour (a line's open end is filled with the background, so a line with ends counts too). A custom
 * `#rrggbb` colour is the same everywhere, so such an element is drawn once.
 */
export function followsPaper(el: DrawingElement): boolean {
	if (el.text) return false
	if (isStroke(el)) return !!el.highlighter || themed(el.stroke ?? 'default') || (el.fill !== undefined && themed(el.fill))
	if (isPath(el)) return themed(el.stroke ?? 'default') || !!(el.startHead && el.startHead !== 'none') || !!(el.endHead && el.endHead !== 'none')
	if (el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'diamond') return themed(el.stroke ?? 'default') || (el.fill !== undefined && themed(el.fill))
	return false
}

/**
 * Where an element's ink can reach, in world units: its box (turned, routed) grown by what its ink adds
 * around its points (a stroke's thickness, a line's widest end). Generous on purpose: a reach too big only
 * splits an element that didn't need it, which draws the same.
 */
export function inkReach(el: DrawingElement): Rect {
	const box = boundsOf(el)
	const pad = isStroke(el) ? Math.max(1, el.size) : headSize(el.strokeWidth ?? 2)
	return { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 }
}

/** The areas sorted by their top, and the tallest: found once per areas list. */
const indexes = new WeakMap<readonly PaperArea[], { sorted: PaperArea[]; tallest: number }>()

/**
 * The areas a box overlaps (touching edges don't), found by their tops: a long PDF's thousand pages aren't
 * each tested for every element.
 */
export function areasIn(areas: readonly PaperArea[], box: Rect): PaperArea[] {
	let index = indexes.get(areas)
	if (!index) {
		const sorted = [...areas].sort((a, b) => a.y - b.y)
		index = { sorted, tallest: sorted.reduce((most, a) => Math.max(most, a.h), 0) }
		indexes.set(areas, index)
	}
	const { sorted, tallest } = index
	// The first area whose top could reach the box: no area starting above `box.y - tallest` reaches down to it.
	let lo = 0
	let hi = sorted.length
	while (lo < hi) {
		const mid = (lo + hi) >> 1
		if (sorted[mid].y < box.y - tallest) lo = mid + 1
		else hi = mid
	}
	const found: PaperArea[] = []
	for (let i = lo; i < sorted.length && sorted[i].y < box.y + box.h; i++) {
		const a = sorted[i]
		if (a.x < box.x + box.w && box.x < a.x + a.w && a.y < box.y + box.h && box.y < a.y + a.h) found.push(a)
	}
	return found
}

/** A rectangle as a closed subpath. */
const rectPath = (r: Rect) => `M${r.x},${r.y}h${r.w}v${r.h}h${-r.w}Z`

/** The order parts are drawn in: beside first, then each paper. */
const order: (HighlightPaper | null)[] = [null, 'light', 'sepia', 'dark']

/**
 * The parts a box of ink splits into over the pages: one per paper it overlaps, and one beside every page
 * when the overlapped pages don't cover it (areas never overlap one another, so their overlaps add up).
 * @returns the parts in drawing order; fewer than two when the box lies on one paper, or beside every page
 */
export function paperParts(reach: Rect, areas: readonly PaperArea[]): PaperPart[] {
	const over = areasIn(areas, reach)
	if (!over.length) return []
	let covered = 0
	const byPaper = new Map<HighlightPaper, PaperArea[]>()
	for (const a of over) {
		const w = Math.min(a.x + a.w, reach.x + reach.w) - Math.max(a.x, reach.x)
		const h = Math.min(a.y + a.h, reach.y + reach.h) - Math.max(a.y, reach.y)
		covered += w * h
		byPaper.set(a.paper, [...(byPaper.get(a.paper) ?? []), a])
	}
	const beside = covered < reach.w * reach.h * (1 - 1e-9)
	const parts: PaperPart[] = []
	for (const paper of order) {
		if (paper === null) {
			if (beside) parts.push({ paper, clip: rectPath(reach) + over.map(rectPath).join('') })
			continue
		}
		const mine = byPaper.get(paper)
		if (mine) parts.push({ paper, clip: mine.map(rectPath).join('') })
	}
	return parts
}

/**
 * How an element is drawn over a host's paper: null to draw it once, as always (no paper, nothing that
 * follows it, or all of it on one paper or beside every page); else once per part, each clipped to it.
 */
export function splitOf(el: DrawingElement, areas: readonly PaperArea[] | null | undefined): PaperPart[] | null {
	if (!areas?.length || !followsPaper(el)) return null
	const parts = paperParts(inkReach(el), areas)
	return parts.length > 1 ? parts : null
}

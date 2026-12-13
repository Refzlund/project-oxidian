import { strokeCss } from '../../shared/colors'
import { highlightCss, type HighlightPaper } from '../../shared/highlight-colors'
import type { DrawingElement, StrokeElement } from './model'
import { highlighterOpacity } from './pen'
import type { DrawingHost } from './session.svelte'

/**
 * The paper under an element (`DrawingHost.paperAt`, a PDF's page), asked at the element's centre: its
 * named colours and the highlighter's blend come from it. Null without a host that has paper, and beside
 * the paper, where the app's theme applies.
 *
 * (The centre of the element's own box: a turn is about it, so it's the same however the element is
 * turned, and a line's or stroke's box is the one its points are kept in.)
 */
export function paperOf(el: Pick<DrawingElement, 'x' | 'y' | 'w' | 'h'>, host: Pick<DrawingHost, 'paperAt'>): 'light' | 'dark' | null {
	if (!host.paperAt) return null
	return host.paperAt(el.x + el.w / 2, el.y + el.h / 2)
}

/**
 * The paper under an element as its highlight palette has it (`DrawingHost.highlightPaperAt`, at its centre as
 * `paperOf` asks): sepia told apart from other light paper; the host's `paperAt` without it.
 */
export function highlightPaperOf(el: Pick<DrawingElement, 'x' | 'y' | 'w' | 'h'>, host: Pick<DrawingHost, 'paperAt' | 'highlightPaperAt'>): HighlightPaper | null {
	if (!host.highlightPaperAt) return paperOf(el, host)
	return host.highlightPaperAt(el.x + el.w / 2, el.y + el.h / 2)
}

/**
 * The classes of something drawn over paper: Obsidian's class for the paper's theme, which its palette is
 * scoped to, and `oxidian-on-paper`, which derives the text and background colours from that palette again
 * (`styles.css`). None beside the paper.
 */
export const paperClass = (paper: 'light' | 'dark' | null) => (paper ? `oxidian-on-paper theme-${paper}` : null)

/** How a highlighter stroke is painted: its fill, its group's opacity, and (on dark paper) its fill's own. */
export interface HighlighterPaint {
	fill: string
	/** The element's group's opacity. */
	opacity: number
	/** The stroke's own fill opacity (over paper); absent where the group carries it. */
	fillOpacity?: number
}

/**
 * How a highlighter stroke is painted over the paper under it: as a text highlight of its colour is, in the
 * paper's highlight palette and blend (`shared/highlight-colors.ts`), so the text under it stays readable. Its
 * opacity goes on its own fill, scaled so the pen's usual opacity (`highlighterOpacity`) draws that colour in
 * full: an opacity on its group makes the group draw apart from the page (an isolated group, measured: the
 * blend then did nothing, so the stroke covered the text, and stood out from white paper at 1.3–1.7 : 1).
 * Beside the pages (a drawing's own canvas) it's painted as any element is: its colour, its opacity on its group.
 * @param paper - the paper under it as its palette has it (`highlightPaperOf`); null beside the pages
 */
export function highlighterPaint(el: Pick<StrokeElement, 'stroke' | 'opacity'>, paper: HighlightPaper | null): HighlighterPaint {
	if (!paper) return { fill: strokeCss(el.stroke), opacity: el.opacity ?? 1 }
	return { fill: highlightCss(el.stroke, paper), opacity: 1, fillOpacity: Math.min(1, (el.opacity ?? 1) / highlighterOpacity) }
}

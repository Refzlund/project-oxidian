import type { DrawingElement } from './model'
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
 * The classes of something drawn over paper: Obsidian's class for the paper's theme, which its palette is
 * scoped to, and `oxidian-on-paper`, which derives the text and background colours from that palette again
 * (`styles.css`). None beside the paper.
 */
export const paperClass = (paper: 'light' | 'dark' | null) => (paper ? `oxidian-on-paper theme-${paper}` : null)

import { stackCards, type StackItem } from '@oxidian/comments/stack'
import type { Point, Rect } from './host'

/*
	Where cards and pins go, as pure arithmetic over the anchors a host reports. See
	Docs/Comments (design).md → The gutter, and impl-plan §3 "Narrow panes, phones and pins mode".

	→ Every placed item's x/y is its box's TOP-LEFT in the host's content layer. A pin's tip is its
	  bottom-left corner, so a pin on a spot sits one pin-height above it.
*/

/** The id a new thread's card has before anything is written. Thread ids are never empty. */
export const DRAFT = ''

/** Space between two stacked gutter cards. */
export const CARD_GAP = 8
/** A pin's size (it is square, with one pointed corner). */
export const PIN_SIZE = 24
/** Space between two pins stacked in a narrow pane's margin. */
export const PIN_GAP = 4
/** A gutter card's height until it has been measured. */
export const DEFAULT_CARD_HEIGHT = 56
/** Below this free width beside the text a gutter turns into pins in the margin. */
export const NARROW_WIDTH = 240

/**
 * How a pane shows its threads.
 * - `gutter`: cards in a column beside the text, stacked, the open one exactly level with its text.
 * - `margin`: a gutter without room for cards: small pins stacked the same way; a card opens as a pop-over.
 * - `pins`: drawings and sheets: each pin on its spot; a card opens as a pop-over.
 */
export type LayoutMode = 'gutter' | 'margin' | 'pins'

/**
 * @description Picks the layout for a host and the room it has.
 * @param presentation - what the host asked for (`CommentHost.presentation`)
 * @param width - the free width of the gutter column, in CSS px
 * @param phone - on a phone a gutter is always too narrow
 */
export function layoutMode(presentation: 'gutter' | 'pins', width: number, phone: boolean): LayoutMode {
	if (presentation === 'pins') return 'pins'
	return phone || width < NARROW_WIDTH ? 'margin' : 'gutter'
}

/** One thing to place: a thread (or the draft) and where its anchor is. */
export interface LayoutItem {
	id: string
	at: Point
}

/** A placed card or pin: its box's top-left, and the anchor it belongs to (for the leader line). */
export interface Placed {
	id: string
	x: number
	y: number
	at: Point
}

/** What `layout` needs. */
export interface LayoutInput {
	mode: LayoutMode
	/** The shown anchors, in reading order (offscreen ones already left out). */
	items: readonly LayoutItem[]
	/** Measured card heights (gutter mode); unmeasured cards count `DEFAULT_CARD_HEIGHT`. */
	heights: ReadonlyMap<string, number>
	/** The open card's id (`DRAFT` for a new thread), which sits exactly at its anchor. */
	open: string | null
	/**
	 * The hovered card or pin and where it is now, when nothing else is open: it stays at that y and the others
	 * make room. A re-layout under the pointer (a card measured anew, an anchor re-read) would otherwise move it
	 * away, and the pointer leaving and coming back would move it again.
	 */
	hold?: { id: string; y: number } | null
}

/**
 * @description Places every item. Gutter cards and margin pins stack in one column at x 0 of the content layer
 *   (the host puts that layer where the column goes), each level with its anchor unless the one above pushes
 *   it down; the open one sits exactly at its anchor and the others make room. Pins in `pins` mode sit on their
 *   spot and never move.
 * @returns the placed items, in anchor order for the stacked modes, input order for `pins`
 */
export function layout({ mode, items, heights, open, hold = null }: LayoutInput): Placed[] {
	const byId = new Map(items.map((item) => [item.id, item]))
	if (mode === 'pins') return items.map((item) => ({ id: item.id, x: item.at.x, y: item.at.y - PIN_SIZE, at: item.at }))

	const card = mode === 'gutter'
	const gap = card ? CARD_GAP : PIN_GAP
	const stack = items.map((item) => ({ id: item.id, anchorY: item.at.y, height: card ? (heights.get(item.id) ?? DEFAULT_CARD_HEIGHT) : PIN_SIZE }))
	const openId = open !== null && byId.has(open) ? open : undefined
	// (An open card wins: opening one is the user's own move.)
	const held = openId === undefined && hold && byId.has(hold.id) ? hold : null
	const placed = held ? stackHeld(stack, gap, held) : stackCards(stack, gap, openId)
	return placed.map(({ id, y }) => ({ id, x: 0, y, at: byId.get(id)!.at }))
}

/**
 * @description `stackCards` with one card fixed at a given y rather than at its anchor: the cards below it are
 *   pushed down from it, the ones above stack as usual and move up to clear it. Reading order stays the anchors'
 *   (a held y past a neighbour's anchor never swaps them, as an anchor moved there would).
 * @returns each card's top, in anchor order
 */
function stackHeld(items: readonly StackItem[], gap: number, held: { id: string; y: number }): { id: string; y: number }[] {
	const sorted = items.map((item, index) => ({ item, index })).sort((a, b) => a.item.anchorY - b.item.anchorY || a.index - b.index).map(({ item }) => item)
	const at = sorted.findIndex((item) => item.id === held.id)
	const ys = sorted.map((item) => item.anchorY)
	ys[at] = held.y
	for (let i = at + 1; i < sorted.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + sorted[i - 1].height + gap)
	for (let i = 1; i < at; i++) ys[i] = Math.max(ys[i], ys[i - 1] + sorted[i - 1].height + gap)
	for (let i = at - 1; i >= 0; i--) ys[i] = Math.min(ys[i], ys[i + 1] - gap - sorted[i].height)
	return sorted.map((item, i) => ({ id: item.id, y: ys[i] }))
}

/**
 * @description How far right of its tip a pin reaches while hovered: wider with a reply count, and grown by its
 *   hover scale (1.12, from the bottom-left). An estimate from `styles.css` (`.oxidian-comments-pin`); a card
 *   placed this far right never covers the pin.
 * @param replies - the reply count the pin shows (none: a plain round pin)
 */
export function pinReach(replies: number): number {
	const width = replies > 0 ? PIN_SIZE + 3 + 8 * String(replies).length : PIN_SIZE
	return Math.ceil(width * 1.12)
}

/**
 * @description Where a pop-over card goes beside a pin, never over it while there is room anywhere: to its
 *   right, top level with the pin; to its left; else below it, then above it; pushed inside `bounds` along the
 *   other side only. A card that fits nowhere beside the pin is pushed inside `bounds` (a card taller than the
 *   pane starts at its top).
 * @param target - the pin's tip (its bottom-left corner), in pane coordinates
 * @param size - the card's size
 * @param bounds - the pane's visible box (`CommentHost.visible()`)
 * @param gap - space between the pin and the card
 * @param reach - how far right of its tip the pin reaches (`pinReach`)
 */
export function popoverAt(target: Point, size: { w: number; h: number }, bounds: Rect, gap = 8, reach = PIN_SIZE): Point {
	const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))
	const clampX = (x: number) => clamp(x, bounds.x, bounds.x + bounds.w - size.w)
	const clampY = (y: number) => clamp(y, bounds.y, bounds.y + bounds.h - size.h)
	const top = target.y - PIN_SIZE

	const right = target.x + reach + gap
	if (right + size.w <= bounds.x + bounds.w) return { x: clampX(right), y: clampY(top) }
	const left = target.x - gap - size.w
	if (left >= bounds.x) return { x: clampX(left), y: clampY(top) }
	const below = target.y + gap
	if (below + size.h <= bounds.y + bounds.h) return { x: clampX(target.x), y: clampY(below) }
	const above = top - gap - size.h
	if (above >= bounds.y) return { x: clampX(target.x), y: clampY(above) }
	return { x: clampX(right), y: clampY(top) }
}

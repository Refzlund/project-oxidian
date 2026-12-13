import { stackCards } from '@oxidian/comments/stack'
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
}

/**
 * @description Places every item. Gutter cards and margin pins stack in one column at x 0 of the content layer
 *   (the host puts that layer where the column goes), each level with its anchor unless the one above pushes
 *   it down; the open one sits exactly at its anchor and the others make room. Pins in `pins` mode sit on their
 *   spot and never move.
 * @returns the placed items, in anchor order for the stacked modes, input order for `pins`
 */
export function layout({ mode, items, heights, open }: LayoutInput): Placed[] {
	const byId = new Map(items.map((item) => [item.id, item]))
	if (mode === 'pins') return items.map((item) => ({ id: item.id, x: item.at.x, y: item.at.y - PIN_SIZE, at: item.at }))

	const card = mode === 'gutter'
	const stack = items.map((item) => ({ id: item.id, anchorY: item.at.y, height: card ? (heights.get(item.id) ?? DEFAULT_CARD_HEIGHT) : PIN_SIZE }))
	const openId = open !== null && byId.has(open) ? open : undefined
	return stackCards(stack, card ? CARD_GAP : PIN_GAP, openId).map(({ id, y }) => ({ id, x: 0, y, at: byId.get(id)!.at }))
}

/**
 * @description Where a pop-over card goes beside a pin: to its right, top level with the pin; to its left when
 *   there is no room on the right; then pushed inside `bounds` (a card taller than the pane starts at its top).
 * @param target - the pin's tip, in pane coordinates
 * @param size - the card's size
 * @param bounds - the pane's visible box (`CommentHost.visible()`)
 * @param gap - space between the pin and the card
 */
export function popoverAt(target: Point, size: { w: number; h: number }, bounds: Rect, gap = 8): Point {
	const right = target.x + PIN_SIZE + gap
	const fitsRight = right + size.w <= bounds.x + bounds.w
	const x = fitsRight ? right : target.x - gap - size.w
	const y = target.y - PIN_SIZE

	const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high))
	return {
		x: clamp(x, bounds.x, bounds.x + bounds.w - size.w),
		y: clamp(y, bounds.y, bounds.y + bounds.h - size.h)
	}
}

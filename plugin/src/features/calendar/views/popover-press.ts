/*
	──────────────────────────────
	   Presses on an open pop-up
	──────────────────────────────
	The two decisions Popover.svelte makes about keys and presses, pure so they are tested on their own.
*/

import { DOUBLE_CLICK_MS } from './draft-view'

/** How far the second press of a double click may land from the first, in pixels. */
export const SECOND_PRESS_SLOP = 10

/** A press: when (milliseconds, the event's `timeStamp`) and where (client pixels). */
export interface PressAt {
	at: number
	x: number
	y: number
}

/**
 * @description Whether a press on the pop-up is really the second click of a double click on what
 * opened it. In a narrow view the pop-up can't fit beside the click and is pushed over it, so the
 * second click lands on the pop-up instead of the event (found by review: on a phone, almost always).
 * @param opened - the press that opened the pop-up (its time, and the point it opened at)
 * @param press - the press on the pop-up
 */
export function isSecondPress(opened: PressAt, press: PressAt): boolean {
	const gap = press.at - opened.at
	if (gap < 0 || gap > DOUBLE_CLICK_MS) return false
	return Math.hypot(press.x - opened.x, press.y - opened.y) <= SECOND_PRESS_SLOP
}

/** What `enterOpens` needs to know about a key press. */
export interface EnterPress {
	key: string
	isComposing: boolean
	/** A held key repeating: not a new press. */
	repeat: boolean
	/** Whether the focus is inside the pop-up at all. */
	inside: boolean
	/** Whether the focus is on a button, link or field, which takes Enter itself. */
	onControl: boolean
}

/**
 * @description Whether Enter does the pop-up's main action: a fresh Enter, with the focus on the
 * pop-up itself (or its plain text), never on one of its buttons or fields, and never elsewhere.
 * → NOTE: `repeat` matters: Enter on an event opens the pop-up, and holding it would otherwise go on
 *   to open the note.
 */
export function enterOpens(press: EnterPress): boolean {
	return press.key === 'Enter' && !press.isComposing && !press.repeat && press.inside && !press.onControl
}

import { displayTooltip } from 'obsidian'

/*
	──────────────────────────────
	    A picker's hover names
	──────────────────────────────
	Shows the name of the part of a picker's picture (`drawPicture`) under the pointer, or with the
	keyboard focus, in Obsidian's own tooltip, as its buttons show theirs: "Red", "60% opacity", "Add
	colour…", and "Remove" on a colour's ×. Obsidian's look, delay and placement come with it.

	→ GOTCHA: the picture is SVG, and Obsidian's automatic tooltip (for any `[aria-label]` under the
	  pointer) calls `isShown()`, which Obsidian adds to HTMLElement only: on an SVG element it throws
	  ("isShown is not a function", 1.15.1) and shows nothing. So the picture turns that tooltip off
	  (`--no-tooltip` on its `<svg>`, which every part inherits) and keeps its `aria-label`s for screen
	  readers, and the tooltip is shown from here instead, over an HTML stand-in laid on the part.
	→ GOTCHA: Obsidian has no call that hides a tooltip (only its own pointer handlers do). `hide` takes
	  away the tooltip element Obsidian made for a picture (marked with `tooltipClass`), and the stand-in,
	  so a tooltip still waiting out its delay finds the stand-in gone and shows nothing. Until Obsidian's next
	  pointer-up or pointer leaving a labelled element, it still counts that tooltip as shown, so the next
	  tooltip anywhere comes without its delay, once.
*/

/** Marks the tooltip elements Obsidian makes for a picture, so `hide` takes away only those. */
const tooltipClass = 'oxidian-picker-tooltip'

/** How long the pointer rests on a part before its name shows: Obsidian's own delay for its tooltips. */
const hoverDelay = 1000

/** A picture's tooltips (`pickerTooltips`). */
export interface PickerTooltips {
	/** Takes the tooltip away, and one waiting to show: the picture is drawn again or goes. */
	hide(): void
}

/**
 * Shows each part's name in a tooltip while the pointer rests on it (not for a finger: a tap would leave it
 * standing) or the keyboard focus is on it, for the picture drawn into `host`. Listens on `host`, so the
 * parts can be drawn again under it; the caller hides the tooltip when it does (`hide`).
 *
 * A part is a picker cell (`.oxidian-picker-cell`, named by its `aria-label`, also in a disabled part) or
 * a removable colour's × (`.oxidian-picker-remove`, "Remove").
 *
 * @param host - The HTML element the picture is drawn into, which holds the stand-in the tooltip points at.
 */
export function pickerTooltips(host: HTMLElement): PickerTooltips {
	const doc = host.ownerDocument
	/** The element the tooltip points at, laid over the part (Obsidian's tooltip needs an HTMLElement). */
	let stand: HTMLElement | null = null
	/** A hover waiting for Obsidian's own handler of the same event to have run (see `pointerover`). */
	let waiting: ReturnType<typeof setTimeout> | undefined

	const hide = () => {
		clearTimeout(waiting)
		stand?.remove()
		stand = null
		for (const tooltip of doc.body.querySelectorAll(`.tooltip.${tooltipClass}`)) tooltip.remove()
	}

	/** Shows `part`'s name, after `delay` unless a tooltip is already showing (Obsidian decides). */
	const show = (part: Element, delay: number) => {
		const name = nameOf(part)
		if (!name) return

		stand ??= standIn(doc)
		if (!stand.isConnected) host.append(stand)
		cover(stand, part)
		displayTooltip(stand, name, { delay, classes: [tooltipClass] })
	}

	host.addEventListener('pointerover', (e) => {
		if (e.pointerType === 'touch') return
		const part = partAt(host, e.target)
		// (Moving between the shapes of one part isn't arriving at it: that would start its delay again.)
		if (!part || part === partAt(host, e.relatedTarget)) return
		clearTimeout(waiting)
		// After this event has reached the body: Obsidian's own handler there cancels any tooltip waiting to
		// show, which would be this one if it were asked for now.
		waiting = setTimeout(() => show(part, hoverDelay))
	})
	host.addEventListener('pointerout', (e) => {
		const part = partAt(host, e.target)
		if (part && part !== partAt(host, e.relatedTarget)) hide()
	})
	host.addEventListener('focusin', (e) => {
		const part = partAt(host, e.target)
		// (Keyboard focus only: a tap that focuses a part would leave its name standing on a phone, and a
		// click is the pointer's to name.)
		if (!part || !part.matches(':focus-visible')) return
		clearTimeout(waiting)
		// (No delay: the keys put the focus there on purpose, and a colour has no other name to see.)
		show(part, 0)
	})
	host.addEventListener('focusout', (e) => {
		if (!host.contains(e.relatedTarget as Node | null)) hide()
	})

	return { hide }
}

/** The part of the picture in `host` that `node` is in (a × before the cell holding it), if any. */
function partAt(host: HTMLElement, node: EventTarget | null): Element | null {
	const part = (node as Element | null)?.closest?.('.oxidian-picker-remove, .oxidian-picker-cell') ?? null
	return part && host.contains(part) ? part : null
}

/** What a part's tooltip says: a removable colour's × says "Remove", a cell its `aria-label`. */
function nameOf(part: Element): string {
	return part.classList.contains('oxidian-picker-remove') ? 'Remove' : (part.getAttribute('aria-label') ?? '')
}

/** An empty box the pointer goes through and screen readers skip, for the tooltip to point at. */
function standIn(doc: Document): HTMLElement {
	const el = doc.createElement('div')
	el.className = 'oxidian-picker-tooltip-anchor'
	el.setAttribute('aria-hidden', 'true')
	el.style.position = 'absolute'
	el.style.pointerEvents = 'none'
	return el
}

/**
 * Lays `stand` over `part`'s box, from the element it's positioned in.
 *
 * → NOTE: absolute, never fixed: Obsidian's `isShown()` is `!!offsetParent`, which a fixed element doesn't
 *   have, and the tooltip would never show.
 */
function cover(stand: HTMLElement, part: Element) {
	const frame = (stand.offsetParent as HTMLElement | null) ?? stand.parentElement!
	const box = part.getBoundingClientRect()
	const origin = frame.getBoundingClientRect()
	stand.style.left = `${box.left - origin.left - frame.clientLeft + frame.scrollLeft}px`
	stand.style.top = `${box.top - origin.top - frame.clientTop + frame.scrollTop}px`
	stand.style.width = `${box.width}px`
	stand.style.height = `${box.height}px`
}

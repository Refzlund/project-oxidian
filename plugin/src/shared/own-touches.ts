/*
	──────────────────────────────
	   Touches Oxidian keeps
	──────────────────────────────
	On a phone, a quick sideways finger stroke anywhere in the workspace is Obsidian's swipe: it slides the
	sidebar out (or switches tabs). A surface that takes every touch to draw, write, crop or drag must keep
	the stroke to itself, so that nothing moves but the ink.

	→ KEY: Obsidian's swipe (`Eb` in its app.js) skips a touch when an element under it has `touch-action: none`
	  as an INLINE style (it reads `el.style.touchAction`, never the computed value), or, on HTML elements only,
	  carries `data-ignore-swipe`. Oxidian's surfaces set `touch-action: none` from stylesheets, so Obsidian never
	  saw it, and a fast sideways stroke on a drawing, a PDF, a sheet handle or the calendar's ink pad pulled the
	  sidebar out.
	→ `touch-action: none` is the one declaration that says "this surface owns every touch", so it is the
	  single source here: whatever Oxidian element computes to it gets the same value inline as the touch starts,
	  before Obsidian's handler (on the workspace, bubbling) sees it, and loses it right after. A new surface
	  needs nothing.
	→ GOTCHA: not `data-ignore-swipe`: Obsidian reads it only on HTML elements, and the drawing canvas is an
	  `<svg>`. Writing it there throws nothing and does nothing. The inline style works on both.
	→ NOTE: a surface that scrolls by finger (`pan-y`) but turns its own pages with a sideways stroke isn't found
	  here: it carries `data-ignore-swipe` in its markup (the calendar's hours, `WeekView.svelte`).
	→ GOTCHA: `touch-action` is not inherited, so the walk asks every ancestor, not just the touched element
	  (on a drawing the touch lands on a stroke's `<path>`; the `none` is on the `<svg>` around it).
*/
import { Platform } from 'obsidian'
import type OxidianPlugin from '../main'

/** Oxidian's own elements: classes starting `oxi-` or `oxidian-` (the census in the test checks every `touch-action: none` rule uses one). */
const ownClass = /(^|\s)oxi(dian)?-/

/**
 * @description The element that keeps a touch starting at `target` from becoming Obsidian's swipe: the nearest of
 *   its ancestors (itself included) that is Oxidian's and whose computed `touch-action` is `none`. Other plugins'
 *   and Obsidian's own elements are left to decide for themselves.
 * @param target - what the touch started on (a text node is read from its parent)
 * @param touchAction - an element's computed `touch-action` (`getComputedStyle` in the app; a stub in tests)
 * @returns that element, or null when the touch may swipe
 */
export function touchOwner<E extends TouchedElement<E>>(target: TouchedNode<E> | null, touchAction: (el: E) => string): E | null {
	// A text node has no `getAttribute`: start from the element it sits in.
	let el = target && isElement(target) ? target : (target?.parentElement ?? null)
	for (; el; el = el.parentElement) {
		if (!ownClass.test(el.getAttribute('class') ?? '')) continue
		if (touchAction(el) === 'none') return el
	}
	return null
}

/** What `touchOwner` reads of a node: its parent element (a DOM `Node`, structurally, so tests need no DOM). */
interface TouchedNode<E> {
	readonly parentElement: E | null
}

/** What `touchOwner` reads of an element: its classes and its parent (a DOM `Element`, structurally). */
interface TouchedElement<E> extends TouchedNode<E> {
	getAttribute(name: string): string | null
}

/** @description Whether `node` is an element rather than a text node. */
function isElement<E extends TouchedElement<E>>(node: TouchedNode<E>): node is E {
	return typeof (node as Partial<E>).getAttribute === 'function'
}

/**
 * @description On a phone or tablet, makes the Oxidian surface a touch starts on one Obsidian's swipe skips (see the
 *   header). Desktop has no swipe, so nothing is registered there.
 * @param plugin - registers the listener, so it goes when the plugin unloads
 * @param win - the window to listen on (the app's own; a test passes its own)
 */
export function registerOwnTouches(plugin: OxidianPlugin, win: Window = window): void {
	if (!Platform.isMobile) return
	plugin.registerDomEvent(
		win,
		'touchstart',
		(e) => {
			const owner = touchOwner<Element>(e.target as Node | null, (el) => win.getComputedStyle(el).touchAction)
			const style = (owner as HTMLElement | SVGElement | null)?.style
			// Already inline (markup, or a touch still being handled): Obsidian sees it as it is.
			if (!style || style.touchAction === 'none') return

			// Only for this touch: Obsidian reads it as the touch starts, and a surface whose `touch-action`
			// changes later (a mode switch) must not keep a stale one. The computed value is already `none`.
			const before = style.touchAction
			style.touchAction = 'none'
			win.setTimeout(() => {
				style.touchAction = before
			})
		},
		// Capture, on the window: runs before Obsidian's own listener on the workspace.
		{ capture: true, passive: true }
	)
}

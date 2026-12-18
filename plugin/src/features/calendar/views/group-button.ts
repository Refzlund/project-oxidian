/*
	──────────────────────────────
	  No Group button on a calendar
	──────────────────────────────
	Bases' toolbar has a Group button; a calendar can't show groups (Colour by does that job), so it is
	hidden while a calendar is the base's view, and shows again when another view (a table) is chosen.

	→ GOTCHA: Bases has no public way to change its toolbar. The button is found by its class: Obsidian
	  1.15.1's app.js builds the Group toolbar item with `addClass("bases-toolbar-group-menu")` (as Sort's is
	  `bases-toolbar-sort-menu`, Filter's `bases-toolbar-filter-menu`). No such button, nothing is hidden.
	→ GOTCHA: on a phone, Obsidian also lists Group inside its "Display" menu as a row with no class of its
	  own, which can't be told apart without its (translated) name; there it stays, and does nothing to the
	  calendar.
*/

import type { Component } from 'obsidian'

/**
 * How many loaded calendar views keep each Group button hidden. Bases may load the next view before it unloads
 * the last (one Calendar view of a base replacing another), so the button shows again only when none is left.
 */
const hiders = new WeakMap<HTMLElement, number>()

/**
 * @description Hides Bases' Group button above `viewEl` for as long as `owner` is loaded (see the section note).
 * Does nothing when the toolbar or the button isn't found.
 * @param owner - the calendar view; the button shows again when it unloads
 * @param viewEl - the view's own element (Bases' `.bases-view`), whose base header holds the toolbar
 */
export function hideGroupButton(owner: Component, viewEl: HTMLElement): void {
	const group = viewEl.parentElement?.querySelector<HTMLElement>(':scope > .bases-header .bases-toolbar .bases-toolbar-group-menu')
	if (!group) return
	hiders.set(group, (hiders.get(group) ?? 0) + 1)
	// Obsidian's own toggle: an inline `display: none`, removed to show it.
	group.toggle(false)
	owner.register(() => {
		const left = (hiders.get(group) ?? 1) - 1
		hiders.set(group, left)
		if (left <= 0) group.toggle(true)
	})
}

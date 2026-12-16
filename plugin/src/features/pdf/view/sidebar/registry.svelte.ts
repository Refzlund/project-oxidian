/*
	──────────────────────────────
	  What other features add
	──────────────────────────────
	The page menu, the extra tabs, the Notes tab's other lists and what moves dragged pages are open: copy
	link, copy embed, organise pages and the comments system each register here when they land, and the
	sidebar shows whatever is registered at the time, including what arrives while it is open.

	→ NOTE: one registry can serve every PDF view (made once by the feature), since items get the view's
	  `SidebarSource` when they run.
*/

import type { NotesProvider, SidebarSource } from './source'

/** What a page-menu item may ask of the sidebar it runs in. */
export interface SidebarControl {
	/** Shows a tab (a built-in id or a registered tab's), as organising does after collecting a change. */
	showTab(id: string): void
}

/** An item of the Pages tab's right-click (long-press) menu. */
export interface PageMenuItem {
	/** Unique among items; registering an id again replaces the old item. */
	id: string
	/** What the menu says; a function to word it for the pages (`Extract 3 pages`). */
	label: string | ((pages: readonly number[]) => string)
	/** A Lucide icon name (`lucide-link`). */
	icon: string
	/** Items of one section are grouped and divided from the rest (Obsidian's menu sections). */
	section?: string
	/** Whether it applies to these pages; absent → always. */
	when?(pages: readonly number[], source: SidebarSource): boolean
	/**
	 * Does it.
	 * @param pages - the selected pages, 1-based, sorted (the right-clicked page alone when it wasn't selected)
	 * @param sidebar - the sidebar the menu was opened in
	 */
	run(pages: readonly number[], source: SidebarSource, sidebar: SidebarControl): void | Promise<void>
}

/**
 * Where moved pages go: next to a page, before or after it. Named by that page rather than by a slot, so a move
 * lands beside it wherever changes collected but not yet applied have put it.
 */
export interface PagePlace {
	/** 1-based, as the Pages tab numbers it. */
	page: number
	/** After the page; false: before it. */
	after: boolean
}

/** What moves pages dragged in the Pages tab (or moved with Alt+Up/Down there): organising registers it. */
export interface PageMover {
	/**
	 * Moves pages next to another page.
	 * @param pages - the pages moved, 1-based, sorted, as the Pages tab numbers them
	 * @param sidebar - the sidebar they were moved in
	 */
	move(pages: readonly number[], place: PagePlace, source: SidebarSource, sidebar: SidebarControl): void | Promise<void>
}

/** An extra tab beside Pages, Outline, Bookmarks and Notes. */
export interface SidebarTab {
	/** Unique among tabs; registering an id again replaces the old tab. */
	id: string
	/** The tab's name, shown as its tooltip and read by screen readers. */
	label: string
	/** A Lucide icon name. */
	icon: string
	/** While it is shown, the sidebar widens (to a grid's width) beyond the width the person gave it. */
	wide?: boolean
	/**
	 * Fills the tab's panel the first time it is shown.
	 * @returns its cleanup, run when the sidebar closes for good or the tab is unregistered
	 */
	mount(el: HTMLElement, source: SidebarSource): () => void
}

/** Adds `item` to `list`, replacing any with its id, and returns the new list. */
const put = <T extends { id: string }>(list: readonly T[], item: T): T[] => [...list.filter((other) => other.id !== item.id), item]

/** Page-menu items, tabs and note providers, as other features register them. */
export class SidebarRegistry {
	/** The page-menu items, in the order registered. */
	menuItems: readonly PageMenuItem[] = $state.raw([])
	/** The extra tabs, in the order registered. */
	tabs: readonly SidebarTab[] = $state.raw([])
	/** The other note lists (comments), in the order registered. */
	notesProviders: readonly NotesProvider[] = $state.raw([])
	/** What moves dragged pages; none (no dragging offered) until organising registers it. */
	pageMover: PageMover | null = $state.raw(null)

	/**
	 * Adds an item to the page menu.
	 * @returns a function that takes it out again (call it on unload)
	 */
	registerPageMenuItem(item: PageMenuItem): () => void {
		this.menuItems = put(this.menuItems, item)
		return () => (this.menuItems = this.menuItems.filter((other) => other !== item))
	}

	/**
	 * Adds a tab to the sidebar.
	 * @returns a function that takes it out again
	 */
	registerTab(tab: SidebarTab): () => void {
		this.tabs = put(this.tabs, tab)
		return () => (this.tabs = this.tabs.filter((other) => other !== tab))
	}

	/**
	 * Sets what moves pages dragged in the Pages tab, replacing any set before.
	 * @returns a function that takes it out again (only while it is still the one set)
	 */
	registerPageMover(mover: PageMover): () => void {
		this.pageMover = mover
		return () => {
			if (this.pageMover === mover) this.pageMover = null
		}
	}

	/**
	 * Adds a list of notes to the Notes tab (the comments system's).
	 * @returns a function that takes it out again
	 */
	registerNotes(provider: NotesProvider): () => void {
		this.notesProviders = put(this.notesProviders, provider)
		return () => (this.notesProviders = this.notesProviders.filter((other) => other !== provider))
	}
}

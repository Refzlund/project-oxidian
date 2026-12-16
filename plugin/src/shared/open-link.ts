import type { App, PaneType } from 'obsidian'

/*
	──────────────────────────────
	      Following a link
	──────────────────────────────
	One way to follow a link clicked in our own views (spreadsheet cells, drawing texts), as a note does:
	a tag searches for it, a web address opens outside Obsidian, anything else is a note or a heading in one.

	→ GOTCHA: only notes go to `openLinkText`. A web address given to it is taken as a note's name (and
	  clicking it may even create that note).
*/

/** What a clicked link is: a tag (`#todo`), a web or app address (`https:`, `mailto:`, `obsidian:`…), or a note. */
export type LinkKind = 'tag' | 'external' | 'note'

/** Sorts a link's target as `openLink` follows it. */
export function linkKind(href: string): LinkKind {
	if (href.startsWith('#')) return 'tag'
	if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return 'external'
	return 'note'
}

/**
 * Follows a link clicked at `sourcePath`: a tag opens the search for it, an address opens outside
 * Obsidian, a note (or `Note#Heading`) opens here, or where `newTab` says.
 * @param newTab - `false` here; `true` or `'tab'` a new tab; `'split'` or `'window'` those. Give it what
 *   `Keymap.isModEvent` makes of the click, so Obsidian's own rules (Ctrl/Cmd, Ctrl/Cmd+Alt,
 *   Ctrl/Cmd+Alt+Shift, a middle click) hold here as in a note.
 */
export function openLink(app: App, href: string, sourcePath: string, newTab: PaneType | boolean): void {
	switch (linkKind(href)) {
		case 'tag': {
			const search = (app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { openGlobalSearch?(query: string): void } } | null } }).internalPlugins
			search?.getPluginById('global-search')?.instance?.openGlobalSearch?.(`tag:${href}`)
			return
		}
		case 'external':
			window.open(href)
			return
		case 'note':
			void app.workspace.openLinkText(href, sourcePath, newTab)
	}
}

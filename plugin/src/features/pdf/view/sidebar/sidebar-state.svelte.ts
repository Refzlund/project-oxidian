/*
	──────────────────────────────
	   The sidebar's own state
	──────────────────────────────
	What the sidebar remembers while the view is open: the tab, the page selection, the width, whether it
	is open and whether it is a drawer. `mount.ts` makes one per sidebar and the components read and write
	it; the PDF itself stays in the `SidebarSource`.
*/

import type { OutlineItem } from './source'
import { anyNote, type NotesFilter } from './notes'
import { noSelection, type PageSelection } from './selection'

/** The tabs every sidebar has; registered tabs use their own ids. */
export const builtInTabs = [
	{ id: 'pages', label: 'Pages', icon: 'lucide-layout-grid' },
	{ id: 'outline', label: 'Outline', icon: 'lucide-list-tree' },
	{ id: 'bookmarks', label: 'Bookmarks', icon: 'lucide-bookmark' },
	{ id: 'notes', label: 'Notes', icon: 'lucide-highlighter' }
] as const

/** The narrowest and widest the sidebar can be dragged, in CSS pixels. */
export const minWidth = 120
export const maxWidth = 480

/** A width kept between `minWidth` and `maxWidth`, rounded to a whole pixel. */
export const clampWidth = (width: number): number => Math.round(Math.max(minWidth, Math.min(maxWidth, width)))

/** The state of one sidebar. */
export class SidebarState {
	/** The tab shown: a built-in id or a registered tab's. */
	tab = $state<string>('pages')
	/** Registered tabs shown at least once: their panels stay mounted after that. */
	visited = $state.raw<ReadonlySet<string>>(new Set())
	/** Whether the sidebar is shown. */
	open = $state(true)
	/** A drawer over the pages (phones, narrow panes) rather than a column beside them. */
	drawer = $state(false)
	/** Its width, in CSS pixels. */
	width = $state(220)
	/** The selected pages. */
	selection = $state.raw<PageSelection>(noSelection)
	/** The page with the keyboard focus in the Pages list. */
	focusPage = $state(1)
	/** The Notes tab's filter. */
	notesFilter = $state.raw<NotesFilter>(anyNote)
	/** The outline, read the first time the Outline tab is shown; resolves to null when it couldn't be read. */
	outline = $state.raw<Promise<OutlineItem[] | null> | null>(null)
	/** Outline entries opened, by their path of indexes (`0.2.1`). */
	expanded = $state.raw<ReadonlySet<string>>(new Set())

	constructor(width: number) {
		this.width = clampWidth(width)
	}

	/** Shows a tab, marking a registered one as mounted. */
	showTab(id: string): void {
		this.tab = id
		if (!this.visited.has(id)) this.visited = new Set([...this.visited, id])
	}
}

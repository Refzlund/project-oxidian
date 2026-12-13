/*
	The view sidebar's *Organise pages* panel, mounted into the tab's element (`sidebar-organise.ts` loads this
	with `import()` the first time the tab is shown). Kept apart from `organise-sidebar.svelte.ts` so that
	one holds no Svelte components and is tested on its own.
*/

import type { App } from 'obsidian'
import { mount, unmount } from 'svelte'
import type { SidebarSource } from '../view/sidebar/source'
import OrganisePanel from './dialogs/OrganisePanel.svelte'
import { organiseFor, type ViewLink } from './organise-sidebar.svelte'

/**
 * Fills the *Organise pages* tab's panel.
 *
 * @param link - the PDF the view shows now (read each time: the view can show another PDF)
 * @returns its cleanup
 */
export function mountOrganisePanel(el: HTMLElement, app: App, source: SidebarSource, link: () => ViewLink | null): () => void {
	const panel = mount(OrganisePanel, { target: el, props: { organise: organiseFor(app, source), source, link } })
	return () => void unmount(panel)
}

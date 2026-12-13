import { Notice } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { linkText } from '../core/link'
import { pdfLink } from './link-format'
import { pagesName, pagesTarget } from './pages-target'
import { sidebarRegistry } from './pdf-sidebar-source.svelte'

/*
	The Pages tab's *Copy link* and *Copy embed* (design → The sidebar, and Rectangles, pages and page ranges):
	one page is `#page=3`; several make a range (`#page=3-5`), or a list when they aren't next to each other
	(`#page=3,5,9-11`), which an embed shows as one scrollable box.
*/

/** Adds *Copy link* and *Copy embed* to every PDF sidebar's page menu, until the plugin unloads. */
export function registerPageMenuItems(plugin: OxidianPlugin): void {
	const { app } = plugin
	/** The selected pages' link in the vault's link format; the PDF found from the link path the sidebar knows. */
	const linkFor = (linkpath: string, pages: readonly number[], embed: boolean) => {
		const file = app.metadataCache.getFirstLinkpathDest(linkpath, '')
		const target = pagesTarget(pages)
		return file ? pdfLink(app, file, target, undefined, embed) : linkText(linkpath, target, undefined, { embed })
	}
	const copy = (text: string, what: string): Promise<void> =>
		navigator.clipboard.writeText(text).then(
			() => void new Notice(what),
			(error: unknown) => {
				console.error('[Oxidian] PDFs: the clipboard could not be written', error)
				new Notice('Couldn’t copy: the clipboard isn’t available.')
			}
		)
	plugin.register(
		sidebarRegistry.registerPageMenuItem({
			id: 'copy-link',
			label: (pages) => `Copy link to ${pagesName(pages)}`,
			icon: 'lucide-link',
			section: 'copy',
			run: (pages, source) => copy(linkFor(source.linkpath, pages, false), 'Link copied')
		})
	)
	plugin.register(
		sidebarRegistry.registerPageMenuItem({
			id: 'copy-embed',
			label: (pages) => (pages.length > 1 ? `Copy embed of ${pagesName(pages)} (scrolls)` : `Copy embed of ${pagesName(pages)}`),
			icon: 'lucide-copy',
			section: 'copy',
			run: (pages, source) => copy(linkFor(source.linkpath, pages, true), 'Embed copied')
		})
	)
}

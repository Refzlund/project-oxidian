/*
	──────────────────────────────
	  Organise pages in the view's sidebar
	──────────────────────────────
	Registers the PDF view sidebar's *Organise pages* tab (widened into a grid) and what in the Pages tab
	collects into it: the page-menu items (turn, duplicate, delete, insert a blank page, pages from a PDF or
	scanned pages, and *Extract to a new PDF*) and the page mover, for pages dragged there or moved with
	Alt+Up/Down (design → The sidebar, Changing the original). The work is in `organise-sidebar.svelte.ts`,
	loaded on first use.

	→ KEY: the sidebar knows its PDF only as a link path; which file and password a view has come from the
	  view itself, through a view extension that keeps every open view's context.
	→ GOTCHA: this runs when Oxidian starts, so it must not reach the writers or pdf-lib (`register.test.ts`).
*/

import { Notice, Platform, type App } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { PageNumber } from '../core/types'
import { registerPdfViewExtension, type PdfViewContext } from '../view/extensions'
import { sidebarRegistry } from '../view/pdf-sidebar-source.svelte'
import type { PageMenuItem, SidebarControl } from '../view/sidebar/registry.svelte'
import type { SidebarSource } from '../view/sidebar/source'
import type { CollectOutcome, PageAction, ViewLink } from './organise-sidebar.svelte'

/** The organise tab's id: page-menu items show it after collecting. */
export const organiseTabId = 'pdf-tools-organise'

/** Every open PDF view's context, for the file and password behind a sidebar. */
const views = new Set<PdfViewContext>()

/**
 * The PDF a sidebar's view shows, and the password the view opened it with.
 *
 * @returns null when no open view shows the PDF the sidebar names
 */
function linkOf(app: App, source: SidebarSource): ViewLink | null {
	const file = app.metadataCache.getFirstLinkpathDest(source.linkpath, '')
	if (!file) return null
	const view = [...views].find((ctx) => ctx.file?.path === file.path)
	return { file, password: view?.password ?? null, phone: Platform.isMobile }
}

/** The lazily loaded halves: the organising itself, and the tab's panel. */
const organising = () => import('./organise-sidebar.svelte')
const panel = () => import('./organise-panel')

/** Runs a menu item's work, saying when it fails (a menu click is a boundary). */
function report(what: string): (error: unknown) => void {
	return (error) => {
		console.error(`[Oxidian] PDF tools: ${what} failed`, error)
		new Notice(`${what[0].toUpperCase()}${what.slice(1)} failed: ${error instanceof Error ? error.message : String(error)}`)
	}
}

/** Words a page-menu label for the pages it is opened on: `Delete page`, `Turn 3 pages left`. */
const forPages = (verb: string, pages: readonly PageNumber[], tail = '') => `${verb} ${pages.length === 1 ? 'page' : `${pages.length} pages`}${tail}`

/** Says what came of collecting into the grid, and shows the tab when there is something to see there. */
function shown(outcome: CollectOutcome, link: ViewLink, sidebar?: SidebarControl): void {
	if (outcome === 'locked') new Notice(`${link.file.name} is protected: type its password in Organise pages, then choose again.`)
	if (outcome === 'gone') new Notice('Those pages are already deleted in Organise pages.')
	// A locked PDF is unlocked in the tab, so it is shown then too; and pages already where they'd go among the
	// changes collected, which the Pages tab can't show (Alt+Up there would otherwise do nothing, and say nothing).
	if (outcome === 'collected' || outcome === 'locked' || outcome === 'already') sidebar?.showTab(organiseTabId)
}

/** A page-menu item that collects an action into the organise grid, then shows it. */
function collecting(app: App, id: PageAction, label: (pages: readonly number[]) => string, icon: string, when?: PageMenuItem['when']): PageMenuItem {
	return {
		id: `pdf-tools-${id}`,
		label,
		icon,
		section: 'organise',
		...(when ? { when } : {}),
		run: (pages, source, sidebar?: SidebarControl) => {
			const link = linkOf(app, source)
			if (!link) return void new Notice('The PDF this sidebar shows isn’t open in a view.')
			return Promise.all([organising(), id === 'insert-scan' ? import('./dialogs/open') : null])
				.then(async ([module, dialogs]) => {
					const scanPages = dialogs?.scanPagesFor(app, link.phone)
					shown(await module.collect(app, source, link, pages, id, scanPages), link, sidebar)
				})
				.catch(report('organising pages'))
		}
	}
}

/** Adds organising to every PDF view's sidebar, until the plugin unloads. */
export function registerOrganiseInSidebar(plugin: OxidianPlugin): void {
	const { app } = plugin
	plugin.register(
		registerPdfViewExtension({
			id: 'pdf-tools-organise',
			mount: (ctx) => {
				views.add(ctx)
				return () => views.delete(ctx)
			}
		})
	)

	plugin.register(
		sidebarRegistry.registerTab({
			id: organiseTabId,
			label: 'Organise pages',
			icon: 'lucide-arrow-down-up',
			wide: true,
			mount: (el, source) => {
				let cleanup: (() => void) | null = null
				let gone = false
				panel()
					.then((module) => {
						if (!gone) cleanup = module.mountOrganisePanel(el, app, source, () => linkOf(app, source))
					})
					.catch(report('opening Organise pages'))
				return () => {
					gone = true
					cleanup?.()
					// (The sidebar closed for good: its organising goes too, its documents closed.)
					organising()
						.then((module) => module.releaseSidebar(source))
						.catch(report('closing Organise pages'))
				}
			}
		})
	)

	const items: PageMenuItem[] = [
		collecting(app, 'turn-left', (pages) => forPages('Turn', pages, ' left'), 'lucide-rotate-ccw'),
		collecting(app, 'turn-right', (pages) => forPages('Turn', pages, ' right'), 'lucide-rotate-cw'),
		collecting(app, 'duplicate', (pages) => forPages('Duplicate', pages), 'lucide-copy-plus'),
		collecting(app, 'delete', (pages) => forPages('Delete', pages), 'lucide-trash-2', (pages, source) => pages.length < source.pageCount),
		collecting(app, 'insert-blank', () => 'Insert a blank page after', 'lucide-file-plus'),
		collecting(app, 'insert-pdf', () => 'Insert pages from a PDF after…', 'lucide-file-input'),
		collecting(app, 'insert-scan', () => 'Insert scanned pages after…', 'lucide-scan-line'),
		{
			id: 'pdf-tools-extract',
			label: (pages) => (pages.length === 1 ? 'Extract page to a new PDF' : `Extract ${pages.length} pages to a new PDF`),
			icon: 'lucide-file-output',
			section: 'organise',
			run: (pages, source) => {
				const link = linkOf(app, source)
				if (!link) return void new Notice('The PDF this sidebar shows isn’t open in a view.')
				return organising()
					.then((module) => module.extract(app, link, pages))
					.catch(report('extracting pages'))
			}
		}
	]
	for (const item of items) plugin.register(sidebarRegistry.registerPageMenuItem(item))

	plugin.register(
		sidebarRegistry.registerPageMover({
			move: (pages, place, source, sidebar) => {
				const link = linkOf(app, source)
				if (!link) return void new Notice('The PDF this sidebar shows isn’t open in a view.')
				return organising()
					.then(async (module) => shown(await module.collectMove(app, source, link, pages, place), link, sidebar))
					.catch(report('moving pages'))
			}
		})
	)
}

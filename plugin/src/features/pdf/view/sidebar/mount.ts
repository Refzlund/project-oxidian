/*
	──────────────────────────────
	   Mounting the PDF sidebar
	──────────────────────────────
	The view's one entry point to its sidebar: `mountSidebar(target, options)` puts it in `target` and
	returns a handle to open, close and destroy it. The sidebar becomes a drawer over the pages on phones
	and whenever the pane is narrower than `drawerBelow`.

	→ KEY: `target` should be the first item of the row that holds the pages (it takes `display: contents`,
	  so the sidebar itself is that row's item). The drawer is positioned over the nearest positioned
	  ancestor, so the row (or the pages' container) needs `position: relative`.
*/

import { Platform } from 'obsidian'
import { mount, unmount } from 'svelte'
import PdfSidebar from './PdfSidebar.svelte'
import { SidebarState } from './sidebar-state.svelte'
import type { SidebarSource } from './source'
import { ThumbnailCache } from './thumbnails'

/** Panes narrower than this, in CSS pixels, get the drawer. */
export const drawerBelow = 560

/** What the view gives its sidebar. */
export interface SidebarMountOptions {
	source: SidebarSource
	/** The width remembered from last time, in CSS pixels (clamped to 120–480). */
	width: number
	/** The width changed by hand: the view stores it for next time. */
	onWidthChange(width: number): void
	/** Shown at first; default true, but a drawer always starts closed. */
	open?: boolean
	/** The sidebar opened or closed itself (its hide button, the drawer's scrim, Escape, a jump from the drawer, the pane narrowing). */
	onOpenChange?(open: boolean): void
	/** The element whose width decides drawer or column; default `target`'s parent. */
	container?: HTMLElement
}

/** The view's hold on its mounted sidebar. */
export interface SidebarHandle {
	/** Whether it is shown. */
	readonly open: boolean
	/** Shows or hides it (the view's toggle button and command). Doesn't call `onOpenChange`. */
	setOpen(open: boolean): void
	/** Shows a tab by id (`pages`, `outline`, `bookmarks`, `notes` or a registered one), opening the sidebar. */
	showTab(id: string): void
	/** The pages selected in the Pages tab, 1-based, sorted. */
	readonly selectedPages: readonly number[]
	/** Unmounts it and frees its thumbnails. */
	destroy(): void
}

/**
 * Mounts the PDF sidebar into `target`.
 * @example
 * const sidebar = mountSidebar(this.sidebarEl, {
 * 	source: this.sidebarSource,
 * 	width: settings.pdfSidebarWidth,
 * 	onWidthChange: (width) => saveWidth(width),
 * 	onOpenChange: (open) => (this.controls.sidebarOpen = open)
 * })
 * // later: sidebar.setOpen(!sidebar.open); on close: sidebar.destroy()
 */
export function mountSidebar(target: HTMLElement, options: SidebarMountOptions): SidebarHandle {
	const { source } = options
	const sidebar = new SidebarState(options.width)
	sidebar.drawer = Platform.isMobile
	sidebar.open = !sidebar.drawer && (options.open ?? true)
	/** Whether it was open as a column, restored when the pane widens again after a drawer. */
	let columnOpen = options.open ?? true

	const setOpen = (open: boolean, tell: boolean) => {
		if (sidebar.open === open) return
		sidebar.open = open
		if (!sidebar.drawer) columnOpen = open
		if (tell) options.onOpenChange?.(open)
	}

	const thumbnails = new ThumbnailCache<HTMLCanvasElement>({
		// Phones kill a web view that holds too many canvases (design → Phones).
		capacity: Platform.isMobile ? 40 : 160,
		concurrency: 2,
		create: () => target.doc.createElement('canvas'),
		draw: (page, canvas, width) => source.renderThumbnail(page, canvas, width),
		release: (canvas) => {
			if (canvas.isConnected) return
			canvas.width = 0
			canvas.height = 0
		},
		report: (page, error) => console.error(`[Oxidian] PDF sidebar: the thumbnail of page ${page} could not be drawn`, error)
	})

	target.addClass('oxidian-pdf-sidebar-host')
	const component = mount(PdfSidebar, {
		target,
		props: {
			source,
			sidebar,
			thumbnails,
			onwidthchange: (width: number) => options.onWidthChange(width),
			onclose: () => setOpen(false, true)
		}
	})

	// Narrow panes get the drawer; phones always have it.
	const container = options.container ?? target.parentElement
	const observer =
		!Platform.isMobile && container
			? new ResizeObserver(() => {
					const drawer = container.clientWidth > 0 && container.clientWidth < drawerBelow
					if (drawer === sidebar.drawer) return
					sidebar.drawer = drawer
					// A drawer opening by itself would cover the pages, so it starts closed; a column comes back as it was.
					setOpen(drawer ? false : columnOpen, true)
				})
			: null
	if (container) observer?.observe(container)

	return {
		get open() {
			return sidebar.open
		},
		setOpen: (open) => setOpen(open, false),
		showTab(id) {
			sidebar.showTab(id)
			setOpen(true, true)
		},
		get selectedPages() {
			return sidebar.selection.pages
		},
		destroy() {
			observer?.disconnect()
			void unmount(component)
			thumbnails.dispose()
			target.removeClass('oxidian-pdf-sidebar-host')
		}
	}
}

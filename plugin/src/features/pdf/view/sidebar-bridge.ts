import { Notice, type App, type TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { DrawingElement } from '../../drawings/model'
import { elementToCanvas, rectToDisplay, visibleBox } from '../core/coords'
import type { PdfTarget, UserRect } from '../core/types'
import { readOutline, type OutlineEntry } from '../render/pdfjs'
import type { CameraNav } from './camera-nav'
import { isInk } from './canvas-elements'
import type { OpenedPdf } from './opened-pdf.svelte'
import { PdfSidebarSource } from './pdf-sidebar-source.svelte'
import { mountSidebar, type SidebarHandle } from './sidebar/mount'
import type { OutlineItem, SidebarBookmark } from './sidebar/source'

/*
	The page sidebar's side of the PDF view (`sidebar/`, fed by `pdf-sidebar-source.svelte.ts`): what it asks of
	the open PDF (thumbnails, the outline, where the view is, Obsidian's core Bookmarks), mounting it, and this
	device's memory of its width and whether it's shown.
*/

/** Where this device keeps the sidebar's width and whether it's shown (every PDF the same). */
const sidebarMemoryKey = 'oxidian-pdf-sidebar'

/** What the sidebar's side needs from the view. */
export interface SidebarBridgeHost {
	app: App
	plugin: OxidianPlugin
	file(): TFile | null
	opened(): OpenedPdf | null
	nav: CameraNav
	/** Moves the view to a link's place and flashes it. */
	goToTarget(target: PdfTarget): void
	/** Says a change to the annotations was refused (the view's notice, once per PDF). */
	refused(): void
}

export class SidebarBridge {
	readonly source: PdfSidebarSource
	#sidebar: SidebarHandle | null = null

	constructor(private host: SidebarBridgeHost) {
		this.source = new PdfSidebarSource({
			goTo: (page, y) => host.nav.goTo(page, y ?? null),
			goToTarget: (note) => host.goToTarget(note.target),
			outline: () => this.#outline(),
			renderThumbnail: (page, canvas, width) => this.#renderThumbnail(page, canvas, width),
			placeInView: () => host.nav.placeInView(),
			pageTop: (page) => {
				const geometry = host.opened()?.geometries[page - 1]
				return geometry ? visibleBox(geometry)[3] : 0
			},
			topOf: (page, rect) => this.#topOf(page, rect),
			linkpath: () => {
				const file = host.file()
				return file ? host.app.metadataCache.fileToLinktext(file, '', false) : ''
			},
			labelMeta: () => ({ template: host.plugin.settings.data.pdf.sourceLabel, ...(host.opened()?.meta ?? {}), file: host.file()?.name ?? '' }),
			coreBookmark: (change, bookmark) => this.#coreBookmark(change, bookmark),
			say: (message) => new Notice(message),
			refused: () => host.refused(),
			offerUndo: (message, undo) => offerUndo(message, undo)
		})
	}

	/** Mounts the sidebar into `el` (the first item of the row holding the pages), as this device last had it. */
	mount(el: HTMLElement, container: HTMLElement): void {
		const saved = (this.host.app.loadLocalStorage(sidebarMemoryKey) ?? {}) as { width?: unknown; open?: unknown }
		this.#sidebar = mountSidebar(el, {
			source: this.source,
			width: typeof saved.width === 'number' ? saved.width : 220,
			open: typeof saved.open === 'boolean' ? saved.open : false,
			onWidthChange: (width) => this.#remember({ width }),
			onOpenChange: (open) => this.#remember({ open }),
			container
		})
	}

	destroy(): void {
		this.#sidebar?.destroy()
		this.#sidebar = null
	}

	/** Shows or hides the sidebar (the top-left button, the command), remembered on this device. */
	toggle(): void {
		const sidebar = this.#sidebar
		if (!sidebar) return
		sidebar.setOpen(!sidebar.open)
		this.#remember({ open: sidebar.open })
	}

	#remember(change: { width?: number; open?: boolean }): void {
		const saved = (this.host.app.loadLocalStorage(sidebarMemoryKey) ?? {}) as object
		this.host.app.saveLocalStorage(sidebarMemoryKey, { ...saved, ...change })
	}

	/** The PDF's outline for the sidebar and bookmark names, destinations resolved; read once per PDF. */
	#outline(): Promise<OutlineItem[]> {
		const opened = this.host.opened()
		if (!opened) return Promise.resolve([])
		const item = (entry: OutlineEntry): OutlineItem => ({ title: entry.title, page: entry.target?.page ?? null, ...(entry.target?.top !== null && entry.target?.top !== undefined ? { y: entry.target.top } : {}), items: entry.children.map(item) })
		opened.outline ??= readOutline(opened.doc).then((entries) => entries.map(item))
		return opened.outline
	}

	/** A page's thumbnail for the sidebar: the page in its look, with its annotations. */
	async #renderThumbnail(page: number, canvas: HTMLCanvasElement, width: number): Promise<void> {
		const opened = this.host.opened()
		if (!opened) throw new Error('No PDF is open')
		const matrix = opened.arrangement.matrices[page - 1]
		const ink = matrix ? opened.store.companion.annotations.filter((a) => isInk(a) && a.page === page && !a.unplaced).map((a) => elementToCanvas(a as unknown as DrawingElement, { x: 0, y: 0 }, matrix)) : []
		await opened.layer.renderThumbnail(page, canvas, width, ink)
	}

	/** How far down its page a user-space rectangle starts, 0 at the top to 1 at the bottom. */
	#topOf(page: number, rect: UserRect): number {
		const opened = this.host.opened()
		const matrix = opened?.arrangement.matrices[page - 1]
		const slot = opened?.arrangement.slots[page - 1]?.page
		if (!matrix || !slot?.h) return 0
		return rectToDisplay(matrix, rect).y / slot.h
	}

	/**
	 * A bookmark added or removed is added to or removed from Obsidian's core Bookmarks, when the settings ask
	 * (`pdf.coreBookmarks`). Internal API (`internalPlugins`'s `bookmarks`): left alone when it isn't there.
	 */
	#coreBookmark(change: 'add' | 'remove', bookmark: SidebarBookmark): void {
		const file = this.host.file()
		if (!file || !this.host.plugin.settings.data.pdf.coreBookmarks) return
		type Item = { type?: string; path?: string; subpath?: string; title?: string }
		const core = (this.host.app as unknown as { internalPlugins?: { getPluginById?(id: string): { enabled?: boolean; instance?: { items?: Item[]; addItem?(item: Item): void; removeItem?(item: Item): void } } | null } }).internalPlugins?.getPluginById?.('bookmarks')
		const instance = core?.enabled ? core.instance : null
		if (!instance) return
		const subpath = `#page=${bookmark.page}&id=${bookmark.id}`
		try {
			if (change === 'add' && typeof instance.addItem === 'function') instance.addItem({ type: 'file', path: file.path, subpath, title: bookmark.name })
			const old = instance.items?.find((item) => item.path === file.path && item.subpath === subpath)
			if (change === 'remove' && old && typeof instance.removeItem === 'function') instance.removeItem(old)
		} catch (error) {
			// Obsidian's own Bookmarks changed shape: the PDF's bookmark stands without it.
			console.error('[Oxidian] PDFs: Obsidian’s Bookmarks could not be changed', error)
		}
	}
}

/** How long a notice offering *Undo* stays. */
const undoNoticeMs = 10_000

/** A notice saying what was done, with an *Undo* button that runs `undo` and closes the notice. */
function offerUndo(message: string, undo: () => void): void {
	let notice: Notice | undefined
	const fragment = createFragment((el) => {
		el.createDiv({ text: message })
		el.createEl('button', { text: 'Undo', cls: 'mod-cta' }).addEventListener('click', (event) => {
			event.stopPropagation()
			notice?.hide()
			undo()
		})
	})
	notice = new Notice(fragment, undoNoticeMs)
}

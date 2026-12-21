import type { App, TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import type { DrawingComments, DrawingOverlay, DrawingSession, HostTool } from '../../drawings/session.svelte'
import type { DisplayBox, DisplayPoint } from '../core/coords'
import type { PdfTarget, UserPoint, UserRect } from '../core/types'
import type { ExportComment } from '../write/annotations'
import type { HideTest } from './hidden-marks.svelte'
import type { OpenedPdf } from './opened-pdf.svelte'
import type { PagePointerHandler } from './page-pointer'
import type { PdfTextSelection } from './text-selection'

/*
	──────────────────────────────
	   Extending the PDF view
	──────────────────────────────
	How later features add to the PDF view without editing `pdf-view.ts`: tools in the editor's toolbar, items
	in the selection pop-up, the pane's more menu, the display menu and the *PDF tools* menu, and anything else
	through `mount`.
	The view's own pop-up items and quotes (`selection-items.ts`, `quotes.ts`), *Clear area* and *Redact*
	(`clear-area.ts`, `redact.ts`), snippets and *Sign* (`snippets-wiring.ts`), the save tools
	(`save-wiring.ts`) and the PDF tools (`tools-wiring.ts`) use it, as features still to come (the comments
	adapter) are meant to.

	@example
	// In a feature's register function (called from `main.ts` while the plugin loads):
	plugin.register(registerPdfViewExtension({
		id: 'clear-area',
		hostTools: (ctx) => [clearAreaTool(ctx)],
		displayMenu: [{ id: 'show-originals', section: 'covers', title: 'Show originals', checked: (ctx) => …, run: (ctx) => … }],
		mount: (ctx) => {
			const off = ctx.onKey((e, down) => …)
			return off
		}
	}))

	→ KEY: register while the plugin loads, BEFORE `registerPdf` registers the view type (`features/pdf/index.ts`
	  does it first): on a plugin reload the view switch reopens PDF panes at once. `mount` also runs for views
	  already open when an extension is registered, but `hostTools` are read once, when a view opens: a view
	  open before then gets them only when reopened.
	→ KEY: everything an extension adds is undone by the function `registerPdfViewExtension` returns: give it
	  to `plugin.register`. Each `mount`'s cleanup runs when its view closes or the extension goes.
	→ NOTE: an extension registered again under the same `id` replaces the old one.
*/

/** A key heard before the editor (capture phase): `down` for keydown, false for keyup. Return true to take it. */
export type PdfKeyHandler = (e: KeyboardEvent, down: boolean) => boolean

/** What a PDF view gives an extension. */
export interface PdfViewContext {
	readonly app: App
	readonly plugin: OxidianPlugin
	/** The PDF shown; null before one is. */
	readonly file: TFile | null
	/**
	 * *Reactive* (`$state`): the PDF open in the view, with its pages, text and companion note (`store`); null
	 * while none is open (opening, between PDFs, closed). Follow it with `watch(() => ctx.pdf, …)`.
	 */
	readonly pdf: OpenedPdf | null
	/**
	 * *Reactive* (`$state`): a count that changes whenever the pages' places (the layout, a turn, *Room to
	 * write*) or their paper may have changed. Follow it to move what's laid over the pages; the camera alone
	 * doesn't move when they do.
	 */
	readonly pagesPlaced: number
	/** The drawing editor's session: its camera, tool in use (`activeTool`, `setTool`), `fitBox`, … */
	readonly session: DrawingSession
	/** The element the editor is mounted in: an extension's own overlays go in it (it's positioned). */
	readonly el: HTMLElement
	/**
	 * The editor runs in an embed's place in a note (`mountPdfEditor`), not in the PDF view: it has no display
	 * menu, no *PDF tools* button and no sidebar, so what lives in those leaves it alone.
	 */
	readonly embed: boolean
	/** The world point (the editor's canvas, PDF points) under client coordinates; null before the pages show. */
	worldAt(clientX: number, clientY: number): DisplayPoint | null
	/** The page whose box holds a world point, and the point in that page's user space; null beside the pages. */
	pageAt(world: DisplayPoint): { page: number; point: UserPoint } | null
	/** A user-space rectangle on a page as a world box; null when the page isn't placed. */
	worldBox(page: number, rect: UserRect): DisplayBox | null
	/** Moves the view to a page, and to a user-space height on it when given. */
	goTo(page: number, top?: number): void
	/** The text selected on the pages now, or the highlight clicked; null when there's none. */
	selection(): PdfTextSelection | null
	/** Hears keys before the editor, which stops every key that reaches it. Returns a function that stops it. */
	onKey(handler: PdfKeyHandler): () => void
	/** Hears hovers and clicks on the pages before the editor (for what the page layer draws). Returns a remover. */
	onPagePointer(handler: PagePointerHandler): () => void
	/**
	 * Says a change to the annotations was refused (the companion's `store` returned false: the note waits for
	 * its PDF), with the view's own notice, once per PDF.
	 */
	refused(): void
	/** Puts text on the clipboard and says so (`what` names it: "Quote copied"). */
	copy(text: string, what: string): void
	/** The password this PDF was opened with this session (kept in memory only); null when it has none. */
	readonly password: string | null
	/**
	 * Lets the person drag an area with *Zoom to area* and zooms to it (*Sign*): resolves with the area in world
	 * units (empty, with no zoom, where they only clicked), or null when they gave up (Escape, another tool). The tool in use before comes back either way.
	 */
	pickArea(): Promise<DisplayBox | null>
	/** Back to the zoom before the last zoom to area; false when there's none. */
	zoomBack(): boolean
	/**
	 * Hides marks while a test is true for them (the display menu's *Show* toggles), until the returned function
	 * is called: drawing elements aren't drawn, picked, selected or erased by the editor, and highlights, cleared
	 * areas and redaction marks can't be clicked on the pages. What the page layer draws, the caller hides itself.
	 * Give a new test when what it hides changes (or let it read `$state`: `hidden-marks.svelte.ts`).
	 */
	hide(test: HideTest): () => void
}

/** An item of the selection pop-up, shown over text selected on the pages (and over a highlight clicked). */
export interface PdfSelectionItem {
	/** Unique among items. */
	id: string
	label: string
	/** Obsidian icon id. */
	icon: string
	/**
	 * Where it goes among the pop-up's actions, smallest first. The view's own: comment 10, copy quote 20,
	 * copy link 30, copy as footnote 40, custom copy formats 45, copy region 50, redact 60, search vault 70.
	 */
	order?: number
	/** Whether it's offered for this selection; absent → always. */
	when?(selection: PdfTextSelection, ctx: PdfViewContext): boolean
	run(selection: PdfTextSelection, ctx: PdfViewContext): void | Promise<void>
}

/** An item of the pane's more menu, the display menu or the *PDF tools* menu. */
export interface PdfMenuItem {
	/** Unique among items. */
	id: string
	title: string
	/** Obsidian icon id. */
	icon?: string
	/** Items of one section are grouped and divided from the rest (Obsidian's menu sections). */
	section?: string
	/** A display-menu option that's on now shows a check mark. */
	checked?(ctx: PdfViewContext): boolean
	/** Whether it's offered now; absent → always. */
	when?(ctx: PdfViewContext): boolean
	run(ctx: PdfViewContext): void | Promise<void>
}

/** What a feature adds to every PDF view. */
export interface PdfViewExtension {
	/** Unique among extensions: registering one again under its id replaces it. */
	id: string
	/** Tools for the editor's toolbar (`HostTool`), made once per view (see the file's notes). */
	hostTools?(ctx: PdfViewContext): HostTool[]
	/** Items of the selection pop-up. */
	selectionItems?: readonly PdfSelectionItem[]
	/** Items of the pane's more menu (the view's ⋯ menu). */
	moreMenu?: readonly PdfMenuItem[]
	/** Items of the display menu (top right). */
	displayMenu?: readonly PdfMenuItem[]
	/** Items of the *PDF tools* menu (top right), after the tools themselves (`tools-wiring.ts`). */
	toolsMenu?: readonly PdfMenuItem[]
	/**
	 * The selection pop-up's *Comment*: the comments adapter fills it in. Without one, *Comment* isn't
	 * offered (as the pop-up leaves out every item whose feature isn't there yet).
	 */
	onComment?(selection: PdfTextSelection, ctx: PdfViewContext): void
	/**
	 * The editor's comments and the layer over it (`DrawingHost.comments`, `DrawingHost.overlay`), made once per
	 * view, before the editor mounts: the editor's own *Comment* tool (Q, hidden while the Comments setting is
	 * off), Shift+C, and a layer fixed over the editor for pins and cards. The comments adapter's; the first
	 * extension that gives them is used. Read once, as `hostTools` are (see the file's notes).
	 */
	editorComments?(ctx: PdfViewContext): { comments: DrawingComments; overlay: DrawingOverlay } | null
	/** The comment threads on the PDF's pages, for *Save a copy* (`SaveContext.comments`). */
	exportComments?(ctx: PdfViewContext): ExportComment[]
	/**
	 * A link's place was asked for (`#page=`, `&id=` …), after the view moved there: an `id` naming a comment's
	 * pin opens its card.
	 */
	onTarget?(target: PdfTarget, ctx: PdfViewContext): void
	/**
	 * Runs when a view opens (and for views already open when the extension is registered): listeners,
	 * overlays, keys. Returns its cleanup, run when the view closes or the extension is unregistered.
	 */
	mount?(ctx: PdfViewContext): void | (() => void)
}

/** One open view, and the cleanups of what extensions mounted in it. */
interface LiveView {
	ctx: PdfViewContext
	mounted: Map<PdfViewExtension, () => void>
}

let extensions: PdfViewExtension[] = []
const live = new Set<LiveView>()

/** Mounts an extension in a view, keeping its cleanup; a mount that throws is reported, and the view goes on. */
function mountIn(view: LiveView, extension: PdfViewExtension): void {
	if (!extension.mount) return
	try {
		const cleanup = extension.mount(view.ctx)
		view.mounted.set(extension, typeof cleanup === 'function' ? cleanup : () => {})
	} catch (error) {
		console.error(`[Oxidian] PDFs: the view extension “${extension.id}” could not be mounted`, error)
	}
}

/** Runs an extension's cleanup in a view; one that throws is reported. */
function unmountIn(view: LiveView, extension: PdfViewExtension): void {
	const cleanup = view.mounted.get(extension)
	view.mounted.delete(extension)
	try {
		cleanup?.()
	} catch (error) {
		console.error(`[Oxidian] PDFs: the view extension “${extension.id}” could not be cleaned up`, error)
	}
}

/**
 * Adds an extension to every PDF view (see the file's notes and `PdfViewExtension`).
 * @returns a function that takes it out again, cleaning up what it mounted (give it to `plugin.register`)
 */
export function registerPdfViewExtension(extension: PdfViewExtension): () => void {
	const replaced = extensions.find((e) => e.id === extension.id)
	if (replaced) for (const view of live) unmountIn(view, replaced)
	extensions = [...extensions.filter((e) => e.id !== extension.id), extension]
	for (const view of live) mountIn(view, extension)
	return () => {
		if (!extensions.includes(extension)) return
		extensions = extensions.filter((e) => e !== extension)
		for (const view of live) unmountIn(view, extension)
	}
}

/** The extensions registered now, in the order registered. */
export const pdfViewExtensions = (): readonly PdfViewExtension[] => extensions

/**
 * A view opened: every extension is mounted in it.
 * @returns the function the view calls when it closes (every mount's cleanup runs)
 */
export function attachView(ctx: PdfViewContext): () => void {
	const view: LiveView = { ctx, mounted: new Map() }
	live.add(view)
	for (const extension of extensions) mountIn(view, extension)
	return () => {
		live.delete(view)
		for (const extension of [...view.mounted.keys()]) unmountIn(view, extension)
	}
}

/**
 * The PDF view in the most recently active pane, for a command acting on "this PDF" (*Sign*, *Redact*); null
 * when that pane isn't a PDF view showing a PDF.
 */
export function activePdfView(app: App): PdfViewContext | null {
	const leaf = app.workspace.getMostRecentLeaf()
	for (const { ctx } of live) if (ctx.file && leaf?.view.containerEl.contains(ctx.el)) return ctx
	return null
}

/** Every extension's tools, made for one view. */
export function extensionTools(ctx: PdfViewContext): HostTool[] {
	return extensions.flatMap((e) => {
		try {
			return e.hostTools?.(ctx) ?? []
		} catch (error) {
			console.error(`[Oxidian] PDFs: the view extension “${e.id}” could not make its tools`, error)
			return []
		}
	})
}

/** The selection pop-up's items offered for a selection, in their order (`order`, then as registered). */
export function selectionItemsFor(selection: PdfTextSelection, ctx: PdfViewContext): PdfSelectionItem[] {
	const items = extensions.flatMap((e) => e.selectionItems ?? [])
	return items.filter((item) => !item.when || item.when(selection, ctx)).sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
}

/** The menu items of one kind offered now. */
export function menuItemsFor(kind: 'moreMenu' | 'displayMenu' | 'toolsMenu', ctx: PdfViewContext): PdfMenuItem[] {
	return extensions.flatMap((e) => e[kind] ?? []).filter((item) => !item.when || item.when(ctx))
}

/** The first extension's editor comments and layer (`PdfViewExtension.editorComments`), made for one view; null when none gives them. */
export function extensionEditorComments(ctx: PdfViewContext): { comments: DrawingComments; overlay: DrawingOverlay } | null {
	for (const e of extensions) {
		try {
			const made = e.editorComments?.(ctx)
			if (made) return made
		} catch (error) {
			console.error(`[Oxidian] PDFs: the view extension “${e.id}” could not make its comments`, error)
		}
	}
	return null
}

/**
 * Gives the editor the first extension's comments and layer (`extensionEditorComments`): call it before the
 * editor mounts, which reads `DrawingHost.comments` and `.overlay` once. Without them the editor has no Comment
 * tool, no Shift+C and no layer for pins and cards.
 * @returns whether an extension gave them
 */
export function giveEditorComments(host: { comments?: DrawingComments; overlay?: DrawingOverlay }, ctx: PdfViewContext): boolean {
	const made = extensionEditorComments(ctx)
	if (!made) return false
	host.comments = made.comments
	host.overlay = made.overlay
	return true
}

/** Every extension's comment threads for *Save a copy* (`PdfViewExtension.exportComments`). */
export function extensionExportComments(ctx: PdfViewContext): ExportComment[] {
	return extensions.flatMap((e) => e.exportComments?.(ctx) ?? [])
}

/** Tells every extension that a link's place was asked for (`PdfViewExtension.onTarget`); one that throws is reported. */
export function extensionTargets(target: PdfTarget, ctx: PdfViewContext): void {
	for (const e of extensions) {
		try {
			e.onTarget?.(target, ctx)
		} catch (error) {
			console.error(`[Oxidian] PDFs: the view extension “${e.id}” could not follow a link`, error)
		}
	}
}

/** The comment hooks registered (the comments adapter's); *Comment* is offered when there's one. */
export const commentHooks = (): ((selection: PdfTextSelection, ctx: PdfViewContext) => void)[] => extensions.flatMap((e) => (e.onComment ? [e.onComment.bind(e)] : []))

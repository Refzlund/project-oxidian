import { Menu, Notice, setIcon, type App, type TFile } from 'obsidian'
import { printPdf } from '../save/print'
import type { SaveContext } from '../save/save-context'
import { openSaveCopyDialog } from '../save/save-copy'
import { toolList, tools, type ToolId } from '../tools/catalog'
import { registerViewActions, runTool, type ViewActions } from '../tools/register'
import { addExtensionItems } from './display-menu'
import { activePdfView, menuItemsFor, type PdfMenuItem, type PdfViewContext, type PdfViewExtension } from './extensions'
import type { OpenedPdf } from './opened-pdf.svelte'
import { PdfView } from './pdf-view'
import { saveContext } from './save-wiring'
import { watch } from './watch.svelte'

/*
	The *PDF tools* (`features/pdf/tools`) in the PDF view: a *PDF tools* button at the top right, after the
	display menu's (design → The controls), whose menu lists every tool of the catalog and then what other
	features add to it (`toolsMenu`: *Redact every match*). A tool runs on the PDF shown, with the password the
	view opened it with.

	Also tells the tools how the tools that work in the view run there (`ViewActions`), for the *PDF tools*
	page and the commands: *Sign* and *Redact* open the PDF and run the view's own command for the tool; *Save a
	copy* and *Print* open it and, once it has opened, the save dialogs (`features/pdf/save`).

	→ NOTE: the button is this extension's (`mount`): the view places its display button before extensions are
	  mounted, and this one goes right after it.
*/

/** The view's command for a tool that works in the view (`sign-pdf` is the snippets' Sign; `redact-pdf` the Redact tool). */
const viewCommands = { sign: 'project-oxidian:sign-pdf', redact: 'project-oxidian:redact-pdf' } as const

/** The catalog's tools that are the save tools (`features/pdf/save`), run on a view's open PDF. */
const saveTools: Partial<Record<ToolId, (save: SaveContext) => void>> = { 'save-copy': openSaveCopyDialog, print: printPdf }

/** How long the save tools wait for a PDF to open in the view (a password asked for first included), in ms. */
const openWait = 120_000

/** The menu's tools: every tool of the catalog, run on the PDF shown. */
const items: PdfMenuItem[] = toolList.map((tool) => ({
	id: `pdf-tool-${tool.id}`,
	title: `${tool.name}…`,
	icon: tool.icon,
	section: 'pdf-tools',
	when: (ctx) => !!ctx.pdf,
	run: (ctx) => {
		const pdf = ctx.pdf
		if (!pdf) return
		const save = saveTools[tool.id]
		if (save) {
			const context = saveContext(ctx)
			if (context) save(context)
			return
		}
		const currentPage = pageInMiddle(ctx)
		void runTool(tool.id, ctx.app, [pdf.file], { ...(ctx.password ? { password: ctx.password } : {}), ...(currentPage ? { currentPage } : {}) })
	}
}))

/**
 * The page in the middle of the view, which crop, PDF to images and the page-numbers preview start from;
 * null when the middle is beside the pages.
 */
function pageInMiddle(ctx: PdfViewContext): number | null {
	const box = ctx.el.getBoundingClientRect()
	const world = ctx.worldAt(box.left + box.width / 2, box.top + box.height / 2)
	return world ? (ctx.pageAt(world)?.page ?? null) : null
}

/** Opens the *PDF tools* menu at a click: the tools, then what other features add to it. */
function showToolsMenu(e: MouseEvent, ctx: PdfViewContext): void {
	const menu = new Menu()
	addExtensionItems(menu, [...items.filter((item) => !item.when || item.when(ctx)), ...menuItemsFor('toolsMenu', ctx)], ctx)
	menu.showAtMouseEvent(e)
}

/**
 * Puts the *PDF tools* button in a view's top right, right after the display menu's button.
 * @returns its removal
 */
function mountToolsButton(ctx: PdfViewContext): () => void {
	const display = ctx.el.querySelector<HTMLElement>('.oxidian-pdf-display')
	if (!display) {
		// REPORT: the view places its display button before mounting extensions; without it there is no top right.
		console.error('[Oxidian] PDF tools: the PDF view has no display button to put the PDF tools button after')
		return () => {}
	}
	const button = createEl('button', { cls: 'clickable-icon oxidian-pdf-tools-button', attr: { type: 'button', 'aria-label': 'PDF tools: organise, merge, split, convert, save a copy, print…' } })
	setIcon(button, 'lucide-file-cog')
	button.addEventListener('click', (e) => showToolsMenu(e, ctx))
	display.after(button)
	return () => button.remove()
}

/** The tools in every PDF view: the *PDF tools* button and its menu. */
export const toolsExtension: PdfViewExtension = { id: 'pdf-tools', mount: mountToolsButton }

/**
 * The PDF view showing a file: the one in front when it does, else the active pane, opened on it.
 * @returns null when the pane didn't become Oxidian's PDF view (the PDFs feature is off)
 */
async function viewShowing(app: App, file: TFile): Promise<PdfViewContext | null> {
	const shown = activePdfView(app)
	if (shown?.file?.path === file.path) return shown
	const leaf = app.workspace.getLeaf(false)
	await leaf.openFile(file)
	if (!(leaf.view instanceof PdfView)) return null
	app.workspace.setActiveLeaf(leaf, { focus: true })
	return activePdfView(app)
}

/**
 * The view's open PDF once it is the file's: the view may still be reading it, or asking for its password.
 * @returns null when it isn't within `openWait`
 */
function openedIn(ctx: PdfViewContext, file: TFile): Promise<OpenedPdf | null> {
	return new Promise((resolve) => {
		let done = false
		let stop: (() => void) | null = null
		const finish = (pdf: OpenedPdf | null) => {
			if (done) return
			done = true
			window.clearTimeout(timer)
			stop?.()
			resolve(pdf)
		}
		const timer = window.setTimeout(() => finish(null), openWait)
		stop = watch(
			() => ctx.pdf,
			(pdf) => {
				if (pdf?.file.path === file.path) finish(pdf)
			}
		)
		// (A watch may answer before it is returned: it is stopped here then.)
		if (done) stop()
	})
}

/**
 * Opens a PDF in Oxidian's view (in the active pane), then runs the view's command for a tool.
 * @returns whether the command ran; false when the view or the command isn't there (the plugin's
 *   feature that owns it is off), so the caller can say so
 */
async function openWith(app: App, file: TFile, command: string): Promise<boolean> {
	if (!(await viewShowing(app, file))) return false
	const commands = (app as unknown as { commands?: { executeCommandById?(id: string): boolean } }).commands
	return commands?.executeCommandById?.(command) ?? false
}

/** Runs a save tool on a PDF from outside the view (the tools page, a command): in the view, once it has opened. */
async function saveInView(app: App, file: TFile, id: ToolId, run: (save: SaveContext) => void): Promise<void> {
	const { name } = tools[id]
	const ctx = await viewShowing(app, file)
	if (!ctx) return void new Notice(`${name} works in Oxidian’s PDF view, which isn’t showing this PDF.`)
	if (!(await openedIn(ctx, file))) return void new Notice(`${name}: ${file.name} didn’t finish opening in the PDF view.`)
	const context = saveContext(ctx)
	if (context) run(context)
}

/** Lets the tools page and the commands run the tools that work in the view. Returns a remover. */
export function registerToolViewActions(app: App): () => void {
	const actions: ViewActions = {
		sign: async (file) => {
			if (!(await openWith(app, file, viewCommands.sign))) new Notice('Sign works in Oxidian’s PDF view, which isn’t showing this PDF.')
		},
		redact: async (file) => {
			if (!(await openWith(app, file, viewCommands.redact))) new Notice('Redact works in Oxidian’s PDF view, which isn’t showing this PDF.')
		}
	}
	for (const [id, run] of Object.entries(saveTools) as [ToolId, (save: SaveContext) => void][]) actions[id] = (file) => saveInView(app, file, id, run)
	return registerViewActions(actions)
}

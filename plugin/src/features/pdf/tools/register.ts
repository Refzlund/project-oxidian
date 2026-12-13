/*
	──────────────────────────────
	          The PDF tools
	──────────────────────────────
	Where the tools meet the rest of Oxidian (Docs/PDFs (design).md → PDF tools): a command per tool, the
	*PDF tools* page (ribbon and command), and the functions the PDF view's *PDF tools* menu calls
	(`runTool`, `openOrganise`). Sign, Redact, Save a copy and Print run in the PDF view, which opens the PDF;
	the view registers how (`registerViewActions`).

	→ KEY: this module runs when Oxidian starts, so it imports nothing that loads pdf-lib or the dialogs:
	  they arrive through `import('./dialogs/open')` the first time a tool runs (`register.test.ts`).
	→ NOTE: the integrator calls `registerPdfTools(plugin)` from `features/pdf/index.ts`.
*/

import { FileView, Notice, Platform, requireApiVersion, type App, type TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { registerOcrPlace } from '../ocr/place'
import { toolList, tools, type ToolId } from './catalog'
import { forgetPasswords } from './passwords'
import { pickPdf } from './pick'
import { registerAnnotationPainter } from './pdfjs-pages'
import { registerOrganiseInSidebar } from './sidebar-organise'
import { openToolsPage, PdfToolsView, pdfToolsViewType } from './page'
import { isPdfFile } from './vault-io'

/** How the PDF view runs each tool that works in it (the catalog's `inView` tools: Sign, Redact, Save a copy, Print) on a PDF. */
export type ViewActions = Partial<Record<ToolId, (file: TFile) => void | Promise<void>>>

let viewActions: ViewActions = {}

/**
 * Lets the PDF view say how it runs the tools that work in it (`ViewActions`).
 *
 * @returns a function that removes them again
 */
export function registerViewActions(actions: ViewActions): () => void {
	viewActions = { ...viewActions, ...actions }
	return () => {
		for (const key of Object.keys(actions) as (keyof ViewActions)[]) if (viewActions[key] === actions[key]) delete viewActions[key]
	}
}

/** What the view passes along when it starts a tool on the PDF it shows. */
export interface RunOptions {
	/** The password the view opened the PDF with. */
	password?: string
	/** The page it shows. */
	currentPage?: number
	/** Photos dropped onto the *Scan to PDF* card. */
	photos?: File[]
}

/**
 * The PDF in the active pane, if the active pane shows one. Not `getActiveFile()`: from a pane without a
 * file (the *PDF tools* page) that answers the last file shown, and a tool would quietly run on it.
 */
function activePdf(app: App): TFile | null {
	const file = app.workspace.getActiveViewOfType(FileView)?.file
	return isPdfFile(file) ? file : null
}

/**
 * Whether Obsidian has its own document scanner here: its phone app from 1.16 (design → Scan to PDF, choice 8).
 * Elsewhere *Scan to PDF* runs Oxidian's scan screen, which on a phone opens the camera through the file picker.
 *
 * → GOTCHA: that scanner has no command of its own: it is in a note's attachment menu, so it can only be pointed to.
 */
const obsidianScans = (): boolean => Platform.isMobile && requireApiVersion('1.16.0')

/**
 * Runs a tool: on the files given, else the active PDF, else one picked. Shows its dialog; errors are
 * shown as a notice (this is where a tool's failure stops).
 *
 * @example await runTool('compress', app, [file])
 */
export async function runTool(id: ToolId, app: App, files: TFile[] = [], options: RunOptions = {}): Promise<void> {
	const tool = tools[id]
	try {
		if (id === 'scan' && obsidianScans()) {
			new Notice('Obsidian scans pages as a PDF itself: in a note, use the attachment button of the editing toolbar, or the Insert attachment command. Make searchable then reads its text. To add scanned pages to a PDF, use Organise pages → Scanned page.', 12_000)
			return
		}
		let inputs = files.filter((file) => isPdfFile(file))
		if (tool.input !== 'images' && !inputs.length) {
			const active = activePdf(app)
			const picked = active ?? (await pickPdf(app, `${tool.name}: pick a PDF`))
			if (!picked) return
			inputs = [picked]
		}
		if (tool.inView) {
			const open = viewActions[id]
			if (open) await open(inputs[0])
			else new Notice(`${tool.name} works in the PDF view, which can’t open it yet.`)
			return
		}
		const { openToolDialog } = await import('./dialogs/open')
		await openToolDialog(id, { app, files: inputs, password: options.password, currentPage: options.currentPage, photos: options.photos, phone: Platform.isMobile })
	} catch (error) {
		console.error(`[Oxidian] PDF tools: ${tool.name} failed`, error)
		new Notice(`${tool.name} couldn’t run: ${error instanceof Error ? error.message : String(error)}`)
	}
}

/** Opens *Organise pages* on a PDF (the view's sidebar and menu call this). */
export const openOrganise = (app: App, file: TFile, options: RunOptions = {}) => runTool('organise', app, [file], options)

/** Registers the tools: the page, its ribbon icon, and a command per tool. */
export function registerPdfTools(plugin: OxidianPlugin): void {
	const { app } = plugin
	plugin.registerView(pdfToolsViewType, (leaf) => new PdfToolsView(leaf, (id, files, photos) => void runTool(id, app, files, { photos })))
	plugin.addRibbonIcon('lucide-file-cog', 'PDF tools', () => void openToolsPage(app))
	plugin.addCommand({ id: 'open-pdf-tools', name: 'Open PDF tools', icon: 'lucide-file-cog', callback: () => void openToolsPage(app) })
	for (const tool of toolList) {
		plugin.addCommand({ id: `pdf-tool-${tool.id}`, name: `PDF tools: ${tool.name}`, icon: tool.icon, callback: () => void runTool(tool.id, app) })
	}
	plugin.register(forgetPasswords)
	// Oxidian's annotations in *PDF to images* and the tools' previews, drawn by a module loaded on first use.
	plugin.register(registerAnnotationPainter((context, target) => import('./annotation-painter').then((painter) => painter.paintAnnotations(app, context, target))))
	// The view's sidebar organises pages: its *Organise pages* tab and the Pages tab's page menu.
	registerOrganiseInSidebar(plugin)
	// OCR keeps its downloaded files in the plugin's folder and reads the *Languages* setting when it runs.
	plugin.register(registerOcrPlace(() => ({ pluginDir: plugin.manifest.dir ?? `${app.vault.configDir}/plugins/${plugin.manifest.id}`, languages: plugin.settings.data.pdf.ocrLanguages })))
}

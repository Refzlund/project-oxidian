import { TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import { registerNoteKind, type KindModes } from '../../shared/view-switch'
import { statusBarHidingViews } from '../drawings/status-bar'
import { registerPdfEmbeds } from './embed/register'
import { registerPdfLinkLabels } from './link-labels/register'
import { regionExtension } from './region/region-tool'
import { formsExtension } from './forms/register'
import { closeDocuments } from './render/pdfjs'
import { registerSnippets } from './snippets/register'
import { registerCompanionNotes } from './store/pair'
import { registerPdfViewExtension } from './view/extensions'
import { PdfView, pdfViewType } from './view/pdf-view'
import { registerPageMenuItems } from './view/page-menu-items'
import { copyFormatsExtension, quotesExtension, registerFootnotePaste } from './view/quotes'
import { saveExtension } from './view/save-wiring'
import { selectionItemsExtension } from './view/selection-items'
import { snippetsExtension } from './view/snippets-wiring'
import { registerPdfTools } from './tools/register'
import { registerToolViewActions, toolsExtension } from './view/tools-wiring'
import { textValuesExtension } from './text-values/extension'
import type { VariablesService } from '../variables/service'
import { registerMemoryStore } from './view/view-memory'

/**
 * PDFs (the PDFs epic): `.pdf` files open in Oxidian's PDF view, the drawing editor over the pages, while
 * `pdf.enabled` is on; otherwise, and per pane on request, in Obsidian's own viewer. Annotations live in each
 * PDF's companion note (`store/`), which follows its PDF, is hidden in the file explorer, and opens as its PDF.
 * @param variables - the Variables feature's service: text boxes on PDFs show `{{variables}}` as drawings do
 */
export function registerPdf(plugin: OxidianPlugin, variables: VariablesService): void {
	const { app } = plugin
	const enabled = () => plugin.settings.data.pdf.enabled
	// Last out: open documents close once every view has let go of them.
	plugin.register(closeDocuments)
	// What the view gets through its extensions (`view/extensions.ts`), registered before the view type: on a reload
	// the view switch reopens PDF panes at once, and a view reads extensions' tools when it's made.
	// The view's own pop-up items and quoted passages, through the same API later features use.
	plugin.register(registerPdfViewExtension(selectionItemsExtension))
	plugin.register(registerPdfViewExtension(quotesExtension))
	plugin.register(registerPdfViewExtension(formsExtension))
	// `{{variables}}` and answers in text boxes, read in the companion note (`text-values/note.ts`).
	plugin.register(registerPdfViewExtension(textValuesExtension(variables)))
	// The *Region* pointer tool (copy an embed of a dragged region or a picture, save a picture) and Ctrl/Cmd+Shift+C.
	plugin.register(registerPdfViewExtension(regionExtension))
	// The custom *Link and quote formats* follow the setting (registered again under the same id when it changes).
	let formats = plugin.settings.data.pdf.copyFormats
	let removeFormats = registerPdfViewExtension(copyFormatsExtension(formats))
	plugin.register(
		plugin.settings.onChange(() => {
			if (plugin.settings.data.pdf.copyFormats === formats) return
			formats = plugin.settings.data.pdf.copyFormats
			removeFormats = registerPdfViewExtension(copyFormatsExtension(formats))
		})
	)
	plugin.register(() => removeFormats())
	registerFootnotePaste(plugin)
	// The sidebar's page menu: copy a link to, or an embed of, the selected pages.
	registerPageMenuItems(plugin)
	// Snippets (the palette above the tools, *Sign*) and the save tools (the more menu).
	plugin.register(registerPdfViewExtension(snippetsExtension(app, registerSnippets(plugin))))
	plugin.register(registerPdfViewExtension(saveExtension))
	// The PDF tools: their page, ribbon icon and commands, a more-menu section in the view, and how *Sign* and
	// *Redact* open a PDF in the view.
	registerPdfTools(plugin)
	plugin.register(registerPdfViewExtension(toolsExtension))
	plugin.register(registerToolViewActions(app))
	// The view type must exist before the switch, which opens PDFs already on screen and, on unload, hands them
	// back to Obsidian's viewer before Obsidian unregisters (and closes) the view type.
	let modes: KindModes | null = null
	plugin.registerView(pdfViewType, (leaf) => new PdfView(leaf, plugin, { openOriginal: (l) => modes?.openOriginal(l) }, variables))
	modes = registerNoteKind(plugin, {
		viewType: pdfViewType,
		label: 'PDF',
		icon: 'lucide-file-text',
		from: 'pdf',
		extension: 'pdf',
		openLabel: 'Open in Oxidian',
		fallBack: true,
		matches: () => true,
		enabled
	})
	const switcher = modes
	registerCompanionNotes(plugin, pdfViewType, enabled)
	registerMemoryStore(plugin)
	// `![[x.pdf…]]` embeds, quote footers, and PDF parts in drawings and spreadsheets.
	registerPdfEmbeds(plugin)
	// Unaliased links to places in PDFs read `Paper, p. 3` in Reading view and Live Preview.
	registerPdfLinkLabels(plugin)
	// The editor runs over the pages, so it hides the status bar as drawings do (per the drawings' setting).
	statusBarHidingViews.add(pdfViewType)
	plugin.register(() => statusBarHidingViews.delete(pdfViewType))

	plugin.addCommand({
		id: 'open-pdf-in-obsidian',
		name: 'Open PDF in Obsidian’s viewer',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(PdfView)
			if (!view) return false
			if (!checking) switcher.openOriginal(view.leaf)
			return true
		}
	})
	plugin.addCommand({
		id: 'toggle-pdf-sidebar',
		name: 'Show or hide the PDF sidebar',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(PdfView)
			if (!view) return false
			if (!checking) view.toggleSidebar()
			return true
		}
	})
	plugin.addCommand({
		id: 'open-pdf-in-oxidian',
		name: 'Open PDF in Oxidian',
		checkCallback: (checking) => {
			const leaf = app.workspace.getMostRecentLeaf()
			const file = (leaf?.view as { file?: TFile | null } | undefined)?.file ?? null
			if (!leaf || leaf.view.getViewType() !== 'pdf' || !switcher.isKind(file)) return false
			if (!checking) switcher.openAsKind(leaf)
			return true
		}
	})
	plugin.registerEvent(
		app.workspace.on('file-menu', (menu, file, _source, leaf) => {
			if (!leaf || !(file instanceof TFile) || file.extension !== 'pdf') return
			if (leaf.view instanceof PdfView)
				menu.addItem((item) => item.setTitle('Open in Obsidian’s viewer').setIcon('lucide-file-text').setSection('pane').onClick(() => switcher.openOriginal(leaf)))
			else if (leaf.view.getViewType() === 'pdf' && switcher.isKind(file))
				menu.addItem((item) => item.setTitle('Open in Oxidian').setIcon('lucide-file-text').setSection('pane').onClick(() => switcher.openAsKind(leaf)))
		})
	)
}

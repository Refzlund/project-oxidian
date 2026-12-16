import { MarkdownView, TFolder, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { registerNavigatorNewItem } from '../../shared/notebook-navigator-menu'
import { registerNoteKind } from '../../shared/view-switch'
import { SheetCells } from './cells-service'
import { hasSheetFlag, newSheetNote } from './format'
import { registerImportExport } from './import-export'
import { registerSheetsInNotes } from './in-notes'
import { registerSheetCommands } from './palette'
import { SheetView, sheetViewType, tellHeldSaves } from './view'
import { registerSheetViewStore } from './view-store'
import { statusBarHidingViews } from '../drawings/status-bar'

/**
 * Spreadsheets (the Spreadsheet epic): spreadsheet notes open in a sheet view, "New spreadsheet" makes
 * one, their cells can be read from other notes (`{{Budget:A1}}`), and named cells become the note's
 * variables. Everything is off while spreadsheets are off in the settings.
 *
 * @param variables - The Variables feature's service: cells for `{{…}}`, values for formulas.
 */
export function registerSheets(plugin: OxidianPlugin, variables: VariablesService) {
	const { app } = plugin
	const enabled = () => plugin.settings.data.spreadsheets.enabled
	const cells = new SheetCells(plugin, variables, enabled)
	cells.register()

	// The view type must exist before the view switch opens spreadsheets already on screen.
	let modes: ReturnType<typeof registerNoteKind> | null = null
	const viewModes = { openAsMarkdown: (leaf: WorkspaceLeaf) => modes?.openAsMarkdown(leaf) }
	plugin.registerView(sheetViewType, (leaf) => new SheetView(leaf, plugin, cells, viewModes))
	// (Spreadsheets saved while holding as Obsidian closed, last time: named now, opened or not.)
	tellHeldSaves(plugin.app)
	modes = registerNoteKind(plugin, {
		viewType: sheetViewType,
		label: 'spreadsheet',
		icon: 'lucide-sheet',
		matches: (file) => hasSheetFlag(app.metadataCache.getFileCache(file)?.frontmatter),
		enabled
	})
	const switcher = modes
	registerSheetViewStore(plugin)
	// Obsidian's status bar stays hidden while a spreadsheet is on screen, as for drawings (`drawings/status-bar.ts`).
	statusBarHidingViews.add(sheetViewType)
	// (Missing from the stand-in Obsidian the build's load check runs against.)
	if (typeof plugin.registerHoverLinkSource === 'function') plugin.registerHoverLinkSource(sheetViewType, { display: 'Spreadsheets', defaultMod: true })

	// Cells for `{{Budget:A1}}`, and named cells as the note's variables (Variables saves them to `variables`).
	variables.cellReader = (file, ref) => cells.readCells(file, ref)
	plugin.register(() => (variables.cellReader = null))
	variables.addValueProvider((file, text) => cells.namedCells(file, text))

	// Embeds (`![[Budget]]`) and `oxidian-sheet` blocks in other notes.
	registerSheetsInNotes(plugin, cells, variables, enabled, (near, text) => createSheetNote(plugin, near, undefined, text))

	const newSheet = async (folder?: TFolder) => {
		const near = app.workspace.getActiveFile()?.path ?? ''
		const file = await createSheetNote(plugin, near, folder?.path)
		// Opened as a spreadsheet directly: Obsidian hasn't read the new note's properties yet.
		await app.workspace.getLeaf(false).setViewState({ type: sheetViewType, state: { file: file.path }, active: true })
	}

	registerNavigatorNewItem(plugin, { title: 'New spreadsheet', icon: 'lucide-sheet', enabled, create: (folder) => void newSheet(folder) })
	const ribbon = plugin.addRibbonIcon('lucide-sheet', 'New spreadsheet', () => void newSheet())
	const showRibbon = () => ribbon.toggle(enabled())
	showRibbon()
	plugin.register(plugin.settings.onChange(showRibbon))
	plugin.addCommand({
		id: 'new-spreadsheet',
		name: 'New spreadsheet',
		icon: 'lucide-sheet',
		checkCallback: (checking) => {
			if (!enabled()) return false
			if (!checking) void newSheet()
			return true
		}
	})
	plugin.addCommand({
		id: 'open-as-spreadsheet',
		name: 'Open as spreadsheet',
		icon: 'lucide-sheet',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(MarkdownView)
			if (!view || !switcher.isKind(view.file)) return false
			if (!checking) switcher.openAsKind(view.leaf)
			return true
		}
	})
	plugin.addCommand({
		id: 'open-spreadsheet-as-markdown',
		name: 'Open spreadsheet as Markdown',
		icon: 'lucide-file-text',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(SheetView)
			if (!view) return false
			if (!checking) switcher.openAsMarkdown(view.leaf)
			return true
		}
	})
	registerSheetCommands(plugin)

	// ── Import and export (import-export.ts): file-menu items and commands ──
	registerImportExport(plugin, { enabled, resolver: (path) => cells.resolver(path) })

	plugin.registerEvent(
		app.workspace.on('file-menu', (menu, file, _source, leaf) => {
			if (file instanceof TFolder) {
				if (!enabled()) return
				menu.addItem((item) => item.setTitle('New spreadsheet').setIcon('lucide-sheet').onClick(() => void newSheet(file)))
				return
			}
			if (!leaf || !switcher.isKind(file as TFile)) return
			if (leaf.view instanceof MarkdownView) {
				menu.addItem((item) => item.setTitle('Open as spreadsheet').setIcon('lucide-sheet').setSection('pane').onClick(() => switcher.openAsKind(leaf)))
			}
		})
	)
}

/**
 * Creates a spreadsheet note (`Spreadsheet <date and time>`) in the given folder, else the folder set
 * for new spreadsheets, else Obsidian's folder for new notes, and returns it.
 * @param text - the new note's text (a spreadsheet moved out of a block); an empty spreadsheet when absent
 */
export async function createSheetNote(plugin: OxidianPlugin, nearPath: string, folderPath?: string, text?: string): Promise<TFile> {
	const { app } = plugin
	const configured = plugin.settings.data.spreadsheets.folder.trim().replace(/^\/+|\/+$/g, '')
	let folder = folderPath ?? configured
	if (!folderPath && !configured) folder = app.fileManager.getNewFileParent(nearPath).path
	if (folder && folder !== '/' && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder)
	const stamp = window.moment().format('YYYY-MM-DD HH.mm.ss')
	const base = `${folder && folder !== '/' ? `${folder}/` : ''}Spreadsheet ${stamp}`
	let path = `${base}.md`
	for (let n = 2; app.vault.getAbstractFileByPath(path); n++) path = `${base} ${n}.md`
	return app.vault.create(path, text ?? newSheetNote())
}

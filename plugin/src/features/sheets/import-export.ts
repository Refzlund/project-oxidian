/*
	──────────────────────────────
	   Importing and exporting
	──────────────────────────────
	The Obsidian half of bringing CSV, TSV and Excel files in as spreadsheet notes and sending
	spreadsheet notes out as CSV and Excel files. The conversions themselves are pure and live in
	`import-export-files.ts`, `xlsx-read.ts` and `xlsx-write.ts`.

	- **Import:** "Import as spreadsheet" in a `.csv`, `.tsv` or `.xlsx` file's menu, or picking
	  that file in "Import spreadsheet from file…", makes a spreadsheet note next to it, named after
	  it, and opens it. The same command can pick a file from the device instead; that note goes
	  where new spreadsheets go.
	- **Export:** "Export as CSV (this sheet)", "Export as CSV with raw values (this sheet)" and
	  "Export as Excel (all sheets)" write the file next to the note.

	→ KEY: exports are written into the vault, next to the note, on every device. A download link
	  or a save dialog works on desktop only (phones' Obsidian has no downloads), and a file in the
	  vault can be shared, synced or opened from there everywhere.
	→ KEY: the notice that reports an import or export lists what the conversion knows it left out
	  or changed (see the reports of `xlsx-read.ts` and `xlsx-write.ts`).
	→ GOTCHA: Obsidian lists `.csv` and `.xlsx` files only with "Detect all file extensions" on, so
	  the file-menu item can be out of reach and an exported file invisible. The import command
	  therefore offers the vault's files itself, and the export notice says where the file went.
	→ NOTE: Obsidian plugins ship as one `main.js`, so the xlsx code (and fflate, ~8 kB minified
	  for zip and unzip) is in it whether or not it is used; there is no lazy chunk to load.
*/

import { FuzzySuggestModal, Notice, TFile, type Menu, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../main'
import { Workbook, type ExternalResolver } from './engine/workbook'
import { hasSheetFlag, readSheetNote } from './format'
import { importCandidates, importFile, isImportable, sheetNoteText, sheetToCsv } from './import-export-files'
import type { Spreadsheet } from './model'
import { SheetView, sheetViewType } from './view'
import { writeXlsx, type CalculatedValues } from './xlsx-write'
import { whileWorking } from '../../shared/held-work'

/** What the import and export commands need from the rest of the feature. */
export interface ImportExportHost {
	/** Whether spreadsheets are on in the settings. */
	enabled: () => boolean
	/** Where a spreadsheet note's formulas read `$variables` and other notes, for exporting a note that isn't open. */
	resolver: (path: string) => ExternalResolver
}

/** A spreadsheet ready to export: its data, its values, the sheet in view, and its note. */
interface ExportSource {
	spreadsheet: Spreadsheet
	values: CalculatedValues & Pick<Workbook, 'usedRange'>
	/** The sheet shown, for "this sheet". */
	sheetId: string
	file: TFile
}

/** The accept list of the file picker. */
const pickerAccept = '.csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/**
 * Adds "Import as spreadsheet" to CSV, TSV and Excel files' menus, export items to spreadsheet
 * notes' menus (the sheet view's "More options" included), and the import and export commands.
 */
export function registerImportExport(plugin: OxidianPlugin, host: ImportExportHost) {
	const { app } = plugin

	plugin.registerEvent(
		app.workspace.on('file-menu', (menu, file, _source, leaf) => {
			if (!host.enabled() || !(file instanceof TFile)) return
			if (isImportable(file.extension)) {
				menu.addItem((item) =>
					item
						.setTitle('Import as spreadsheet')
						.setIcon('lucide-sheet')
						.onClick(() => void importVaultFile(plugin, file))
				)
				return
			}
			if (file.extension === 'md' && hasSheetFlag(app.metadataCache.getFileCache(file)?.frontmatter)) addExportItems(plugin, host, menu, file, leaf)
		})
	)

	plugin.addCommand({
		id: 'import-spreadsheet-from-file',
		name: 'Import spreadsheet from file…',
		icon: 'lucide-file-input',
		checkCallback: (checking) => {
			if (!host.enabled()) return false
			if (!checking) openImportPicker(plugin)
			return true
		}
	})

	const exportCommand = (id: string, name: string, run: (source: ExportSource) => Promise<void>) =>
		plugin.addCommand({
			id,
			name,
			icon: 'lucide-file-output',
			checkCallback: (checking) => {
				const view = app.workspace.getActiveViewOfType(SheetView)
				if (!host.enabled() || !view?.file) return false
				if (!checking) void exportSafely(() => run(viewSource(view)))
				return true
			}
		})
	exportCommand('spreadsheet-export-csv', 'Spreadsheet: export as CSV (this sheet)', (source) => exportCsv(plugin, source, false))
	exportCommand('spreadsheet-export-csv-raw', 'Spreadsheet: export as CSV with raw values (this sheet)', (source) => exportCsv(plugin, source, true))
	exportCommand('spreadsheet-export-xlsx', 'Spreadsheet: export as Excel (all sheets)', (source) => exportXlsx(plugin, source))
}

/** The export items of a spreadsheet note's menu. "This sheet" items only where the sheet is on screen. */
function addExportItems(plugin: OxidianPlugin, host: ImportExportHost, menu: Menu, file: TFile, leaf: WorkspaceLeaf | undefined) {
	const view = leaf?.view instanceof SheetView && leaf.view.file === file ? leaf.view : null
	const source = async () => (view ? viewSource(view) : await noteSource(plugin, host, file))
	if (view) {
		menu.addItem((item) =>
			item
				.setTitle('Export as CSV (this sheet)')
				.setIcon('lucide-file-output')
				.setSection('action')
				.onClick(() => void exportSafely(async () => exportCsv(plugin, await source(), false)))
		)
	}
	menu.addItem((item) =>
		item
			.setTitle('Export as Excel (all sheets)')
			.setIcon('lucide-file-output')
			.setSection('action')
			.onClick(() => void exportSafely(async () => exportXlsx(plugin, await source())))
	)
}

/** The spreadsheet of an open sheet view, with the values it shows. */
function viewSource(view: SheetView): ExportSource {
	const session = view.session
	session.commitEdit(null)
	return { spreadsheet: session.spreadsheet, values: session.workbook, sheetId: session.sheetId, file: view.file! }
}

/** The spreadsheet of a note that isn't open, calculated now. */
async function noteSource(plugin: OxidianPlugin, host: ImportExportHost, file: TFile): Promise<ExportSource> {
	const { spreadsheet } = readSheetNote(await plugin.app.vault.cachedRead(file))
	const workbook = new Workbook(spreadsheet, host.resolver(file.path))
	return { spreadsheet, values: workbook, sheetId: spreadsheet.sheets[0].sheet, file }
}

// ─── Import ───────────────────────────────────────────────────────────────────────────────

/** Imports a file in the vault as a spreadsheet note next to it. */
async function importVaultFile(plugin: OxidianPlugin, file: TFile) {
	try {
		const bytes = new Uint8Array(await plugin.app.vault.readBinary(file))
		await createImported(plugin, file.basename, file.extension, bytes, file.parent?.path ?? '')
	} catch (error) {
		reportFailure(`couldn’t import ${file.name}`, error)
	}
}

/** Imports a file picked from the device as a spreadsheet note where new spreadsheets go. */
async function importPickedFile(plugin: OxidianPlugin, picked: File) {
	try {
		const dot = picked.name.lastIndexOf('.')
		const extension = dot === -1 ? '' : picked.name.slice(dot + 1)
		const baseName = dot === -1 ? picked.name : picked.name.slice(0, dot)
		if (!isImportable(extension)) {
			new Notice(`Oxidian: ${picked.name} isn’t a .csv, .tsv or .xlsx file.`)
			return
		}
		const bytes = new Uint8Array(await picked.arrayBuffer())
		const folder = await newSheetFolder(plugin)
		await createImported(plugin, baseName, extension, bytes, folder)
	} catch (error) {
		reportFailure(`couldn’t import ${picked.name}`, error)
	}
}

/** Converts a file, writes its spreadsheet note into `folder`, opens it, and says what didn't come along. */
async function createImported(plugin: OxidianPlugin, baseName: string, extension: string, bytes: Uint8Array, folder: string) {
	const { spreadsheet, report } = importFile(extension, baseName, bytes)
	const path = freePath(plugin, folder, baseName, 'md')
	const note = await whileWorking('a spreadsheet being imported', () => plugin.app.vault.create(path, sheetNoteText(spreadsheet)))
	// Opened as a spreadsheet directly: Obsidian hasn't read the new note's properties yet.
	await plugin.app.workspace.getLeaf(false).setViewState({ type: sheetViewType, state: { file: note.path }, active: true })
	notify(`imported ${baseName}.${extension} as ${note.basename}.`, report, 'Some things didn’t come along:')
}

/** The folder for a spreadsheet note made from a picked file: the one set for new spreadsheets, else Obsidian's for new notes. Created when missing. */
async function newSheetFolder(plugin: OxidianPlugin): Promise<string> {
	const { app } = plugin
	const configured = plugin.settings.data.spreadsheets.folder.trim().replace(/^\/+|\/+$/g, '')
	const folder = configured || app.fileManager.getNewFileParent(app.workspace.getActiveFile()?.path ?? '').path
	if (folder && folder !== '/' && !app.vault.getFolderByPath(folder)) await app.vault.createFolder(folder)
	return folder === '/' ? '' : folder
}

/** Opens the import picker; a vault file imports next to itself, a device file opens the system's file picker. */
function openImportPicker(plugin: OxidianPlugin) {
	new ImportPicker(plugin, (choice) => {
		if (choice.kind === 'vault') void importVaultFile(plugin, choice.file)
		else pickFile((picked) => void importPickedFile(plugin, picked))
	}).open()
}

/** A choice in the import picker: a CSV, TSV or Excel file in the vault, or "a file from this device". */
type ImportChoice = { kind: 'vault'; file: TFile } | { kind: 'device' }

/**
 * Picks a file to import: the vault's CSV, TSV and Excel files (newest first, found by typing), with
 * "a file from this device" first.
 *
 * → KEY: this is the way in for vault files when Obsidian hides them: the file list shows `.csv` and
 *   `.xlsx` only with "Detect all file extensions" on, so their file menu (and its "Import as
 *   spreadsheet") is out of reach otherwise.
 */
class ImportPicker extends FuzzySuggestModal<ImportChoice> {
	constructor(
		private readonly plugin: OxidianPlugin,
		private readonly chosen: (choice: ImportChoice) => void
	) {
		super(plugin.app)
		this.setPlaceholder('Import a CSV, TSV or Excel file as a spreadsheet')
	}

	getItems(): ImportChoice[] {
		const files = importCandidates(this.plugin.app.vault.getFiles())
		return [{ kind: 'device' }, ...files.map((file) => ({ kind: 'vault' as const, file }))]
	}

	getItemText(choice: ImportChoice): string {
		return choice.kind === 'device' ? 'Choose a file from this device…' : choice.file.path
	}

	onChooseItem(choice: ImportChoice): void {
		this.chosen(choice)
	}
}

/**
 * Opens the device's file picker for CSV, TSV and Excel files. The input is in the page while open,
 * which iOS needs; it goes away once a file is picked or the picker is closed.
 */
function pickFile(picked: (file: File) => void) {
	const input = document.body.createEl('input', { type: 'file', attr: { accept: pickerAccept, style: 'display: none' } })
	const done = () => input.remove()
	input.addEventListener('change', () => {
		const file = input.files?.[0]
		done()
		if (file) picked(file)
	})
	input.addEventListener('cancel', done)
	input.click()
}

// ─── Export ───────────────────────────────────────────────────────────────────────────────

/** Writes the sheet in view as CSV next to the note. */
async function exportCsv(plugin: OxidianPlugin, source: ExportSource, raw: boolean) {
	const sheet = source.spreadsheet.sheets.find((s) => s.sheet === source.sheetId) ?? source.spreadsheet.sheets[0]
	const text = sheetToCsv(source.spreadsheet, sheet.sheet, source.values, { raw })
	const name = source.spreadsheet.sheets.length > 1 ? `${source.file.basename} - ${safeFileName(sheet.name)}` : source.file.basename
	const path = freePath(plugin, source.file.parent?.path ?? '', name, 'csv')
	await plugin.app.vault.create(path, text)
	// Raw values are written exactly, so nothing guards text that a spreadsheet app would run as a formula.
	const caution = raw ? ' Raw values are written exactly: text starting with = + - or @ could run as a formula in a spreadsheet app.' : ''
	notify(`exported “${sheet.name}” to ${path}. ${hiddenFileHint}${caution}`, [], '')
}

/** Writes every sheet as an Excel file next to the note. */
async function exportXlsx(plugin: OxidianPlugin, source: ExportSource) {
	const { bytes, report } = writeXlsx(source.spreadsheet, source.values)
	const path = freePath(plugin, source.file.parent?.path ?? '', source.file.basename, 'xlsx')
	await plugin.app.vault.createBinary(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
	notify(`exported to ${path}. ${hiddenFileHint}`, report, 'Not everything went in as it is:')
}

/** Said after an export: Obsidian's file list hides such files unless the setting is on. */
const hiddenFileHint = 'Obsidian lists .csv and .xlsx files only with Settings → Files and links → “Detect all file extensions” on.'

/** Runs an export, reporting a failure in a notice and the console. */
async function exportSafely(run: () => Promise<void>) {
	try {
		await whileWorking('a spreadsheet being exported', run)
	} catch (error) {
		reportFailure('couldn’t export the spreadsheet', error)
	}
}

// ─── Shared ───────────────────────────────────────────────────────────────────────────────

/** A path in `folder` for `name.extension` that no file has yet (`name 2.extension`, … otherwise). */
function freePath(plugin: OxidianPlugin, folder: string, name: string, extension: string): string {
	const base = `${folder && folder !== '/' ? `${folder}/` : ''}${safeFileName(name) || 'Spreadsheet'}`
	let path = `${base}.${extension}`
	for (let n = 2; plugin.app.vault.getAbstractFileByPath(path); n++) path = `${base} ${n}.${extension}`
	return path
}

/** A name without the characters file names can't hold on some devices. */
function safeFileName(name: string): string {
	return name.replace(/[\\/:*?"<>|#^[\]]/g, '-').trim()
}

/** A notice with a headline and, when there is anything to report, a list under a lead-in. Stays until clicked when there is a list. */
function notify(headline: string, report: string[], lead: string) {
	if (!report.length) {
		new Notice(`Oxidian: ${headline}`)
		return
	}
	const fragment = createFragment((f) => {
		f.createDiv({ text: `Oxidian: ${headline}` })
		f.createDiv({ text: lead })
		const list = f.createEl('ul')
		for (const line of report) list.createEl('li', { text: line })
	})
	new Notice(fragment, 0)
}

/** Says an import or export failed (the file's own problem in the notice) and logs the details. */
function reportFailure(what: string, error: unknown) {
	console.error(`[Oxidian] Spreadsheet: ${what}`, error)
	const reason = error instanceof Error ? ` ${error.message}` : ''
	new Notice(`Oxidian: ${what}.${reason}`, 10_000)
}

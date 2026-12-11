import { MarkdownView, TFolder, type Editor, type TFile, type WorkspaceLeaf } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { VariablesService } from '../variables/service'
import { registerViewStore } from './camera-store'
import { drawingBlock, drawingLanguage, hasDrawingFlag } from './format'
import { emptyDrawing } from './model'
import { BlockDrawing, createDrawingNote, DrawingEmbed } from './inline'
import { registerNavigatorNewItem } from '../../shared/notebook-navigator-menu'
import { PenTestView, penTestViewType } from './pen-test'
import { DrawingView, drawingViewType } from './view'
import { registerNoteKind } from '../../shared/view-switch'
import { registerEmbedHandler } from '../../shared/embeds'
import { registerStatusBarHiding, statusBarHidingViews } from './status-bar'

/**
 * Drawings (the Diagrams epic): drawing notes open in a drawing view, `![[Drawing]]` shows a picture
 * that can be edited in place, and `oxidian-drawing` blocks are drawings inside any note.
 */
export function registerDrawings(plugin: OxidianPlugin, service: VariablesService) {
	const { app } = plugin
	const enabled = () => plugin.settings.data.drawings.enabled
	// The view type must exist before the view switch opens drawings that are already on screen.
	let modes: ReturnType<typeof registerNoteKind> | null = null
	const viewModes = { openAsMarkdown: (leaf: WorkspaceLeaf) => modes?.openAsMarkdown(leaf) }
	plugin.registerView(drawingViewType, (leaf) => new DrawingView(leaf, plugin, service, viewModes))
	plugin.registerView(penTestViewType, (leaf) => new PenTestView(leaf))
	modes = registerNoteKind(plugin, {
		viewType: drawingViewType,
		label: 'drawing',
		icon: 'lucide-pencil-ruler',
		matches: (file) => hasDrawingFlag(app.metadataCache.getFileCache(file)?.frontmatter),
		enabled
	})
	const switcher = { ...modes, isDrawing: modes.isKind, openAsDrawing: modes.openAsKind }
	registerViewStore(plugin)
	statusBarHidingViews.add(drawingViewType)
	// Ctrl/Cmd+hover over a link in a drawing's text shows the page preview, as in notes.
	// (Missing from the stand-in Obsidian the build's load check runs against.)
	if (typeof plugin.registerHoverLinkSource === 'function') plugin.registerHoverLinkSource(drawingViewType, { display: 'Drawings', defaultMod: true })
	// Not gated on drawings being on: spreadsheets hide it too, and only views on screen count.
	registerStatusBarHiding(plugin, () => plugin.settings.data.drawings.hideStatusBar)

	plugin.registerMarkdownCodeBlockProcessor(drawingLanguage, (source, el, ctx) => {
		if (!enabled()) {
			el.createEl('pre').createEl('code', { text: source })
			return
		}
		ctx.addChild(new BlockDrawing(plugin, service, el, source, ctx))
	})

	registerEmbedHandler(
		plugin,
		{ matches: (file) => switcher.isDrawing(file), create: (ctx, file, subpath) => new DrawingEmbed(plugin, service, ctx, file, subpath) },
		'Drawings'
	)

	const newDrawing = async (folder?: TFolder) => {
		const near = app.workspace.getActiveFile()?.path ?? ''
		const file = await createDrawingNote(plugin, null, near, folder?.path)
		// Opened as a drawing directly: Obsidian hasn't read the new note's properties yet.
		await app.workspace.getLeaf(false).setViewState({ type: drawingViewType, state: { file: file.path }, active: true })
	}

	registerNavigatorNewItem(plugin, { title: 'New drawing', icon: 'lucide-pencil-ruler', enabled, create: (folder) => void newDrawing(folder) })
	plugin.addRibbonIcon('lucide-pencil-ruler', 'New drawing', () => void newDrawing())
	plugin.addCommand({ id: 'new-drawing', name: 'New drawing', icon: 'lucide-pencil-ruler', callback: () => void newDrawing() })
	plugin.addCommand({
		id: 'insert-drawing',
		name: 'Insert drawing here',
		icon: 'lucide-pencil-ruler',
		editorCallback: (editor: Editor) => insertBlock(editor)
	})
	plugin.addCommand({
		id: 'open-as-drawing',
		name: 'Open as drawing',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(MarkdownView)
			if (!view || !switcher.isDrawing(view.file)) return false
			if (!checking) switcher.openAsDrawing(view.leaf)
			return true
		}
	})
	plugin.addCommand({
		id: 'open-as-markdown',
		name: 'Open drawing as Markdown',
		checkCallback: (checking) => {
			const view = app.workspace.getActiveViewOfType(DrawingView)
			if (!view) return false
			if (!checking) switcher.openAsMarkdown(view.leaf)
			return true
		}
	})
	plugin.addCommand({
		id: 'pen-test',
		name: 'Pen test (what this device’s pen reports)',
		icon: 'lucide-pen-tool',
		callback: () => void app.workspace.getLeaf('tab').setViewState({ type: penTestViewType, active: true })
	})

	plugin.registerEvent(
		app.workspace.on('file-menu', (menu, file, _source, leaf) => {
			if (file instanceof TFolder) {
				if (!enabled()) return
				menu.addItem((item) => item.setTitle('New drawing').setIcon('lucide-pencil-ruler').onClick(() => void newDrawing(file)))
				return
			}
			if (!leaf || !switcher.isDrawing(file as TFile)) return
			if (leaf.view instanceof MarkdownView) {
				menu.addItem((item) => item.setTitle('Open as drawing').setIcon('lucide-pencil-ruler').setSection('pane').onClick(() => switcher.openAsDrawing(leaf)))
			}
		})
	)
	plugin.registerEvent(
		app.workspace.on('editor-menu', (menu, editor) => {
			if (!enabled()) return
			menu.addItem((item) => item.setTitle('Insert drawing').setIcon('lucide-pencil-ruler').onClick(() => insertBlock(editor)))
		})
	)
}

function insertBlock(editor: Editor) {
	const cursor = editor.getCursor()
	const line = editor.getLine(cursor.line)
	const before = line.trim() ? '\n\n' : ''
	const text = `${before}${drawingBlock(emptyDrawing())}\n`
	editor.replaceRange(text, line.trim() ? { line: cursor.line, ch: line.length } : { line: cursor.line, ch: 0 })
}

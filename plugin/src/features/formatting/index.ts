import type { EditorView } from '@codemirror/view'
import { MarkdownView, Menu, Notice, TFile, TFolder, type Editor, type MenuItem } from 'obsidian'
import type OxidianPlugin from '../../main'
import { allowMarks, applyColor, applyHighlight, toggleFormat, writesMarks, type FormatKind } from './commands'
import { formatState } from './format-bar'
import { hasDrawingFlag } from '../drawings/format'
import { whenParserWrapped } from './format-section'
import { unwrapAll } from './mark-tokens'
import { addUnstyledItem, convertNotes, convertOpenNote, registerRenderedMarks, removeUnstyledMarks, unstyledMarks } from './section-commands'
import { themeColors } from './extended'
import { formattingExtension, refreshFormatting } from './live-preview'
import { forgetCalloutLooks } from './callout-look'
import { colorNames, fillColorMenu } from './color-menu'
import { formatBar } from './format-bar'
import { renderStyledText } from './reading-view'
import { registerTablePaste } from './table-paste'
import type { NativeKind } from './spans'

/** Obsidian's names for the formatting its toggle handles that Oxidian takes over. */
const takenOver = new Set<string>(['bold', 'italic', 'strikethrough', 'highlight', 'code'])

const viewOf = (editor: Editor) => (editor as unknown as { cm?: EditorView }).cm

export function registerFormatting(plugin: OxidianPlugin) {
	const settings = () => plugin.settings.data
	const options = { wysiwyg: () => settings().wysiwyg, textStyles: () => settings().textStyles }
	plugin.registerEditorExtension([formattingExtension(options), formatBar(options)])

	plugin.registerMarkdownPostProcessor((el) => {
		const styles = settings().textStyles
		if (styles.enabled && styles.readingView) renderStyledText(el)
	})
	// Marks (`<o-1>…</o-1>`) in notes; elsewhere, and with text styles off, the older syntax is written.
	allowMarks(() => settings().textStyles.enabled)
	registerRenderedMarks(plugin, () => {
		const styles = settings().textStyles
		return styles.enabled && styles.readingView
	})
	registerSectionCommands(plugin)
	// Cells copied from a spreadsheet paste as a table that looks as they did.
	registerTablePaste(plugin, () => settings().textStyles.enabled)
	// Obsidian's parser reads `<o-1>` as marks, not HTML, from now on; notes it parsed before are reopened.
	plugin.register(unwrapAll)
	whenParserWrapped(() => {
		// Every open note with marks or comment anchors (the parser is shared): parsed before, it read them as HTML.
		plugin.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView) || !/<oc?-/.test(viewOf(leaf.view.editor)?.state.doc.toString() ?? '')) return
			;(leaf as unknown as { rebuildView?: () => void }).rebuildView?.()
		})
	})

	registerTogglePatch(plugin)

	const stylesOn = () => settings().textStyles.enabled
	const editorCommand = (id: string, name: string, icon: string, run: (view: EditorView) => void) =>
		plugin.addCommand({
			id,
			name,
			icon,
			editorCheckCallback: (checking, editor) => {
				const view = viewOf(editor)
				if (!view || !stylesOn()) return false
				if (!checking) run(view)
				return true
			}
		})
	editorCommand('toggle-underline', 'Toggle underline', 'underline', (v) => toggleFormat(v, 'underline'))
	editorCommand('toggle-double-underline', 'Toggle double underline', 'underline', (v) => toggleFormat(v, 'double-underline'))
	for (const color of themeColors) {
		editorCommand(`text-color-${color}`, `Text colour: ${colorNames[color].toLowerCase()}`, 'palette', (v) => applyColor(v, color))
	}
	editorCommand('text-color-none', 'Remove text colour', 'palette', (v) => applyColor(v, null))

	plugin.registerEvent(
		plugin.app.workspace.on('editor-menu', (menu, editor) => {
			const view = viewOf(editor)
			if (!view || !stylesOn()) return
			addMenuItems(menu, view)
		})
	)

	// A theme or snippet change can change callouts' colours and icons.
	plugin.registerEvent(
		plugin.app.workspace.on('css-change', () => {
			forgetCalloutLooks()
			refreshAll(plugin)
		})
	)

	plugin.settings.onChange(() => refreshAll(plugin))
}

function refreshAll(plugin: OxidianPlugin) {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		if (!(leaf.view instanceof MarkdownView)) continue
		viewOf(leaf.view.editor)?.dispatch({ effects: refreshFormatting.of(null) })
		if (leaf.view.getMode() === 'preview') leaf.view.previewMode.rerender(true)
	}
}

interface InternalMenuItem {
	submenu?: Menu
	section?: string
	iconEl?: HTMLElement
}

/**
 * Obsidian's Format submenu in the editor menu (it's built before `editor-menu` fires), and the section
 * of its basic items (bold, italic, …), so Oxidian's items join them. Found by its paintbrush icon,
 * because its title is translated.
 */
function formatSubmenu(menu: Menu): { menu: Menu; section: string } | null {
	const items = (menu as unknown as { items?: InternalMenuItem[] }).items ?? []
	const format = items.find((i) => i.submenu && i.iconEl?.querySelector('.lucide-paintbrush'))
	if (!format?.submenu) return null
	const subItems = (format.submenu as unknown as { items?: InternalMenuItem[] }).items ?? []
	const basic = subItems.find((i) => i.iconEl?.querySelector('.lucide-strikethrough'))
	return { menu: format.submenu, section: basic?.section ?? `${format.section ?? 'selection'}.basic` }
}

function addMenuItems(menu: Menu, view: EditorView) {
	const format = formatSubmenu(menu)
	if (format) {
		addFormatItems(format.menu, format.section, view)
		return
	}
	addFormatItems(menu, 'selection', view)
}

function addFormatItems(menu: Menu, section: string, view: EditorView) {
	menu.addItem((item) =>
		item
			.setSection(section)
			.setTitle('Underline')
			.setIcon('underline')
			.onClick(() => toggleFormat(view, 'underline'))
	)
	menu.addItem((item) =>
		item
			.setSection(section)
			.setTitle('Double underline')
			.setIcon('underline')
			.onClick(() => toggleFormat(view, 'double-underline'))
	)
	menu.addItem((item) => {
		item.setSection(section).setTitle('Text colour').setIcon('palette')
		// Submenus aren't in Obsidian's typings, but every current version has them.
		const submenu = (item as MenuItem & { setSubmenu?: () => Menu }).setSubmenu?.()
		if (!submenu) {
			item.onClick((event) => colorMenu(view).showAtMouseEvent(event as MouseEvent))
			return
		}
		fillColorMenu(submenu, view)
	})
}

function colorMenu(view: EditorView): Menu {
	const menu = new Menu()
	fillColorMenu(menu, view)
	return menu
}

/**
 * Obsidian's own bold, italic, strikethrough, highlight and code toggles (shortcuts, command palette,
 * toolbar and Format menu all end in the editor's `toggleMarkdownFormatting` / `toggleHighlight`) are
 * replaced by Oxidian's word-processor toggles while that setting is on. The editor class isn't exported,
 * so it's found from the first open editor.
 */
function registerTogglePatch(plugin: OxidianPlugin) {
	let patched = false
	const patch = () => {
		if (patched) return
		const editor = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? firstEditor(plugin)
		if (!editor) return
		const target = ownerOf(editor, 'toggleMarkdownFormatting') as {
			toggleMarkdownFormatting: (this: Editor, kind: string) => unknown
		} | null
		if (!target) return
		patched = true
		const highlightTarget = ownerOf(editor, 'toggleHighlight') as {
			toggleHighlight: (this: Editor, color?: string) => unknown
		} | null
		const on = () => {
			const w = plugin.settings.data.wysiwyg
			return w.enabled && w.toggles
		}
		wrapMethod(plugin, target, 'toggleMarkdownFormatting', (original) =>
			function (this: Editor, kind: string) {
				const view = viewOf(this)
				if (on() && view && takenOver.has(kind)) return toggleFormat(view, kind as NativeKind as FormatKind)
				// In a note a highlight is a mark, whatever the shortcut setting.
				if (view && kind === 'highlight' && writesMarks(view)) return toggleFormat(view, 'highlight')
				return original.call(this, kind)
			}
		)
		if (highlightTarget) {
			wrapMethod(plugin, highlightTarget, 'toggleHighlight', (original) =>
				function (this: Editor, color?: string) {
					const view = viewOf(this)
					// In a note, every highlight Obsidian's menus and commands make is a mark (`highlight red`).
					if (view && writesMarks(view)) return highlightAsMark(view, color)
					// A coloured highlight stays Obsidian's (it recolours rather than toggles), and so does the
					// Format menu's Default colour (""), which recolours a coloured highlight to the default.
					if (on() && view && color === undefined) return toggleFormat(view, 'highlight')
					return original.call(this, color)
				}
			)
		}
	}
	plugin.app.workspace.onLayoutReady(patch)
	plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', patch))
	plugin.registerEvent(plugin.app.workspace.on('editor-change', patch))
}

/**
 * Replaces `target[name]` with a wrapper until the plugin unloads. If another plugin wrapped it again
 * meanwhile, unloading leaves its wrapper in place and makes Oxidian's pass straight through.
 */
type AnyMethod = (this: any, ...args: any[]) => unknown

function wrapMethod(plugin: OxidianPlugin, owner: object, name: string, make: (original: AnyMethod) => AnyMethod) {
	const target = owner as Record<string, AnyMethod>
	const original = target[name]
	let active = true
	const wrapped = make(original)
	const wrapper: AnyMethod = function (this: unknown, ...args: unknown[]) {
		return (active ? wrapped : original).apply(this, args)
	}
	target[name] = wrapper
	plugin.register(() => {
		active = false
		if (target[name] === wrapper) target[name] = original
	})
}

/** The prototype in `obj`'s chain that defines `method`. */
function ownerOf(obj: object, method: string): object | null {
	let proto: object | null = Object.getPrototypeOf(obj)
	while (proto && !Object.prototype.hasOwnProperty.call(proto, method)) proto = Object.getPrototypeOf(proto)
	return proto
}

function firstEditor(plugin: OxidianPlugin): Editor | undefined {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		if (leaf.view instanceof MarkdownView) return leaf.view.editor
	}
	return undefined
}

/**
 * Obsidian's `toggleHighlight(color)` as marks: no colour toggles the highlight, `''` (the Format menu's
 * Default) recolours a coloured highlight to the theme's, and a colour sets it (or, if it's already that
 * colour, removes it, as Obsidian does).
 */
function highlightAsMark(view: EditorView, color?: string) {
	if (color === undefined) return toggleFormat(view, 'highlight')
	if (color === '') return applyHighlight(view, true)
	const state = formatState(view.state)
	return applyHighlight(view, state.highlight && state.highlightColor === color ? null : color)
}

/** The editor a note is open in, if any (in a tab, in either mode). */
function openEditorOf(plugin: OxidianPlugin, file: TFile): EditorView | null {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) {
			const view = viewOf(leaf.view.editor)
			if (view) return view
		}
	}
	return null
}

/** Moving older formatting into the formatting section, and removing marks without a style. */
function registerSectionCommands(plugin: OxidianPlugin) {
	const on = () => plugin.settings.data.textStyles.enabled
	plugin.addCommand({
		id: 'move-formatting-to-section',
		name: 'Move formatting to the formatting section',
		icon: 'paintbrush',
		editorCheckCallback: (checking, editor, context) => {
			const view = viewOf(editor)
			if (!view || !on() || !writesMarks(view) || (context.file && isGeneratedNote(plugin, context.file))) return false
			if (!checking) {
				const { converted: count, unclosedBlock } = convertOpenNote(view)
				new Notice(
					unclosedBlock
						? 'This note ends inside an unclosed code or maths block, so its formatting can’t be moved yet. Close the block, then try again.'
						: count
							? `Moved ${count} piece${count === 1 ? '' : 's'} of formatting into the formatting section.`
							: 'Nothing to move: no text colours, underlines or highlights written the older way.'
				)
			}
			return true
		}
	})
	plugin.addCommand({
		id: 'remove-unstyled-marks',
		name: 'Remove marks without a style',
		icon: 'eraser',
		editorCheckCallback: (checking, editor) => {
			const view = viewOf(editor)
			if (!view || !on() || !unstyledMarks(view).length) return false
			if (!checking) {
				const removed = removeUnstyledMarks(view)
				new Notice(`Removed ${removed} mark${removed === 1 ? '' : 's'} without a style; their text is kept.`)
			}
			return true
		}
	})
	plugin.registerEvent(
		plugin.app.workspace.on('file-menu', (menu, file, _source, leaf) => {
			if (!on()) return
			if (file instanceof TFolder || (file instanceof TFile && file.extension === 'md' && !isGeneratedNote(plugin, file))) {
				menu.addItem((item) =>
					item
						.setSection('action')
						.setTitle('Move formatting to the formatting section')
						.setIcon('paintbrush')
						.onClick(() => {
							const files = (file instanceof TFolder ? notesIn(file) : [file as TFile]).filter((f) => !isGeneratedNote(plugin, f))
							void convertNotes(plugin, files, (f) => openEditorOf(plugin, f))
						})
				)
			}
			const view = leaf?.view instanceof MarkdownView && leaf.view.file === file ? viewOf(leaf.view.editor) : null
			if (view) addUnstyledItem(menu, view)
		})
	)
}

/** Drawings and spreadsheets: notes Oxidian writes itself, whose text styles aren't the note's own. */
function isGeneratedNote(plugin: OxidianPlugin, file: TFile): boolean {
	const frontmatter = plugin.app.metadataCache.getFileCache(file)?.frontmatter
	return hasDrawingFlag(frontmatter) || (!!frontmatter && !!frontmatter['oxidian-sheet'])
}

/** The Markdown notes in a folder and its folders. */
function notesIn(folder: TFolder): TFile[] {
	const notes: TFile[] = []
	for (const child of folder.children) {
		if (child instanceof TFolder) notes.push(...notesIn(child))
		else if (child instanceof TFile && child.extension === 'md') notes.push(child)
	}
	return notes
}

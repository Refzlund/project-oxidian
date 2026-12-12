import { Prec } from '@codemirror/state'
import { keymap, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { App, Editor, EventRef, Events, MarkdownFileInfo, TFile } from 'obsidian'
import { tableCellOf, type TableCell } from '../formatting/table-options'
import { escapeLeavesField } from '../maths-editor/escape-leaves-field'
import { floatingPopoverOf } from '../maths-editor/field-widget'
import { palettePopoverOf } from '../maths-editor/palette/palette-opener'
import { clickTarget, endsEditing } from './table-cells'
import { supplyBraceVariables, type BraceVariables } from '../variables/brace-editor'

/*
	──────────────────────────────
	   Obsidian's editor for drawing text
	──────────────────────────────
	Drawing texts are edited in Obsidian's own Markdown editor (live preview, its hotkeys, and every editor
	extension, Oxidian's formatting included), the one a note is edited in.

	→ Obsidian doesn't expose that editor's class. It's taken from a throwaway embed of an empty note
	  (`app.embedRegistry`, as the Kanban plugin does). Without it, callers fall back to a plain field.
	→ GOTCHA: the class builds its extensions (`buildLocalExtensions`) inside its own constructor, before a
	  subclass has set anything; the key bindings read the callbacks when a key is pressed, not when built.
*/

/**
 * @description Whether the focus is the text editor's: in its element, in its own floating maths field
 * (a formula in a callout), whose popover is on the window's body, or in its own maths palette's popover
 * (its search), which is on the drawing. Another editor's popover isn't.
 * @param container - the element the text editor is in
 * @param view - the text editor's CodeMirror view
 * @param active - the element with the focus
 */
export function focusIsText(container: HTMLElement, view: EditorView, active: Element | null): boolean {
	if (!active) return false
	return container.contains(active) || !!floatingPopoverOf(view)?.contains(active) || !!palettePopoverOf(view)?.contains(active)
}

/**
 * @description Calls `listener` when the focus leaves somewhere it is the text editor's (`focusIsText`): its
 * element, or its own floating maths field's or maths palette's popover, from which no `focusout` reaches
 * the element.
 * @param container - the element the text editor is in
 * @param view - the text editor's CodeMirror view
 * @param listener - told each time, to decide once the focus has landed
 * @returns what stops it
 */
export function onFocusLeavingText(container: HTMLElement, view: EditorView, listener: (event: FocusEvent) => void): () => void {
	const doc = container.ownerDocument
	const fromPopover = (event: FocusEvent) => {
		const from = event.target as Node | null
		if (floatingPopoverOf(view)?.contains(from) || palettePopoverOf(view)?.contains(from)) listener(event)
	}
	container.addEventListener('focusout', listener)
	doc.addEventListener('focusout', fromPopover, true)
	return () => {
		container.removeEventListener('focusout', listener)
		doc.removeEventListener('focusout', fromPopover, true)
	}
}

/** What a drawing asks of the text editor it opens. */
export interface TextEditorOptions {
	value: string
	/** The note the drawing is in, for links and values. */
	sourcePath: string
	/** Every change to the text or the selection (the formatting bar follows both). */
	onUpdate(text: string, update: ViewUpdate): void
	/** Escape or Ctrl/Cmd+Enter: editing ends. */
	onDone(): void
	/**
	 * The table cell being edited, or the cells selected, may have changed: focus moved (between cells, into
	 * or out of a table) or cells were selected. Neither shows as an update of the editor.
	 */
	onTableChange?(): void
	/**
	 * The variables a `{{` in this text reads, given those the text assigns above the cursor: the note's
	 * visible at the text's place, and the text's own valued with them (`textVariables`). The editor holds
	 * only the text itself, so its `{{` list can't see the rest otherwise.
	 */
	variables?: BraceVariables
}

/** An open editor: its CodeMirror view (the formatting bar's commands act on it) and its lifetime. */
export interface TextEditor {
	readonly view: EditorView
	focus(): void
	/** The table cell being edited (Obsidian's own table editor), or null when the cursor isn't in a table. */
	tableCell(): TableCell | null
	/** Puts the cursor at the end, or selects everything. */
	select(all: boolean): void
	/**
	 * Puts the cursor where the screen point (client coordinates) is, as a click there would: in a table,
	 * in the cell under it. False when the point isn't on the text (the cursor stays where it was).
	 */
	placeCaret(x: number, y: number): boolean
	/** Replaces the whole text (its undo history too). */
	setText(text: string): void
	/** Makes it Obsidian's active editor without focusing it, so editor hotkeys act on it. */
	activate(): void
	/** Stops being the active editor (Obsidian's own then applies again: the note in front). */
	deactivate(): void
	destroy(): void
}

/** Obsidian's editor class as far as it's used here (the methods aren't in the typings). */
interface MarkdownEditorInstance {
	editor: Editor & { cm: EditorView }
	set(text: string, clear: boolean): void
	onUpdate(update: ViewUpdate, changed: boolean): void
	buildLocalExtensions(): unknown[]
	destroy(): void
	/** It's a Component: loaded, its children (live preview's widgets) live and die with it. */
	load?(): void
	unload?(): void
	_loaded?: boolean
}
type MarkdownEditorClass = new (app: App, container: HTMLElement, owner: unknown) => MarkdownEditorInstance

interface EmbedRegistry {
	embedByExtension?: Record<string, ((context: unknown, file: TFile | null, subpath: string) => unknown) | undefined>
}

/** The embed of an empty note the class is taken from (as far as it's used). */
interface ThrowawayEmbed {
	load(): void
	unload(): void
	editable: boolean
	showEditor(): void
	editMode?: object
}

/** The class, found once: undefined before looking, null when it isn't there. */
let found: MarkdownEditorClass | null | undefined

function editorClass(app: App): MarkdownEditorClass | null {
	if (found !== undefined) return found
	found = null
	const create = (app as unknown as { embedRegistry?: EmbedRegistry }).embedRegistry?.embedByExtension?.md
	if (typeof create !== 'function') {
		console.warn('[Oxidian] Drawings: Obsidian’s embed registry was not found, so drawing text is edited as plain text.')
		return found
	}
	// (Recovered: without it, drawing text is edited in a plain field, which still works.)
	let embed: ThrowawayEmbed | null = null
	try {
		embed = create({ app, containerEl: activeDocument.createElement('div'), state: {} }, null, '') as ThrowawayEmbed
		embed.load()
		embed.editable = true
		embed.showEditor()
		const base = embed.editMode ? Object.getPrototypeOf(Object.getPrototypeOf(embed.editMode))?.constructor : null
		if (typeof base === 'function' && typeof base.prototype.buildLocalExtensions === 'function') found = base as MarkdownEditorClass
		else console.error('[Oxidian] Drawings: Obsidian’s Markdown editor looks different than expected, so drawing text is edited as plain text.')
	} catch (error) {
		console.error('[Oxidian] Drawings: could not make Obsidian’s Markdown editor, so drawing text is edited as plain text.', error)
	} finally {
		// (The throwaway embed goes, even when finding the class failed half-way.)
		try {
			embed?.unload()
		} catch (error) {
			console.error('[Oxidian] Drawings: could not close the embed used to find Obsidian’s Markdown editor.', error)
		}
	}
	return found
}

/**
 * Opens Obsidian's Markdown editor in `container` with `options.value`, or returns null when its class
 * isn't available (the caller shows a plain field). While it has focus it's Obsidian's active editor, so
 * editor hotkeys (Ctrl/Cmd+B and the like) and commands act on it.
 */
export function createTextEditor(app: App, container: HTMLElement, options: TextEditorOptions): TextEditor | null {
	const Base = editorClass(app)
	if (!Base) return null

	class DrawingTextEditor extends Base {
		/** Set after the constructor (see the GOTCHA above), so it may be missing during it. */
		callbacks: TextEditorOptions | undefined

		onUpdate(update: ViewUpdate, changed: boolean) {
			super.onUpdate(update, changed)
			this.callbacks?.onUpdate(this.editor.cm.state.doc.toString(), update)
		}

		buildLocalExtensions() {
			const extensions = super.buildLocalExtensions()
			const done = () => {
				this.callbacks?.onDone()
				return true
			}
			extensions.push(
				Prec.highest(
					keymap.of([
						{ key: 'Escape', run: done },
						{ key: 'Mod-Enter', run: done }
					])
				),
				// Escape in a maths field leaves the field first, so the next one ends editing.
				escapeLeavesField.of(true)
			)
			return extensions
		}
	}

	const file = app.vault.getFileByPath(options.sourcePath)
	// What Obsidian (and editor extensions, through `editorInfoField`) read as the editor's note and editor.
	const owner = {
		app,
		file,
		editor: undefined as Editor | undefined,
		editMode: undefined as unknown,
		onMarkdownScroll() {},
		getMode: () => 'source'
	}
	// The class matched when found, but its insides may still differ: then this falls back to the plain
	// field (for every text after this one too) instead of breaking the drawing.
	let editor: DrawingTextEditor
	let cm: EditorView
	/** Set as soon as it exists, so a failure further on can still close it. */
	let built: DrawingTextEditor | undefined
	try {
		editor = built = new DrawingTextEditor(app, container, owner)
		owner.editMode = editor
		owner.editor = editor.editor
		editor.load?.()
		editor.set(options.value, true)
		editor.callbacks = options
		cm = editor.editor.cm
		if (!cm?.contentDOM) throw new Error('the editor has no CodeMirror view (editor.cm)')
		if (options.variables) supplyBraceVariables(cm, options.variables)
	} catch (error) {
		console.error('[Oxidian] Drawings: could not open Obsidian’s Markdown editor, so drawing text is edited as plain text.', error)
		found = null
		// (The half-made editor goes too, with whatever it had registered.)
		try {
			if (built) {
				built.callbacks = undefined
				if (built._loaded) built.unload?.()
				built.destroy()
			}
		} catch (cleanup) {
			console.error('[Oxidian] Drawings: could not close a half-opened Markdown editor.', cleanup)
		}
		container.empty()
		return null
	}

	const info = owner as unknown as MarkdownFileInfo
	const workspace = app.workspace as typeof app.workspace & { unsetActiveEditor?(editor: MarkdownFileInfo): void }
	const onFocus = () => {
		app.workspace.activeEditor = info
	}
	// → GOTCHA: Obsidian's `activeEditor` setter ignores a note's own view, so it can't be "restored" to
	//   one: with ours unset, its getter falls back to the note in front. `unsetActiveEditor` is how
	//   Obsidian's own embeds let go (1.15); without it, only ours is cleared.
	const onBlur = () => {
		if (workspace.unsetActiveEditor) workspace.unsetActiveEditor(info)
		else if (app.workspace.activeEditor === info) app.workspace.activeEditor = null
	}
	cm.contentDOM.addEventListener('focus', onFocus)
	cm.contentDOM.addEventListener('blur', onBlur)

	// A table's cells are editors of their own nested in this one, so moving between them is focus moving;
	// selecting cells (dragging across them, Shift+arrows) moves none, and Obsidian announces it instead.
	// Reported once focus has settled: leaving a cell blurs it before Obsidian lets go of it.
	const win = container.ownerDocument.defaultView ?? window
	let tableTimer = 0
	const onTableMoved = () => {
		win.clearTimeout(tableTimer)
		tableTimer = win.setTimeout(() => editor.callbacks?.onTableChange?.())
	}
	// (A cell's editor has keys of its own, not the ones added above: Escape and Ctrl/Cmd+Enter end
	// editing from a cell too.)
	const onCellKey = (e: KeyboardEvent) => {
		if (!endsEditing(e) || !(e.target as Element | null)?.closest?.('.cm-table-widget')) return
		e.preventDefault()
		editor.callbacks?.onDone()
	}
	container.addEventListener('keydown', onCellKey)
	// (Only for an editor that follows its tables: the hidden one formatting is done in doesn't.)
	const announcer = app.workspace as unknown as Events
	let selectionRef: EventRef | null = null
	if (options.onTableChange) {
		container.addEventListener('focusin', onTableMoved)
		container.addEventListener('focusout', onTableMoved)
		selectionRef = announcer.on('editor-formatting-target-change', onTableMoved)
	}

	return {
		view: cm,
		tableCell: () => tableCellOf(editor.editor),
		focus: () => cm.focus(),
		select(all) {
			const end = cm.state.doc.length
			cm.dispatch({ selection: all ? { anchor: 0, head: end } : { anchor: end } })
		},
		placeCaret(x, y) {
			const doc = container.ownerDocument
			const target = doc.elementFromPoint(x, y)
			if (!target || !container.contains(target)) return false
			// A table is Obsidian's own widget, its cells editors of their own: the click is played to it, as
			// the user made it, and it puts the cursor in that cell where it was clicked.
			if (target.closest('.cm-table-widget')) {
				// (Never to a link, checkbox or the table's buttons: their own click would act. See table-cells.ts.)
				const to = clickTarget(target)
				if (!to) return false
				const view = doc.defaultView ?? window
				const at = { bubbles: true, cancelable: true, composed: true, view, clientX: x, clientY: y, button: 0 }
				to.dispatchEvent(new view.PointerEvent('pointerdown', { ...at, buttons: 1, pointerType: 'mouse', isPrimary: true }))
				to.dispatchEvent(new view.MouseEvent('mousedown', { ...at, buttons: 1, detail: 1 }))
				to.dispatchEvent(new view.PointerEvent('pointerup', { ...at, buttons: 0, pointerType: 'mouse', isPrimary: true }))
				to.dispatchEvent(new view.MouseEvent('mouseup', { ...at, buttons: 0, detail: 1 }))
				to.dispatchEvent(new view.MouseEvent('click', { ...at, buttons: 0, detail: 1 }))
				return true
			}
			const pos = cm.posAtCoords({ x, y })
			if (pos === null) return false
			cm.dispatch({ selection: { anchor: pos } })
			return true
		},
		setText: (text) => editor.set(text, true),
		activate: onFocus,
		deactivate: onBlur,
		destroy() {
			win.clearTimeout(tableTimer)
			container.removeEventListener('focusin', onTableMoved)
			container.removeEventListener('focusout', onTableMoved)
			container.removeEventListener('keydown', onCellKey)
			if (selectionRef) announcer.offref(selectionRef)
			cm.contentDOM.removeEventListener('focus', onFocus)
			cm.contentDOM.removeEventListener('blur', onBlur)
			onBlur()
			editor.callbacks = undefined
			if (editor._loaded) editor.unload?.()
			editor.destroy()
			container.empty()
		}
	}
}

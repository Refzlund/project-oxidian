/*
	──────────────────────────────
	   The maths palette's button
	──────────────────────────────
	A round button at the bottom right of a note, in the formatting button's column and one row above
	it (`palette-css.ts`), opening a popover of templates and symbols (`Palette.svelte`). A pick goes
	into the maths field being edited, at its caret, or else becomes a new formula at the note's cursor,
	its field open in its first box (`insertLatex`). A field that is no formula of the note (a spreadsheet
	cell's, in a sheet in the note: `standaloneField`) takes it too.

	→ KEY: opt-in (the "Maths palette" setting, followed as it changes), and only on a note's own editor
	  in Live Preview: not in hover previews, Canvas cards or drawings (part 8 gives drawings theirs). A
	  table cell's editor (Obsidian's, inside the note's) gets no button of its own: a pick while it has
	  the cursor goes into it (`cellEditor`).
	→ GOTCHA: a press on the button or an item mustn't take the focus: the field being edited would lose
	  it and close. So both keep it (`mousedown`), and the field to insert into is remembered when the
	  popover opens, in case the search took the focus since.
	→ NOTE: the formatting bar's "maths" item opens it too, while it is shown (`palette-opener.ts`).
*/

import { setIcon } from 'obsidian'
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view'
import { fieldTarget, type FieldTarget } from '../field-widget'
import type { MathfieldElement } from 'mathlive'
import { insertIntoField, insertLatex } from '../insert-maths'
import { ensureStyle, type MathRuntime } from '../mathlive-runtime'
import { paletteBarClass, paletteCss, palettePopoverClass } from './palette-css'
import type { PaletteItem } from './palette-items'
import { setPaletteOpener } from './palette-opener'

/** The class of the palette's own stylesheet in a document. */
const paletteStyleClass = 'oxidian-maths-palette-style'

/** What the palette needs from the maths editor. */
export interface PaletteConfig {
	runtime: MathRuntime
	/** Whether the palette setting is on. */
	enabled: () => boolean
	/**
	 * Calls `listener` whenever the settings change, so the button follows the palette setting at once.
	 * @returns what stops it
	 */
	onSettingsChange: (listener: () => void) => () => void
	/** Whether the editor shows Live Preview. */
	isLivePreview: (view: EditorView) => boolean
	/**
	 * Draws the popover's content into its element (`openPalettePopover`, which mounts `Palette.svelte`).
	 * @returns what takes it down again
	 */
	openPopover: (target: HTMLElement, pick: (item: PaletteItem) => void, preview: (item: PaletteItem) => HTMLElement) => () => void
}

/** Editors inside these aren't a note's own: they get no button. */
const notNoteEditors = '.hover-popover, .table-cell-wrapper, .canvas-node, .oxidian-drawing-editor'

/**
 * @description The editor of a table cell, inside a note's editor, that has the focus: Obsidian's own
 * editor for one cell (`.table-cell-wrapper`), which loads the plugins' editor extensions (app.js of
 * Obsidian 1.15.1: `getDynamicExtensions` ends with the workspace's `editorExtensions`).
 * @param view - the note's editor
 * @returns the cell's editor, or null when no cell of this note has the focus
 */
export function cellEditor(view: EditorView): EditorView | null {
	// No `instanceof`: in a pop-out window the elements are that window's.
	const active = view.dom.ownerDocument.activeElement
	if (!active || !view.dom.contains(active)) return null
	const cell = active.closest<HTMLElement>('.table-cell-wrapper .cm-editor')
	return cell ? EditorView.findFromDOM(cell) : null
}

/**
 * @description A maths field in a note's editor, with the focus, that is no formula of the note: a
 * spreadsheet cell's (`sheets/math-cell.ts`), in a sheet in the note. Asked after the note's own fields.
 * @param view - the note's editor
 */
export function standaloneField(view: EditorView): MathfieldElement | null {
	for (const field of view.dom.querySelectorAll<MathfieldElement>('math-field')) if (field.hasFocus()) return field
	return null
}

/** The palette button and popover of one editor. */
class PaletteButton implements PluginValue {
	readonly bar: HTMLElement
	/**
	 * The open popover: its element, what takes its content down, the field a pick goes into, the editor
	 * it goes into (the note's, or the table cell's that had the cursor), or the field of no formula of
	 * the note that had the focus (`standaloneField`).
	 */
	popover: { dom: HTMLElement; close: () => void; target: FieldTarget | null; editor: EditorView; field: MathfieldElement | null } | null = null
	/** Stops following the settings. */
	readonly stopFollowing: () => void

	constructor(
		readonly view: EditorView,
		readonly config: PaletteConfig
	) {
		const doc = view.dom.ownerDocument
		ensureStyle(doc, paletteStyleClass, paletteCss)
		this.bar = doc.createElement('div')
		this.bar.className = `oxidian-format-bar ${paletteBarClass}`
		const button = doc.createElement('button')
		button.className = 'oxidian-format-toggle clickable-icon'
		button.setAttribute('aria-label', 'Maths palette')
		button.setAttribute('data-tooltip-position', 'top')
		setIcon(button, 'sigma')
		// (Obsidian's own toolbars keep the focus this way.)
		button.addEventListener('mousedown', (event) => event.preventDefault())
		button.addEventListener('click', (event) => {
			event.preventDefault()
			if (this.popover) this.close()
			else this.open()
		})
		this.bar.appendChild(button)
		view.dom.appendChild(this.bar)
		doc.addEventListener('pointerdown', this.onPointerDown, true)
		view.dom.addEventListener('keydown', this.onKeyDown, true)
		this.stopFollowing = config.onSettingsChange(() => this.refresh())
		this.refresh()
		setPaletteOpener(view, () => this.openFromElsewhere())
	}

	/** Opens the popover for a command from elsewhere (the formatting bar's maths item), when the button is shown. */
	openFromElsewhere(): boolean {
		if (!this.shown) return false
		if (!this.popover) this.open()
		return true
	}

	/** Whether this editor shows the button now. */
	get shown(): boolean {
		return this.config.enabled() && this.config.isLivePreview(this.view) && !this.view.dom.closest(notNoteEditors)
	}

	update() {
		this.refresh()
	}

	/** Shows or hides the button (and closes the popover with it). */
	refresh() {
		const shown = this.shown
		this.bar.classList.toggle('is-hidden', !shown)
		if (!shown) this.close()
	}

	/** Opens the popover above the button, for the field being edited if there is one. Side effect: its DOM. */
	open() {
		const doc = this.view.dom.ownerDocument
		const dom = doc.createElement('div')
		dom.className = palettePopoverClass
		const viewBox = this.view.dom.getBoundingClientRect()
		const barBox = this.bar.getBoundingClientRect()
		dom.style.bottom = `${Math.max(0, viewBox.bottom - barBox.top) + 8}px`
		this.view.dom.appendChild(dom)
		// Read before the popover can take the focus (its search).
		const editor = cellEditor(this.view) ?? this.view
		const target = fieldTarget(editor)
		const field = target ? null : standaloneField(this.view)
		const close = this.config.openPopover(
			dom,
			(item) => this.pick(item),
			// A box shows as one (an empty group comes back as a box: `latex-edit.ts`).
			(item) => this.config.runtime.renderStatic(doc, item.latex.replaceAll('#?', '{}'), false)
		)
		this.popover = { dom, close, target, editor, field }
		this.bar.classList.add('is-open')
	}

	/** Inserts an item and closes the popover. */
	pick(item: PaletteItem) {
		const target = this.popover?.target ?? null
		const editor = this.popover?.editor ?? this.view
		const field = this.popover?.field
		this.close()
		if (field?.isConnected) insertIntoField(field, item.latex)
		else insertLatex(editor, item.latex, target)
	}

	/** Closes the popover, if open. */
	close() {
		if (!this.popover) return
		this.popover.close()
		this.popover.dom.remove()
		this.popover = null
		this.bar.classList.remove('is-open')
	}

	/** A press outside the popover and the button closes it. */
	onPointerDown = (event: PointerEvent) => {
		const target = event.target as Node | null
		if (!this.popover || (target && (this.popover.dom.contains(target) || this.bar.contains(target)))) return
		this.close()
	}

	/** Escape closes the popover, giving the focus back to a field of no formula that had it (its cell's edit goes on). */
	onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' || !this.popover) return
		event.preventDefault()
		event.stopPropagation()
		const field = this.popover.field
		this.close()
		if (field?.isConnected) field.focus()
	}

	destroy() {
		setPaletteOpener(this.view, null)
		this.stopFollowing()
		this.close()
		this.bar.remove()
		this.view.dom.ownerDocument.removeEventListener('pointerdown', this.onPointerDown, true)
		this.view.dom.removeEventListener('keydown', this.onKeyDown, true)
	}
}

/**
 * @description The maths palette for Live Preview editors: its button, opt-in, and its popover.
 * @param config - what the palette needs from the maths editor
 * @returns the extension to register
 */
export function mathsPalette(config: PaletteConfig) {
	return ViewPlugin.define((view) => new PaletteButton(view, config))
}

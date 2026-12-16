/*
	──────────────────────────────
	   The maths palette's button
	──────────────────────────────
	A round button at the bottom right, in the formatting button's column and one row above it
	(`palette-css.ts`), opening a popover of templates and symbols (`Palette.svelte`). It shows only where
	maths is being written (Arthur, 2026-12-13: "only show it when the cursor is inside a math block"), and
	a pick goes there: into the maths field being edited, at its caret; or, in a formula's LaTeX source, as
	LaTeX at the cursor (`maths-at-cursor.ts`). A field of an editor inside the note (a spreadsheet cell's, in
	the cell's own editor) and a field that is no formula at all (`standaloneField`) take it too. A new formula
	is started as before: Insert maths, `$$`, or the formatting bar's maths item, which does Obsidian's own
	maths formatting while the button is hidden.

	Where it stands (Tasks/Maths editor in notes.md, part 8; "Where the palette sits" in the design note):
	→ KEY: a note's own editor in Live Preview, while its maths field has the focus or the cursor is in a
	  formula's LaTeX (`inMaths`): on the editor (`mathsPalette`). Not in hover previews or Canvas cards. A
	  table cell's editor (Obsidian's, inside the note's) gets no button of its own: the note's shows while
	  the cell's maths is being written, and a pick goes there (`cellEditor`).
	→ KEY: a drawing's text or label with a formula being edited (Obsidian's editor in the text box): on
	  the drawing, on top of its bottom-right column (`paletteHostOf`). The hidden editor a drawing formats
	  in gets none.
	→ KEY: a spreadsheet cell's formula in its field where no note's button is (a sheet's own view, a note in
	  Reading view, a hover preview or a Canvas card): on the sheet, above its style button, while a field in
	  the cell's editor or the formula bar has the focus (`cellPalette`, `sheets/math-cell.ts`). Under a note's
	  button, the note's shows.
	→ Everywhere opt-in (the "Maths palette" setting, followed as it changes).
	→ GOTCHA: a press on the button or an item mustn't take the focus: the field being edited would lose
	  it and close. So both keep it (`mousedown`), and where a pick goes is read when the popover opens,
	  in case the search took the focus since. While the popover is open the button stays, wherever the
	  focus went (its search, its items).
	→ GOTCHA: a maths field taking or losing the focus is no change of the note's editor, so the button
	  also looks again on every focus change in the window (`onFocusChange`); and a table cell's editor
	  tells the note's button around it of its own changes (its cursor entering a formula).
	→ NOTE: the formatting bar's "maths" item opens it too, while it is shown (`palette-opener.ts`).
*/

import { setIcon } from 'obsidian'
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view'
import { fractionSizeAt } from '../conversions'
import { fieldTarget, openField, type FieldTarget } from '../field-widget'
import type { MathfieldElement } from 'mathlive'
import { isTableCell, tableCellLatex } from '../contexts'
import { insertIntoField, insertLatex } from '../insert-maths'
import { ensureStyle, type MathRuntime } from '../mathlive-runtime'
import { formulaAtCursor, sourceInsertion } from './maths-at-cursor'
import { drawingBarClass, paletteBarClass, paletteCss, palettePopoverClass } from './palette-css'
import { pickedLatex, previewOf, type PaletteItem } from './palette-items'
import type { FractionSize } from '../../math/notation-symbols'
import { setPaletteOpener, setPalettePopover } from './palette-opener'

/** The class of the palette's own stylesheet in a document. */
const paletteStyleClass = 'oxidian-maths-palette-style'

/** What the palette needs from the maths editor, wherever its button stands. */
export interface PaletteSource {
	runtime: MathRuntime
	/** Whether the palette setting is on. */
	enabled: () => boolean
	/** The size the settings choose for a fraction made in a field, which a pick of the Fraction writes (`pickedLatex`). */
	fractionSize: () => FractionSize
	/**
	 * Calls `listener` whenever the settings change, so the button follows the palette setting at once.
	 * @returns what stops it
	 */
	onSettingsChange: (listener: () => void) => () => void
	/**
	 * Draws the popover's content into its element (`openPalettePopover`, which mounts `Palette.svelte`).
	 * @returns what takes it down again
	 */
	openPopover: (target: HTMLElement, pick: (item: PaletteItem) => void, preview: (item: PaletteItem) => HTMLElement) => () => void
}

/** What the palette needs from the maths editor on a note's editors. */
export interface PaletteConfig extends PaletteSource {
	/** Whether the editor shows Live Preview. */
	isLivePreview: (view: EditorView) => boolean
}

/** Where a pick goes, as read when the popover opens. */
export interface PaletteTarget {
	/** Puts a picked item's LaTeX there. */
	insert(latex: string): void
	/**
	 * The size a Fraction picked there is made at, given the one the settings choose: a field's, at its caret, as
	 * typing `/` there makes it (`fractionSizeAt`: `\frac` in a power or a spreadsheet cell); LaTeX's, as chosen.
	 * @param chosen - the size the settings choose for typed fractions
	 */
	fractionSize(chosen: FractionSize): FractionSize
	/**
	 * Escape closed the popover: gives the focus back where a pick would have gone.
	 * @param fromPopover - whether the popover had the focus (its search), which went with it
	 */
	refocus(fromPopover: boolean): void
}

/** Where one palette button stands, and what it acts on. */
export interface PalettePlace {
	/** The element the button and its popover stand on now; null when the button doesn't show here. */
	host(): HTMLElement | null
	/** Where a pick goes now. */
	target(): PaletteTarget
	/** The popover opened (its element) or closed (null). */
	popoverChanged?(popover: HTMLElement | null): void
}

/** Editors inside these aren't a note's own: they get no button (a drawing's text is asked about first). */
const notNoteEditors = '.hover-popover, .table-cell-wrapper, .canvas-node, .oxidian-drawing-editor'

/** A drawing's text being edited: Obsidian's editor in the text box (`drawings/Drawing.svelte`). */
const drawingText = '.oxidian-drawing-md-editor'

/** A drawing's element, which holds its bottom-right column of bars. */
const drawingEditor = '.oxidian-drawing-editor'

/**
 * @description Where an editor's palette button stands: on a note's own editor; on the drawing, for a
 * drawing's text being edited; nowhere for any other editor (a table cell's, a hover preview's, a Canvas
 * card's, the hidden one a drawing formats in).
 * @param dom - the editor's element (`view.dom`)
 * @returns the element the button goes on, or null for none
 */
export function paletteHostOf(dom: HTMLElement): HTMLElement | null {
	// A table cell's editor, in a note or a drawing's text: the editor around it has the button.
	if (dom.closest('.table-cell-wrapper')) return null
	const drawing = dom.closest(drawingText)?.closest<HTMLElement>(drawingEditor)
	if (drawing) return drawing
	return dom.closest(notNoteEditors) ? null : dom
}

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
 * @description A maths field in a note's editor, with the focus, that is no formula of the note nor of an
 * editor in it (whose fields `fieldTarget` finds: a spreadsheet cell's, in a sheet in the note). Asked after
 * those.
 * @param view - the note's editor
 */
export function standaloneField(view: EditorView): MathfieldElement | null {
	for (const field of view.dom.querySelectorAll<MathfieldElement>('math-field')) if (field.hasFocus()) return field
	return null
}

/**
 * @description Whether an element is in a note's editor that shows a palette button of its own, which then
 * takes the picks for what is in it (not a hover preview's, a Canvas card's or a table cell's editor).
 * @param element - an element on the page (a sheet's)
 */
export function underNoteButton(element: HTMLElement): boolean {
	const editor = element.closest<HTMLElement>('.cm-editor')
	return !!editor && paletteHostOf(editor) === editor
}

/** The palette's button and popover, on whatever element its place says. */
export class PaletteControl {
	readonly bar: HTMLElement
	/** The open popover: its element, what takes its content down, and where a pick goes. */
	popover: { dom: HTMLElement; close: () => void; target: PaletteTarget } | null = null
	/** The element the button stands on, whose keys are read for Escape. */
	host: HTMLElement
	/** Stops following the settings. */
	readonly stopFollowing: () => void

	/**
	 * @param home - where the button stands until its place names somewhere (hidden while it names nowhere)
	 * @param source - the maths editor's side of the palette
	 * @param place - where the button stands now, and where a pick goes
	 */
	constructor(
		home: HTMLElement,
		readonly source: PaletteSource,
		readonly place: PalettePlace
	) {
		const doc = home.ownerDocument
		ensureStyle(doc, paletteStyleClass, paletteCss)
		this.host = home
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
		home.appendChild(this.bar)
		doc.addEventListener('pointerdown', this.onPointerDown, true)
		home.addEventListener('keydown', this.onKeyDown, true)
		this.stopFollowing = source.onSettingsChange(() => this.refresh())
	}

	/** Whether the button shows now: the setting is on and its place names somewhere. */
	get shown(): boolean {
		return this.source.enabled() && this.place.host() !== null
	}

	/** Shows or hides the button (and closes the popover with it), on the element its place names now. */
	refresh() {
		const host = this.source.enabled() ? this.place.host() : null
		if (host && host !== this.host) this.moveTo(host)
		this.bar.classList.toggle('is-hidden', !host)
		this.bar.classList.toggle(drawingBarClass, this.host.matches(drawingEditor))
		if (!host) this.close()
	}

	/** Moves the button, and the keys it reads, to another element. */
	moveTo(host: HTMLElement) {
		this.close()
		this.host.removeEventListener('keydown', this.onKeyDown, true)
		this.host = host
		host.appendChild(this.bar)
		host.addEventListener('keydown', this.onKeyDown, true)
	}

	/** Opens the popover above the button, for where a pick goes now. Side effect: its DOM. */
	open() {
		const doc = this.host.ownerDocument
		const dom = doc.createElement('div')
		dom.className = palettePopoverClass
		const hostBox = this.host.getBoundingClientRect()
		const barBox = this.bar.getBoundingClientRect()
		dom.style.bottom = `${Math.max(0, hostBox.bottom - barBox.top) + 8}px`
		this.host.appendChild(dom)
		// Read before the popover can take the focus (its search).
		const target = this.place.target()
		const close = this.source.openPopover(
			dom,
			(item) => this.pick(item),
			// Each box showing its example: MathLive draws an empty group, or its placeholder, as nothing.
			(item) => this.source.runtime.renderStatic(doc, previewOf(item), false)
		)
		this.popover = { dom, close, target }
		this.bar.classList.add('is-open')
		this.place.popoverChanged?.(dom)
	}

	/** Inserts an item and closes the popover. */
	pick(item: PaletteItem) {
		const target = this.popover?.target ?? this.place.target()
		this.close()
		target.insert(pickedLatex(item, target.fractionSize(this.source.fractionSize())))
	}

	/** Closes the popover, if open. */
	close() {
		if (!this.popover) return
		this.popover.close()
		this.popover.dom.remove()
		this.popover = null
		this.bar.classList.remove('is-open')
		this.place.popoverChanged?.(null)
	}

	/** A press outside the popover and the button closes it. */
	onPointerDown = (event: PointerEvent) => {
		const target = event.target as Node | null
		if (!this.popover || (target && (this.popover.dom.contains(target) || this.bar.contains(target)))) return
		this.close()
	}

	/** Escape closes the popover, giving the focus back where a pick would have gone (an edit there goes on). */
	onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' || !this.popover) return
		event.preventDefault()
		event.stopPropagation()
		const { target, dom } = this.popover
		const fromPopover = dom.contains(event.target as Node | null)
		this.close()
		target.refocus(fromPopover)
	}

	/** Takes the button and popover down and stops listening. */
	destroy() {
		this.stopFollowing()
		this.close()
		this.bar.remove()
		this.host.ownerDocument.removeEventListener('pointerdown', this.onPointerDown, true)
		this.host.removeEventListener('keydown', this.onKeyDown, true)
	}
}

/**
 * @description The editor a formula's element is in: the note's own, or an editor inside the note (a spreadsheet
 * cell's, in a sheet drawn in the note), whose fields the note's `fieldTarget` finds among its own.
 * @param host - the formula's element, on the page
 * @param editor - the note's editor, for an element in no editor (a floating field's popover)
 */
function editorAround(host: HTMLElement, editor: EditorView): EditorView {
	const dom = host.closest<HTMLElement>('.cm-editor')
	return (dom && EditorView.findFromDOM(dom)) ?? editor
}

/**
 * @description Escape closed the popover over a field of an editor inside the note (a spreadsheet cell's): the
 * field again, where its caret was, or the editor's text where its formula has gone (a new empty one), so the
 * edit there goes on. Side effect: the focus.
 * @param inside - the editor inside the note
 * @param target - its field, as it was when the popover opened
 */
function refocusInside(inside: EditorView, target: FieldTarget | null) {
	if (target?.host.isConnected && openField(target.host, target.position)) return
	inside.focus()
}

/** Each editor's palette button, by the editor's element: a table cell's editor finds the note's around it. */
const buttons = new WeakMap<HTMLElement, PaletteButton>()

/**
 * @description Whether an editor's own text has the focus with its cursor in a formula's LaTeX source (no
 * maths field open on it: a formula the maths editor leaves to Obsidian, or Vim's normal mode).
 * @param editor - the editor
 */
const inSource = (editor: EditorView): boolean => editor.dom.ownerDocument.activeElement === editor.contentDOM && formulaAtCursor(editor.state) !== null

/** The palette button of one editor: a note's, or a drawing's text being edited. */
class PaletteButton implements PluginValue {
	readonly control: PaletteControl
	/** Looks again once the focus has landed (see the file note). */
	readonly onFocusChange = () => queueMicrotask(() => this.refresh())
	destroyed = false

	constructor(
		readonly view: EditorView,
		readonly config: PaletteConfig
	) {
		this.control = new PaletteControl(view.dom, config, {
			host: () => (config.isLivePreview(view) && this.inMaths() ? paletteHostOf(view.dom) : null),
			target: () => this.target(),
			popoverChanged: (popover) => {
				setPalettePopover(view, popover)
				// Closed (a pick, Escape): looked at again once the focus has landed, as no editor update may follow.
				if (!popover) this.onFocusChange()
			}
		})
		buttons.set(view.dom, this)
		this.control.refresh()
		setPaletteOpener(view, () => this.openFromElsewhere())
		const doc = view.dom.ownerDocument
		doc.addEventListener('focusin', this.onFocusChange)
		doc.addEventListener('focusout', this.onFocusChange)
	}

	/**
	 * Whether maths is being written in this editor (see the file note): its popover is open; or the focus is
	 * in it (or in its floating field) and is a maths field's, the cell's maths field of a sheet in it, or its
	 * text's with the cursor in a formula's LaTeX. A table cell's editor with the focus is asked in its stead.
	 */
	inMaths(): boolean {
		if (this.control?.popover) return true
		const editor = cellEditor(this.view) ?? this.view
		return fieldTarget(editor) !== null || standaloneField(this.view) !== null || inSource(editor)
	}

	/** Shows or hides the button as things are now. */
	refresh() {
		if (!this.destroyed) this.control.refresh()
	}

	/** Opens the popover for a command from elsewhere (the formatting bar's maths item), when the button is shown. */
	openFromElsewhere(): boolean {
		if (!this.control.shown) return false
		if (!this.control.popover) this.control.open()
		return true
	}

	/**
	 * Follows the editor, and a table cell's editor tells the note's button around it. → GOTCHA: CodeMirror
	 * builds its plugins before it puts the editor in its parent, so a drawing's text box can't be seen from
	 * the constructor; the button moves onto the drawing at the first update, which comes at once
	 * (`createTextEditor` sets the text, `Drawing.svelte` the selection).
	 */
	update() {
		this.refresh()
		if (!isTableCell(this.view)) return
		const note = this.view.dom.parentElement?.closest<HTMLElement>('.cm-editor')
		if (note) buttons.get(note)?.refresh()
	}

	/**
	 * Where a pick goes now: the field being edited, in this editor or in a table cell's that has the
	 * cursor, or in an editor inside the note (a spreadsheet cell's); else a field of no formula with the focus;
	 * else, with the cursor in a formula's LaTeX, that LaTeX.
	 */
	target(): PaletteTarget {
		const editor = cellEditor(this.view) ?? this.view
		const target = fieldTarget(editor)
		const field = target ? null : standaloneField(this.view)
		const source = !target && !field && inSource(editor)
		// (A drawing's text: the popover isn't in the editor, so Escape from its search would leave the text unfocused.)
		const inDrawing = this.control.host !== this.view.dom
		const pickedInto = field ?? target?.host.querySelector<MathfieldElement>('math-field') ?? null
		// A field of an editor inside the note is that editor's: a pick after its formula went (a new empty one,
		// taken away as the popover's search took the focus) starts a formula there, never in the note's text.
		const inside = target ? editorAround(target.host, editor) : editor
		return {
			fractionSize: (chosen) => (pickedInto ? fractionSizeAt(pickedInto, chosen) : chosen),
			insert: (latex) => {
				if (field?.isConnected) insertIntoField(field, latex)
				else if (source) {
					editor.dispatch(sourceInsertion(editor.state, isTableCell(editor) ? tableCellLatex(latex) : latex))
					editor.focus()
				} else insertLatex(inside, latex, target)
			},
			refocus: (fromPopover) => {
				if (field?.isConnected) field.focus()
				else if (inside !== editor) refocusInside(inside, target)
				else if ((inDrawing || source) && fromPopover) editor.focus()
			}
		}
	}

	destroy() {
		this.destroyed = true
		const doc = this.view.dom.ownerDocument
		doc.removeEventListener('focusin', this.onFocusChange)
		doc.removeEventListener('focusout', this.onFocusChange)
		if (buttons.get(this.view.dom) === this) buttons.delete(this.view.dom)
		setPaletteOpener(this.view, null)
		setPalettePopover(this.view, null)
		this.control.destroy()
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

/*
	──────────────────────────────
	   The maths palette's button
	──────────────────────────────
	A round button at the bottom right, in the formatting button's column and one row above it
	(`palette-css.ts`), opening a popover of templates and symbols (`Palette.svelte`). A pick goes into the
	maths field being edited, at its caret, or else becomes a new formula at the text's cursor, its field
	open in its first box (`insertLatex`). A field that is no formula of a note (a spreadsheet cell's:
	`standaloneField`) takes it too.

	Where it stands (Tasks/Maths editor in notes.md, part 8; "Where the palette sits" in the design note):
	→ KEY: a note's own editor in Live Preview: on the editor (`mathsPalette`). Not in hover previews or
	  Canvas cards. A table cell's editor (Obsidian's, inside the note's) gets no button of its own: a pick
	  while it has the cursor goes into it (`cellEditor`).
	→ KEY: a drawing's text being edited (Obsidian's editor in the text box): on the drawing, on top of its
	  bottom-right column (`paletteHostOf`), for as long as the text is edited. The hidden editor a drawing
	  formats in gets none.
	→ KEY: a spreadsheet cell edited in a maths field where no note's button is (a sheet's own view, a
	  note in Reading view, a hover preview or a Canvas card): on the sheet, above its style button, while
	  the cell is edited (`fieldPalette`, from `sheets/`).
	→ KEY: a drawing or a sheet with the focus and nothing in it edited (`viewPalette`): on the drawing or
	  the sheet, where the edit's own button would stand; a pick starts an edit with it (a new text box,
	  the selected cell). A sheet under a note's button has none: the note's takes the pick for it
	  (`focusedView`). A drawing has its own everywhere, as its text's has, and the note's hides meanwhile
	  (`hiddenForDrawing`).
	→ Everywhere opt-in (the "Maths palette" setting, followed as it changes).
	→ GOTCHA: a press on the button or an item mustn't take the focus: the field being edited would lose
	  it and close. So both keep it (`mousedown`), and where a pick goes is read when the popover opens,
	  in case the search took the focus since.
	→ NOTE: the formatting bar's "maths" item opens it too, while it is shown (`palette-opener.ts`).
*/

import { setIcon } from 'obsidian'
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view'
import { fieldTarget } from '../field-widget'
import type { MathfieldElement } from 'mathlive'
import { insertIntoField, insertLatex } from '../insert-maths'
import { ensureStyle, type MathRuntime } from '../mathlive-runtime'
import { drawingBarClass, paletteBarClass, paletteCss, palettePopoverClass } from './palette-css'
import type { PaletteItem } from './palette-items'
import { setPaletteOpener, setPalettePopover } from './palette-opener'
import { startedMathsEditor } from '../started-editor'

/** The class of the palette's own stylesheet in a document. */
const paletteStyleClass = 'oxidian-maths-palette-style'

/** What the palette needs from the maths editor, wherever its button stands. */
export interface PaletteSource {
	runtime: MathRuntime
	/** Whether the palette setting is on. */
	enabled: () => boolean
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
 * @description A maths field in a note's editor, with the focus, that is no formula of the note: a
 * spreadsheet cell's (`sheets/math-cell.ts`), in a sheet in the note. Asked after the note's own fields.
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

/** A view of its own that takes the palette's picks while it has the focus: a drawing, a sheet. */
export interface PaletteView {
	/** Whether something in it is being edited (a drawing's text, a sheet's cell): the edit's own button, if any, serves it. */
	editing(): boolean
	/** A pick with nothing being edited: starts an edit with the LaTeX (a new text box, the selected cell). */
	start(latex: string): void
}

/** The views on the page, by their element, for a note's button to find the one with the focus (`focusedView`). */
const paletteViews = new Map<HTMLElement, PaletteView>()

/**
 * @description The view in a note's editor that has the focus with nothing in it edited (a sheet in the
 * note, its cell selected): a pick from the note's button starts an edit there, not a formula at the
 * note's cursor.
 * @param dom - the note's editor element
 */
export function focusedView(dom: HTMLElement): PaletteView | null {
	const active = dom.ownerDocument.activeElement
	const holding = [...paletteViews.keys()].filter((element) => dom.contains(element) && element.contains(active))
	// The innermost (a sheet in a drawing in the note), whose edit it is.
	const innermost = holding.find((element) => !holding.some((other) => other !== element && element.contains(other)))
	const view = innermost ? paletteViews.get(innermost)! : null
	return view && !view.editing() ? view : null
}

/**
 * @description The maths palette of a drawing or a sheet (see the file note): its button on `host` while the
 * view has the focus and nothing in it is edited, where no note's button serves it, a pick starting an edit
 * (`view.start`). The maths editor is read as each focus change comes (it may be turned on and off while the
 * view is open): while it is off, or its palette setting is, no button shows. Side effects: focus
 * listeners on `host`, the view known to the notes' buttons (`focusedView`), and the button while shown.
 * @param host - the view's element (`.oxidian-drawing-editor`, `.oxidian-sheet`)
 * @param view - what the view does with a pick
 * @param source - the palette as the maths editor gives it now, null while the editor is off
 * @returns what takes it all down
 */
export function viewPalette(host: HTMLElement, view: PaletteView, source: () => PaletteSource | null = () => startedMathsEditor()?.palette ?? null): () => void {
	const doc = host.ownerDocument
	paletteViews.set(host, view)
	let control: PaletteControl | null = null
	/** The element that had the focus when the popover opened, given it back on Escape. */
	let focusedBefore: HTMLElement | null = null
	// A drawing's button stands on it in a note too, where its text's does (`paletteHostOf`): one place for both.
	const ownButton = () => host.matches(drawingEditor) || !underNoteButton(host)
	// A view inside this one with the focus (a sheet embedded in a drawing) takes the picks: one button, the
	// innermost view's.
	const innerFocused = () => [...paletteViews.keys()].some((inner) => inner !== host && host.contains(inner) && inner.contains(doc.activeElement))
	const place: PalettePlace = {
		host: () => {
			const focused = host.contains(doc.activeElement) || !!control?.popover
			return focused && !view.editing() && ownButton() && !innerFocused() ? host : null
		},
		target: () => {
			focusedBefore = doc.activeElement as HTMLElement | null
			return {
				insert: (latex) => view.start(latex),
				refocus: () => {
					if (focusedBefore?.isConnected) focusedBefore.focus()
				}
			}
		}
	}
	const refresh = () => {
		const now = source()
		if (control && control.source !== now) {
			control.destroy()
			control = null
		}
		// (Made the first time it could show: a view never focused, or with the editor off, has none.)
		if (!control && now && place.host()) control = new PaletteControl(host, now, place)
		control?.refresh()
	}
	// The focus leaving: looked at once the `focusout` listeners are done, when the element losing it isn't
	// the active one any more (the body is, until the next one takes it). Going elsewhere in the view, its
	// `focusin` then shows the button again.
	const later = () => queueMicrotask(refresh)
	host.addEventListener('focusin', refresh)
	host.addEventListener('focusout', later)
	return () => {
		host.removeEventListener('focusin', refresh)
		host.removeEventListener('focusout', later)
		if (paletteViews.get(host) === view) paletteViews.delete(host)
		control?.destroy()
		control = null
	}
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
			// A box shows as one (an empty group comes back as a box: `latex-edit.ts`).
			(item) => this.source.runtime.renderStatic(doc, item.latex.replaceAll('#?', '{}'), false)
		)
		this.popover = { dom, close, target }
		this.bar.classList.add('is-open')
		this.place.popoverChanged?.(dom)
	}

	/** Inserts an item and closes the popover. */
	pick(item: PaletteItem) {
		const target = this.popover?.target ?? this.place.target()
		this.close()
		target.insert(item.latex)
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

/** The palette button of one editor: a note's, or a drawing's text being edited. */
class PaletteButton implements PluginValue {
	readonly control: PaletteControl

	constructor(
		readonly view: EditorView,
		readonly config: PaletteConfig
	) {
		this.control = new PaletteControl(view.dom, config, {
			host: () => (config.isLivePreview(view) ? paletteHostOf(view.dom) : null),
			target: () => this.target(),
			popoverChanged: (popover) => setPalettePopover(view, popover)
		})
		this.control.refresh()
		setPaletteOpener(view, () => this.openFromElsewhere())
	}

	/** Opens the popover for a command from elsewhere (the formatting bar's maths item), when the button is shown. */
	openFromElsewhere(): boolean {
		if (!this.control.shown) return false
		if (!this.control.popover) this.control.open()
		return true
	}

	/**
	 * Follows the editor. → GOTCHA: CodeMirror builds its plugins before it puts the editor in its parent,
	 * so a drawing's text box can't be seen from the constructor; the button moves onto the drawing at the
	 * first update, which comes at once (`createTextEditor` sets the text, `Drawing.svelte` the selection).
	 */
	update() {
		this.control.refresh()
	}

	/**
	 * Where a pick goes now: the field being edited, in this editor or in a table cell's that has the
	 * cursor; else a field of no formula of the note with the focus; else a view in the note with the focus
	 * (a sheet, its cell selected), where it starts an edit; else a new formula at the cursor.
	 */
	target(): PaletteTarget {
		const editor = cellEditor(this.view) ?? this.view
		const target = fieldTarget(editor)
		const field = target ? null : standaloneField(this.view)
		const view = target || field ? null : focusedView(this.view.dom)
		const focusedBefore = view ? (this.view.dom.ownerDocument.activeElement as HTMLElement | null) : null
		// (A drawing's text: the popover isn't in the editor, so Escape from its search would leave the text unfocused.)
		const inDrawing = this.control.host !== this.view.dom
		return {
			insert: (latex) => {
				if (field?.isConnected) insertIntoField(field, latex)
				else if (view) view.start(latex)
				else insertLatex(editor, latex, target)
			},
			refocus: (fromPopover) => {
				if (field?.isConnected) field.focus()
				else if (focusedBefore?.isConnected) focusedBefore.focus()
				else if (inDrawing && fromPopover) editor.focus()
			}
		}
	}

	destroy() {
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

/**
 * @description The maths palette for one maths field of no note, while it is edited (a spreadsheet cell's,
 * in a sheet's own view): its button on `host`, a pick going into the field. Side effects: the button on
 * `host`, a settings listener, document and key listeners.
 * @param host - the element the button stands on (the sheet's)
 * @param source - the maths editor's side of the palette
 * @param field - the field a pick goes into
 * @returns what takes the button down again
 */
export function fieldPalette(host: HTMLElement, source: PaletteSource, field: MathfieldElement): () => void {
	const control = new PaletteControl(host, source, {
		host: () => host,
		target: () => ({
			insert: (latex) => {
				if (field.isConnected) insertIntoField(field, latex)
			},
			refocus: () => {
				if (field.isConnected) field.focus()
			}
		})
	})
	control.refresh()
	return () => control.destroy()
}

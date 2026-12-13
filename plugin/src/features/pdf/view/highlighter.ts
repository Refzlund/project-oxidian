import type { App, Component } from 'obsidian'
import { mount, unmount } from 'svelte'
import { newId } from '@oxidian/drawing/model'
import type { DrawingSession } from '../../drawings/session.svelte'
import type { DisplayPoint } from '../core/coords'
import type { HighlightAnnotation, TextMarkStyle } from '../core/types'
import { selectionItemsFor, type PdfSelectionItem, type PdfViewContext } from './extensions'
import { popupColours, readColourMemory, withRecent, type ColourMemory } from './highlight-colours'
import { highlightAt, highlightSelection, markSelection } from './highlights'
import { markStyleOf, selectsText } from './host-tools'
import type { KeyCapture } from './keys-capture'
import type { OpenedPdf } from './opened-pdf.svelte'
import type { PagePointer } from './page-pointer'
import { popupKey, pressEndsSelection } from './popup-input'
import type { Edges } from './popup-place'
import SelectionPopup from './SelectionPopup.svelte'
import { readSelection } from './selection-reader'
import { copyRegionItemId } from './selection-items'
import { SelectionPopupState } from './selection-popup.svelte'
import type { PdfTextSelection } from './text-selection'
import { watch } from './watch.svelte'

/*
	──────────────────────────────
	   Highlighting selected text
	──────────────────────────────
	The selection pop-up and what it does (design → Text highlights): text selected on the pages (with the
	pointer over text, *Select text*, or a text-marking tool) is read in Obsidian's numbering; a colour, a style
	or 1–6 marks it (`highlights.ts`); a text-marking tool marks each selection as soon as it's made. Clicking a
	highlight selects it: the pop-up then recolours, restyles or deletes it (Delete and Backspace too), and its
	items act on it. Arrows attach to highlights through the editor's `attachTargets` (`editor-bridge.ts`).

	→ KEY: what the pop-up acts on is read when it opens and kept: pressing a button in it neither moves the
	  focus nor clears the selection, but even a selection that changes meanwhile can't change what is marked.
	→ NOTE: the colour picked last (and the custom colours used lately) are this device's, for every PDF.
*/

/** Where this device keeps the pop-up's colours. */
const colourMemoryKey = 'oxidian-pdf-highlight-colours'

/** What the highlighter needs from the view. */
export interface HighlighterHost {
	app: App
	opened(): OpenedPdf | null
	session: DrawingSession
	/** The element around the editor: the pop-up's container. */
	el: HTMLElement
	context: PdfViewContext
	/** A change was refused: the note waits for its PDF. */
	refused(): void
}

/** A DOM rectangle as edges in a container's pixels. */
const edgesIn = (rect: { left: number; top: number; right: number; bottom: number }, container: DOMRect): Edges => ({
	left: rect.left - container.left,
	top: rect.top - container.top,
	right: rect.right - container.left,
	bottom: rect.bottom - container.top
})

export class Highlighter {
	readonly popup: SelectionPopupState
	#memory: ColourMemory
	/** The style colours mark text in, as picked last in the pop-up (this session). */
	#style: TextMarkStyle = 'highlight'
	/** Where the open pop-up points, in client pixels, asked again whenever the camera moves. */
	#anchor: (() => { left: number; top: number; right: number; bottom: number } | null) | null = null
	/** Counts reads of the native selection, so a slow one that's been overtaken is dropped. */
	#reads = 0

	constructor(private host: HighlighterHost) {
		this.#memory = readColourMemory(host.app.loadLocalStorage(colourMemoryKey))
		this.popup = new SelectionPopupState({
			pickColour: (colour) => this.#pickColour(colour),
			pickStyle: (style) => this.#pickStyle(style),
			run: (item) => this.#run(item),
			remove: () => this.#remove()
		})
	}

	/** What the pop-up acts on now: text selected on the pages, or a highlight clicked. */
	get selection(): PdfTextSelection | null {
		return this.popup.selection
	}

	/** Mounts the pop-up and starts listening, for as long as `owner` is loaded. */
	listen(owner: Component, keys: KeyCapture, pointer: PagePointer): void {
		const { el, session } = this.host
		const shown = mount(SelectionPopup, { target: el, props: { popup: this.popup } })
		owner.register(() => void unmount(shown))
		// (After the press ends the selection is final; the browser updates it after the event.)
		owner.registerDomEvent(el, 'pointerup', (e) => {
			if (pressEndsSelection(e.target)) window.setTimeout(() => void this.#readNative(), 0)
		})
		owner.registerDomEvent(el.ownerDocument, 'selectionchange', () => this.#selectionChanged())
		owner.register(keys.add((e, down) => this.#key(e, down)))
		owner.register(pointer.add({ hover: (_e, world) => !!this.#highlightUnder(world), click: (_e, world) => this.#clicked(world) }))
		owner.register(watch(() => session.camera, () => this.#place()))
		// A selected highlight changed or went elsewhere (undo in another pane, the note edited): the pop-up follows.
		owner.register(watch(() => this.host.opened()?.store.companion, () => this.#followHighlight()))
	}

	/** Closes the pop-up and lets go of a selected highlight; `clearText` also clears the selected text. */
	close(clearText = false): void {
		this.popup.close()
		this.#anchor = null
		this.host.opened()?.layer.setSelected(null)
		if (clearText) this.host.el.ownerDocument.getSelection()?.removeAllRanges()
	}

	/* ── Reading what's selected ─────────────────────────────────────────── */

	/** A press ended: text selected on the pages opens the pop-up, or is marked at once by a text-marking tool. */
	async #readNative(): Promise<void> {
		const opened = this.host.opened()
		const native = this.host.el.ownerDocument.getSelection()
		const pages = this.host.el.querySelector('.oxidian-pdf-pages')
		if (!opened || !native || native.isCollapsed || !native.rangeCount || !pages) return
		const range = native.getRangeAt(0)
		if (!pages.contains(range.commonAncestorContainer)) return
		const read = ++this.#reads
		const selection = await readSelection(range, pages, opened.texts)
		if (read !== this.#reads || this.host.opened() !== opened || !selection) return
		const style = markStyleOf(this.host.session.activeTool)
		if (style) {
			this.#mark(selection, this.#memory.last, style)
			native.removeAllRanges()
			return
		}
		this.host.opened()?.layer.setSelected(null)
		this.#open(selection, () => {
			const rect = range.getBoundingClientRect()
			return rect.width || rect.height ? rect : null
		})
	}

	/** The selected text went (a click elsewhere): its pop-up closes. A highlight's pop-up stays. */
	#selectionChanged(): void {
		if (!this.popup.selection || this.popup.selection.highlight) return
		const native = this.host.el.ownerDocument.getSelection()
		if (!native || native.isCollapsed) this.close()
	}

	/* ── The pop-up ──────────────────────────────────────────────────────── */

	#open(selection: PdfTextSelection, anchor: () => { left: number; top: number; right: number; bottom: number } | null): void {
		this.#anchor = anchor
		const { popup } = this
		popup.selection = selection
		popup.items = selectionItemsFor(selection, this.host.context)
		popup.colours = popupColours(this.#memory.recent)
		popup.colour = selection.highlight?.color ?? this.#memory.last
		popup.style = selection.highlight ? (selection.highlight.style ?? 'highlight') : this.#style
		this.#place()
	}

	/** Points the open pop-up at what it acts on (again, after the camera moved). */
	#place(): void {
		if (!this.#anchor || !this.popup.selection) return
		const rect = this.#anchor()
		if (!rect) {
			this.close()
			return
		}
		const box = this.host.el.getBoundingClientRect()
		this.popup.bounds = { w: box.width, h: box.height }
		this.popup.anchor = edgesIn(rect, box)
	}

	#pickColour(colour: string): void {
		const selection = this.popup.selection
		if (!selection) return
		this.#remember(colour)
		if (selection.highlight) {
			this.#update(selection.highlight, { color: colour })
			return
		}
		this.#mark(selection, colour, this.popup.style)
		this.close(true)
	}

	#pickStyle(style: TextMarkStyle): void {
		const selection = this.popup.selection
		if (!selection) return
		this.#style = style
		this.popup.style = style
		if (selection.highlight) {
			this.#update(selection.highlight, { style })
			return
		}
		this.#mark(selection, this.#memory.last, style)
		this.close(true)
	}

	#run(item: PdfSelectionItem): void {
		const selection = this.popup.selection
		if (!selection) return
		this.close()
		Promise.resolve(item.run(selection, this.host.context)).catch((error: unknown) => console.error(`[Oxidian] PDFs: “${item.label}” failed`, error))
	}

	#remove(): void {
		const highlight = this.popup.selection?.highlight
		if (!highlight) return
		if (!this.host.opened()?.store.remove(highlight.id)) this.host.refused()
		this.close()
	}

	/** The colour picked: the highlight tools' colour from now on, and a custom one is kept among the recent. */
	#remember(colour: string): void {
		this.#memory = { last: colour, recent: withRecent(this.#memory.recent, colour) }
		this.host.app.saveLocalStorage(colourMemoryKey, this.#memory)
		this.popup.colour = colour
		this.popup.colours = popupColours(this.#memory.recent)
	}

	/* ── Changing the note ───────────────────────────────────────────────── */

	/** Marks a selection in the companion note (`markSelection`). */
	#mark(selection: PdfTextSelection, colour: string, style: TextMarkStyle): void {
		const store = this.host.opened()?.store
		if (!store) return
		if (!store.change((companion) => markSelection(companion, selection, colour, style, newId).companion)) this.host.refused()
	}

	/** Recolours or restyles a highlight (a plain highlight is stored without a style). */
	#update(highlight: HighlightAnnotation, change: { color?: string; style?: TextMarkStyle }): void {
		const store = this.host.opened()?.store
		if (!store) return
		const accepted = store.change((companion) => ({
			...companion,
			annotations: companion.annotations.map((a) => {
				if (a.id !== highlight.id) return a
				const next = { ...a, ...change } as HighlightAnnotation
				if (next.style === 'highlight') delete next.style
				return next
			})
		}))
		if (!accepted) this.host.refused()
	}

	/** The selected highlight changed in the note: the pop-up shows it as it is now, or closes when it's gone. */
	#followHighlight(): void {
		const highlight = this.popup.selection?.highlight
		if (!highlight) return
		const now = this.host.opened()?.store.companion.annotations.find((a) => a.id === highlight.id) as HighlightAnnotation | undefined
		if (!now || now.unplaced) {
			this.close()
			return
		}
		if (now === highlight) return
		this.popup.selection = highlightSelection(now)
		this.popup.colour = now.color
		this.popup.style = now.style ?? 'highlight'
	}

	/* ── Highlights on the pages ─────────────────────────────────────────── */

	/** The highlight under a world point, while a tool that selects (or selects text) is in use. */
	#highlightUnder(world: DisplayPoint): HighlightAnnotation | null {
		const tool = this.host.session.activeTool
		if (tool !== 'select' && tool !== 'hand' && !selectsText(tool)) return null
		const at = this.host.context.pageAt(world)
		const opened = this.host.opened()
		return at && opened ? highlightAt(opened.store.companion.annotations, at.page, at.point) : null
	}

	/** A click on a highlight selects it (outlined, with its pop-up); a click elsewhere lets a selected one go. */
	#clicked(world: DisplayPoint): boolean {
		const highlight = this.#highlightUnder(world)
		if (!highlight) {
			if (this.popup.selection?.highlight) this.close()
			return false
		}
		this.host.el.ownerDocument.getSelection()?.removeAllRanges()
		this.host.opened()?.layer.setSelected(highlight.id)
		this.#open(highlightSelection(highlight), () => this.#clientBox(highlight.id))
		return true
	}

	/** A highlight's lines, together, in client pixels; null when it isn't placed. */
	#clientBox(id: string): { left: number; top: number; right: number; bottom: number } | null {
		const highlight = this.host.opened()?.store.companion.annotations.find((a) => a.id === id) as HighlightAnnotation | undefined
		const background = this.host.el.querySelector('.oxidian-drawing-background')?.getBoundingClientRect()
		if (!highlight || !background) return null
		const boxes = highlight.quads.flatMap((quad) => this.host.context.worldBox(highlight.page, quad) ?? [])
		if (!boxes.length) return null
		const { x, y, zoom } = this.host.session.camera
		const left = Math.min(...boxes.map((b) => b.x))
		const top = Math.min(...boxes.map((b) => b.y))
		const right = Math.max(...boxes.map((b) => b.x + b.w))
		const bottom = Math.max(...boxes.map((b) => b.y + b.h))
		return { left: background.left + x + left * zoom, top: background.top + y + top * zoom, right: background.left + x + right * zoom, bottom: background.top + y + bottom * zoom }
	}

	/* ── Keys ────────────────────────────────────────────────────────────── */

	/**
	 * The pop-up's keys (`popup-input.ts`): 1–6 pick a colour, Delete removes a selected highlight, Escape closes,
	 * Ctrl/Cmd+Shift+C copies an embed of the selection's region.
	 */
	#key(e: KeyboardEvent, down: boolean): boolean {
		if (!down || !this.popup.selection) return false
		const action = popupKey(e, { colours: true, deletes: !!this.popup.selection.highlight })
		if (!action) return false
		if (action.kind === 'copy-embed') {
			const copy = this.popup.items.find((item) => item.id === copyRegionItemId)
			if (!copy) return false
			if (!e.repeat) this.#run(copy)
		} else if (action.kind === 'colour') {
			if (!e.repeat) this.#pickColour(action.colour)
		} else if (action.kind === 'delete') this.#remove()
		else this.close(true)
		return true
	}
}

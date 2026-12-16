import type { Annotation, HighlightAnnotation, TextMarkStyle } from '../core/types'
import type { AreaAnnotation } from './area-marks'
import type { PdfSelectionItem } from './extensions'
import { stretchLook, type StretchLook } from './highlights'
import type { Edges } from './popup-place'
import type { PdfTextSelection } from './text-selection'

/** What the selection pop-up's buttons do; the view's highlighter supplies them. */
export interface SelectionPopupActions {
	/** Colours the marks the pop-up is on, or highlights the selected text in a colour (design → Text highlights). */
	pickColour(colour: string): void
	/** Adds a mark in a style over the words (in the colour ringed), or, lit, takes that style off them. */
	pickStyle(style: TextMarkStyle): void
	/** Runs one of the pop-up's items (copy quote, search vault, …). */
	run(item: PdfSelectionItem): void
	/** Deletes the text marks the pop-up is on, or the cleared area or redaction mark clicked. */
	remove(): void
}

/**
 * The selection pop-up's state (`SelectionPopup.svelte` shows it): what it acts on, where it points, its
 * colours, styles lit and items. Open while `anchor` and `selection` (text, a highlight) or `area` (a cleared area
 * or redaction mark clicked) are set.
 */
export class SelectionPopupState {
	/** What the pop-up acts on: selected text, or a highlight clicked; null while it's closed or on an area. */
	selection: PdfTextSelection | null = $state.raw(null)
	/** A cleared area or redaction mark clicked (it can only be deleted); null otherwise. */
	area: AreaAnnotation | null = $state.raw(null)
	/** What it points at, in its container's pixels. */
	anchor: Edges | null = $state.raw(null)
	/** Its container's size, in pixels. */
	bounds = $state.raw({ w: 0, h: 0 })
	/** The colours offered, keyed ones first (`highlight-colours.ts`). */
	colours: string[] = $state.raw([])
	/**
	 * The text marks the pop-up is on: the one clicked, or those it made last (one per page); none over selected
	 * text not marked from it yet. A colour colours them; Delete deletes them.
	 */
	focus: readonly HighlightAnnotation[] = $state.raw([])
	/** The colour ringed, which a style button marks in (`StretchLook.colour`); null for none. */
	colour: string | null = $state(null)
	/**
	 * The styles lit: each the words are all covered by, with its marks' colour (`StretchLook.styles`). Never a
	 * style picked for other text before.
	 */
	styles: StretchLook['styles'] = $state.raw({})
	/** The items offered for this selection, in order. */
	items: PdfSelectionItem[] = $state.raw([])

	constructor(public actions: SelectionPopupActions) {}

	/**
	 * Shows the pop-up on selected text or text marks (where it points is set apart, `anchor`). What it shows
	 * picked is what the words have now (`refresh`), never a colour or style picked for other text before.
	 * @param annotations - the companion's annotations the person can see now
	 * @param focus - the marks it is on (see `focus`); by default the selection's highlight, if any
	 */
	show(selection: PdfTextSelection, offer: { items: PdfSelectionItem[]; colours: string[]; annotations: readonly Annotation[]; focus?: readonly HighlightAnnotation[] }): void {
		this.area = null
		this.selection = selection
		this.focus = offer.focus ?? (selection.highlight ? [selection.highlight] : [])
		this.items = offer.items
		this.colours = offer.colours
		this.refresh(offer.annotations)
	}

	/**
	 * Shows lit what the words have now (`stretchLook`), after they were marked, or the note changed.
	 * @param annotations - the companion's annotations the person can see now
	 */
	refresh(annotations: readonly Annotation[]): void {
		if (!this.selection) return
		const look = stretchLook(annotations, this.selection, this.focus)
		this.colour = look.colour
		this.styles = look.styles
	}

	get open(): boolean {
		return (!!this.selection || !!this.area) && !!this.anchor
	}

	close(): void {
		this.selection = null
		this.focus = []
		this.area = null
		this.anchor = null
		this.items = []
	}
}

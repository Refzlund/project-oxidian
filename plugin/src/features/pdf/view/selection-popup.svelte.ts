import type { Annotation, TextMarkStyle } from '../core/types'
import type { AreaAnnotation } from './area-marks'
import type { PdfSelectionItem } from './extensions'
import { litLook } from './highlights'
import type { Edges } from './popup-place'
import type { PdfTextSelection } from './text-selection'

/** What the selection pop-up's buttons do; the view's highlighter supplies them. */
export interface SelectionPopupActions {
	/** Marks the selection in a colour (in the pop-up's style), or recolours the selected highlight. */
	pickColour(colour: string): void
	/** Marks the selection in a style (in the last colour), or restyles the selected highlight. */
	pickStyle(style: TextMarkStyle): void
	/** Runs one of the pop-up's items (copy quote, search vault, …). */
	run(item: PdfSelectionItem): void
	/** Deletes the highlight, cleared area or redaction mark clicked. */
	remove(): void
}

/**
 * The selection pop-up's state (`SelectionPopup.svelte` shows it): what it acts on, where it points, its
 * colours, style and items. Open while `anchor` and `selection` (text, a highlight) or `area` (a cleared area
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
	 * The colour shown picked: the clicked highlight's, or that of the marks the selected text has now
	 * (`litLook`); null when it has none.
	 */
	colour: string | null = $state(null)
	/**
	 * The style shown picked, which a colour marks text in: as `colour`. Null when the text has no mark (a colour
	 * then highlights it).
	 */
	style: TextMarkStyle | null = $state(null)
	/** The items offered for this selection, in order. */
	items: PdfSelectionItem[] = $state.raw([])

	constructor(public actions: SelectionPopupActions) {}

	/**
	 * Shows the pop-up on selected text or a clicked highlight (where it points is set apart, `anchor`). What it
	 * shows picked is what the text has now, never a colour or style picked for other text before.
	 * @param annotations - the companion's annotations the person can see now
	 */
	show(selection: PdfTextSelection, offer: { items: PdfSelectionItem[]; colours: string[]; annotations: readonly Annotation[] }): void {
		this.area = null
		this.selection = selection
		this.items = offer.items
		this.colours = offer.colours
		const look = selection.highlight ? { colour: selection.highlight.color, style: selection.highlight.style ?? 'highlight' } : litLook(offer.annotations, selection)
		this.colour = look.colour
		this.style = look.style
	}

	get open(): boolean {
		return (!!this.selection || !!this.area) && !!this.anchor
	}

	close(): void {
		this.selection = null
		this.area = null
		this.anchor = null
		this.items = []
	}
}

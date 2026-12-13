import type { TFile } from 'obsidian'
import type { PageGeometry } from '../core/types'
import type { PageLayer } from '../render/page-layer'
import type { PageTexts } from '../render/page-text'
import type { PdfDocument } from '../render/pdfjs-types'
import type { CompanionSource, CompanionStore } from '../store/companion-store.svelte'
import type { Arrangement } from './canvas-elements'
import type { OutlineItem } from './sidebar/source'

/** A PDF opened in the view: the document, its pages as placed, its text and its companion note. */
export interface OpenedPdf {
	/** The document cache's key (path, size and time: a changed file is another document). */
	key: string
	file: TFile
	doc: PdfDocument
	/** The pages under the editor. */
	layer: PageLayer
	/** Each page's boxes and `/Rotate`, index 0 = page 1; empty until read. */
	geometries: PageGeometry[]
	/** Each page's slot and matrix, for the geometries, the view's turn and the writing beside the pages. */
	arrangement: Arrangement
	/** The view's turn the arrangement's matrices were made for, when every page has the same (else `turns`). */
	rotation?: number
	/** Each page's turn the arrangement's matrices were made for (index 0 = page 1): `rotation` and its own. */
	turns?: readonly number[]
	stopGeometry: () => void
	/**
	 * Pages after the first may still stand in with page 1's size and turn (`readGeometries`): ink drawn now
	 * would be stored through the wrong page's matrix, so the editor's changes are taken back until it's false.
	 */
	measuring?: boolean
	/** Each page's text, read once (find, links' `selection=`, quotes placed again, highlights). */
	texts: PageTexts
	store: CompanionStore
	source: CompanionSource
	/** Stops following the store. */
	unfollow: () => void
	/** The PDF's outline, read once when the sidebar or a bookmark first asks. */
	outline: Promise<OutlineItem[]> | null
	/** The PDF's title and author, for source labels. */
	meta: { title?: string; author?: string }
	/** The PDF's own page labels (`own/labels.ts`), read once it's open; null for none worth showing. */
	labels?: readonly string[] | null
}

/**
 * The PDF a view has open, as `$state`: extensions follow it (`watch(() => ctx.pdf, …)`) to learn when a PDF
 * opens and closes. Replaced, never mutated as a whole (its arrangement changes in place and isn't followed).
 */
export class OpenedRef {
	current: OpenedPdf | null = $state.raw(null)
}

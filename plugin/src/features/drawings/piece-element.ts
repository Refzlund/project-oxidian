import type { Menu } from 'obsidian'
import { isPiece, type DrawingElement, type PdfElement, type PieceElement } from './model'

/*
	──────────────────────────────
	    Moved parts of a page
	──────────────────────────────
	What the editor and its host do together with `piece` elements: parts of the host's own pages, put somewhere else on
	them (a PDF's, `features/pdf/view/pieces.ts`). To the editor each is a box: moved, resized in proportion, ordered,
	grouped, copied and undone as a picture is. What's in it only the host knows, as it's drawn from the page.

	→ KEY: a piece means nothing away from its pages. Copied, it carries a link to its source (`copiedPieces`), and
	  pasted anywhere but in the same PDF it becomes that part of the PDF, shown from there as any region pasted into a
	  drawing is (`pastedPieces`).
*/

/** One piece as drawn into its box by the host. */
export interface PieceDrawing {
	/** Its box changed (each frame of a resize): what's drawn is stretched to it. */
	fit(el: PieceElement): void
	/**
	 * Its box and the size it's shown at have been still for a moment: it's drawn again where that made a difference.
	 * @param scale - device pixels per world unit
	 */
	update(el: PieceElement, scale: number): void
	destroy(): void
}

/** The divs a piece is drawn into, each filling its box, one over the other. */
export interface PieceHolders {
	/** Blended with what's under it (`HostPieces.blend`). */
	paper: HTMLElement
	/** Never blended: its pictures, and marks over it. */
	over: HTMLElement
}

/** What a host with pages of its own gives the editor for the parts moved from them (`DrawingHost.pieces`). */
export interface HostPieces {
	/** Draws a piece, until its `destroy`. */
	draw(holders: PieceHolders, el: PieceElement): PieceDrawing
	/** How a piece's paper is blended with what it lies on. Asked as it's drawn, so `$state` it reads is followed. */
	blend(el: PieceElement): 'normal' | 'darken' | 'lighten'
	/** Adds the host's items to the right-click menu, given what's selected (called only with a piece among it). */
	menu(menu: Menu, selected: readonly DrawingElement[]): void
	/** A link showing a piece's source, as an embed in a note is written without its `!` (`[[Form.pdf#page=1&rect=…]]`). */
	link(el: PieceElement): string
	/** Whether a link is to the host's own file: a piece pasted back into it stays one. */
	isOwn(link: string): boolean
}

/** A piece as it's copied: with the link to its source. */
type CopiedPiece = PieceElement & { link?: string }

/** Copied elements, each piece with the link it's pasted as elsewhere. */
export const copiedPieces = (copied: DrawingElement[], pieces: HostPieces | undefined): DrawingElement[] => (pieces ? copied.map((el) => (isPiece(el) ? ({ ...el, link: pieces.link(el) } as DrawingElement) : el)) : copied)

/**
 * Pasted elements as they belong here: a piece stays one in the file it was copied from, and is a part of that PDF
 * anywhere else. One that says neither where it's from is left out: there would be nothing to show.
 */
export function pastedPieces(pasted: DrawingElement[] | null, pieces: HostPieces | undefined): DrawingElement[] | null {
	if (!pasted?.some(isPiece)) return pasted
	return pasted.flatMap((el): DrawingElement[] => {
		if (!isPiece(el)) return [el]
		const { link, ...piece } = el as CopiedPiece
		if (typeof link !== 'string') return []
		if (pieces?.isOwn(link)) return [piece as PieceElement]
		const { id, x, y, w, h, angle } = piece
		return [{ id, type: 'pdf', x, y, w, h, ...(angle ? { angle } : {}), link } as PdfElement]
	})
}

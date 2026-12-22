import type { DrawingElement } from './model'

/*
	Pictures that are ink: a signature or a stamp with nothing but clear pixels round it. On dark paper (a dark
	theme's canvas, a PDF's page in the theme's colours) dark ink would vanish, so their lightness is turned over
	there, as a dark page turns its own ink (CSS: `.oxidian-ink-picture`). The file, and a saved copy, keep the ink's own colour.
*/

/**
 * Whether an image element is ink: marked so (`ink`, written by *Signatures*), or placed from a photographed
 * snippet made before the mark was, whose picture lies beside its note (`Signature.md`, `Signature.png`) and
 * always had its paper removed.
 */
export function isInkPicture(el: DrawingElement): boolean {
	if (typeof el.ink === 'boolean') return el.ink
	if (typeof el.snippet !== 'string' || typeof el.src !== 'string') return false
	const note = el.snippet.replace(/\.md$/i, '')
	return el.src.startsWith(note) && /^( \d+)?\.png$/i.test(el.src.slice(note.length))
}

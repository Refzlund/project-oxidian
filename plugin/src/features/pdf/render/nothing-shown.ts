import { isOneColour, type PixelBox, type Pixels } from '../core/paper'
import { shared } from '../core/pieces'
import type { UserRect } from '../core/types'
import { matchRects, pageText } from './page-text'
import { isTextItem, type TextContent } from './pdfjs-types'
import { shownRuns } from './piece-text'

/*
	Whether an area of a page is empty paper as the page shows it: what *Redact* and *Clear area*, dragged over a part
	moved there, ask before they leave the page itself alone (`view/area-marks.ts` `placesUnder`). A line moved into the
	gap another left is on empty paper, though the PDF still has the other's words there.

	→ KEY: a wrong yes leaves something marked in a redacted copy. So only what a part took counts as gone, to the pixel:
	  what it left of letters it was cut through is still there. And words nobody sees (recognised in a scan) are words.
*/

/** An area of a page as drawn, without its marks and the parts moved there. */
export interface AreaDrawn {
	image: Pixels
	/** The area in the picture. */
	inner: PixelBox
	/** Where a rectangle of the page (in its user space) is in the picture. */
	place(rect: UserRect): PixelBox
}

/**
 * Whether nothing of a page's own shows in an area of it.
 * @param content - the page's own text
 * @param taken - the parts of the page whose original is covered (`core/pieces.ts` `takenFrom`)
 */
export function nothingShown(content: TextContent, area: UserRect, taken: readonly UserRect[], drawn: AreaDrawn): boolean {
	const own = content.items.filter(isTextItem).map((run) => ({ run, edges: null }))
	const text = pageText({ ...content, items: shownRuns(own, taken, []).map(({ run }) => run) })
	for (const { item, start } of text.runs) {
		for (const { index, 0: word } of item.str.matchAll(/\S+/g)) {
			if (matchRects(text, start + index, start + index + word.length).some((box) => shared(box, area))) return false
		}
	}
	return isOneColour(drawn.image, drawn.inner, taken.map(drawn.place))
}

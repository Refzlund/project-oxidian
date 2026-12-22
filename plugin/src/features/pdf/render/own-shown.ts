import { hasToBeSeen } from '../core/cut-edges'
import { pixelsOf, type DrawnPage } from '../core/drawn-page'
import { isOneColour } from '../core/paper'
import { outside, shared } from '../core/pieces'
import type { UserRect } from '../core/types'
import { matchRects, pageText } from './page-text'
import { isTextItem, type TextContent } from './pdfjs-types'
import { shownRuns } from './piece-text'

/*
	What of an area of a page shows something of the page's own: what *Redact* and *Clear area*, dragged over a part moved
	there, ask before they act on the page itself too (`view/area-marks.ts` `placesUnder`). A line moved into the gap
	another left is on empty paper, though the PDF still has the other's words there: those are to stay.

	→ KEY: a wrong "nothing" leaves something marked in a redacted copy. So only what a part took counts as gone, to the
	  pixel, and the gap it left only when it was cut through nothing: half a letter beside a gap is seen on the page, and
	  its other half is still there under the gap. And words nobody sees (recognised in a scan) are words.
*/

/**
 * What of an area shows something of the page's own: nothing, or all of it but the gaps cleanly cut there.
 * @param content - the page's own text
 * @param taken - the parts of the page whose original is covered (`core/pieces.ts` `takenFrom`)
 * @param drawn - the page as drawn there and a little around, without its marks and the parts moved there
 */
export function ownShown(content: TextContent, area: UserRect, taken: readonly UserRect[], drawn: DrawnPage): UserRect[] {
	const own = content.items.filter(isTextItem).map((run) => ({ run, edges: null }))
	const text = pageText({ ...content, items: shownRuns(own, taken, []).map(({ run }) => run) })
	const words = text.runs.flatMap(({ item, start }) => [...item.str.matchAll(/\S+/g)].flatMap(({ index, 0: word }) => matchRects(text, start + index, start + index + word.length)))
	const isWordIn = (rect: UserRect) => words.some((box) => shared(box, rect))

	const pixels = { ...drawn, data: Uint8ClampedArray.from(drawn.data) }
	const place = (rect: UserRect, more: number) => {
		const { left, top, right, bottom } = pixelsOf(drawn, rect, more)
		return { x: left, y: top, w: right - left, h: bottom - top }
	}
	if (!isWordIn(area) && isOneColour(pixels, place(area, 0), taken.map((rect) => place(rect, -1)))) return []

	const gaps = taken.flatMap((rect) => {
		const part = shared(rect, area)
		// (Whatever is drawn there, text too.)
		return part && !isWordIn(part) && !hasToBeSeen(drawn, { known: [], drawn: [] }, [rect], [part], []) ? [part] : []
	})
	return outside(area, gaps)
}

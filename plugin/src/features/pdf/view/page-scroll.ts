import type { PdfScrolling } from '../../../settings/settings'
import type { DrawingCamera } from '../../drawings/session.svelte'
import type { DisplayBox } from '../core/coords'
import { layoutBounds, type PageSlot } from '../core/layout'

/*
	──────────────────────────────
	   Scrolling as a reader does
	──────────────────────────────
	How the PDF view keeps its camera on the pages. `center`, the default: along each direction, pages that fit
	in the view stay in its middle, and pages that don't can be moved only as far as their edges, with the
	fits' room (`fitPadding`) beyond: across, they stay centred while narrower than the view; up and down, the
	view can't be scrolled past the first page's top or the last page's bottom. `free`: the camera goes
	anywhere, as on a drawing. Chosen per PDF in the display menu, the settings' choice by default. Also where
	a PDF this device hasn't shown before opens (`readerStart`).

	→ KEY: the limits are applied where every camera move passes (`CameraNav.cameraMoved`): the wheel, a pan,
	  a pinch, a zoom, a fit, a scrollbar, going to a page. A move past them is put back just after it.
	→ NOTE: *Fit page* on a landscape first page centres it, and the limits then lift it to the top (the next
	  page shows under it), as other readers show a column of pages.
*/

/** The shown pages' world box (writing beside them included); null before any is placed. */
export function pagesBox(slots: readonly PageSlot[]): DisplayBox | null {
	const box = layoutBounds(slots.filter((slot) => !slot.hidden))
	return box && box.w > 0 && box.h > 0 ? box : null
}

/**
 * What the scrollbars span (`DrawingHost.scrollBounds`): the pages with the room the limits keep beyond them,
 * so a thumb dragged to an end shows what scrolling there shows, and a bar hides exactly when the pages are
 * kept centred along it.
 * @param padding - the room, in screen pixels
 */
export function scrollRange(pages: DisplayBox, zoom: number, padding: number): DisplayBox {
	const room = padding / zoom
	return { x: pages.x - room, y: pages.y - room, w: pages.w + 2 * room, h: pages.h + 2 * room }
}

/**
 * The camera kept on the pages (`center` scrolling, see the file's notes), at the same zoom.
 * @param size - the view, in screen pixels
 * @param pages - the shown pages' world box (`pagesBox`)
 * @param padding - room kept beyond the pages' edges, in screen pixels
 * @returns the camera moved back; null when it's within the limits, or less than half a pixel past them
 *   (a camera put back on a limit reads as a hair past it when worked out again: moving it again would never end)
 */
export function centredCamera(camera: DrawingCamera, size: { width: number; height: number }, pages: DisplayBox, padding: number): DrawingCamera | null {
	const { zoom } = camera
	const x = keptOn(camera.x, size.width, pages.x * zoom, pages.w * zoom, padding)
	const y = keptOn(camera.y, size.height, pages.y * zoom, pages.h * zoom, padding)
	if (Math.abs(x - camera.x) < 0.5 && Math.abs(y - camera.y) < 0.5) return null
	return { zoom, x, y }
}

/**
 * The camera's offset along one direction, kept so the pages (`start`, `length` in screen pixels at the
 * camera's zoom) reach `padding` from both ends of the view (`view` pixels long), or sit in its middle when
 * they're shorter than that.
 */
function keptOn(offset: number, view: number, start: number, length: number, padding: number): number {
	if (length + 2 * padding <= view) return view / 2 - start - length / 2
	return Math.min(padding - start, Math.max(view - padding - start - length, offset))
}

/**
 * Where a PDF this device hasn't shown before opens: at actual size, or smaller so the widest row of pages
 * (a page in a column, two in a spread; writing beside them included) fits across the view with the fits'
 * room either side; the first page's top at the top, the pages centred across, or, when they're wider than
 * the view all the same (one row of every page), their left edge at the left. Null before the pages are
 * placed or the view has a size.
 * @param actual - the zoom of actual size (world units are points, `camera-nav.ts`)
 * @param limits - the editor's zoom range
 */
export function readerStart(slots: readonly PageSlot[], size: { width: number; height: number }, padding: number, actual: number, limits: { min: number; max: number }): DrawingCamera | null {
	const pages = pagesBox(slots)
	const shown = slots.filter((slot) => !slot.hidden)
	const first = shown[0]?.page
	if (!pages || !first || size.width <= 0) return null
	const fits = (size.width - 2 * padding) / widestRow(shown)
	const zoom = Math.min(limits.max, Math.max(limits.min, Math.min(actual, fits)))
	const centred = pages.w * zoom + 2 * padding <= size.width
	const x = centred ? size.width / 2 - (pages.x + pages.w / 2) * zoom : padding - pages.x * zoom
	return { zoom, x, y: padding - first.y * zoom }
}

/**
 * The width of the widest row of slots (world units): slots side by side, whose pages overlap in height, as
 * the layouts place them (their tops line up). Rows are found in one pass down the slots in height order.
 */
function widestRow(slots: readonly PageSlot[]): number {
	const byTop = [...slots].sort((a, b) => a.page.y - b.page.y)
	let widest = 0
	let row: { bottom: number; left: number; right: number } | null = null
	for (const { page, extent } of byTop) {
		if (row && page.y < row.bottom) {
			row.bottom = Math.max(row.bottom, page.y + page.h)
			row.left = Math.min(row.left, extent.x)
			row.right = Math.max(row.right, extent.x + extent.w)
		} else row = { bottom: page.y + page.h, left: extent.x, right: extent.x + extent.w }
		widest = Math.max(widest, row.right - row.left)
	}
	return widest
}

/**
 * The directions there is anything to scroll in (auto-scroll's arrows): up and down always, across unless
 * the pages are kept centred and fit across.
 */
export function scrollAxes(scrolling: PdfScrolling, pages: DisplayBox | null, zoom: number, width: number, padding: number): { x: boolean; y: boolean } {
	const across = scrolling === 'free' || !pages || pages.w * zoom + 2 * padding > width
	return { x: across, y: true }
}

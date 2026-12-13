import { expect, test } from 'bun:test'
import { displayMatrix, displaySize, rectToDisplay, visibleBox } from '../core/coords'
import type { PageGeometry, UserRect } from '../core/types'
import { minPicture, pictureAt, regionFromDrag, type PlacedPage } from './geometry'

/** A US Letter page, as PDF.js reads one. */
const letter: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [0, 0, 612, 792], rotate: 0 }

/** A page placed in the world at `y`, as the view's arrangement places it. */
function placed(page: number, y: number, geometry: PageGeometry = letter): PlacedPage {
	const size = displaySize(geometry)
	return { page, slot: { x: 0, y, ...size }, matrix: displayMatrix(geometry), visible: visibleBox(geometry) }
}

/** Two pages one above the other, a 16-point gap between them. */
const pages = [placed(1, 0), placed(2, 808)]

test('a drag on a page is its user-space rect (y up), rounded outwards to whole points', () => {
	// World y 100 is 692 points up from the page's foot; 50.4 is 741.6, rounded up to 742.
	expect(regionFromDrag(pages, { x: 72.6, y: 100 }, { x: 199.2, y: 50.4 })).toEqual({ page: 1, rect: [72, 692, 200, 742] })
	// Whichever corner it was dragged from.
	expect(regionFromDrag(pages, { x: 199.2, y: 50.4 }, { x: 72.6, y: 100 })).toEqual({ page: 1, rect: [72, 692, 200, 742] })
})

test('a drag names the page it started on, clipped to it; started beside the pages, the page it ended on', () => {
	// From page 1 down into the gap and onto page 2: page 1, down to its foot.
	expect(regionFromDrag(pages, { x: 100, y: 700 }, { x: 300, y: 900 })).toEqual({ page: 1, rect: [100, 0, 300, 92] })
	// From the gap onto page 2 (world y 908 is 100 points down page 2).
	expect(regionFromDrag(pages, { x: 100, y: 800 }, { x: 300, y: 908 })).toEqual({ page: 2, rect: [100, 692, 300, 792] })
	// Out past the right edge: clipped to the page.
	expect(regionFromDrag(pages, { x: 500, y: 10 }, { x: 900, y: 20 })?.rect).toEqual([500, 772, 612, 782])
})

test('a drag around a page, from margin to margin, is on the page it covers most', () => {
	expect(regionFromDrag(pages, { x: -20, y: 790 }, { x: 700, y: 1700 })).toEqual({ page: 2, rect: [0, 0, 612, 792] })
})

test('a drag on no page, or under a point across, is no region', () => {
	expect(regionFromDrag(pages, { x: -50, y: 10 }, { x: -10, y: 80 })).toBeNull()
	expect(regionFromDrag(pages, { x: 100, y: 795 }, { x: 300, y: 805 })).toBeNull()
	expect(regionFromDrag(pages, { x: 100, y: 100 }, { x: 100.4, y: 200 })).toBeNull()
})

test('on a turned page with a crop box, the region is in the page’s own user space and inside the crop', () => {
	const turned: PageGeometry = { mediaBox: [0, 0, 612, 792], cropBox: [50, 60, 562, 732], rotate: 90 }
	const page = placed(1, 0, turned)
	const region = regionFromDrag([page], { x: 100, y: 40 }, { x: 300, y: 200 })
	expect(region?.page).toBe(1)
	// Shown back on the page, the region covers the dragged box (it was rounded outwards, never inwards).
	const shown = rectToDisplay(page.matrix, region!.rect)
	expect(shown.x).toBeLessThanOrEqual(100)
	expect(shown.y).toBeLessThanOrEqual(40)
	expect(shown.x + shown.w).toBeGreaterThanOrEqual(300)
	expect(shown.y + shown.h).toBeGreaterThanOrEqual(200)
	expect(shown.x + shown.w - 300).toBeLessThan(1)
	// A drag over the whole shown page is the crop box, not the media box.
	expect(regionFromDrag([page], { x: -20, y: -20 }, { x: 2000, y: 2000 })?.rect).toEqual([50, 60, 562, 732])
})

test('the picture under a point is the smallest holding it, kept exact (to a hundredth), clipped to the page', () => {
	const background: UserRect = [0, 0, 612, 792]
	const photo: UserRect = [72.00000000001, 300.123, 410, 460]
	const shown = visibleBox(letter)
	expect(pictureAt([background, photo], { x: 100, y: 400 }, shown)).toEqual([72, 300.12, 410, 460])
	// Beside the photo: the page-wide picture behind it.
	expect(pictureAt([background, photo], { x: 500, y: 100 }, shown)).toEqual([0, 0, 612, 792])
	// Corners written the other way round are the same box.
	expect(pictureAt([[410, 460, 72, 300]], { x: 100, y: 400 }, shown)).toEqual([72, 300, 410, 460])
	// Half off the page: the part shown.
	expect(pictureAt([[500, 700, 700, 900]], { x: 550, y: 750 }, shown)).toEqual([500, 700, 612, 792])
})

test('no picture under the point, or only a dot or a rule, is none', () => {
	const shown = visibleBox(letter)
	expect(pictureAt([[72, 300, 410, 460]], { x: 50, y: 50 }, shown)).toBeNull()
	expect(pictureAt([], { x: 50, y: 50 }, shown)).toBeNull()
	// A rule drawn as an image: long, but thinner than a picture.
	expect(pictureAt([[72, 400, 540, 400 + minPicture / 2]], { x: 100, y: 400.5 }, shown)).toBeNull()
	// A picture wholly off the shown page.
	expect(pictureAt([[700, 0, 800, 100]], { x: 750, y: 50 }, shown)).toBeNull()
})

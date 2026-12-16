import { expect, test } from 'bun:test'
import { clearPaperAround, fringeLevel, pixelBoxAround } from './picture-outline'

/*
	The paper around a picture in its box becomes transparent; the picture, and white it surrounds, stay. Pictures
	are drawn as rows of characters: `.` transparent (outside every box), `w` white paper, `r` red, `g` light grey
	(an antialiased edge), `W` white inside the picture.
*/

const colours: Record<string, [number, number, number, number]> = {
	'.': [0, 0, 0, 0],
	w: [255, 255, 255, 255],
	W: [255, 255, 255, 255],
	r: [220, 30, 30, 255],
	g: [230, 230, 230, 255]
}

/** Pixels from rows of characters. */
function pixelsOf(rows: string[]): { pixels: Uint8ClampedArray; width: number; height: number } {
	const width = rows[0].length
	const pixels = new Uint8ClampedArray(width * rows.length * 4)
	rows.join('').split('').forEach((c, i) => pixels.set(colours[c], i * 4))
	return { pixels, width, height: rows.length }
}

/** Each pixel's alpha, as rows: `#` opaque, `.` transparent, `~` faded. */
function alphas({ pixels, width, height }: ReturnType<typeof pixelsOf>): string[] {
	const rows: string[] = []
	for (let y = 0; y < height; y++) {
		let row = ''
		for (let x = 0; x < width; x++) {
			const a = pixels[(y * width + x) * 4 + 3]
			row += a === 255 ? '#' : a === 0 ? '.' : '~'
		}
		rows.push(row)
	}
	return rows
}

test('white paper around a picture in its box is cleared; the picture stays', () => {
	const image = pixelsOf(['wwwww', 'wrrrw', 'wrrrw', 'wwwww'])
	expect(clearPaperAround(image.pixels, image.width, image.height)).toBe(14)
	expect(alphas(image)).toEqual(['.....', '.###.', '.###.', '.....'])
})

test('white the picture surrounds keeps its colour (a highlight in a photo)', () => {
	const image = pixelsOf(['wwwww', 'wrrrw', 'wrWrw', 'wrrrw', 'wwwww'])
	clearPaperAround(image.pixels, image.width, image.height)
	expect(alphas(image)[2]).toBe('.###.')
})

test('paper in the steps between strips of a picture is reached from the transparent space outside the boxes', () => {
	// Two boxes: the region around them is transparent where neither covers it.
	// (Framed in transparent pixels, so none of the paper is on the region's edge.)
	const image = pixelsOf(['.........', '.wwrr....', '.wwrr....', '...wwwrr.', '...wwwrr.', '.........'])
	clearPaperAround(image.pixels, image.width, image.height)
	expect(alphas(image)).toEqual(['.........', '...##....', '...##....', '......##.', '......##.', '.........'])
})

test('a light edge beside the cleared paper fades with it; a darker one stays opaque', () => {
	const image = pixelsOf(['wwwww', 'wgrgw', 'wwwww'])
	clearPaperAround(image.pixels, image.width, image.height)
	expect(alphas(image)[1]).toBe('.~#~.')
	expect(230).toBeGreaterThan(fringeLevel)
})

test("a tile's edge cutting through a picture reaches no paper: white crossing it keeps its colour", () => {
	// The picture's white middle runs out of this tile on the right; its real edges are elsewhere.
	const rows = ['rrrrr', 'rrWWW', 'rrrrr']
	const whole = pixelsOf(rows)
	clearPaperAround(whole.pixels, whole.width, whole.height)
	expect(alphas(whole)[1]).toBe('##...')
	const tile = pixelsOf(rows)
	clearPaperAround(tile.pixels, tile.width, tile.height, { right: true })
	expect(alphas(tile)[1]).toBe('#####')
})

test('a picture with no paper around it is left as it is', () => {
	const image = pixelsOf(['rrr', 'rrr'])
	const before = image.pixels.slice()
	expect(clearPaperAround(image.pixels, image.width, image.height)).toBe(0)
	expect(image.pixels).toEqual(before)
})

test('the region read back is the whole-pixel box around the pictures, inside the canvas', () => {
	expect(pixelBoxAround([{ x: 10.4, y: 5.6, w: 20, h: 10 }, { x: 25, y: -3, w: 100, h: 4 }], 100, 50)).toEqual({ x: 10, y: 0, w: 90, h: 16 })
	expect(pixelBoxAround([{ x: 200, y: 0, w: 10, h: 10 }], 100, 50)).toBeNull()
	expect(pixelBoxAround([], 100, 50)).toBeNull()
})

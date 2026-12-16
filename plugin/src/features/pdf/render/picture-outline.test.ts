import { expect, test } from 'bun:test'
import { inkShare, maskPlacement, paperOutline, pixelBoxAround, redrawsPictures, type PixelBox } from './picture-outline'

/*
	The paper around a picture in its box becomes transparent; the picture, white it surrounds, and line art's
	paper stay. Pictures are drawn as rows of characters: `w` white paper, `r` red, `b` blue, `g` light grey (an
	antialiased edge), `W` white inside the picture, `k` black ink. Boxes default to the whole drawing.
*/

const colours: Record<string, [number, number, number]> = {
	w: [255, 255, 255],
	W: [255, 255, 255],
	r: [220, 30, 30],
	b: [40, 80, 220],
	g: [230, 230, 230],
	k: [20, 20, 20]
}

/** Opaque pixels, as PDF.js renders them, from rows of characters. */
function pixelsOf(rows: string[]): { pixels: Uint8ClampedArray; width: number; height: number } {
	const width = rows[0].length
	const pixels = new Uint8ClampedArray(width * rows.length * 4)
	rows.join('').split('').forEach((c, i) => pixels.set([...colours[c], 255], i * 4))
	return { pixels, width, height: rows.length }
}

/** Runs `paperOutline` over a drawing; returns each pixel's alpha as rows: `#` opaque, `.` transparent, `~` faded. */
function outline(rows: string[], boxes?: PixelBox[]): string[] {
	const image = pixelsOf(rows)
	paperOutline(image.pixels, image.width, image.height, boxes ?? [{ x: 0, y: 0, w: image.width, h: image.height }])
	return Array.from({ length: image.height }, (_, y) =>
		Array.from({ length: image.width }, (_, x) => {
			const a = image.pixels[(y * image.width + x) * 4 + 3]
			return a === 255 ? '#' : a === 0 ? '.' : '~'
		}).join('')
	)
}

test('white paper around a coloured picture in its box is cleared; the picture stays', () => {
	expect(outline(['wwwww', 'wrrrw', 'wrrrw', 'wwwww'])).toEqual(['.....', '.###.', '.###.', '.....'])
})

test('white the picture surrounds keeps its colour (a highlight in a photo)', () => {
	expect(outline(['wwwww', 'wrrrw', 'wrWrw', 'wrrrw', 'wwwww'])[2]).toBe('.###.')
})

test('outside every box is transparent, and paper is reached from there too (between strips of a picture)', () => {
	const boxes = [
		{ x: 1, y: 1, w: 4, h: 2 },
		{ x: 3, y: 3, w: 5, h: 2 }
	]
	expect(outline(['wwwwwwwww', 'wwwrrwwww', 'wwwrrwwww', 'wwwwwwrrw', 'wwwwwwrrw', 'wwwwwwwww'], boxes)).toEqual([
		'.........',
		'...##....',
		'...##....',
		'......##.',
		'......##.',
		'.........'
	])
})

test('a light edge beside the cleared paper fades with it; a darker one stays opaque', () => {
	expect(outline(['wwwww', 'wgrgw', 'wwwww'])[1]).toBe('.~#~.')
})

test('line art (dark ink on white: a chart, a screenshot) keeps its white box, so the ink stays legible', () => {
	const chart = ['wwwwwwww', 'wkwwwwww', 'wkwwbbww', 'wkwwbbww', 'wkkkkkkw', 'wwwwwwww']
	expect(outline(chart).every((row) => row === '########')).toBe(true)
})

test('a coloured picture with a little dark in it still loses its paper; the line is the ink share', () => {
	// 1 black of 36 own pixels: under `inkShare`.
	const photo = ['wwwwwwwww', 'wrrrrrrrw', 'wrrrrrrrw', 'wbbbbbbbw', 'wbbbbbbbw', 'wrrrkrrrw', 'wwwwwwwww']
	expect(1 / 35).toBeLessThan(inkShare)
	expect(outline(photo)[0]).toBe('.........')
	// Ten times as much ink: over it, so the paper stays.
	const labelled = ['wwwwwwwww', 'wkkkkkrrw', 'wrrrrrrrw', 'wbbbbbbbw', 'wbbbbbbbw', 'wrrrrrrrw', 'wwwwwwwww']
	expect(5 / 35).toBeGreaterThan(inkShare)
	expect(outline(labelled)[0]).toBe('#########')
})

test('each picture is judged on its own: a chart beside a photo keeps its paper, the photo loses its own', () => {
	const rows = ['wwwwwwwwww', 'wkkwwwrrrw', 'wkwwwwrrrw', 'wwwwwwwwww']
	const boxes = [
		{ x: 0, y: 0, w: 5, h: 4 },
		{ x: 5, y: 0, w: 5, h: 4 }
	]
	expect(outline(rows, boxes)).toEqual(['#####.....', '#####.###.', '#####.###.', '#####.....'])
})

test('a picture with no paper around it is left as it is', () => {
	expect(outline(['rrr', 'rrr'])).toEqual(['###', '###'])
})

test('two tiles splitting one picture cut it with the same mask, at the same place on the page', () => {
	// A page drawn at 6 pixels a point in two 1024-pixel tiles; the mask was drawn once, at 1.5 pixels a point.
	const mask = { scale: 1.5, region: { x: 300, y: 450, w: 600, h: 300 } }
	const left = maskPlacement(mask, 6, 0, -1024)
	const right = maskPlacement(mask, 6, -1024, -1024)
	expect(left).toEqual({ x: 1200, y: 776, w: 2400, h: 1200 })
	// The same mask, the same size, shifted by exactly the tiles' offset: no seam where they meet.
	expect(right).toEqual({ ...left, x: left.x - 1024 })
	// And where a whole-page drawing at that scale would put it.
	expect(maskPlacement(mask, 6, 0, 0)).toEqual({ ...left, y: left.y + 1024 })
})

test('pictures are drawn again, and their mask read back, only in Theme mode with photos kept', () => {
	expect(redrawsPictures('theme', true)).toBe(true)
	expect(redrawsPictures('original', true)).toBe(false)
	expect(redrawsPictures('sepia', true)).toBe(false)
	expect(redrawsPictures('theme', false)).toBe(false)
})

test('the region read back is the whole-pixel box around the pictures, inside the canvas', () => {
	expect(pixelBoxAround([{ x: 10.4, y: 5.6, w: 20, h: 10 }, { x: 25, y: -3, w: 100, h: 4 }], 100, 50)).toEqual({ x: 10, y: 0, w: 90, h: 16 })
	expect(pixelBoxAround([{ x: 200, y: 0, w: 10, h: 10 }], 100, 50)).toBeNull()
	expect(pixelBoxAround([], 100, 50)).toBeNull()
})

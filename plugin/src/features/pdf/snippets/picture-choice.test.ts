import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { RgbaImage } from '../convert/perspective'
import type { PictureChoice as Choice } from './picture-choice.svelte'

let runes: CompiledRunes
let PictureChoice: typeof Choice
beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['picture-choice'])
	;({ PictureChoice } = await runes.load<{ PictureChoice: typeof Choice }>('picture-choice'))
})
afterAll(() => runes.remove())

/** A picture painted pixel by pixel, RGBA. */
function picture(width: number, height: number, paint: (x: number, y: number) => number[]): RgbaImage {
	const data = new Uint8ClampedArray(width * height * 4)
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4)
	return { data, width, height }
}
const onLine = (x: number, y: number) => x > 20 && x < 100 && y > 28 && y < 32

test('a signature on paper: its ink alone, marked as ink, or the whole picture when asked', () => {
	const choice = new PictureChoice(picture(120, 60, (x, y) => (onLine(x, y) ? [20, 20, 60, 255] : [240, 240, 235, 255])))
	expect(choice.removePaper).toBe(true)
	expect(choice.preview.height).toBeLessThan(20)
	expect(choice.result().ink).toBe(true)
	choice.removePaper = false
	expect(choice.preview.height).toBe(60)
	expect(choice.result()).toMatchObject({ ink: false, image: { width: 120, height: 60 } })
})

test('no ink to find: it starts as it is, and can still be saved', () => {
	const choice = new PictureChoice(picture(120, 60, () => [200, 60, 60, 255]))
	expect(choice.found).toBe(false)
	expect(choice.removePaper).toBe(false)
	expect(choice.result()).toMatchObject({ ink: false, image: { width: 120, height: 60 } })
	choice.removePaper = true
	expect(choice.result().image.width).toBe(120)
})

test('a cut-out kept as it is loses only the clear room round it, and is ink on a dark page', () => {
	const choice = new PictureChoice(picture(120, 60, (x, y) => (onLine(x, y) ? [0, 0, 0, 255] : [0, 0, 0, 0])))
	expect(choice.removePaper).toBe(true)
	choice.removePaper = false
	expect(choice.result()).toMatchObject({ ink: true, image: { width: 79, height: 3 } })
})

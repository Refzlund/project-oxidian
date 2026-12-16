import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs } from '../write/pdfjs-in-tests'
import type * as Crop from './crop-state.svelte'

let runes: CompiledRunes
let crop: typeof Crop

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['crop-state'])
	crop = await runes.load<typeof Crop>('crop-state')
})
afterAll(() => runes.remove())

describe('the Crop dialog’s warning about hidden text', () => {
	test('names the pages, at most five, and says what it means for links', () => {
		expect(crop.hiddenTextNote([])).toEqual([])
		expect(crop.hiddenTextNote([3])).toEqual(['The box hides text on page 3. Applied here, links that mark that text will point elsewhere; links to the rest of the page follow it.'])
		expect(crop.hiddenTextNote([1, 3, 5])[0]).toStartWith('The box hides text on pages 1, 3 and 5.')
		expect(crop.hiddenTextNote([1, 2, 3, 4, 5, 6])[0]).toStartWith('The box hides text on pages 1, 2, 3, 4, 5 and more.')
	})

	test('found for the box drawn: one cutting off the title hides text, one around the whole page doesn’t', async () => {
		const { bytes } = await corpusFile('text')
		const doc = await readWithPdfjs(bytes)
		const state = new crop.CropState(() => doc as never, () => doc.numPages)
		await state.shown(1)
		const [x0, y0, x1, y1] = (await doc.getPage(1)).view
		// The preview's pixels are points here (scale 1), measured down from the top.
		state.box = { x: 0, y: (y1 - y0) * 0.12, width: x1 - x0, height: (y1 - y0) * 0.88 }
		await state.findHiddenText()
		expect(state.hiding).toEqual([1])
		state.box = { x: 0, y: 0, width: x1 - x0, height: y1 - y0 }
		expect(state.rect).not.toBeNull()
		await state.findHiddenText()
		expect(state.hiding).toEqual([])
	})
})

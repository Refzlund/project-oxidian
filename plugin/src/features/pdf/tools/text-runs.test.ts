import { describe, expect, mock, test } from 'bun:test'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { corpusFile } from '../testing/corpus'
import { readWithPdfjs, testDocumentParams } from '../write/pdfjs-in-tests'

// Obsidian's PDF.js stands in as pdfjs-dist, opened with the test fonts (`pdfjs-in-tests.ts`).
mock.module('obsidian', () => ({
	loadPdfJs: async () => ({ ...pdfjs, getDocument: (params: object) => pdfjs.getDocument({ ...params, ...testDocumentParams }) }),
	Platform: { isMobile: false }
}))

const { hidesText, matchRuns, runChanges } = await import('./text-runs')
const engine = await import('./engine')

/** A run as matching reads it. */
const run = (str: string, x: number, y: number) => ({ str, x, y })

describe('matchRuns', () => {
	test('each run follows to the same text at the same place; one the crop hid maps to nothing', () => {
		const before = [run('Report', 72, 760), run('', 160, 760), run('Account', 72, 700), run('', 160, 700), run('Contact', 72, 680)]
		const after = [run('Account', 72, 700), run('', 160, 700), run('Contact', 72, 680)]
		expect(matchRuns(before, after)).toEqual([null, null, 0, 1, 2])
	})

	test('Remove crop: every run before is found again, further on', () => {
		const cropped = [run('Account', 72, 700), run('Contact', 72, 680)]
		const whole = [run('Report', 72, 760), run('Account', 72, 700), run('Contact', 72, 680)]
		expect(matchRuns(cropped, whole)).toEqual([1, 2])
	})

	test('the same text elsewhere, or a run cut shorter, is not the same run', () => {
		expect(matchRuns([run('Page 1', 300, 20), run('Notes', 72, 400)], [run('Page 1', 300, 40), run('Note', 72, 400)])).toEqual([null, null])
	})

	test('in order: a run the crop hid doesn’t take a later run with the same text and place', () => {
		// Text drawn twice at one place (to look bold) around a run; the last line is cut shorter.
		const before = [run('x', 0, 0), run('A', 1, 1), run('x', 0, 0), run('Footer line', 0, 9)]
		expect(matchRuns(before, [run('A', 1, 1), run('x', 0, 0), run('Footer', 0, 9)])).toEqual([null, 0, 1, null])
	})

	test('a page too dense to align exactly still follows each run in order', () => {
		const lines = Array.from({ length: 2100 }, (_, i) => run(`Line ${i}`, 72, 2200 - i))
		const map = matchRuns([run('Header', 72, 2300), ...lines, run('Footer', 72, 10)], lines)
		expect(map[0]).toBeNull()
		expect(map.slice(1, -1)).toEqual(lines.map((_, i) => i))
		expect(map.at(-1)).toBeNull()
	})
})

describe('hidesText', () => {
	/** A run as PDF.js reads it: upright, `width` points long. */
	const item = (str: string, x: number, y: number, width: number) => ({ str, transform: [10, 0, 0, 10, x, y], width })

	test('text that starts or ends outside the box, or whose line is above or below it, is hidden; empty runs never are', () => {
		const box: [number, number, number, number] = [50, 50, 550, 750]
		expect(hidesText([item('Inside', 72, 700, 100)], box)).toBe(false)
		expect(hidesText([item('Header', 72, 760, 100)], box)).toBe(true)
		expect(hidesText([item('Long line', 72, 700, 500)], box)).toBe(true)
		expect(hidesText([item('Margin', 20, 400, 20)], box)).toBe(true)
		expect(hidesText([item('', 72, 760, 0)], box)).toBe(false)
	})
})

describe('runChanges, read with PDF.js', () => {
	/** The corpus text PDF, and page 1's box with the top 12% (its title) cut off. */
	async function titleCropped() {
		const { bytes } = await corpusFile('text')
		const [x0, y0, x1, y1] = (await (await readWithPdfjs(bytes)).getPage(1)).view
		const box: [number, number, number, number] = [x0, y0, x1, y1 - (y1 - y0) * 0.12]
		const output = await engine.crop(bytes, [1], box, {})
		return { bytes, output }
	}

	/** Page 1's runs, as `selection=` counts them. */
	const runsOn = async (bytes: Uint8Array) => (await (await (await readWithPdfjs(bytes)).getPage(1)).getTextContent()).items.flatMap((item) => ('str' in item ? [item.str] : []))

	test('a crop that hides the title: the runs after it follow to their new numbers, the title’s map to nothing', async () => {
		const { bytes, output } = await titleCropped()
		const runs = await runChanges(bytes, output.bytes, [1])
		const before = await runsOn(bytes)
		const after = await runsOn(output.bytes)
		const map = runs?.[0]
		expect(map).toBeDefined()
		expect(before[0]).toContain('Quarterly report')
		expect(map![0]).toBeNull()
		// Every run with text that is still there follows to its own text.
		const account = before.findIndex((str) => str.startsWith('Account number'))
		expect(after[map![account]!]).toBe(before[account])
		const contact = before.findIndex((str) => str.startsWith('Contact'))
		expect(after[map![contact]!]).toBe(before[contact])
	})

	test('Remove crop puts them back; a rotation and pages the crop left alone renumber nothing', async () => {
		const { bytes, output } = await titleCropped()
		const restored = await engine.removeCrop(output.bytes, output.previous, {})
		const back = await runChanges(output.bytes, restored.bytes, [1])
		const cropped = await runsOn(output.bytes)
		const whole = await runsOn(restored.bytes)
		for (const [i, str] of cropped.entries()) expect(whole[back![0]![i]!]).toBe(str)
		const turned = await engine.rotate(bytes, [1], 90, {})
		expect(await runChanges(bytes, turned.bytes, [1])).toBeUndefined()
	})
})

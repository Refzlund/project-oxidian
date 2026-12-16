import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import type { DrawingElement } from '../../drawings/model'
import type { Annotation } from '../core/types'
import type { PdfViewContext } from './extensions'
import type { HideTest } from './hidden-marks.svelte'
import { layerControl, layerTogglesExtension } from './layer-toggles'

/*
	The display menu's *Show* toggles as a view runs them (`layerControl`, what `mount` calls as the view's PDF
	and tool change): what they hide through the view, the classes they set, and what each PDF remembers.
*/

const stroke = { id: 's', type: 'stroke' } as unknown as DrawingElement
const highlight = { id: 'h', type: 'highlight' } as unknown as Annotation
const cover = { id: 'c', type: 'cover' } as unknown as Annotation

/** A view showing `Paper.pdf`: its element, this device's storage, and the hide tests it was given now. */
function view(stored: Record<string, unknown> = {}, options: { embed?: boolean } = {}) {
	const storage = new Map(Object.entries(stored))
	const tests: HideTest[] = []
	const el = doc.createElement('div')
	const ctx = {
		el,
		embed: options.embed ?? false,
		pdf: { file: { path: 'Paper.pdf' } },
		app: {
			loadLocalStorage: (key: string) => storage.get(key) ?? null,
			saveLocalStorage: (key: string, value: unknown) => (value === null ? storage.delete(key) : storage.set(key, value))
		},
		hide: (test: HideTest) => {
			tests.push(test)
			return () => tests.splice(tests.indexOf(test), 1)
		}
	} as unknown as PdfViewContext
	const hides = (mark: Annotation | DrawingElement) => tests.some((test) => test(mark))
	const classes = () => [...el.classList].filter((name) => name.startsWith('oxidian-pdf-hide-'))
	return { ctx, storage, tests, hides, classes }
}

describe('the Show toggles', () => {
	test('a PDF shown hides what it remembers: its marks through the view, its layers by class', () => {
		const v = view({ 'oxidian-pdf-layers:Paper.pdf': ['ink', 'covers'] })
		const control = layerControl(v.ctx, [])
		control.pdfShown('Paper.pdf')
		expect([v.hides(stroke), v.hides(cover), v.hides(highlight)]).toEqual([true, true, false])
		expect(v.classes()).toEqual(['oxidian-pdf-hide-ink', 'oxidian-pdf-hide-covers'])
	})

	test('a toggle hides or shows its layer, gives the view one test for the layers hidden, and is remembered', () => {
		const v = view()
		const control = layerControl(v.ctx, [])
		control.pdfShown('Paper.pdf')
		control.setHidden(['highlights'])
		expect([v.hides(highlight), v.hides(stroke), v.tests.length]).toEqual([true, false, 1])
		expect(v.storage.get('oxidian-pdf-layers:Paper.pdf')).toEqual(['highlights'])
		control.setHidden([])
		expect([v.hides(highlight), v.tests.length, v.classes()]).toEqual([false, 0, []])
		expect(v.storage.has('oxidian-pdf-layers:Paper.pdf')).toBe(false)
		// (The display menu's items run this for the view `mount` registered: one per layer.)
		expect(layerTogglesExtension([]).displayMenu!.map((item) => item.id)).toEqual(['show-highlights', 'show-ink', 'show-covers', 'show-forms'])
	})

	test('picking a tool that draws on a hidden layer shows it again; other tools leave it hidden', () => {
		const v = view({ 'oxidian-pdf-layers:Paper.pdf': ['ink', 'highlights'] })
		const control = layerControl(v.ctx, ['pdf-snippets'])
		control.pdfShown('Paper.pdf')
		control.toolPicked('select')
		control.toolPicked('pdf-select-text')
		expect([v.hides(stroke), v.hides(highlight)]).toEqual([true, true])
		control.toolPicked('pdf-snippets')
		expect([v.hides(stroke), v.hides(highlight)]).toEqual([false, true])
		expect(v.storage.get('oxidian-pdf-layers:Paper.pdf')).toEqual(['highlights'])
		control.toolPicked('pdf-highlight')
		expect(v.hides(highlight)).toBe(false)
	})

	test('stopping shows everything again and leaves the view nothing to hide', () => {
		const v = view({ 'oxidian-pdf-layers:Paper.pdf': ['ink'] })
		const control = layerControl(v.ctx, [])
		control.pdfShown('Paper.pdf')
		control.stop()
		expect([v.tests.length, v.classes()]).toEqual([0, []])
		// (What the PDF remembers stays for the next time it's shown.)
		expect(v.storage.get('oxidian-pdf-layers:Paper.pdf')).toEqual(['ink'])
	})

	test('an embed’s editor keeps the view’s choices out: nothing is hidden there', () => {
		const v = view({ 'oxidian-pdf-layers:Paper.pdf': ['ink'] }, { embed: true })
		const cleanup = layerTogglesExtension([]).mount!(v.ctx)
		expect([v.tests.length, v.classes()]).toEqual([0, []])
		expect(cleanup).toBeUndefined()
	})
})

import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { doc } from '../../testing/obsidian-dom'
import { keptText } from './ocr/kept-text'

/*
	What the PDF feature registers when the plugin loads, on the real `registerPdf`: a part nobody registers does
	nothing, and its own tests, which register it themselves, can't notice.
*/

/** Svelte's runes, enough for the view's modules to load uncompiled: nothing here reads their state. */
const runes = {
	$state: Object.assign((value: unknown) => value, { raw: (value: unknown) => value }),
	$derived: Object.assign((value: unknown) => value, { by: () => undefined }),
	$effect: () => {}
}
const before = globalThis.document
beforeAll(() => void Object.assign(globalThis, runes, { document: doc }))
afterAll(() => {
	if (before) globalThis.document = before
	else delete (globalThis as { document?: Document }).document
	for (const rune of Object.keys(runes)) delete (globalThis as Record<string, unknown>)[rune]
})

/** Anything of Obsidian's a registration touches and this test doesn't: called or read it gives itself again, as a list it's empty. */
const anything: unknown = new Proxy(function () {}, {
	get: (_, key) => (key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? () => [].values() : typeof key === 'symbol' ? undefined : anything),
	apply: () => anything
})

/** An object with these parts, and `anything` for the rest. */
const withRest = (parts: object) => new Proxy(parts, { get: (target, key) => (key in target ? target[key as never] : anything) })

/** The PDF feature registered in a stand-in of the plugin: what hears a rename, and `undo`, as when the plugin unloads. */
async function registered() {
	const { registerPdf } = await import('./index')
	const heard: ((...args: unknown[]) => unknown)[] = []
	const undo: (() => void)[] = []
	const plugin = withRest({
		app: withRest({
			loadLocalStorage: () => 'vault',
			vault: withRest({ on: (event: string, listener: () => void) => void (event === 'rename' && heard.push(listener)) })
		}),
		settings: withRest({ data: { pdf: { enabled: true, copyFormats: '', pdfjsNoticed: '' } } }),
		register: (work: () => void) => void undo.push(work)
	})
	registerPdf(plugin as never, anything as never)
	return {
		heard,
		undo: () => {
			for (const work of undo.splice(0).reverse()) work()
		}
	}
}

test('recognised text follows its PDF: the part that hears of the vault’s files is registered', async () => {
	const { heard, undo } = await registered()
	const moved = spyOn(keptText, 'moved').mockResolvedValue()
	try {
		for (const listener of heard) listener({ path: 'New' }, 'Old')
		expect(moved.mock.calls).toEqual([['vault|Old', 'vault|New']])
	} finally {
		moved.mockRestore()
		undo()
	}
})

test('texts show their values outside the view too: embeds are given them, and pictures of pages what draws them', async () => {
	const { EmbedValues } = await import('./text-values/embeds')
	const { canPaintAnnotations } = await import('./tools/pdfjs-pages')
	const parts = await import('./embed/part')
	const given = spyOn(parts, 'setPdfPartService')
	const { undo } = await registered()
	try {
		expect(given.mock.calls[0][0]?.values).toBeInstanceOf(EmbedValues)
		expect(canPaintAnnotations()).toBe(true)
	} finally {
		undo()
		given.mockRestore()
	}
	expect(canPaintAnnotations()).toBe(false)
})

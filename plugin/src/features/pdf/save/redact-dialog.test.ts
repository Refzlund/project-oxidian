import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { obsidianStandIns } from '../../../testing/obsidian-stand-ins'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion } from '../core/companion'
import type { Companion } from '../core/types'
import type { PageText } from '../render/page-text'
import type * as Dialog from './redact-dialog.svelte'
import type { SaveContext, SaveStore } from './save-context'

/** The notices shown: their words, and how long they stay (0: until they're clicked away). */
const notices: [string, number | undefined][] = []
mock.module('obsidian', () => ({
	...obsidianStandIns,
	Notice: class {
		constructor(text: string, stay?: number) {
			notices.push([text, stay])
		}
	}
}))

let runes: CompiledRunes
let dialog: typeof Dialog

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['redact-dialog'])
	dialog = await runes.load<typeof Dialog>('redact-dialog')
})
afterAll(() => runes.remove())

/** One page reading `Secret 1234`, as PDF.js would give its text. */
const page: PageText = { text: 'Secret 1234\n', runs: [{ start: 0, end: 11, item: { str: 'Secret 1234', dir: 'ltr', width: 110, height: 10, transform: [10, 0, 0, 10, 100, 700], fontName: 'F1', hasEOL: true } }] }

/** A PDF pane over that page whose companion takes every change, with the look given as the settings'. */
function pane(redaction?: SaveContext['redaction']) {
	const store: SaveStore & { companion: Companion } = {
		companion: emptyCompanion(),
		readOnly: false,
		texts: null,
		flush: async () => {},
		change(edit) {
			this.companion = edit(this.companion)
			return true
		}
	}
	const ctx = { app: {}, pdfFile: {}, store, ...(redaction ? { redaction } : {}) } as unknown as SaveContext
	const model = new dialog.RedactDialogModel(ctx, () => {})
	// What the dialog has once the page is read and `1234` searched for.
	model.pages = [page]
	model.result = { matches: [{ page: 1, start: 7, end: 11 }] }
	return { store, model }
}

describe('Redact every match: how its boxes look', () => {
	test('it starts from the look new marks get, and marks the matches in it', async () => {
		const { store, model } = pane({ color: '#b22222', label: 'Number' })
		expect([model.color, model.label]).toEqual(['#b22222', 'Number'])
		await model.mark()
		expect(store.companion.annotations).toMatchObject([{ type: 'redaction', text: '1234', color: '#b22222', label: 'Number' }])
	})

	test('a colour and label chosen in the dialog are the marks’; an empty label leaves plain boxes', async () => {
		const { store, model } = pane({ color: '#000000', label: 'Redacted' })
		model.color = '#1e90ff'
		model.label = '  '
		await model.mark()
		const [mark] = store.companion.annotations
		expect(mark).toMatchObject({ type: 'redaction', color: '#1e90ff' })
		expect('label' in mark).toBe(false)
	})

	test('without a look given (no settings reach it), boxes are black and plain', async () => {
		const { store, model } = pane()
		await model.mark()
		expect(store.companion.annotations).toMatchObject([{ type: 'redaction', color: '#000000' }])
		expect('label' in store.companion.annotations[0]).toBe(false)
	})
})

test('Redact every match says what it did with marks made earlier', async () => {
	const { store, model } = pane({ color: '#000000', label: '' })
	const edges = [0, 9, 14, 19, 23, 28, 31, 34, 41, 48, 55, 110]
	;(store as { texts: unknown }).texts = { pages: async () => [page], placed: async () => ({ ...page, runs: [{ ...page.runs[0], edges }] }) }
	const old = { id: 'old', type: 'redaction', page: 1, map: 0, rects: [[167.5, 697.25, 212.5, 710.25]], text: '1234', label: 'Number' }
	store.companion = { ...store.companion, annotations: [old as never] }
	notices.length = 0
	await model.mark()
	expect(store.companion.annotations).toEqual([{ ...old, rects: [[131.5, 697.25, 212.5, 710.25]] } as never])
	expect(notices).toEqual([['1 mark made earlier now follows its words. Save a redacted copy to apply them.', undefined]])
	store.companion = { ...store.companion, annotations: [...store.companion.annotations, old as never] }
	await model.mark()
	expect(store.companion.annotations).toHaveLength(1)
	expect(notices.at(-1)).toEqual(['1 mark made earlier was taken away: its words have another.', undefined])
})

describe('Redact every match, while it marks', () => {
	/** The dialog whose page's letters are placed only when `go` is called. */
	const waiting = () => {
		const { store, model } = pane()
		let go = () => {}
		;(store as { texts: unknown }).texts = { pages: async () => [page], placed: () => new Promise((resolve) => (go = () => resolve(page))) }
		return { store, model, go: () => go() }
	}

	test('pressed twice, it marks once', async () => {
		const { store, model, go } = waiting()
		const both = [model.mark(), model.mark()]
		expect(model.blocked).toBe('Marking…')
		go()
		await Promise.all(both)
		expect(store.companion.annotations).toHaveLength(1)
		expect(model.marking).toBe(false)
	})

	test('closed meanwhile, or its PDF’s pages changed, it marks nothing', async () => {
		const closed = waiting()
		const marking = closed.model.mark()
		closed.model.dispose()
		closed.go()
		await marking
		const changed = waiting()
		const other = changed.model.mark()
		changed.store.companion = { ...changed.store.companion, header: { ...changed.store.companion.header, pageMap: 7 } }
		changed.go()
		await other
		expect([closed.store.companion.annotations, changed.store.companion.annotations]).toEqual([[], []])
		expect(changed.model.problem).toContain('pages changed meanwhile')
	})
})

describe('Redact every match: one undo step in the pane', () => {
	test('the marks go through the pane’s undo (`saveContext`’s `changeMarks`), and Ctrl+Z takes them all back', async () => {
		const { History } = await import('../../drawings/edit')
		const { saveContext } = await import('../view/save-wiring')
		const { store } = pane()
		const history = new History<string>()
		// The pane as `saveContext` sees it: its open PDF's store, and its editor's session taking steps.
		const view = {
			app: {},
			pdf: { file: {}, store },
			plugin: { settings: { data: { pdf: { redactColour: '#000000', redactLabel: '' } } } },
			session: { recordStep: (step: Parameters<typeof history.pushStep>[0]) => history.pushStep(step) },
			refused: () => {}
		} as unknown as Parameters<typeof saveContext>[0]
		const model = new dialog.RedactDialogModel(saveContext(view)!, () => {})
		model.pages = [page]
		model.result = { matches: [{ page: 1, start: 7, end: 11 }] }
		await model.mark()
		expect(store.companion.annotations.map((a) => a.type)).toEqual(['redaction'])
		expect(history.undo('ink')).toBe('ink')
		expect(store.companion.annotations).toEqual([])
	})
})

describe('Redact every match says what it can’t have seen', () => {
	const read = (text: string, recognised = false): PageText => ({ text, runs: [], ...(recognised ? { recognised: true } : {}) })
	/** The dialog over these pages. */
	function over(pages: PageText[]) {
		const { model, store } = pane()
		model.pages = pages
		return { model, store }
	}

	test('nothing on a PDF whose every page has text of its own', () => {
		expect(over([page, page]).model.unsure).toBeNull()
	})

	test('pages without text, which the search never saw, beside those whose words were recognised', () => {
		const half = over([read('Jane Doe', true), read('Jane Doe', true), read(''), read('  '), read(''), page]).model.unsure!
		expect(half).toContain('Pages 3–5 have no text, so they weren’t searched')
		expect(half).toContain('The text on pages 1–2 was recognised from a picture, so words may be misread or missing.')
		expect(half).toContain('Check those pages yourself.')
		expect(over([page, read('')]).model.unsure).toBe('Page 2 has no text, so it wasn’t searched: anything you see there isn’t marked. Check that page yourself.')
	})

	/** The dialog as it opens over `pages`, `jane` searched for, asking `mostlyPicture` of the pages. */
	async function opened(pages: PageText[], mostlyPicture: SaveContext['mostlyPicture']) {
		const ctx = { app: {}, pdfFile: {}, store: { companion: emptyCompanion(), readOnly: false, texts: { pages: async () => pages }, change: () => true }, mostlyPicture } as unknown as SaveContext
		const model = new dialog.RedactDialogModel(ctx, () => {})
		await model.load()
		model.search = { query: 'jane', mode: 'words', ignoreCase: true }
		await Bun.sleep(1)
		return model
	}

	test('scans with a little text of their own, such as a page number, are named too, and only they are looked at', async () => {
		const asked: number[] = []
		const model = await opened([read('1'), read('2'), page, read(''), read('Jane', true)], async (n) => (asked.push(n), n < 3))
		expect(asked).toEqual([1, 2, 3])
		expect(model.unsure).toContain('Pages 1–2 are mostly a picture, so only the text stored with it was searched: words you see in the picture may not be marked.')
		expect(model.unsure).not.toContain('Not every page')
		const one = await opened([page, read('2')], async (n) => n === 2)
		expect(one.unsure).toBe('Page 2 is mostly a picture, so only the text stored with it was searched: words you see in the picture may not be marked. Check that page yourself.')
		expect((await opened([page], async () => false)).unsure).toBeNull()
	})

	test('until every page was looked at, or when one couldn’t be, it says so, and looking stops with the dialog', async () => {
		const unchecked = 'Not every page has been checked for pictures, whose words can’t be searched.'
		let go = (_: boolean) => {}
		let asked = 0
		const model = await opened([page, page, page], () => (asked++, new Promise((resolve) => (go = resolve))))
		expect(model.unsure).toBe(unchecked)
		model.dispose()
		go(false)
		await Bun.sleep(1)
		expect(asked).toBe(1)

		const logged = spyOn(console, 'error').mockImplementation(() => {})
		const failing = await opened([page, read('2')], async (n) => (n === 1 ? Promise.reject(new Error('Broken page')) : true))
		expect(failing.unsure).toContain('Page 2 is mostly a picture')
		expect(failing.unsure).toContain(unchecked)
		expect(logged).toHaveBeenCalledTimes(1)
		logged.mockRestore()
	})

	test('the open PDF’s pages are what is asked', async () => {
		const { saveContext } = await import('../view/save-wiring')
		const pdf = { file: {}, store: pane().store, layer: { mostlyPicture: async (n: number) => n === 7 } }
		const ctx = saveContext({ app: {}, pdf, plugin: { settings: { data: { pdf: {} } } } } as unknown as Parameters<typeof saveContext>[0])!
		expect([await ctx.mostlyPicture!(7), await ctx.mostlyPicture!(8)]).toEqual([true, false])
	})

	test('the notice after marking says it too, and stays; without anything to say it is as before', async () => {
		notices.length = 0
		const sure = pane().model
		await sure.mark()
		const { model } = pane()
		model.pages = [page, read(''), read('Secret', true)]
		await model.mark()
		expect(notices).toEqual([
			['Marked 1 match for redaction. Save a redacted copy to apply them.', undefined],
			['Marked 1 match for redaction. Page 2 has no text, so it wasn’t searched: anything you see there isn’t marked. The text on page 3 was recognised from a picture, so words may be misread or missing. Check those pages yourself. Save a redacted copy to apply them.', 0]
		])
	})
})

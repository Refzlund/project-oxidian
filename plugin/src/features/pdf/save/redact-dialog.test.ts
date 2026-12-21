import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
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
	test('it starts from the look new marks get, and marks the matches in it', () => {
		const { store, model } = pane({ color: '#b22222', label: 'Number' })
		expect([model.color, model.label]).toEqual(['#b22222', 'Number'])
		model.mark()
		expect(store.companion.annotations).toMatchObject([{ type: 'redaction', text: '1234', color: '#b22222', label: 'Number' }])
	})

	test('a colour and label chosen in the dialog are the marks’; an empty label leaves plain boxes', () => {
		const { store, model } = pane({ color: '#000000', label: 'Redacted' })
		model.color = '#1e90ff'
		model.label = '  '
		model.mark()
		const [mark] = store.companion.annotations
		expect(mark).toMatchObject({ type: 'redaction', color: '#1e90ff' })
		expect('label' in mark).toBe(false)
	})

	test('without a look given (no settings reach it), boxes are black and plain', () => {
		const { store, model } = pane()
		model.mark()
		expect(store.companion.annotations).toMatchObject([{ type: 'redaction', color: '#000000' }])
		expect('label' in store.companion.annotations[0]).toBe(false)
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
		model.mark()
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

	test('the notice after marking says it too, and stays; without anything to say it is as before', () => {
		notices.length = 0
		const sure = pane().model
		sure.mark()
		const { model } = pane()
		model.pages = [page, read(''), read('Secret', true)]
		model.mark()
		expect(notices).toEqual([
			['Marked 1 match for redaction. Save a redacted copy to apply them.', undefined],
			['Marked 1 match for redaction. Page 2 has no text, so it wasn’t searched: anything you see there isn’t marked. The text on page 3 was recognised from a picture, so words may be misread or missing. Check those pages yourself. Save a redacted copy to apply them.', 0]
		])
	})
})

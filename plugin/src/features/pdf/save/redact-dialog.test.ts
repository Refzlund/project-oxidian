import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { emptyCompanion } from '../core/companion'
import type { Companion } from '../core/types'
import type { PageText } from '../render/page-text'
import type * as Dialog from './redact-dialog.svelte'
import type { SaveContext, SaveStore } from './save-context'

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

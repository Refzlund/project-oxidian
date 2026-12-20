import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import type { PdfControls as Controls, PdfControlActions, ReadOnlySource } from './controls.svelte'

/*
	The notice above a PDF's pages while its annotations can't be changed, and what a refused change says: it
	names the real cause. Notes that couldn't be downloaded aren't a
	PDF waiting for its new version, and telling someone their PDF is outdated may lead them to replace one
	that is fine. The controls are the real rune module; the store is a stand-in giving the cause.
*/

let runes: CompiledRunes
let PdfControls: typeof Controls

beforeAll(async () => {
	runes = await compileRunes(import.meta.dir, ['controls'])
	;({ PdfControls } = await runes.load<{ PdfControls: typeof Controls }>('controls'))
})
afterAll(() => runes.remove())

/** Controls whose `say` keeps what it was told in `said`. */
function controlsWith(store: ReadOnlySource | null) {
	const said: string[] = []
	const controls = new PdfControls({ say: (message: string) => void said.push(message) } as unknown as PdfControlActions)
	controls.store = store
	return { controls, said }
}

/** A store stand-in: read-only for `status`, missing notes or not; `retried` counts *Try again*. */
function storeWith(status: ReadOnlySource['status'], notesMissing: boolean, retry: () => Promise<void> = async () => {}) {
	const asked = { retried: 0 }
	const store = {
		status,
		notesMissing,
		retry: () => {
			asked.retried++
			return retry()
		}
	}
	return { store: store as unknown as ReadOnlySource, asked }
}

describe('the notice while annotations can’t be changed', () => {
	test('notes that couldn’t be downloaded: the notice names the notes and offers Try again, which asks the store again', () => {
		const { store, asked } = storeWith('waiting', true)
		const { controls } = controlsWith(store)
		expect(controls.readOnly?.text).toContain('notes holding this PDF’s annotations aren’t on this device')
		expect(controls.readOnly?.text).not.toContain('new version')
		expect(controls.readOnly?.retry).toBe(true)
		controls.retryNotes()
		expect(asked.retried).toBe(1)
	})

	test('a change refused then says why: the notes, not the PDF', () => {
		const { controls } = controlsWith(storeWith('waiting', true).store)
		expect(controls.refusal).toContain('notes holding them are on this device')
		expect(controls.refusal).not.toContain('new version')
	})

	test('a PDF the note has moved on from: the notice and a refused change say so, and nothing offers Try again', () => {
		const { controls } = controlsWith(storeWith('waiting', false).store)
		expect(controls.readOnly).toEqual({ text: expect.stringContaining('Waiting for the new version of this PDF'), retry: false })
		expect(controls.refusal).toContain('new version of this PDF')
	})

	test('annotations that can be changed, or no PDF open: no notice', () => {
		expect(controlsWith(storeWith('ready', false).store).controls.readOnly).toBeNull()
		expect(controlsWith(null).controls.readOnly).toBeNull()
	})

	test('a Try again that can’t ask is said', async () => {
		const { store } = storeWith('waiting', true, async () => {
			throw new Error('EPERM: operation not permitted')
		})
		const { controls, said } = controlsWith(store)
		controls.retryNotes()
		await new Promise((resolve) => setTimeout(resolve, 5))
		expect(said).toEqual([expect.stringContaining('EPERM')])
	})
})

/*
	A phone has no zoom label (pinch zooms; styles.css hides the zoom group there), so the zoom shows for a moment
	while it changes. The view sets the zoom on every move of the camera, a pan too, which must not show it.
*/
describe('the zoom while it changes', () => {
	test('a pan (the same zoom) shows nothing; a new zoom shows until a quiet moment passes', async () => {
		const { controls } = controlsWith(null)
		controls.zoomShownFor = 30
		controls.zoom = 1
		expect(controls.zoomChanging).toBe(false)
		controls.zoom = 1.25
		expect(controls.zoomChanging).toBe(true)
		expect(controls.zoom).toBe(1.25)
		await Bun.sleep(60)
		expect(controls.zoomChanging).toBe(false)
	})

	test('zooming on keeps it shown: the quiet moment counts from the last change', async () => {
		const { controls } = controlsWith(null)
		controls.zoomShownFor = 150
		controls.zoom = 2
		await Bun.sleep(100)
		controls.zoom = 2.5
		await Bun.sleep(100)
		expect(controls.zoomChanging).toBe(true)
		await Bun.sleep(150)
		expect(controls.zoomChanging).toBe(false)
	})

	test('the markup shows the zoom, as a percentage, while it changes', async () => {
		const markup = await Bun.file(join(import.meta.dir, 'PdfControls.svelte')).text()
		expect(markup).toContain("class={['oxidian-pdf-zoom-flash', { 'is-shown': controls.zoomChanging }]}")
		expect(markup).toContain('{Math.round(controls.zoom * 100)}%</span>')
	})
})

/*
	What only the view and the markup connect: the open PDF's store to the controls, a refused change to the
	controls' words, and the notice's button to *Try again*. Nothing can open a view here, so this reads their
	sources: it sees each connection is made, not that it works (the controls' tests above grade that).
*/
describe('what the view and the controls’ markup connect', () => {
	test('the view gives the controls the open PDF’s store, lets go of it on close, and says the controls’ words when a change is refused', async () => {
		const view = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
		expect(view).toContain('this.#controls.store = store')
		expect(view).toContain('if (this.#controls.store === store) this.#controls.store = null')
		const refused = view.slice(view.indexOf('\t#refused(): void {'))
		expect(refused.slice(0, refused.indexOf('\n\t}'))).toContain('new Notice(this.#controls.refusal)')
	})

	test('the notice shows the controls’ words, and its button is Try again', async () => {
		const markup = await Bun.file(join(import.meta.dir, 'PdfControls.svelte')).text()
		expect(markup).toContain('{controls.readOnly.text}')
		expect(markup).toMatch(/\{#if controls\.readOnly\.retry\}\s*<button type="button" onclick=\{\(\) => controls\.retryNotes\(\)\}>Try again<\/button>/)
	})
})

import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { PdfThemeMode } from '../../../settings/settings'
import { emptyCompanion } from '../core/companion'
import type { Companion } from '../core/types'
import { PageLook, type LookStore } from './page-look'

/*
	A PDF view's page look against a companion store and a device memory in memory: what a choice writes, what a
	refused one leaves, and when the pages are shown again. Then the view's own wiring to it, read from its source.
*/

/** A view as the look sees it: its note (none until `exists`), its memory, and what it did. */
function viewWith(options: { exists?: boolean; readOnly?: boolean; look?: string; memory?: PdfThemeMode } = {}) {
	const store = {
		exists: options.exists ?? false,
		readOnly: options.readOnly ?? false,
		companion: { ...emptyCompanion(), header: { ...emptyCompanion().header, ...(options.look ? { look: options.look } : {}) } } as Companion,
		change(edit: (c: Companion) => Companion) {
			if (this.readOnly) return false
			this.companion = edit(this.companion)
			return true
		}
	}
	let memory: { mode?: PdfThemeMode } | null = options.memory ? { mode: options.memory } : null
	const done: string[] = []
	let shown: PdfThemeMode | null = null
	const look = new PageLook({
		store: () => store as unknown as LookStore,
		origin: () => 'view',
		memory: () => memory,
		remember: (mode) => void (memory = { ...memory, mode }),
		settings: () => ({ darkMode: 'original', lightMode: 'original' }),
		dark: () => true,
		shown: () => shown,
		show: () => {
			shown = look.mode()
			done.push(`show ${shown}`)
		},
		refused: () => void done.push('refused')
	})
	shown = look.mode()
	return { look, store, memory: () => memory, done, setShown: (mode: PdfThemeMode) => void (shown = mode) }
}

describe("a PDF view's page look", () => {
	test('chosen with a note: kept in its header, not on this device, and shown', () => {
		const view = viewWith({ exists: true })
		expect(view.look.choose('sepia')).toBe(true)
		expect(view.store.companion.header.look).toBe('sepia')
		expect(view.memory()).toBeNull()
		expect(view.done).toEqual(['show sepia'])
	})

	test('chosen without a note: kept on this device until one is made', () => {
		const view = viewWith()
		view.look.choose('theme')
		expect(view.store.companion.header.look).toBeUndefined()
		expect(view.memory()?.mode).toBe('theme')
		expect(view.look.own()).toBe('theme')
	})

	test('refused by the note (read-only, a placeholder): said, nothing changes, nothing shown again', () => {
		const view = viewWith({ exists: true, readOnly: true, look: 'sepia' })
		expect(view.look.choose('theme')).toBe(false)
		expect(view.look.choose(null)).toBe(false)
		expect(view.store.companion.header.look).toBe('sepia')
		expect(view.look.mode()).toBe('sepia')
		expect(view.done).toEqual(['refused', 'refused'])
	})

	test("'Use the setting' drops the note's look and this device's", () => {
		const view = viewWith({ exists: true, look: 'theme', memory: 'sepia' })
		view.look.choose(null)
		expect(view.store.companion.header.look).toBeUndefined()
		expect(view.memory()?.mode).toBeUndefined()
		expect(view.look.mode()).toBe('original')
		expect(view.done).toEqual(['show original'])
	})

	test('follows a look another device chose: shown again only when it differs from what is shown', () => {
		const view = viewWith({ exists: true })
		view.look.follow()
		expect(view.done).toEqual([])
		view.store.companion = { ...view.store.companion, header: { ...view.store.companion.header, look: 'theme' } }
		view.look.follow()
		expect(view.done).toEqual(['show theme'])
	})
})

describe("the PDF view's wiring to its look", () => {
	/*
		`PdfEditor` can't be made in a test (PDF.js, Obsidian's workspace), so this reads its source: it sees each
		call the look depends on is there, not that it runs. What each does is graded above and in the store's tests.
	*/
	const editorSource = async () => {
		const source = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
		return source.slice(source.indexOf('export class PdfEditor '), source.indexOf('export class PdfView '))
	}

	test('the display menu chooses through the look, and shows its own and the setting', async () => {
		const editor = await editorSource()
		expect(editor).toContain('setMode: (mode) => void this.#look.choose(mode)')
		expect(editor).toContain('ownMode: () => this.#look.own()')
		expect(editor).toContain('settingMode: () => this.#look.setting()')
	})

	test("a change of the note from elsewhere, and the note's first reading, follow the look", async () => {
		const editor = await editorSource()
		const subscription = editor.slice(editor.indexOf('store.subscribe('), editor.indexOf('const unwatchStatus'))
		expect(subscription).toContain('this.#followLook(opened)')
		expect(editor).toMatch(/#followLook\(opened: OpenedPdf\): void \{\s*if \(this\.#opened\.current === opened\) this\.#look\.follow\(\)/)
		// (Once read: the layer was made before the note, so its look is known only then.)
		const shown = editor.indexOf('layer.setTextSelection(selectsText(this.#session.activeTool))')
		expect(shown).toBeGreaterThan(0)
		expect(editor.slice(shown, editor.indexOf('this.#layout()', shown))).toContain('this.#followLook(opened)')
	})

	test("the store is given this device's look and room for the first note it makes", async () => {
		const editor = await editorSource()
		const source = editor.slice(editor.indexOf('const source: CompanionSource = {'), editor.indexOf('CompanionStore.open('))
		expect(source).toContain('deviceChoices: () => ({ room: this.#memory?.roomToWrite, look: this.#memory?.mode })')
	})

	test("the pages are drawn in the look's mode, and the look keeps choices in this device's memory", async () => {
		const editor = await editorSource()
		expect(editor).toContain('mode: this.#mode(),')
		expect(editor).toMatch(/#mode\(\): PdfThemeMode \{\s*return this\.#look\.mode\(\)/)
		expect(editor).toContain('remember: (mode) => this.#set({ mode })')
		expect(editor).toMatch(/new PageLook\(\{[\s\S]*?refused: \(\) => this\.#refused\(\)\s*\}\)/)
	})
})

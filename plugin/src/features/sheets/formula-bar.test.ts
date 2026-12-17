import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileSvelte, type CompiledSvelte } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'

/*
	Showing and hiding the formula bar: this device's choice (`formula-bar.svelte.ts`), kept in Obsidian's local
	storage, read by the session (`formulaBarShown`) and followed by the real `FormulaBar.svelte`, compiled for bun
	with the session and mounted on happy-dom.

	→ GOTCHA: assert what an element is (`!!`, counts), never the element: bun prints a failing assertion's value,
	  and printing a happy-dom element walks its whole graph.
*/

useTestDom()
const { spreadsheetWith } = await import('./engine/workbook-fixture')
type Session = import('./session.svelte').SheetSession
type Choice = import('./formula-bar.svelte').FormulaBarChoice
type Store = import('./formula-bar.svelte').LocalStore

const doc = window.document as unknown as Document

let svelte: CompiledSvelte
let SheetSession: new (host: unknown) => Session
let FormulaBarChoice: new (store: Store) => Choice
let formulaBarOf: (store: Store) => Choice
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads, beyond what the maths editor's tests need.
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement, HTMLMediaElement: window.HTMLMediaElement })
	svelte = await compileSvelte(import.meta.dir, {
		components: ['FormulaBar', 'Assist', 'FormulaInput'],
		runes: ['session', 'markdown-cells', 'formula-bar']
	})
	SheetSession = (await svelte.load<{ SheetSession: typeof SheetSession }>('session')).SheetSession
	;({ FormulaBarChoice, formulaBarOf } = await svelte.load<{ FormulaBarChoice: typeof FormulaBarChoice; formulaBarOf: typeof formulaBarOf }>('formula-bar'))
})
afterAll(() => svelte.remove())

/** Obsidian's local storage as `App` keeps it: `null` removes a key. */
function storage(start: Record<string, unknown> = {}) {
	const kept = new Map(Object.entries(start))
	return {
		kept,
		loadLocalStorage: (key: string) => kept.get(key) ?? null,
		saveLocalStorage: (key: string, value: unknown) => void (value === null ? kept.delete(key) : kept.set(key, value))
	}
}

describe('this device’s choice', () => {
	test('shows by default, and nothing is stored while it shows', () => {
		const store = storage()
		expect(new FormulaBarChoice(store).shown).toBe(true)
		expect(store.kept.size).toBe(0)
	})

	test('hidden, it is remembered, and read back hidden by the next choice made from the same storage (mutant: not saved)', () => {
		const store = storage()
		new FormulaBarChoice(store).toggle()
		expect([...store.kept.values()]).toEqual([false])
		expect(new FormulaBarChoice(store).shown).toBe(false)
	})

	test('shown again, the stored key goes', () => {
		const store = storage()
		const choice = new FormulaBarChoice(store)
		choice.toggle()
		choice.toggle()
		expect(choice.shown).toBe(true)
		expect(store.kept.size).toBe(0)
	})

	test('one choice per vault, so every spreadsheet open follows it (mutant: a new choice each time)', () => {
		const store = storage()
		// (Two spreadsheets already open: the one not switched in follows, with nothing read again.)
		const first = formulaBarOf(store)
		const second = formulaBarOf(store)
		first.toggle()
		expect(second.shown).toBe(false)
		expect(formulaBarOf(storage()).shown).toBe(true)
	})
})

describe('the session', () => {
	/** A session on a small sheet, its host given this formula bar choice (none: the host has none). */
	const sessionWith = (formulaBar?: Choice) => {
		const session = new SheetSession({ openLink() {}, notify() {}, formulaBar })
		session.load(spreadsheetWith({ A1: '1', B1: '2' }), true)
		return session
	}

	test('a host without a choice always shows the bar', () => {
		expect(sessionWith().formulaBarShown).toBe(true)
	})

	test('follows the choice (mutant: the choice not read)', () => {
		const choice = new FormulaBarChoice(storage())
		const session = sessionWith(choice)
		expect(session.formulaBarShown).toBe(true)
		choice.toggle()
		expect(session.formulaBarShown).toBe(false)
	})

	test('hidden, it shows while the typing is in it: a formula picking cells on another tab is typed there (mutant: hidden all the same)', () => {
		const choice = new FormulaBarChoice(storage({ 'oxidian-sheet-formula-bar': false }))
		const session = sessionWith(choice)
		session.startEdit({ text: '=' })
		expect(session.formulaBarShown).toBe(false)
		session.editIn('bar')
		expect(session.formulaBarShown).toBe(true)
		session.commitEdit(null)
		expect(session.formulaBarShown).toBe(false)
	})
})

describe('the formula bar drawn', () => {
	test('is there while shown, and only its room while hidden, following a change at once (mutant: drawn whatever the choice)', () => {
		const choice = new FormulaBarChoice(storage())
		const session = new SheetSession({ openLink() {}, notify() {}, formulaBar: choice })
		session.load(spreadsheetWith({ A1: '1' }), true)
		// (The grid's input as far as the bar uses it while nothing is typed: `cell-editor.test.ts` has the typing.)
		const input = { session, view: { session }, assist: {}, useEditor: () => () => {} }
		const page = doc.createElement('div')
		doc.body.appendChild(page)
		const unmount = svelte.mount('FormulaBar', page, { input })
		const drawn = () => ({ bar: page.querySelectorAll('.oxidian-sheet-formula').length, nameBox: page.querySelectorAll('.oxidian-sheet-name-box').length, gap: page.querySelectorAll('.oxidian-sheet-formula-gap').length })
		expect(drawn()).toEqual({ bar: 1, nameBox: 1, gap: 0 })
		choice.toggle()
		svelte.flush()
		expect(drawn()).toEqual({ bar: 0, nameBox: 0, gap: 1 })
		choice.toggle()
		svelte.flush()
		expect(drawn()).toEqual({ bar: 1, nameBox: 1, gap: 0 })
		unmount()
		page.remove()
	})

	test('hidden, it is drawn while the typing moves into it, and goes again when the typing ends (mutant: the component reads the stored choice)', () => {
		const choice = new FormulaBarChoice(storage({ 'oxidian-sheet-formula-bar': false }))
		const session = new SheetSession({ openLink() {}, notify() {}, formulaBar: choice })
		session.load(spreadsheetWith({ A1: '1' }), true)
		const input = { session, view: { session }, assist: { suggestions: [], links: [], braces: [], entries: [] }, useEditor: () => () => {}, onEditorKeyDown() {} }
		const page = doc.createElement('div')
		doc.body.appendChild(page)
		const unmount = svelte.mount('FormulaBar', page, { input })
		const field = () => page.querySelectorAll('.oxidian-sheet-formula-field').length
		expect(field()).toBe(0)
		session.startEdit({ text: '=' })
		session.editIn('bar')
		svelte.flush()
		expect(field()).toBe(1)
		session.commitEdit(null)
		svelte.flush()
		expect(field()).toBe(0)
		unmount()
		page.remove()
	})
})

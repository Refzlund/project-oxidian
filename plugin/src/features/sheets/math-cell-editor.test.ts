import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	The cell editor's maths field as `MathCellEditor.svelte` puts it on the page: the real component,
	compiled for bun and mounted on happy-dom. Every decision is `math-cell.ts`'s (`math-cell.test.ts`);
	this is the component's wiring of it, the maths palette's part above all (`cellPalette`).
*/

useTestDom()
const { paletteBarClass } = await import('../maths-editor/palette/palette-css')
const { paletteGroups } = await import('../maths-editor/palette/palette-items')
const { runtime } = await import('../maths-editor/test-editor')
type PaletteItem = import('../maths-editor/palette/palette-items').PaletteItem
type Field = import('../maths-editor/test-editor').Field

/** What the component takes. */
type Props = {
	session: unknown
	maths: unknown
	label: string
	oncommit: (then: string) => void
}

let component: CompiledComponent<Props>
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads (`init_operations`), beyond what the
	// maths editor's tests need (`useTestDom`).
	Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
	component = await compileComponent<Props>(import.meta.dir, 'MathCellEditor')
})
afterAll(() => component.remove())

/** The maths editor as started, its palette on with a stand-in popover (Svelte's isn't drawn here). */
const maths = {
	runtime,
	mathsKeyboard: () => false,
	palette: {
		runtime,
		enabled: () => true,
		onSettingsChange: () => () => {},
		openPopover: (_target: HTMLElement, _pick: (item: PaletteItem) => void) => () => {}
	}
}

/** The fraction, as the palette gives it. */
const fraction = paletteGroups.flatMap((group) => group.items).find((item) => item.name === 'Fraction')!

/**
 * The component mounted on a sheet's element (inside a note's editor, when `inNote`), for an edit of a cell
 * holding `text`, started by the palette pick `pick` (or none), and what the session was told.
 */
async function mounted(text: string, pick: string | null, inNote = false) {
	const doc = window.document as unknown as Document
	const page = doc.createElement('div')
	if (inNote) page.className = 'cm-editor'
	const sheet = doc.createElement('div')
	sheet.className = 'oxidian-sheet'
	const editor = doc.createElement('div')
	page.appendChild(sheet)
	sheet.appendChild(editor)
	doc.body.appendChild(page)
	const told = { picksTaken: 0, updates: [] as string[] }
	const session = {
		editing: { text },
		hasFocus: () => true,
		takePick: () => {
			told.picksTaken++
			return pick
		},
		updateEdit: (input: string) => told.updates.push(input),
		cancelEdit: () => {},
		commitEdit: () => {}
	}
	const unmount = component.mount(editor, { session, maths, label: 'Edit A1', oncommit: () => {} })
	const field = () => editor.querySelector<Field>('math-field')
	// Until the field has mounted and told its first change (MathLive's `input`, from a timer), or a while.
	const mountedAt = { done: false }
	field()?.addEventListener('mount', () => (mountedAt.done = true), { once: true })
	for (let wait = 0; wait < 100 && (!mountedAt.done || (pick !== null && told.updates.length === 0)); wait++) await settle()
	const bar = () => sheet.querySelector<HTMLElement>(`:scope > .${paletteBarClass}`)
	return { page, sheet, field, bar, told, unmount }
}

describe('MathCellEditor.svelte', () => {
	test('puts the cell’s field on the page, labelled, holding the cell’s formula', async () => {
		const { page, field, unmount } = await mounted('$x+1$', null)
		expect(field()?.getValue('latex')).toBe('x+1')
		expect(field()?.getAttribute('aria-label')).toBe('Edit A1')
		unmount()
		expect(field()).toBeNull()
		page.remove()
	})

	test('the palette’s button stands on the sheet while the cell is edited, and goes with the edit', async () => {
		const { page, bar, unmount } = await mounted('$x$', null)
		expect(bar()?.classList.contains('is-hidden')).toBe(false)
		unmount()
		expect(bar()).toBeNull()
		page.remove()
	})

	test('the pick that started the edit is taken once and put into the field, its first box selected', async () => {
		const { page, field, told, unmount } = await mounted('', fraction.latex)
		expect(told.picksTaken).toBe(1)
		expect(field()?.getValue('latex')).toBe('\\frac{\\placeholder{}}{\\placeholder{}}')
		expect(field()?.selectionIsCollapsed).toBe(false)
		// Passed on as the cell's input, as typing is.
		expect(told.updates.at(-1)).toBe('$\\frac{}{}$')
		unmount()
		page.remove()
	})

	test('in a note’s editor, no button of its own (the note’s serves it), but the pick still goes in', async () => {
		const { page, field, bar, unmount } = await mounted('$x$', fraction.latex, true)
		expect(bar()).toBeNull()
		expect(field()?.getValue('latex')).toBe('x\\frac{\\placeholder{}}{\\placeholder{}}')
		unmount()
		page.remove()
	})
})

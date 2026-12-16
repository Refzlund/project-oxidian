import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	The LaTeX entry dropdown on real fields (`latex-dropdown.ts`): MathLive's browser build on happy-dom, the
	keys sent to a field's keyboard sink as a browser sends them. What it offers is `latex-suggest.test.ts`'s.
	→ NOTE: assertions read what an element is (its text, a class), never the element itself: bun printing a
	  failing assertion's happy-dom element hangs the run.
*/

useTestDom()
const { body, editor, fieldsOf, hostsOf, keyInField, looseField, pressInField, runtime, typeInField, typeInNote } = await import('./test-editor')
const { latexSuggest, latexSuggestClass } = await import('./latex-dropdown')
const { latexCommands } = await import('./latex-commands')
const { functionsStartingWith } = await import('../sheets/engine/functions/registry')
const { openField } = await import('./field-widget')
const { writtenLatex } = await import('./latex-edit')
const { escapeLeavesField } = await import('./escape-leaves-field')
const { mathCellField } = await import('../sheets/math-cell')
type Field = import('./test-editor').Field

// Every field these tests make has the dropdown, as every field of the plugin's has (`index.ts`).
let stop = runtime.configureField(latexSuggest({ runtime, functions: functionsStartingWith }))
afterAll(() => stop())

/** The fields a test made, taken off the page after it (and with them, an open dropdown). */
const made: Field[] = []
afterEach(() => {
	for (const field of made.splice(0)) field.remove()
	for (const left of window.document.body.querySelectorAll(`.${latexSuggestClass}`)) left.remove()
})

/** A field on the page, focused, holding `latex`, its caret at the end. */
async function focusedField(latex = '') {
	const field = await looseField()
	made.push(field)
	field.setValue(latex)
	field.focus()
	field.position = field.lastOffset
	return field
}

/** The dropdown on the page, if one is open. */
const dropdown = () => window.document.body.querySelector(`.${latexSuggestClass}`) as unknown as HTMLElement | null
/** Its rows' titles, notes and kinds. */
const rows = () => [...(dropdown()?.querySelectorAll('.suggestion-item') ?? [])].map((row) => row as unknown as HTMLElement)
const titles = () => rows().map((row) => row.querySelector('.suggestion-title')?.textContent)
/** The index of the row chosen. */
const chosen = () => rows().findIndex((row) => row.classList.contains('is-selected'))
/** What the field holds up to its caret, LaTeX entry included. */
const upToCaret = (field: Field) => field.getValue(0, field.position, 'latex')

describe('opening', () => {
	test('`\\` and a letter open it, drawn as Obsidian’s suggester; MathLive’s own popover stays off', async () => {
		const field = await focusedField('1+')
		await typeInField(field, '\\fr')
		expect(field.mode).toBe('latex')
		expect(field.popoverPolicy).toBe('off')
		const element = dropdown()!
		expect(element.classList.contains('suggestion-container')).toBe(true)
		expect(!!element.querySelector(':scope > .suggestion[role=listbox]')).toBe(true)
		const [first] = rows()
		expect(first.className).toBe('suggestion-item mod-complex is-selected')
		expect([first.querySelector('.suggestion-title')?.textContent, first.querySelector('.suggestion-note')?.textContent, first.querySelector('.suggestion-aux .suggestion-flair')?.textContent]).toEqual([
			'Fraction',
			'\\frac',
			'Structure'
		])
		// Its picture is the fraction drawn, its boxes visible.
		expect(first.querySelectorAll('.suggestion-icon .oxidian-maths-box').length).toBe(2)
		// (MathLive's popover is a `#mathlive-suggestion-popover` on the page when it shows.)
		expect(window.document.querySelector('#mathlive-suggestion-popover.is-visible')?.id ?? null).toBeNull()
	})

	test('a bare `\\` opens nothing; Ctrl+Space opens it there with every command', async () => {
		const field = await focusedField()
		await typeInField(field, '\\')
		expect(!!dropdown()).toBe(false)
		pressInField(field, ' ', { ctrlKey: true })
		expect(titles()[0]).toBe(latexCommands[0].name)
		expect(rows().length).toBe(100)
	})

	test('the rows follow the caret in the entry: back over a letter, they are for the letters before it', async () => {
		const field = await focusedField()
		await typeInField(field, '\\al')
		expect(titles()[0]).toBe('Alpha')
		await keyInField(field, 'ArrowLeft')
		expect([field.mode, upToCaret(field), titles()[0]]).toEqual(['latex', '\\a', 'Inverse sine'])
	})

	test('typing narrows it; letters matching nothing close it, and it opens again for letters that match', async () => {
		const field = await focusedField()
		await typeInField(field, '\\f')
		const all = rows().length
		await typeInField(field, 'ra')
		expect(titles()[0]).toBe('Fraction')
		expect(rows().length).toBeLessThan(all)
		await typeInField(field, 'qq')
		expect(!!dropdown()).toBe(false)
		await keyInField(field, 'Backspace')
		await keyInField(field, 'Backspace')
		await settle()
		expect(titles()[0]).toBe('Fraction')
	})

	test('Ctrl+Space outside LaTeX entry starts one and lists the first 100; Escape takes the entry away, its `\\` and what was typed after it', async () => {
		const field = await focusedField('1+')
		pressInField(field, ' ', { ctrlKey: true })
		expect([field.mode, upToCaret(field), titles().length]).toEqual(['latex', '1+\\', 100])
		await typeInField(field, 'al')
		expect(titles()[0]).toBe('Alpha')
		pressInField(field, 'Escape')
		await settle()
		expect([field.mode, field.getValue('latex'), !!dropdown()]).toEqual(['math', '1+', false])
	})
})

describe('choosing and picking', () => {
	test('the arrows move the choice (round), and Enter picks it: the typed letters go, the maths goes in, its first box chosen', async () => {
		const field = await focusedField('1+')
		await typeInField(field, '\\fr')
		pressInField(field, 'ArrowDown')
		expect(chosen()).toBe(1)
		pressInField(field, 'ArrowUp')
		pressInField(field, 'ArrowUp')
		expect(chosen()).toBe(rows().length - 1)
		pressInField(field, 'ArrowDown')
		expect([chosen(), titles()[chosen()]]).toEqual([0, 'Fraction'])
		pressInField(field, 'Enter')
		await settle()
		expect([field.mode, field.getValue('latex'), !!dropdown()]).toEqual(['math', '1+\\frac{\\placeholder{}}{\\placeholder{}}', false])
		// The first box is chosen: what is typed next fills it.
		await typeInField(field, '3')
		expect(field.getValue('latex')).toBe('1+\\frac{3}{\\placeholder{}}')
	})

	test('Tab picks too; so does a click on a row, the focus kept in the field', async () => {
		const field = await focusedField()
		await typeInField(field, '\\sq')
		pressInField(field, 'Tab')
		await settle()
		expect(field.getValue('latex')).toBe('\\sqrt{\\placeholder{}}')

		const other = await focusedField()
		await typeInField(other, '\\alph')
		const row = rows()[0]
		const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
		row.dispatchEvent(press as unknown as Event)
		// (Kept: MathLive ends the entry as soon as its focus leaves the field.)
		expect(press.defaultPrevented).toBe(true)
		row.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)
		await settle()
		expect(other.getValue('latex')).toBe('\\alpha')
	})

	test('a function picks with a box for each argument it needs', async () => {
		const field = await focusedField()
		await typeInField(field, '\\solv')
		expect(titles()[0]).toMatch(/^SOLVE\(/)
		pressInField(field, 'Enter')
		await settle()
		expect(writtenLatex(field.getValue('latex'), false)).toBe('\\operatorname{SOLVE}\\left({},{}\\right)')
	})

	test('a letter style continues the entry: the letters typed next, and MathLive’s own Enter, give the styled letters', async () => {
		const field = await focusedField()
		await typeInField(field, '\\mathfr')
		expect(titles()[0]).toBe('Fraktur letters')
		pressInField(field, 'Enter')
		await settle()
		expect([field.mode, upToCaret(field), !!dropdown()]).toEqual(['latex', '\\mathfrak{', false])
		await typeInField(field, 'g}')
		await keyInField(field, 'Enter')
		await settle()
		const written = writtenLatex(field.getValue('latex'), false)
		expect([field.mode, written, runtime.carries(written)]).toEqual(['math', '\\mathfrak{g}', true])
	})
})

describe('closing', () => {
	test('Escape closes it, the entry left as typed; typing on doesn’t open it again, Ctrl+Space does', async () => {
		const field = await focusedField()
		await typeInField(field, '\\fr')
		pressInField(field, 'Escape')
		expect([!!dropdown(), field.mode, upToCaret(field)]).toEqual([false, 'latex', '\\fr'])
		await typeInField(field, 'a')
		expect(!!dropdown()).toBe(false)
		pressInField(field, ' ', { ctrlKey: true })
		expect(titles()[0]).toBe('Fraction')
	})

	test('the entry ending (Space, MathLive’s), or the focus leaving the field, closes it', async () => {
		const field = await focusedField()
		await typeInField(field, '\\alpha')
		expect(!!dropdown()).toBe(true)
		await typeInField(field, ' ')
		await settle()
		expect([field.mode, !!dropdown()]).toEqual(['math', false])

		await typeInField(field, '\\be')
		expect(!!dropdown()).toBe(true)
		field.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, composed: true }) as unknown as Event)
		expect(!!dropdown()).toBe(false)
	})

	test('the field taken off the page with it open closes it, with no `focusout` (MathLive sends none in the 60 ms after `focus()`)', async () => {
		const field = await focusedField()
		await typeInField(field, '\\fr')
		expect(!!dropdown()).toBe(true)
		let focusouts = 0
		field.addEventListener('focusout', () => focusouts++)
		field.remove()
		await settle()
		// (Premise: nothing told the dropdown the focus left.)
		expect([focusouts, !!dropdown()]).toEqual([0, false])
	})

	test('Ctrl+Space over a selection starts the entry after it: Escape gives back exactly what was there', async () => {
		const field = await focusedField('1+x^2')
		field.executeCommand('selectAll')
		// (Premise: the maths is selected, which a typed `\` would replace.)
		expect(field.selectionIsCollapsed).toBe(false)
		pressInField(field, ' ', { ctrlKey: true })
		expect(!!dropdown()).toBe(true)
		pressInField(field, 'Escape')
		await settle()
		expect([!!dropdown(), field.mode, field.getValue('latex')]).toEqual([false, 'math', '1+x^2'])
	})

	test('once the entry Ctrl+Space started has ended, Escape in a later entry leaves that one as typed', async () => {
		const field = await focusedField('1+')
		pressInField(field, ' ', { ctrlKey: true })
		await typeInField(field, 'alpha ')
		await settle()
		expect(field.mode).toBe('math')
		await typeInField(field, '\\be')
		expect(!!dropdown()).toBe(true)
		pressInField(field, 'Escape')
		expect([!!dropdown(), field.mode, upToCaret(field).endsWith('\\be')]).toEqual([false, 'latex', true])
	})
})

describe('drawing the rows', () => {
	test('a row’s picture is drawn once, not again at each caret move (every move draws the rows)', async () => {
		const drawn: string[] = []
		const counting = {
			renderStatic: (doc: Document, latex: string, display: boolean) => {
				drawn.push(latex)
				return runtime.renderStatic(doc, latex, display)
			}
		}
		// This test's fields get a dropdown of their own, which counts its drawings.
		stop()
		const stopCounting = runtime.configureField(latexSuggest({ runtime: counting, functions: functionsStartingWith }))
		try {
			const field = await focusedField()
			await typeInField(field, '\\a')
			const first = drawn.length
			const forA = titles().join()
			expect([first > 0, new Set(drawn).size === first, rows().length >= first]).toEqual([true, true, true])
			await typeInField(field, 'l')
			const forAl = titles().join()
			pressInField(field, 'ArrowLeft')
			await settle()
			// (Premise: the rows were drawn again, for `\al`, then for `\a` once more.)
			expect([forAl !== forA, titles().join() === forA]).toEqual([true, true])
			expect(drawn.length).toBe(first)
		} finally {
			stopCounting()
			stop = runtime.configureField(latexSuggest({ runtime, functions: functionsStartingWith }))
		}
	})
})

describe('in a note', () => {
	test('Enter picks there, not MathLive’s Enter (which writes the letters as typed), and the note gets the maths', async () => {
		const view = editor('Area $x$ |')
		openField(hostsOf(view)[0], 'end')
		const [field] = fieldsOf(view)
		await typeInField(field, '+\\frac')
		expect(titles()[0]).toBe('Fraction')
		pressInField(field, 'Enter')
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+\\frac{}{}$ ')
		expect(fieldsOf(view).length).toBe(1)
		view.destroy()
	})

	// The owner's: `\do` typed, then Backspace, showed an older state of the field (`=`, the caret before it),
	// the entry gone. MathLive reports each letter of an entry with no `data` (its `inputType` in its place),
	// which read as a conversion, and Backspace after a conversion undoes it.
	test('Backspace in the entry takes its last letter, the list following, in a new formula and one already there; past `\\` the entry ends', async () => {
		for (const start of ['new', 'there'] as const) {
			const view = editor(start === 'new' ? 'Area |' : 'Area $x=$| now')
			if (start === 'new') {
				typeInNote(view, '$')
				typeInNote(view, '$')
			} else openField(hostsOf(view)[0], 'end')
			const before = start === 'new' ? '' : 'x='
			const [field] = fieldsOf(view)
			await typeInField(field, '\\do')
			expect(titles()[0]).toBe('Arrow down')
			await keyInField(field, 'Backspace')
			expect([field.mode, upToCaret(field), titles()[0]]).toEqual(['latex', `${before}\\d`, 'Fraction, full size'])
			await keyInField(field, 'Backspace')
			expect([field.mode, upToCaret(field)]).toEqual(['latex', `${before}\\`])
			await keyInField(field, 'Backspace')
			expect([field.mode, upToCaret(field), !!dropdown()]).toEqual(['math', before, false])
			// Nothing was written while the entry was typed and taken back, and the field is still the one open.
			expect([view.state.doc.toString(), fieldsOf(view)[0] === field]).toEqual([start === 'new' ? 'Area ${}$' : 'Area $x=$ now', true])
			view.destroy()
		}
	})

	test('Delete in the entry takes the letter after the caret; in a new formula, neither key removes it while the entry is open', async () => {
		const view = editor('Area |')
		typeInNote(view, '$')
		typeInNote(view, '$')
		const [field] = fieldsOf(view)
		await typeInField(field, '\\do')
		await keyInField(field, 'ArrowLeft')
		/** The whole entry, the caret anywhere in it (MathLive's last offset is just after the entry). */
		const entry = () => field.getValue(0, field.lastOffset - 1, 'latex')
		expect([upToCaret(field), entry()]).toEqual(['\\d', '\\do'])
		await keyInField(field, 'Delete')
		expect([field.mode, upToCaret(field), entry(), titles()[0]]).toEqual(['latex', '\\d', '\\d', 'Fraction, full size'])
		expect(view.state.doc.toString()).toBe('Area ${}$')
		// (Past `\`, the new formula empty: Backspace removes it, as in any empty field.)
		await keyInField(field, 'Backspace')
		await keyInField(field, 'Backspace')
		expect(field.mode).toBe('math')
		await keyInField(field, 'Backspace')
		expect(view.state.doc.toString()).toBe('Area ')
		view.destroy()
	})

	test('a root of any degree picked into an open field keeps the field: its empty degree is written as a box', async () => {
		const view = editor('Area $x$ |')
		openField(hostsOf(view)[0], 'end')
		const [field] = fieldsOf(view)
		await typeInField(field, '+\\sqrt')
		const degree = titles().indexOf('Root of any degree')
		for (let i = 0; i < degree; i++) pressInField(field, 'ArrowDown')
		pressInField(field, 'Enter')
		await settle()
		expect(view.state.doc.toString()).toBe('Area $x+\\sqrt[{}]{}$ ')
		expect(fieldsOf(view).length).toBe(1)
		view.destroy()
	})
})

describe('a key the list takes is its alone', () => {
	/** A sheet cell's maths field (`sheets/math-cell.ts`) holding `latex`, on the page, and what it told the cell. */
	async function cellField(latex: string) {
		const told = { commits: [] as string[], cancels: 0 }
		const field = mathCellField({ runtime, mathsKeyboard: () => false }, window.document as unknown as Document, latex, {
			update: () => {},
			commit: (then) => told.commits.push(then),
			cancel: () => told.cancels++,
			blur: () => {}
		}) as Field
		body().appendChild(field)
		made.push(field)
		await settle()
		return { field, told }
	}

	test('in a sheet cell’s field, Enter picks without committing the cell; Escape closes the list without dropping the edit', async () => {
		const { field, told } = await cellField('x')
		await typeInField(field, '+\\fr')
		pressInField(field, 'Enter')
		await settle()
		expect([field.getValue('latex').includes('\\frac'), told.commits.length]).toEqual([true, 0])
		pressInField(field, ' ', { ctrlKey: true })
		expect(!!dropdown()).toBe(true)
		pressInField(field, 'Escape')
		await settle()
		expect([!!dropdown(), field.mode, told.cancels, told.commits.length]).toEqual([false, 'math', 0, 0])
		// (The cell's own Enter, once the list is closed: what the first check would have seen.)
		await keyInField(field, 'Enter')
		expect(told.commits).toEqual(['enter'])
	})

	test('where Escape leaves a field (a drawing’s text), Escape with the list open closes the list alone', async () => {
		const view = editor('Area $x$ |', { before: [escapeLeavesField.of(true)] })
		openField(hostsOf(view)[0], 'end')
		const [field] = fieldsOf(view)
		pressInField(field, ' ', { ctrlKey: true })
		expect(!!dropdown()).toBe(true)
		pressInField(field, 'Escape')
		await settle()
		expect([!!dropdown(), fieldsOf(view).length, field.hasFocus(), upToCaret(field)]).toEqual([false, 1, true, 'x'])
		// (With no list open, the same Escape does leave the field: what the first one would have done.)
		pressInField(field, 'Escape')
		await settle()
		expect(field.hasFocus()).toBe(false)
		view.destroy()
	})
})

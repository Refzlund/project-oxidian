import { describe, expect, test } from 'bun:test'
import { useTestDom, window } from './test-dom'

/*
	What the LaTeX entry dropdown offers and what its keys do (`latex-suggest.ts`), with the real command
	catalogue and the spreadsheet functions' registry. The dropdown itself is `latex-dropdown.test.ts`.
*/

useTestDom()
const { dropdownKey, functionTemplate, latexQuery, latexSuggestions, previewBoxClass, previewOf } = await import('./latex-suggest')
const { latexCommands } = await import('./latex-commands')
const { functionsStartingWith } = await import('../sheets/engine/functions/registry')
const { looseField, runtime } = await import('./test-editor')
const { writtenLatex } = await import('./latex-edit')
type FunctionHint = import('../sheets/engine/functions/registry').FunctionHint

/** The rows' titles for what is typed after `\`, as the dropdown asks for them. */
const titles = (query: string, limit?: number) => latexSuggestions(query, functionsStartingWith(query), limit).map((row) => row.title)

describe('the command being typed', () => {
	test('is the letters after the backslash just before the caret', () => {
		expect(latexQuery('1+\\fr')).toBe('fr')
		expect(latexQuery('\\')).toBe('')
		expect(latexQuery('x\\alpha+\\Ga')).toBe('Ga')
		// Not a command's letters: none.
		expect(latexQuery('1+fr')).toBeNull()
		expect(latexQuery('\\{')).toBeNull()
		expect(latexQuery('\\fr2')).toBeNull()
	})
})

describe('the rows', () => {
	test('`\\fr` offers the fraction first, then Fraktur letters, by a word of their name', () => {
		const rows = titles('fr')
		expect(rows[0]).toBe('Fraction')
		expect(rows).toContain('Fraktur letters')
		expect(rows.indexOf('Fraktur letters')).toBeGreaterThan(rows.indexOf('Fraction'))
	})

	test('the command itself comes first, then commands starting with it, then the same in another case', () => {
		expect(latexSuggestions('le', []).slice(0, 3).map((row) => row.note)).toEqual(['\\le', '\\leq', '\\leftarrow'])
		expect(titles('Ga')[0]).toBe('Capital gamma')
		expect(titles('ga')[0]).toBe('Gamma')
		// `\f`: the coordinator's four, as named.
		expect(titles('f')).toEqual(expect.arrayContaining(['Fraction', 'Flat', 'Fraktur letters', 'For all']))
	})

	test('a row has a title, its command muted under it, its kind on the right, and a picture with visible boxes', () => {
		const [fraction] = latexSuggestions('frac', [])
		expect(fraction).toEqual({
			title: 'Fraction',
			note: '\\frac',
			aux: 'Structure',
			template: '\\frac{#?}{#?}',
			preview: `\\frac{\\class{${previewBoxClass}}{\\square}}{\\class{${previewBoxClass}}{\\square}}`,
			continues: false
		})
		// Drawn, each box is a box (an empty one draws as nothing).
		const drawn = runtime.renderStatic(window.document as unknown as Document, fraction.preview, false)
		expect(drawn.querySelectorAll(`.${previewBoxClass}`).length).toBe(2)
		expect(drawn.textContent).toContain('□')
		// An environment shows how it is written.
		expect(latexSuggestions('pmatrix', [])[0].note).toBe('\\begin{pmatrix}')
	})

	test('the spreadsheet functions starting with what is typed come after the commands starting with it, as in a formula', () => {
		const rows = latexSuggestions('so', functionsStartingWith('so'))
		const solve = rows.find((row) => row.title.startsWith('SOLVE('))!
		expect(solve.aux).toBe('Math')
		expect(solve.preview).toBe('\\operatorname{SOLVE}')
		expect(solve.template).toBe('\\operatorname{SOLVE}\\left(#?,#?\\right)')
		// After every command whose own name starts with the letters (`\int`), before a word of a name.
		const inRows = latexSuggestions('int', functionsStartingWith('int'))
		const firstFunction = inRows.findIndex((row) => row.template.startsWith('\\operatorname{'))
		expect(inRows[0].title).toBe('Integral')
		expect(inRows.slice(firstFunction).some((row) => row.aux === 'Operator')).toBe(true)
	})

	test('a function a command writes the same is offered once, as the command', () => {
		const rows = latexSuggestions('sin', functionsStartingWith('sin'))
		expect(rows.filter((row) => row.title === 'Sine' || row.title.startsWith('SIN(')).map((row) => row.title)).toEqual(['Sine'])
	})

	test('nothing typed lists every command, then the functions; never more rows than the limit', () => {
		const rows = titles('', 1000)
		expect(rows.slice(0, latexCommands.length)).toEqual(latexCommands.map((entry) => entry.name))
		expect(rows.length).toBeGreaterThan(latexCommands.length)
		expect(titles('').length).toBe(100)
		expect(titles('qqqq')).toEqual([])
	})

	test('a function inserts a box for each argument it needs; its optional ones are typed after', () => {
		const hint = (signature: string): FunctionHint => ({ name: signature.slice(0, signature.indexOf('(')), category: 'Math', signature, description: '' })
		expect(functionTemplate(hint('ROUND(value, [places])'))).toBe('\\operatorname{ROUND}\\left(#?\\right)')
		expect(functionTemplate(hint('PI()'))).toBe('\\operatorname{PI}\\left(\\right)')
		expect(functionTemplate(hint('SUM(value1, [value2, …])'))).toBe('\\operatorname{SUM}\\left(#?\\right)')
	})

	// (A letter style's pick continues the entry instead: `latex-dropdown.test.ts`. Two tests: each pick goes through a
	// field, which for all of them together is seconds on a busy machine.)
	test.each([
		['a command', latexCommands.filter((entry) => !entry.continues).map((entry) => entry.template)],
		['a function', functionsStartingWith('').map(functionTemplate)]
	])('every pick of %s, written into a note as a field writes it, is a formula the editor takes over (nothing a field would lose)', async (_, templates) => {
		expect(templates.length).toBeGreaterThan(100)
		const field = await looseField()
		/** A template as a pick leaves it in the note: inserted into a field, its boxes empty, then written. */
		const written = (template: string) => {
			field.setValue('')
			field.insert(template, { insertionMode: 'replaceSelection', selectionMode: 'placeholder', format: 'latex', mode: 'math' })
			return writtenLatex(field.getValue('latex'), false)
		}
		for (const template of templates) {
			const note = written(template)
			expect([template, note, runtime.carries(note)]).toEqual([template, note, true])
		}
		field.remove()
	})

	test('a letter style continues the entry, its letters typed next; its picture shows sample letters', () => {
		const fraktur = latexSuggestions('mathfrak', []).find((row) => row.title === 'Fraktur letters')!
		expect(fraktur).toMatchObject({ template: '\\mathfrak{', continues: true, note: '\\mathfrak{…}', preview: '\\mathfrak{ABC}' })
		// The sets of numbers are picks of their own.
		expect(latexSuggestions('mathbb', []).slice(0, 2).map((row) => [row.title, row.template, row.continues])).toEqual([
			['Reals', '\\mathbb{R}', false],
			['Natural numbers', '\\mathbb{N}', false]
		])
	})

	test('every command has a name, and no two entries are the same', () => {
		const seen = new Set<string>()
		for (const entry of latexCommands) {
			expect(entry.name.length).toBeGreaterThan(0)
			expect(seen.has(entry.template)).toBe(false)
			seen.add(entry.template)
		}
	})
})

describe('the keys', () => {
	/** A key as pressed, Ctrl and the rest up unless given. */
	const press = (key: string, held: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean } = {}) => ({
		key,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		isComposing: false,
		...held
	})

	test('Ctrl+Space opens it, open or not; while open the arrows move, Enter and Tab pick, Escape closes', () => {
		expect(dropdownKey(press(' ', { ctrlKey: true }), false)).toBe('open')
		expect(dropdownKey(press(' ', { ctrlKey: true }), true)).toBe('open')
		expect(['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].map((key) => dropdownKey(press(key), true))).toEqual(['next', 'previous', 'pick', 'pick', 'close'])
	})

	test('closed, or with Shift+Tab, a modifier, or an input method composing, every key is the field’s', () => {
		expect(['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape', 'a'].map((key) => dropdownKey(press(key), false))).toEqual([null, null, null, null, null, null])
		expect(dropdownKey(press('Tab', { shiftKey: true }), true)).toBeNull()
		expect(dropdownKey(press('Enter', { ctrlKey: true }), true)).toBeNull()
		expect(dropdownKey(press(' '), true)).toBeNull()
		expect(dropdownKey(press(' ', { ctrlKey: true, isComposing: true }), false)).toBeNull()
		expect(dropdownKey(press('a'), true)).toBeNull()
	})
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { combiningOperators, divideSign, symbolWords, timesSigns } from '../../math/notation-symbols'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { functionLatex } from '../calculation-words'
import { functionRow, paletteGroups, pickedLatex, previewOf, searchPalette } from './palette-items'
import type { PaletteState as State } from './palette-state.svelte'

/** Every item of the palette. */
const items = paletteGroups.flatMap((group) => group.items)

describe('the palette’s catalogue', () => {
	test('is grouped as Maple’s palettes are', () => {
		expect(paletteGroups.map((group) => group.name)).toEqual(['Calculus', 'Functions', 'Operators', 'Relations', 'Sets', 'Logic', 'Greek'])
		for (const group of paletteGroups) expect(group.items.length).toBeGreaterThan(0)
	})

	test('every box is a group or a matrix cell of its own, so an unfilled one is written as an empty group or cell', () => {
		for (const { name, latex } of items) {
			const boxes = latex.match(/#\?/g)?.length ?? 0
			const grouped = latex.match(/[{[]#\?[}\]]/g)?.length ?? 0
			const cells = latex.match(/(?:\}|&|\\\\)\s*#\?\s*(?=&|\\\\|\\end)/g)?.length ?? 0
			expect([name, grouped + cells]).toEqual([name, boxes])
		}
	})

	test('what typing also writes, the palette writes the same (one table)', () => {
		const shared = new Map([...combiningOperators, ...symbolWords].map((symbol) => [symbol.typed, symbol.latex]))
		for (const typed of ['sqrt', 'int', 'sum', 'lim', '>=', '<=>', 'elem', 'forall', '+-', '-+', '<>']) {
			const item = items.find((entry) => entry.keywords.includes(typed))
			expect([typed, item?.latex]).toEqual([typed, shared.get(typed)])
		}
		const greek = paletteGroups.find((group) => group.name === 'Greek')!.items
		expect(greek.map((letter) => letter.latex)).toContain('\\alpha')
		expect(greek.map((letter) => letter.latex)).toContain('\\Omega')
	})

	test('a function is written as typing its name and `(` writes it, and found by that name', () => {
		const functions = paletteGroups.find((group) => group.name === 'Functions')!.items
		expect(functions.map((entry) => entry.latex.match(/^\\operatorname\{(\w+)\}\\left\(/)?.[1])).toEqual(['SOLVE', 'D', 'INTEGRAL', 'LIMIT', 'SUMOF'])
		for (const entry of functions) {
			const name = entry.latex.match(/^\\operatorname\{(\w+)\}/)![1]
			const found = searchPalette(name.toLowerCase()).flatMap((group) => group.items)
			expect([name, entry.latex.startsWith(`${functionLatex(name)}\\left(`), entry.name, found]).toEqual([name, true, name, expect.arrayContaining([entry])])
		}
	})

	test('a function’s row is its name, its arguments and what it gives, from the function registry, its description cut at its example', () => {
		const rows = paletteGroups.find((group) => group.name === 'Functions')!
		expect(rows.layout).toBe('rows')
		expect(rows.items.map((entry) => [entry.name, functionRow(entry)])).toEqual([
			['SOLVE', { args: '(equation, unknown)', description: 'Every solution' }],
			['D', { args: '(expression, unknown, [order], [at])', description: 'The derivative with respect to an unknown' }],
			['INTEGRAL', { args: '(expression, unknown, [from], [to])', description: 'The integral' }],
			['LIMIT', { args: '(expression, unknown, point, [side])', description: 'The limit as the unknown approaches a point or ∞' }],
			['SUMOF', { args: '(expression, unknown, from, to)', description: 'The sum of the expression for each whole value of the unknown from one bound to the other (which may be ∞)' }]
		])
		// One box for each argument the function needs (its arguments in brackets are optional).
		for (const entry of rows.items) {
			const needed = functionRow(entry)!.args.split(',').filter((arg) => !arg.includes('[')).length
			expect([entry.name, entry.latex.match(/#\?/g)!.length]).toEqual([entry.name, needed])
		}
		// Every other group is tiles, and nothing but a function has a row.
		for (const group of paletteGroups.filter((other) => other !== rows)) expect([group.name, group.layout]).toEqual([group.name, 'tiles'])
		expect(items.filter((entry) => functionRow(entry) !== null)).toEqual(rows.items)
	})

	test('every template’s tile fills each box with an example, and a symbol’s is the symbol', () => {
		for (const entry of items) {
			const boxes = entry.latex.match(/#\?/g)?.length ?? 0
			if (entry.functionName) continue
			expect([entry.name, entry.examples.length]).toEqual([entry.name, boxes])
			for (const example of entry.examples) expect([entry.name, example.trim()]).not.toEqual([entry.name, ''])
			expect(previewOf(entry)).not.toContain('#?')
		}
		expect(previewOf(items.find((entry) => entry.name === 'Fraction')!)).toBe('\\frac{a}{b}')
		expect(previewOf(items.find((entry) => entry.name === 'nth root')!)).toBe('\\sqrt[{n}]{x}')
		expect(previewOf(items.find((entry) => entry.name === 'Infinity')!)).toBe('\\infty')
	})

	test('a pick writes the Fraction at the size given, and every other item as it is, fractions in it too', () => {
		const fraction = items.find((entry) => entry.name === 'Fraction')!
		expect(pickedLatex(fraction, 'dfrac')).toBe('\\dfrac{#?}{#?}')
		expect(pickedLatex(fraction, 'frac')).toBe('\\frac{#?}{#?}')
		// Only the Fraction is a fraction written out; a derivative's is notation.
		expect(items.filter((entry) => pickedLatex(entry, 'dfrac') !== entry.latex).map((entry) => entry.name)).toEqual(['Fraction'])
		for (const entry of items) expect([entry.name, pickedLatex(entry, 'frac')]).toEqual([entry.name, entry.latex])
	})

	test('every item has a name to read out and to show on hover', () => {
		for (const entry of items) expect([entry.latex, entry.name.trim().length > 0]).toEqual([entry.latex, true])
	})

	test('the times, dot and division signs are the table’s too, found by their character', () => {
		for (const sign of [timesSigns.cross, timesSigns.dot, divideSign]) {
			const item = items.find((entry) => entry.keywords.includes(sign.symbol))
			expect([sign.symbol, item?.latex]).toEqual([sign.symbol, sign.latex])
		}
		expect(items.find((entry) => entry.keywords.includes('×'))?.latex).toBe('\\times')
	})

	test('names are unique within a group (they key the popover’s buttons)', () => {
		for (const group of paletteGroups) expect(new Set(group.items.map((item) => item.name)).size).toBe(group.items.length)
	})
})

describe('the palette’s search', () => {
	/** The names a search shows, group by group. */
	const found = (query: string) => searchPalette(query).flatMap((group) => group.items.map((item) => item.name))

	test('finds by the start of a word of the name, by what is typed for it, and by its symbol', () => {
		expect(found('int')).toEqual(['Definite integral', 'Antiderivative', 'INTEGRAL', 'Intersection', 'Integers'])
		expect(found('less eq')).toEqual(['Less or equal'])
		expect(found('>=')).toEqual(['Greater or equal'])
		// Each typed form that becomes ≠ or ∓ finds its item.
		expect(found('-+')).toEqual(['Minus or plus'])
		expect(found('∓')).toEqual(['Minus or plus'])
		expect(found('<>')).toEqual(['Not equal'])
		expect(found('!=')).toEqual(['Not equal'])
		// (And the functions that take ∞ for a bound or a point, by what they give.)
		expect(found('∞')).toEqual(['Infinity', 'LIMIT', 'SUMOF'])
		expect(found('alpha')).toEqual(['alpha'])
	})

	test('finds a function by its name in any case and by what it gives', () => {
		expect(found('solve')).toEqual(['SOLVE'])
		expect(found('solution')).toEqual(['SOLVE'])
		expect(found('limit')).toEqual(['Limit', 'LIMIT'])
		expect(found('approaches')).toEqual(['LIMIT'])
	})

	test('blank shows everything; nothing matching shows no group', () => {
		expect(searchPalette('  ')).toEqual([...paletteGroups])
		expect(searchPalette('zzz')).toEqual([])
	})
})

describe('the popover’s state', () => {
	let runes: CompiledRunes
	let PaletteState: typeof State
	beforeAll(async () => {
		runes = await compileRunes(import.meta.dir, ['palette-state'])
		PaletteState = (await runes.load<{ PaletteState: typeof State }>('palette-state')).PaletteState
	})
	afterAll(() => runes.remove())

	test('shows what the search finds, and Enter in the search inserts the first of it', () => {
		const picked: string[] = []
		const state = new PaletteState(
			(item) => picked.push(item.name),
			() => null as never
		)
		expect(state.groups.length).toBe(paletteGroups.length)
		state.query = 'root'
		expect(state.groups.flatMap((group) => group.items.map((item) => item.name))).toEqual(['Square root', 'nth root'])
		expect(state.first?.name).toBe('Square root')
		state.query = 'zzz'
		expect(state.first).toBeUndefined()
	})
})

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { combiningOperators, divideSign, symbolWords, timesSigns } from '../../math/notation-symbols'
import { compileRunes, type CompiledRunes } from '../../../testing/rune-modules'
import { functionLatex } from '../calculation-words'
import { paletteGroups, searchPalette } from './palette-items'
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
		for (const typed of ['sqrt', 'int', 'sum', 'lim', '>=', '<=>', 'elem', 'forall']) {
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
			expect([name, entry.latex.startsWith(`${functionLatex(name)}\\left(`), entry.keywords]).toEqual([name, true, expect.arrayContaining([name])])
		}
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
		expect(found('int')).toEqual(['Integral', 'Indefinite integral', 'Antiderivative', 'Intersection', 'Integers'])
		expect(found('less eq')).toEqual(['Less or equal'])
		expect(found('>=')).toEqual(['Greater or equal'])
		expect(found('∞')).toEqual(['Infinity'])
		expect(found('alpha')).toEqual(['alpha'])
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
		expect(state.groups.flatMap((group) => group.items.map((item) => item.name))).toEqual(['Square root', 'Root'])
		expect(state.first?.name).toBe('Square root')
		state.query = 'zzz'
		expect(state.first).toBeUndefined()
	})
})

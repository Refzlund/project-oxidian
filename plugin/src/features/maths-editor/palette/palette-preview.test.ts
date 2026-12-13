import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from '../test-dom'
import type { PaletteState as State } from './palette-state.svelte'

/*
	What the palette shows, drawn by MathLive as the popover draws it (`runtime.renderStatic`), and the
	popover itself (`Palette.svelte`, compiled and mounted). happy-dom lays nothing out and has no fonts, so
	"visible" is read from the glyphs MathLive writes: a box drawn empty writes none, which is how a fraction
	became a dot and a sum a bare ∑ (Arthur, 2026-12-13).
*/

useTestDom()
const { runtime } = await import('../test-editor')
const { undrawnClass } = await import('../mathlive-runtime')
const { paletteGroups, previewOf } = await import('./palette-items')
const { arrowTarget } = await import('./palette-keys')
const { compileComponent, compileRunes } = await import('../../../testing/rune-modules')
type PaletteItem = import('./palette-items').PaletteItem
type CompiledRunes = import('../../../testing/rune-modules').CompiledRunes
type CompiledComponent = import('../../../testing/rune-modules').CompiledComponent<{ palette: State }>

/** Every item of the palette. */
const items = paletteGroups.flatMap((group) => group.items)

/** The page's document, as the DOM's type. */
const doc = window.document as unknown as Document

/** The characters MathLive draws for LaTeX, spaces and its zero-width marks left out. */
const glyphs = (latex: string) => [...(runtime.renderStatic(doc, latex, false).textContent ?? '').replace(/[\s\u00a0\u200b-\u200f\u2060-\u2064\ufeff]/g, '')]

describe('every tile shows what it inserts', () => {
	test('drawn by MathLive, every tile has glyphs, and every box of a template adds some of its own', () => {
		for (const entry of items.filter((candidate) => !candidate.functionName)) {
			const drawn = runtime.renderStatic(doc, previewOf(entry), false)
			expect([entry.name, drawn.classList.contains(undrawnClass)]).toEqual([entry.name, false])
			const boxes = entry.latex.match(/#\?/g)?.length ?? 0
			// The same template with its boxes empty, as the palette drew it before: what the boxes add.
			const bare = glyphs(entry.latex.replaceAll('#?', '{}')).length
			expect([entry.name, glyphs(previewOf(entry)).length - bare >= boxes, glyphs(previewOf(entry)).length > 0]).toEqual([entry.name, true, true])
		}
	})

	test('every example a box shows is something drawn, never an empty group', () => {
		for (const entry of items) for (const example of entry.examples) expect([entry.name, example, glyphs(example).length > 0]).toEqual([entry.name, example, true])
	})

	test('the old drawing, its boxes empty groups, fails that: a fraction draws no glyph at all', () => {
		expect(glyphs('\\frac{}{}')).toEqual([])
		expect(glyphs(previewOf(items.find((entry) => entry.name === 'Fraction')!)).sort()).toEqual(['a', 'b'])
	})
})

describe('moving between items with the keys (`arrowTarget`)', () => {
	// Two rows of tiles (three, then two), then a function's row across the whole width.
	const places = [
		{ left: 0, top: 0 },
		{ left: 50, top: 0 },
		{ left: 100, top: 2 },
		{ left: 0, top: 50 },
		{ left: 90, top: 50 },
		{ left: 0, top: 100 }
	]

	test('left and right: the item before or after; Home and End: the first and the last', () => {
		expect([arrowTarget(places, 1, 'ArrowRight'), arrowTarget(places, 1, 'ArrowLeft')]).toEqual([2, 0])
		expect([arrowTarget(places, 5, 'ArrowRight'), arrowTarget(places, 0, 'ArrowLeft')]).toEqual([null, null])
		expect([arrowTarget(places, 3, 'Home'), arrowTarget(places, 3, 'End')]).toEqual([0, 5])
	})

	test('down and up: the nearest item in the next row, the search above the first row, nothing below the last', () => {
		expect(arrowTarget(places, 2, 'ArrowDown')).toBe(4)
		expect(arrowTarget(places, 0, 'ArrowDown')).toBe(3)
		expect(arrowTarget(places, 4, 'ArrowDown')).toBe(5)
		expect(arrowTarget(places, 4, 'ArrowUp')).toBe(2)
		expect(arrowTarget(places, 2, 'ArrowUp')).toBe(-1)
		expect(arrowTarget(places, 5, 'ArrowDown')).toBeNull()
		expect(arrowTarget(places, 1, 'Tab')).toBeNull()
	})
})

describe('the popover (`Palette.svelte`, mounted)', () => {
	let runes: CompiledRunes
	let component: CompiledComponent
	let PaletteState: typeof State
	beforeAll(async () => {
		// Svelte's client runtime reads these of the page as it loads (`init_operations`), beyond what the
		// maths editor's tests need (`useTestDom`).
		Object.assign(globalThis, { Text: window.Text, Comment: window.Comment, HTMLTemplateElement: window.HTMLTemplateElement })
		runes = await compileRunes(import.meta.dir, ['palette-state'])
		PaletteState = (await runes.load<{ PaletteState: typeof State }>('palette-state')).PaletteState
		component = await compileComponent<{ palette: State }>(import.meta.dir, 'Palette')
	})
	afterAll(() => {
		runes.remove()
		component.remove()
	})

	/** The popover on the page, what it picked, and a way to take it down. */
	function mounted() {
		const picked: string[] = []
		const target = doc.createElement('div')
		doc.body.appendChild(target)
		const palette = new PaletteState(
			(entry: PaletteItem) => picked.push(entry.name),
			(entry: PaletteItem) => runtime.renderStatic(doc, previewOf(entry), false)
		)
		const unmount = component.mount(target, { palette })
		const done = () => {
			unmount()
			target.remove()
		}
		return { target, palette, picked, done }
	}

	test('a tile carries its name (tooltip and screen readers) and draws its example, not its LaTeX', () => {
		const { target, done } = mounted()
		const fraction = target.querySelector<HTMLElement>('[aria-label="Fraction"]')!
		expect(fraction.classList.contains('oxidian-palette-item')).toBe(true)
		expect(fraction.querySelector('.ML__latex')).not.toBeNull()
		expect(fraction.querySelector('[aria-hidden="true"]')).not.toBeNull()
		expect(fraction.textContent).toContain('a')
		// Every tile named.
		const tiles = [...target.querySelectorAll<HTMLElement>('.oxidian-palette-item')]
		expect(tiles.length).toBe(items.filter((entry) => !entry.functionName).length)
		for (const tile of tiles) expect((tile.getAttribute('aria-label') ?? '').length).toBeGreaterThan(0)
		done()
	})

	test('a function is a row of text: its whole name, its arguments and what it gives', () => {
		const { target, done } = mounted()
		const rows = [...target.querySelectorAll<HTMLElement>('.oxidian-palette-row')]
		expect(rows.map((row) => row.querySelector('.oxidian-palette-row-name')!.textContent)).toEqual(['SOLVE', 'D', 'INTEGRAL', 'LIMIT', 'SUMOF'])
		expect(rows[0].querySelector('.oxidian-palette-row-args')!.textContent).toBe('(equation, unknown)')
		expect(rows[0].querySelector('.oxidian-palette-row-description')!.textContent).toBe('Every solution')
		// Text, not maths: nothing a tile's width could cut off.
		for (const row of rows) expect(row.querySelector('.ML__latex')).toBeNull()
		done()
	})

	test('a press on an item picks it; Enter in the search picks the first found', async () => {
		const { target, palette, picked, done } = mounted()
		target.querySelector<HTMLElement>('.oxidian-palette-row')!.click()
		const search = target.querySelector<HTMLInputElement>('input[type="search"]')!
		palette.query = 'solution'
		await settle()
		search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event)
		expect(picked).toEqual(['SOLVE', 'SOLVE'])
		done()
	})

	test('↓ from the search goes to the first item, the arrows on between items, ↑ from the top back to the search', () => {
		const { target, done } = mounted()
		const search = target.querySelector<HTMLInputElement>('input[type="search"]')!
		const buttons = [...target.querySelectorAll<HTMLElement>('[data-palette-item]')]
		const key = (from: Element, name: string) => from.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }) as unknown as Event)
		search.focus()
		key(search, 'ArrowDown')
		expect(doc.activeElement).toBe(buttons[0])
		key(buttons[0], 'ArrowRight')
		expect(doc.activeElement).toBe(buttons[1])
		key(buttons[1], 'End')
		expect(doc.activeElement).toBe(buttons.at(-1)!)
		// (happy-dom lays nothing out: every item stands at the top, the first row.)
		key(buttons.at(-1)!, 'ArrowUp')
		expect(doc.activeElement).toBe(search)
		done()
	})
})

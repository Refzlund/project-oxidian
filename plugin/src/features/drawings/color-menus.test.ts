import { afterEach, describe, expect, test } from 'bun:test'
import { fillCss, strokeCss } from '../../shared/colors'
import type { ColorTab } from '../../shared/color-tabs'
import { fakeColorHost } from '../../shared/color-tabs-fixture'
import type { PickerSection } from '../../shared/visual-picker'
import { defaultSwatch, drawingColorSections, sameAsLineSwatch, textOpacitySection, type DrawingColorMenu } from './color-menus'

/*
	The drawing editor's colour menus (`color-menus.ts`), as `Drawing.svelte` opens them: the colour tabs, the
	swatch for none each keeps, and the opacity a colour picked keeps however it came.
*/

/** A section's options by label. */
const labels = (s: PickerSection<unknown>) => s.options.map((o) => o.label)
/** Picks the option labelled `label`. */
const pick = (s: PickerSection<unknown>, label: string) => s.pick(s.options.find((o) => o.label === label)!.value)

/** The theme colours a drawing's Faded tab offers after the swatch for none, by label. */
const themeLabels = ['Accent', 'Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple', 'Pink']

/**
 * A colour menu over a fake host, its colour set by what is picked.
 * @param menu - the menu's own parts (by default a line colour's: "Default", drawn as a line)
 */
function colorMenu(start: { tab?: ColorTab; now?: string } = {}, menu: Partial<DrawingColorMenu> = {}) {
	const fake = fakeColorHost({ tab: start.tab })
	const state = { now: start.now ?? 'default', picked: [] as string[] }
	const sections = () =>
		drawingColorSections({
			host: fake.host,
			unset: defaultSwatch,
			css: strokeCss,
			now: state.now,
			pick: (value) => {
				state.picked.push(value)
				state.now = value
			},
			...menu
		})
	return { ...fake, state, sections }
}

describe("the drawing's colour menus", () => {
	afterEach(() => {
		delete (globalThis as { EyeDropper?: unknown }).EyeDropper
	})

	// Mutants killed: Faded offering "Default" twice (once as the swatch for none); `muted` offered; the
	// swatch for none missing from a tab.
	test('a line colour: "Default" first in every tab, Faded then offering the theme colours once each', () => {
		expect(labels(colorMenu().sections()[1])).toEqual(['Default', ...themeLabels])
		for (const tab of ['vibrant', 'palette'] as const) expect(labels(colorMenu({ tab }).sections()[1])[0]).toBe('Default')
	})

	// Mutant killed: "Default" left out where it is a colour like the others (a fill's, a text box's background).
	test('a fill: "No fill" first, "Default" among the theme colours', () => {
		const { sections } = colorMenu({ now: 'none' }, { unset: { value: 'none', label: 'No fill', css: '' }, css: fillCss })
		expect(labels(sections()[1])).toEqual(['No fill', 'Default', ...themeLabels])
	})

	// Mutants killed: a colour picked without the opacity now (from any tab, "Add colour…" or the pipette);
	// "Default" losing it; none given an opacity.
	test('a colour picked keeps the opacity the current one has, however it came; none stays none', async () => {
		;(globalThis as { EyeDropper?: unknown }).EyeDropper = class {
			open = async () => ({ sRGBHex: '#123456' })
		}
		const { sections, state, answer } = colorMenu({ now: 'red/40' }, { unset: { value: 'none', label: 'No fill', css: '' }, css: fillCss })
		const tab = (name: string) => pick(sections()[0], name)
		const choose = (label: string) => {
			pick(sections()[1], label)
			state.now = 'red/40'
		}

		choose('Blue')
		choose('Default')
		tab('Vibrant')
		choose('Teal')
		tab('My Palette')
		choose('Add colour…')
		answer('#ABCDEF')
		state.now = 'red/40'
		choose('Pick a colour from the screen')
		await new Promise((resolve) => setTimeout(resolve, 0))
		choose('No fill')
		expect(state.picked).toEqual(['blue/40', 'default/40', '#14b8a6/40', '#abcdef/40', '#123456/40', 'none'])

		// A line's "Default", its swatch for none, is the text colour: at 40% it stays at 40%.
		const line = colorMenu({ now: 'red/40' })
		pick(line.sections()[1], 'Default')
		expect(line.state.picked).toEqual(['default/40'])
	})

	// Mutants killed: an opacity row for no colour (none, "Same as the line"); its level not fading the colour.
	test('a colour has its opacity row, fading it; none and "Same as the line" have none', () => {
		const fill = colorMenu({ now: 'none' }, { unset: { value: 'none', label: 'No fill', css: '' } })
		expect(fill.sections()).toHaveLength(2)
		const label = colorMenu({ now: '' }, { unset: sameAsLineSwatch('red') })
		expect(label.sections()).toHaveLength(2)
		const { sections, state } = colorMenu({ now: 'red/40' })
		const opacity = sections()[2]
		expect(labels(opacity)[0]).toBe('100% opacity')
		opacity.pick(60)
		expect(state.picked).toEqual(['red/60'])
	})

	test('with several things styled, an opacity picked is each one\'s own colour faded, not the menu\'s', () => {
		const faded: number[] = []
		const { sections, state } = colorMenu({ now: 'red' }, { fade: (alpha) => void faded.push(alpha) })
		sections()[2].pick(40)
		expect([faded, state.picked]).toEqual([[40], []])
	})

	test('a text following its line, or some of its words, still has the whole text\'s opacity; a colour with no name has none', () => {
		const faded: number[] = []
		const words = textOpacitySection({ now: 'red/60', words: true, fade: (alpha) => void faded.push(alpha) })
		expect(words.title).toBe('Opacity of the whole text')
		expect(words.options.filter((o) => words.isOn(o.value)).map((o) => o.label)).toEqual(['60% opacity'])
		words.pick(20)
		expect(faded).toEqual([20])
		expect(textOpacitySection({ now: 'red', fade: () => {} }).title).toBe('Opacity')
		expect(textOpacitySection({ now: 'red' }).disabled).toBe(true)
	})

	// Mutants killed: "Same as the line" stored as a colour; drawn in no colour.
	test('"Same as the line" is picked as none of its own, and drawn in the line\'s colour', () => {
		const { sections, state } = colorMenu({ now: 'blue/50' }, { unset: sameAsLineSwatch('red') })
		pick(sections()[1], 'Same as the line')
		expect(state.picked).toEqual([''])
		expect(sameAsLineSwatch('red').css).toBe(strokeCss('red'))
	})

	// Mutants killed: the title dropped (a mind map's "Line colour" among its other sections); a drawing
	// without a colour host given tabs it can't keep, or no swatches at all.
	test('the title is over the tabs; without a colour host, over Faded\'s swatches alone', () => {
		const titled = colorMenu({}, { title: 'Line colour' }).sections()
		expect([titled[0].title, titled[0].tabs]).toEqual(['Line colour', true])
		const bare = drawingColorSections({ host: undefined, unset: defaultSwatch, css: strokeCss, now: 'red', pick: () => {}, title: 'Line colour' })
		expect(bare.map((s) => s.tabs ?? false)).toEqual([false, false])
		expect([bare[0].title, labels(bare[0])]).toEqual(['Line colour', ['Default', ...themeLabels]])
	})
})

// The editor can't be mounted here (`tools-hover.test.ts` says why), so this reads `Drawing.svelte`'s source: it
// proves the calls are there, not what they do (the tests above grade that).
// Mutants killed: a colour menu opened without the plugin's host (no tabs, no My Palette); one left on the old
// swatches with a hidden colour input.
test("Drawing.svelte opens its six colour menus here, each with the plugin's colour host", async () => {
	const source = (await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).replace(/\r\n/g, '\n')
	expect(source.match(/drawingColorSections\(\{/g)).toHaveLength(6)
	expect(source.match(/drawingColorSections\(\{\s*host: session\.host\.colors,/g)).toHaveLength(6)
	expect(source).not.toContain('type="color"')
})

// Read from the source too (the editor can't be mounted): a line faded gave the next text its opacity while both came
// from `style.stroke`, and a colour picked for shapes went to a text box selected with them.
test("Drawing.svelte keeps the next text's colour apart from the next line's", async () => {
	const source = (await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()).replace(/\r\n/g, '\n')
	const texts = [...source.matchAll(/hostCreated(?:<BoxElement>)?\(\{ id: newId\(\), type: 'text'.*/g)].map((m) => m[0])
	expect(texts).toHaveLength(4)
	for (const made of texts) expect(made).toMatch(/stroke: style\.textColor\b/)
	expect(source).toContain("if (el.type === 'text' && 'stroke' in change) next.stroke = el.stroke")
	// (Only a text colour picked sets it.)
	expect([...source.matchAll(/style\.textColor = /g)]).toHaveLength(2)
})

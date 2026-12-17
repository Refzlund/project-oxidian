import { describe, expect, test } from 'bun:test'
import { colorNames, fillCss, strokeCss } from './colors'
import { maxPaletteColors } from './color-palette'
import { colorTabOf, colorTabSections, vibrantColors, type ColorTabsOptions } from './color-tabs'
import { fakeColorHost } from './color-tabs-fixture'
import type { PickerSection } from './visual-picker'

/** A section's options by label. */
const labels = (s: PickerSection<unknown>) => s.options.map((o) => o.label)
/** The labels of the options shown as chosen. */
const on = (s: PickerSection<unknown>) => s.options.filter((o) => s.isOn(o.value)).map((o) => o.label)
/** Picks the option labelled `label`. */
const pick = (s: PickerSection<unknown>, label: string) => s.pick(s.options.find((o) => o.label === label)!.value)

/** A fill picker's tabbed swatches over a fake host, recording the colours picked. */
function fillPicker(start: Parameters<typeof fakeColorHost>[0] = {}, now = 'none') {
	const fake = fakeColorHost(start)
	const picked: string[] = []
	let current = now
	const options = (extra: Partial<ColorTabsOptions> = {}): ColorTabsOptions => ({
		host: fake.host,
		unset: { value: 'none', label: 'No fill', css: '' },
		themeNames: colorNames.filter((name) => name !== 'default'),
		css: fillCss,
		now: () => current,
		pick: (value) => {
			picked.push(value)
			current = value
		},
		...extra
	})
	return { ...fake, picked, sections: (extra?: Partial<ColorTabsOptions>) => colorTabSections(options(extra)), setNow: (value: string) => (current = value) }
}

describe('the colour tabs', () => {
	// Mutant killed: another tab first (the pickers would no longer open as they did before tabs).
	test('the first time, Faded is open: the theme’s colours by name, after the unset swatch', () => {
		const { sections } = fillPicker()
		const [tabs, swatches] = sections()
		expect(labels(tabs)).toEqual(['Vibrant', 'Faded', 'My Palette'])
		expect(on(tabs)).toEqual(['Faded'])
		expect(labels(swatches)).toEqual(['No fill', 'Muted', 'Accent', 'Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Purple', 'Pink'])
		expect(swatches.options.slice(1).map((o) => o.value)).toEqual(['muted', 'accent', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'])
		expect(on(swatches)).toEqual(['No fill'])
	})

	// Mutants killed: the tab picked not kept (`setTab` not called); the tab shown not read from the host.
	test('a tab picked is the one shown next, in this picker and any other', () => {
		const { sections, state } = fillPicker()
		pick(sections()[0], 'My Palette')
		expect(state.tab).toBe('palette')
		expect(on(sections()[0])).toEqual(['My Palette'])
		// Another kind of picker, opened later on the same host (the border colour's).
		const borders = sections({ unset: { value: '', label: 'Default colour', css: strokeCss('default') }, css: strokeCss, label: (name) => `${name} borders` })
		expect(on(borders[0])).toEqual(['My Palette'])
		expect(labels(borders[1])).toEqual(['Default colour', 'Add colour…'])
	})

	test('a stored tab that isn’t one reads as Faded', () => {
		expect([colorTabOf('vibrant'), colorTabOf('palette'), colorTabOf('faded'), colorTabOf(null), colorTabOf('neon'), colorTabOf(3)]).toEqual(['vibrant', 'palette', 'faded', 'faded', 'faded', 'faded'])
	})

	// Mutant killed: Vibrant offering theme names (which a fill draws as a faint tint).
	test('Vibrant: bright hex colours round the colour wheel, then black, grey and white, each picked as its hex', () => {
		const { sections, picked } = fillPicker({ tab: 'vibrant' })
		const swatches = sections()[1]
		expect(labels(swatches)).toEqual(['No fill', 'Red', 'Orange', 'Amber', 'Yellow', 'Lime', 'Green', 'Teal', 'Cyan', 'Sky blue', 'Blue', 'Indigo', 'Violet', 'Magenta', 'Pink', 'Black', 'Grey', 'White'])
		for (const option of swatches.options.slice(1)) expect(option.value).toMatch(/^#[0-9a-f]{6}$/)
		pick(swatches, 'Teal')
		expect(picked).toEqual(['#14b8a6'])
		expect(new Set(vibrantColors.map((c) => c.hex)).size).toBe(vibrantColors.length)
	})

	// Mutant killed: comparing the current colour as written (a cell's `#EF4444` would ring nothing).
	test('the current colour is ringed however its hex is spelt; one in none of the tab’s swatches rings none', () => {
		const { sections, setNow } = fillPicker({ tab: 'vibrant' }, '#EF4444')
		expect(on(sections()[1])).toEqual(['Red'])
		setNow('#123456')
		expect(on(sections()[1])).toEqual([])
		setNow('red')
		expect(on(sections()[1])).toEqual([])
	})

	test('the swatches keep three rows’ room, so switching tabs doesn’t move the picture', () => {
		const { sections } = fillPicker()
		expect(sections()[1].rows).toBe(3)
	})
})

describe('My Palette', () => {
	// Mutants killed: the colour picked not added; not applied.
	test('“Add colour…” opens the system’s colour picker at the current colour, then adds the colour picked and applies it', () => {
		const { sections, asked, answer, state, picked } = fillPicker({ tab: 'palette' }, '#123')
		pick(sections()[1], 'Add colour…')
		expect(asked).toEqual(['#112233'])
		answer('#ABCDEF')
		expect(state.palette).toEqual(['#abcdef'])
		expect(picked).toEqual(['#abcdef'])
		expect(labels(sections()[1])).toEqual(['No fill', '#abcdef', 'Add colour…'])
		expect(on(sections()[1])).toEqual(['#abcdef'])
	})

	// Mutants killed: no swatch for the colour now (OK on it in the system's picker adds nothing, as it fires no
	// event: the coordinator's case 2); picking it applying, or not adding; offered when it is in the palette.
	test('the colour now, a hex not in the palette, has a swatch adding it as it is; once added, it is the palette’s', () => {
		const { sections, state, picked, asked } = fillPicker({ tab: 'palette', palette: ['#111111'] }, '#F80')
		expect(labels(sections()[1])).toEqual(['No fill', '#111111', 'Add #ff8800, the colour now', 'Add colour…'])
		pick(sections()[1], 'Add #ff8800, the colour now')
		expect(state.palette).toEqual(['#111111', '#ff8800'])
		expect([picked, asked]).toEqual([[], []])
		expect(labels(sections()[1])).toEqual(['No fill', '#111111', '#ff8800', 'Add colour…'])
		expect(on(sections()[1])).toEqual(['#ff8800'])
	})

	test('a theme colour now has no such swatch (it is in Faded, by name)', () => {
		expect(labels(fillPicker({ tab: 'palette' }, 'red').sections()[1])).toEqual(['No fill', 'Add colour…'])
	})

	// Mutant killed: the adding swatches read out as colours to choose (radios) rather than actions.
	test('the adding swatches are actions; the colours are not', () => {
		const swatches = fillPicker({ tab: 'palette', palette: ['#111111'] }, '#F80').sections()[1]
		expect(swatches.options.map((o) => !!o.action)).toEqual([false, false, true, true])
	})

	test('with no hex colour now, the system’s picker starts at grey; cancelled, nothing is added or applied', () => {
		const { sections, asked, state, picked } = fillPicker({ tab: 'palette' }, 'red')
		pick(sections()[1], 'Add colour…')
		expect(asked).toEqual(['#888888'])
		expect(state.palette).toEqual([])
		expect(picked).toEqual([])
	})

	// Mutant killed: a colour already there added again.
	test('a colour already in the palette is applied, not added twice', () => {
		const { sections, answer, state, picked } = fillPicker({ tab: 'palette', palette: ['#abcdef'] })
		pick(sections()[1], 'Add colour…')
		answer('#ABCDEF')
		expect(state.palette).toEqual(['#abcdef'])
		expect(picked).toEqual(['#abcdef'])
	})

	// Mutants killed: a full palette growing anyway; the person not told; the colour not applied; told it is
	// full when the colour picked is in it already.
	test('a full palette says so and still applies the colour; a colour already in it is just applied', () => {
		const full = Array.from({ length: maxPaletteColors }, (_, i) => `#0000${i.toString(16).padStart(2, '0')}`)
		const { sections, answer, state, picked, notices } = fillPicker({ tab: 'palette', palette: full })
		const add = (color: string) => {
			pick(sections()[1], 'Add colour…')
			answer(color)
		}
		add('#abcdef')
		expect(state.palette).toEqual(full)
		expect(picked).toEqual(['#abcdef'])
		expect(notices).toEqual([`My Palette holds ${maxPaletteColors} colours. To add another, remove one: its ×, or Delete on it.`])
		add('#000001')
		expect(picked).toEqual(['#abcdef', '#000001'])
		expect(notices).toHaveLength(1)
	})

	// Mutants killed: no `remove` on a palette swatch; removing the wrong colour; the unset or add swatch removable.
	test('each colour of one’s own can be removed, the others staying; “No fill” and “Add colour…” can’t', () => {
		const { sections, state } = fillPicker({ tab: 'palette', palette: ['#111111', '#222222', '#333333'] })
		const swatches = sections()[1]
		expect(swatches.options.map((o) => !!o.remove)).toEqual([false, true, true, true, false])
		swatches.options.find((o) => o.label === '#222222')!.remove!()
		expect(state.palette).toEqual(['#111111', '#333333'])
		expect(labels(sections()[1])).toEqual(['No fill', '#111111', '#333333', 'Add colour…'])
	})

	test('Vibrant and Faded colours can’t be removed', () => {
		for (const tab of ['vibrant', 'faded'] as const) expect(fillPicker({ tab }).sections()[1].options.some((o) => o.remove)).toBe(false)
	})
})

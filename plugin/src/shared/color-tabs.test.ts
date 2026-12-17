import { afterEach, describe, expect, spyOn, test } from 'bun:test'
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

	// Mutants killed: a theme colour in My Palette (the drawings' kept colours came in by name) named as written
	// ("red"), drawn in no colour, not ringed, or not removable (its name taken for a hex code).
	test('a theme colour in My Palette is named and drawn as in Faded, ringed in both, and can be removed', async () => {
		const { sections, state } = fillPicker({ tab: 'palette', palette: ['red', '#111111'] }, 'red')
		const swatches = sections()[1]
		expect(labels(swatches)).toEqual(['No fill', 'Red', '#111111', 'Add colour…'])
		expect(on(swatches)).toEqual(['Red'])
		expect(on(fillPicker({ tab: 'faded', palette: ['red'] }, 'red').sections()[1])).toEqual(['Red'])
		expect(on(fillPicker({ tab: 'vibrant', palette: ['red'] }, 'red').sections()[1])).toEqual([])

		const { Window } = await import('happy-dom')
		const window = new Window()
		const scope = globalThis as { document?: unknown }
		const before = scope.document
		scope.document = window.document
		try {
			const g = window.document.createElementNS('http://www.w3.org/2000/svg', 'g') as unknown as SVGGElement
			swatches.options[1].draw(g, 30, 30)
			expect(g.querySelector('.oxidian-picker-swatch')?.getAttribute('style')).toBe(`fill: ${fillCss('red')}`)
		} finally {
			scope.document = before
		}

		swatches.options[1].remove!()
		expect(state.palette).toEqual(['#111111'])
	})

	test('Vibrant and Faded colours can’t be removed', () => {
		for (const tab of ['vibrant', 'faded'] as const) expect(fillPicker({ tab }).sections()[1].options.some((o) => o.remove)).toBe(false)
	})
})

/**
 * Puts a stand-in for the system's screen colour picker (Chromium's `EyeDropper`) in place: each opening
 * answers as `answer` says. Taken away after each test.
 */
function screenPicker(answer: () => Promise<{ sRGBHex: string }>) {
	const opened: string[] = []
	;(globalThis as { EyeDropper?: unknown }).EyeDropper = class {
		open() {
			opened.push('open')
			return answer()
		}
	}
	return opened
}

/** Lets the screen picker's answer, and what is done with it, settle. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

/** An error as the screen picker refuses with one (`name` is what tells a dismissal from a failure). */
const refusal = (name: string) => Object.assign(new Error(name), { name })

describe('the pipette (a colour from the screen)', () => {
	afterEach(() => {
		delete (globalThis as { EyeDropper?: unknown }).EyeDropper
	})

	// Mutants killed: the pipette offered where the system has no screen picker (a dead swatch on a phone);
	// asked for once when the file loads rather than each time (a picker made before it differs); put before
	// "Add colour…"; offered in Vibrant or Faded; read out as a colour to choose.
	test('where the system has a screen picker, My Palette ends with the pipette, after “Add colour…”; elsewhere, none', () => {
		const { sections } = fillPicker({ tab: 'palette', palette: ['#111111'] })
		expect(labels(sections()[1])).toEqual(['No fill', '#111111', 'Add colour…'])
		screenPicker(async () => ({ sRGBHex: '#123456' }))
		const swatches = sections()[1]
		expect(labels(swatches)).toEqual(['No fill', '#111111', 'Add colour…', 'Pick a colour from the screen'])
		expect(swatches.options.at(-1)!.action).toBe(true)
		for (const tab of ['vibrant', 'faded'] as const) expect(labels(fillPicker({ tab }).sections()[1])).not.toContain('Pick a colour from the screen')
	})

	// Mutants killed: the colour taken not added to My Palette; not applied; applied as the system spells it.
	test('a colour taken from the screen is added to My Palette and applied', async () => {
		const opened = screenPicker(async () => ({ sRGBHex: '#ABCDEF' }))
		const { sections, state, picked } = fillPicker({ tab: 'palette' })
		pick(sections()[1], 'Pick a colour from the screen')
		await settled()
		expect(opened).toEqual(['open'])
		expect(state.palette).toEqual(['#abcdef'])
		expect(picked).toEqual(['#abcdef'])
		expect(on(sections()[1])).toEqual(['#abcdef'])
	})

	// Mutants killed: a dismissal (Escape) logged as a failure; a real failure, or an answer that is no colour,
	// passed over in silence; the log without the plugin's name.
	test('dismissed, nothing changes and nothing is said; any other failure is logged as Oxidian’s', async () => {
		const logged = spyOn(console, 'error').mockImplementation(() => {})
		try {
			let answer: () => Promise<{ sRGBHex: string }> = () => Promise.reject(refusal('AbortError'))
			screenPicker(() => answer())
			const { sections, state, picked } = fillPicker({ tab: 'palette' })
			pick(sections()[1], 'Pick a colour from the screen')
			await settled()
			expect([state.palette, picked, logged.mock.calls.length]).toEqual([[], [], 0])

			answer = () => Promise.reject(refusal('NotAllowedError'))
			pick(sections()[1], 'Pick a colour from the screen')
			await settled()
			answer = async () => ({ sRGBHex: 'rgb(1, 2, 3)' })
			pick(sections()[1], 'Pick a colour from the screen')
			await settled()
			expect([state.palette, picked]).toEqual([[], []])
			expect(logged.mock.calls.map((call) => String(call[0]))).toEqual(['[Oxidian] Taking a colour from the screen failed.', '[Oxidian] Taking a colour from the screen failed.'])
			expect(logged.mock.calls.map((call) => (call[1] as Error).name)).toEqual(['NotAllowedError', 'Error'])
		} finally {
			logged.mockRestore()
		}
	})
})

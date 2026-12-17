import { describe, expect, test } from 'bun:test'
import { fakeColorHost } from '../../shared/color-tabs-fixture'
import type { PickerSection } from '../../shared/visual-picker'
import type { ChartDefinition } from './definition'
import { seriesColorSections } from './series-color-picker'

/** A section's options by label. */
const labels = (s: PickerSection<unknown>) => s.options.map((o) => o.label)
/** The labels of the options shown as chosen. */
const on = (s: PickerSection<unknown>) => s.options.filter((o) => s.isOn(o.value)).map((o) => o.label)
/** Picks the option labelled `label`. */
const pick = (s: PickerSection<unknown>, label: string) => s.pick(s.options.find((o) => o.label === label)!.value)

/** A chart of typed rows with one series (its colour as given), and a picker for that series' colour. */
function seriesPicker(color: string | undefined, tab: 'vibrant' | 'faded' | 'palette' = 'faded') {
	let chart: ChartDefinition = { type: 'line', data: { rows: [['M', 'A'], ['Jan', 1]] }, series: [color ? { column: 1, color } : { column: 1 }] }
	const { host, state } = fakeColorHost({ tab })
	const sections = () => seriesColorSections(() => chart, 0, (next) => (chart = next), host)
	return { sections, state, color: () => chart.series?.[0].color }
}

describe('a chart series’ colour picker', () => {
	// Mutants killed: the series picker without the colour tabs; Automatic missing; the chart's palette not Faded.
	test('the colour tabs, Automatic first, the chart’s own colours as Faded', () => {
		const { sections } = seriesPicker(undefined)
		const [tabs, swatches] = sections()
		expect(labels(tabs)).toEqual(['Vibrant', 'Faded', 'My Palette'])
		expect(labels(swatches)).toEqual(['Automatic', 'Accent', 'Blue', 'Orange', 'Green', 'Red', 'Cyan', 'Pink', 'Yellow', 'Purple'])
		expect(on(swatches)).toEqual(['Automatic'])
	})

	// Mutants killed: a Vibrant colour stored as a name; the opacity dropped on a new colour; Automatic not clearing.
	test('a Vibrant colour is stored as its hex, keeping the opacity chosen; Automatic takes the colour away', () => {
		const { sections, color } = seriesPicker('red/40', 'vibrant')
		pick(sections()[1], 'Teal')
		expect(color()).toBe('#14b8a6/40')
		expect(on(sections()[1])).toEqual(['Teal'])
		pick(sections()[2], '100% opacity')
		expect(color()).toBe('#14b8a6')
		pick(sections()[1], 'Automatic')
		expect(color()).toBeUndefined()
	})

	// Mutant killed: no opacity row for Automatic (the picker would grow when a colour is picked), or one that picks.
	test('the opacity row is dimmed while the series is Automatic', () => {
		const { sections, color } = seriesPicker(undefined)
		const idle = sections()[2]
		expect([idle.title, idle.disabled]).toEqual(['Opacity (needs a colour)', true])
		pick(idle, '40% opacity')
		expect(color()).toBeUndefined()
	})
})

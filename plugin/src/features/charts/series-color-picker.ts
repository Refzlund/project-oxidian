/*
	──────────────────────────────
	   A chart series' colour picker
	──────────────────────────────
	What the chart editor's colour button opens (`ChartEditor.svelte`), where the place holding the chart
	keeps the colour tabs (`shared/color-tabs.ts`): the same picker as a spreadsheet's colours, "Automatic"
	(the chart's own colour for the series) first in every tab, the chart's palette as Faded, then the opacity.
*/

import { alphaOf, parseColor, strokeCss, withAlpha } from '../../shared/colors'
import { colorTabSections, type ColorHost } from '../../shared/color-tabs'
import { idleOpacitySection, opacitySection } from '../../shared/picker-swatches'
import type { PickerSection } from '../../shared/visual-picker'
import type { ChartDefinition } from './definition'
import { seriesColors, withSeriesColor, withSeriesOpacity } from './editor-model'

/**
 * @description A series' colour as picker sections: the colour tabs and the opacity (dimmed while the
 *   series is Automatic, which has no colour of its own to fade). A new colour keeps the opacity chosen.
 * @param definition - the chart now (asked again on every drawing, as each pick changes it)
 * @param index - the series, from 0
 * @param change - takes the chart with the series recoloured
 */
export function seriesColorSections(definition: () => ChartDefinition, index: number, change: (next: ChartDefinition) => void, colors: ColorHost): PickerSection<unknown>[] {
	const color = () => definition().series?.[index]?.color
	const sections = colorTabSections({
		host: colors,
		unset: { value: 'none', label: 'Automatic', css: '' },
		themeNames: seriesColors,
		css: strokeCss,
		now: () => parseColor(color() ?? 'none').base,
		pick: (value) => change(withSeriesColor(definition(), index, value === 'none' ? undefined : value))
	})
	const now = color()
	if (!now) return [...sections, idleOpacitySection('Opacity (needs a colour)')]
	const { base } = parseColor(now)
	return [...sections, opacitySection((alpha) => strokeCss(withAlpha(base, alpha)), () => alphaOf(color() ?? ''), (alpha) => change(withSeriesOpacity(definition(), index, alpha)))]
}

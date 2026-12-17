/*
	──────────────────────────────
	   The drawing's colour menus
	──────────────────────────────
	What the drawing editor's colour menus show (a line's colour, a fill, text, a text box's background, a
	line label's background, a one-colour mind map's lines): the colour tabs (`shared/color-tabs.ts`:
	Vibrant, Faded, My Palette with its pipette), then how opaque the colour is. `Drawing.svelte` opens each
	menu and says what it sets; this file decides what the menu offers, without the editor.

	→ KEY: a colour picked keeps the opacity the current one has (`red/50` → `#3b82f6/50`), however it came: a
	  swatch, "Add colour…" or the pipette. `none` and '' ("Same as the line") have none to keep, and no
	  opacity row.
*/

import { alphaOf, colorNames, parseColor, strokeCss, withAlpha } from '../../shared/colors'
import { colorTabSections, type ColorHost } from '../../shared/color-tabs'
import { opacitySection, type SwatchChoice } from '../../shared/picker-swatches'
import type { PickerSection } from '../../shared/visual-picker'

/** The theme colours a drawing offers (Faded): all but `muted`, as its colour menus always had. */
export const drawingThemeColors = colorNames.filter((name) => name !== 'muted')

/** The theme's text colour as the swatch for none: a line's colour, a text box's text, a mind map's lines. */
export const defaultSwatch: SwatchChoice = { value: 'default', label: 'Default', css: strokeCss('default') }

/**
 * @description The swatch for taking the element's own line colour (text on a shape, a label's
 *   background), stored as none ('').
 * @param line - the line's colour now, which the swatch is drawn in
 */
export function sameAsLineSwatch(line: string | undefined): SwatchChoice {
	return { value: '', label: 'Same as the line', css: strokeCss(line) }
}

/** One of the drawing editor's colour menus, as `Drawing.svelte` opens it. */
export interface DrawingColorMenu {
	/** The colour tabs' host (`DrawingHost.colors`); without one, Faded's swatches alone. */
	host: ColorHost | undefined
	/** The swatch for no colour of the element's own, first in every tab ("Default", "No fill", "Same as the line"). */
	unset: SwatchChoice
	/** How a swatch's colour is drawn: as a line's (`strokeCss`), or a fill's. */
	css: (value: string) => string
	/** How the opacity row's tiles are drawn, when not as the swatches are (a fill's real tint). */
	opacityCss?: (value: string) => string
	/** The colour now, with its opacity; the unset swatch's value for none. */
	now: string
	/** Sets the colour, with its opacity. */
	pick: (value: string) => void
	/** Shown small above the tabs, in a menu with other sections ("Line colour"). */
	title?: string
}

/**
 * @description A drawing colour menu's sections: the colour tabs, Faded offering the drawing's theme colours
 *   but the unset one (first in every tab already), then, for a colour, its opacity.
 * @param menu - what the menu sets and how it draws
 * @returns sections for `pickerMenu`
 * @example drawingColorSections({ host, unset: defaultSwatch, css: strokeCss, now: 'red/50', pick: setStroke })
 */
export function drawingColorSections(menu: DrawingColorMenu): PickerSection<unknown>[] {
	const { base } = parseColor(menu.now)
	const sections = colorTabSections({
		host: menu.host,
		unset: menu.unset,
		themeNames: drawingThemeColors.filter((name) => name !== menu.unset.value),
		css: menu.css,
		title: menu.title,
		now: () => base,
		// (`default` keeps it too, as a line's "Default" at 50% is the text colour at 50%.)
		pick: (value) => menu.pick(value && value !== 'none' ? withAlpha(value, alphaOf(menu.now)) : value)
	})
	if (!base || base === 'none') return sections
	const tiles = menu.opacityCss ?? menu.css
	return [...sections, opacitySection((alpha) => tiles(withAlpha(base, alpha)), () => alphaOf(menu.now), (alpha) => menu.pick(withAlpha(base, alpha)))]
}

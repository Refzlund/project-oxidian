/*
	──────────────────────────────
	   Colour swatches in tabs
	──────────────────────────────
	A colour picker's swatches in three sets, with tabs across their top (`visual-picker.ts` sections):
	"Vibrant", bright `#hex` colours drawn solid; "Faded", the theme's colours by name (a fill is a light tint
	of one, and they follow light and dark themes); and "My Palette", the person's own colours
	(`color-palette.ts`), added with the system's colour picker. The spreadsheet's colour pickers use it; any
	other picker can, with a `ColorHost`.

	→ KEY: the tab last shown is shown next, in every picker using these tabs, whichever note it is in
	  (`ColorHost.tab`; the plugin keeps it on the device, `color-host.ts`).
	→ KEY: every tab starts with the picker's swatch for no colour of its own ("No fill", "Default"), so
	  taking a colour away never needs another tab.
	→ The opacity is the caller's: a picked colour arrives bare, and the caller keeps the opacity the current
	  one has, as the pickers did before there were tabs.
	→ NOTE: a colour that is in none of the tabs shown (a hex pasted in, or one in another tab) rings no swatch.
*/

import { fullHex } from './colors'
import { maxPaletteColors, paletteHas, withoutPaletteColor, withPaletteColor } from './color-palette'
import { swatchSection, type SwatchChoice } from './picker-swatches'
import { section, svgEl, type PickerSection } from './visual-picker'

/** The tabs, in the order shown. */
export const colorTabs = [
	{ id: 'vibrant', label: 'Vibrant' },
	{ id: 'faded', label: 'Faded' },
	{ id: 'palette', label: 'My Palette' }
] as const

/** A tab of colours: `vibrant`, `faded` or `palette` (My Palette). */
export type ColorTab = (typeof colorTabs)[number]['id']

/** The tab shown the first time, before one was picked: the theme's colours, as the pickers had before tabs. */
export const firstColorTab: ColorTab = 'faded'

/**
 * @description A tab read back from storage, or the first tab when it isn't one (nothing kept yet, or a value
 *   a newer version wrote).
 * @param value - what was stored
 */
export function colorTabOf(value: unknown): ColorTab {
	return colorTabs.find((tab) => tab.id === value)?.id ?? firstColorTab
}

/**
 * The Vibrant tab's colours: saturated, mid-bright ones round the colour wheel, then black, grey and white.
 * As a solid fill each gets black or white text, whichever reads on it (`display.ts` `cellInk`).
 */
export const vibrantColors: readonly { hex: string; name: string }[] = [
	{ hex: '#ef4444', name: 'Red' },
	{ hex: '#f97316', name: 'Orange' },
	{ hex: '#f59e0b', name: 'Amber' },
	{ hex: '#facc15', name: 'Yellow' },
	{ hex: '#84cc16', name: 'Lime' },
	{ hex: '#22c55e', name: 'Green' },
	{ hex: '#14b8a6', name: 'Teal' },
	{ hex: '#06b6d4', name: 'Cyan' },
	{ hex: '#0ea5e9', name: 'Sky blue' },
	{ hex: '#3b82f6', name: 'Blue' },
	{ hex: '#6366f1', name: 'Indigo' },
	{ hex: '#8b5cf6', name: 'Violet' },
	{ hex: '#d946ef', name: 'Magenta' },
	{ hex: '#ec4899', name: 'Pink' },
	{ hex: '#000000', name: 'Black' },
	{ hex: '#6b7280', name: 'Grey' },
	{ hex: '#ffffff', name: 'White' }
]

/** What the colour tabs keep and ask for beyond the picker: the plugin's (`color-host.ts`), or a test's. */
export interface ColorHost {
	/** The tab last shown, on this device (`firstColorTab` before one was picked). */
	tab(): ColorTab
	/** Remembers the tab shown, for the next picker opened. */
	setTab(tab: ColorTab): void
	/** The person's own colours, each `#rrggbb`, in the order added. */
	palette(): readonly string[]
	/** Keeps the person's own colours (in the plugin's settings, which reach every device). */
	setPalette(palette: string[]): void
	/**
	 * Opens the system's colour picker.
	 * @param start - the colour it starts at, `#rrggbb`
	 * @param chosen - gets the colour picked; never called when the picker is cancelled, nor for OK on the
	 *   colour it opened at (see `colorTabSections`)
	 */
	askColor(start: string, chosen: (color: string) => void): void
	/** Tells the person something (that their palette is full). */
	notify(message: string): void
}

/** What a picker gives `colorTabSections`. */
export interface ColorTabsOptions {
	host: ColorHost
	/** The swatch for no colour of the picker's own ("No fill", "Default"), first in every tab. */
	unset: SwatchChoice
	/** The theme colours (`colorNames`) the Faded tab offers. */
	themeNames: readonly string[]
	/** How a colour value is drawn: `fillCss` for a fill (a theme colour's tint), `strokeCss` for text and lines. */
	css: (value: string) => string
	/** A swatch's name from its colour's ("Red", "Sky blue", "#ff8800"): as it is when absent, "Red borders" for borders. */
	label?: (name: string) => string
	/** The colour chosen now, without its opacity (the unset swatch's value for none). */
	now: () => string
	/** Called with the colour picked (or the unset swatch's value), without an opacity. */
	pick: (value: string) => void
}

/** The values of My Palette's two adding swatches (no colour is called either). */
const addValue = 'add'
const addNowValue = 'add-now'

/**
 * @description A colour picker's swatches with the tabs over them: the tabs, then the tab's swatches (the
 *   unset one first; on My Palette, each colour removable, then the colour now when it is a `#hex` not in
 *   the palette, to add as it is, and "Add colour…" last). Picking a tab shows it, here and in the next
 *   picker opened. The swatches keep three rows' room, so switching tabs doesn't move the picture; a long
 *   palette makes them taller.
 *
 * → KEY: the colour now gets a swatch of its own because the system's colour picker can't add it: opened at
 *   it, OK changes nothing, and a colour input fires no event for a value it already holds (Chromium), so
 *   that OK can't be told from Cancel.
 * @returns two picker sections: the tabs, the swatches
 */
export function colorTabSections(options: ColorTabsOptions): PickerSection<unknown>[] {
	const { host, unset, css } = options
	const label = options.label ?? ((name: string) => name)
	const tab = host.tab()
	const swatch = (value: string, name: string): SwatchChoice => ({ value, label: label(name), css: css(value) })

	/** One of the person's own colours, which can be taken out of their palette. */
	const own = (hex: string): SwatchChoice => ({ ...swatch(hex, hex), remove: () => host.setPalette(withoutPaletteColor(host.palette(), hex)) })
	// (Hex codes compared long and in lower case: a cell's `#F80` is the palette's `#ff8800`.)
	const now = () => fullHex(options.now()) ?? options.now()
	/** The colour now, when it is a `#hex` not in the palette yet: a swatch adding it as it is. */
	const current = fullHex(options.now())
	const addNow: SwatchChoice[] =
		current && !paletteHas(host.palette(), current) ? [{ value: addNowValue, label: `Add ${current}, the colour now`, css: css(current), action: true, plus: true }] : []
	const colors: SwatchChoice[] =
		tab === 'vibrant'
			? vibrantColors.map((c) => swatch(c.hex, c.name))
			: tab === 'faded'
				? options.themeNames.map((name) => swatch(name, name[0].toUpperCase() + name.slice(1)))
				: [...host.palette().map(own), ...addNow, { value: addValue, label: 'Add colour…', css: '', action: true }]

	const tabs = section<ColorTab>({
		tabs: true,
		columns: colorTabs.length,
		cell: { w: 70, h: 24 },
		options: colorTabs.map((t) => ({ value: t.id, label: t.label, draw: (g: SVGGElement, w: number, h: number) => drawTab(g, w, h, t.label) })),
		isOn: (id) => id === tab,
		pick: (id) => host.setTab(id),
		backdrop: (g, w, h) => void svgEl('line', { class: 'oxidian-picker-tab-line', x1: 0, x2: w, y1: h - 0.5, y2: h - 0.5 }, g)
	})
	const pick = (value: string) => {
		if (value === addValue) askColor(options)
		else if (value === addNowValue && current) addToPalette(host, current)
		else options.pick(value)
	}
	return [tabs, { ...swatchSection([unset, ...colors], now, pick), rows: 3 }]
}

/**
 * Asks for a colour with the system's colour picker (starting at the current one, when that is a hex code),
 * adds it to My Palette (`addToPalette`) and applies it.
 *
 * → NOTE: the picker's menu closes as the system's colour picker opens: an Obsidian menu hides on any click
 *   outside it, and opening the picker is a click on its (hidden) colour input. The colour is applied
 *   to the selection all the same, as the drawing editor's "Custom colour…" is.
 */
function askColor({ host, now, pick }: ColorTabsOptions) {
	host.askColor(fullHex(now()) ?? '#888888', (picked) => {
		const color = fullHex(picked)
		if (!color) return
		addToPalette(host, color)
		pick(color)
	})
}

/** Adds a colour to My Palette, unless it is there already; a full palette is said so instead. */
function addToPalette(host: ColorHost, color: string) {
	const palette = host.palette()
	if (paletteHas(palette, color)) return
	if (palette.length < maxPaletteColors) host.setPalette(withPaletteColor(palette, color))
	else host.notify(`My Palette holds ${maxPaletteColors} colours. To add another, remove one: its ×, or Delete on it.`)
}

/** Draws a tab centred in a `w` × `h` cell: its name (squeezed when long), and a bar under it shown when it is the open tab. */
function drawTab(g: SVGGElement, w: number, h: number, text: string) {
	const room = w - 8
	const name = svgEl('text', { class: 'oxidian-picker-label', x: w / 2, y: h / 2 + 3, 'text-anchor': 'middle' }, g)
	// (Roughly 6.5 px a character at the picker's 12 px: over that, the name is squeezed into the room.)
	if (text.length * 6.5 > room) {
		name.setAttribute('textLength', String(room))
		name.setAttribute('lengthAdjust', 'spacingAndGlyphs')
	}
	name.textContent = text
	svgEl('line', { class: 'oxidian-picker-tab-bar', x1: 8, x2: w - 8, y1: h - 1.5, y2: h - 1.5 }, g)
}

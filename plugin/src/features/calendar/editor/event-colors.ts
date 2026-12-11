/*
	The swatches in the event editor's colour pop-up (shared/picker-swatches.ts draws them): "Automatic"
	first (no `Color` on the note: the view's Colour by decides, else the default colour), then a fixed
	palette, then a custom colour from the system's picker. `Color` is stored without "#" (YAML would read
	it as a comment).
*/

import type { SwatchChoice } from '../../../shared/picker-swatches'

/** The value of the "Automatic" swatch: the event has no `Color` of its own. */
export const AUTOMATIC_COLOR = 'automatic'
/** The value of the custom-colour swatch. */
export const CUSTOM_COLOR = 'custom'

/** The palette to pick from (Google Calendar's event colours, for familiarity). */
export const PALETTE: readonly { hex: string; name: string }[] = [
	{ hex: '#d50000', name: 'Tomato' },
	{ hex: '#e67c73', name: 'Flamingo' },
	{ hex: '#f4511e', name: 'Tangerine' },
	{ hex: '#f6bf26', name: 'Banana' },
	{ hex: '#33b679', name: 'Sage' },
	{ hex: '#0b8043', name: 'Basil' },
	{ hex: '#039be5', name: 'Peacock' },
	{ hex: '#3f51b5', name: 'Blueberry' },
	{ hex: '#7986cb', name: 'Lavender' },
	{ hex: '#8e24aa', name: 'Grape' },
	{ hex: '#616161', name: 'Graphite' }
]

/**
 * @description A `Color` value as CSS: a lower-case `#hex`, or the text as written (a CSS name). Only 3 and 6
 * digits are a hex, as the engine's `hexColor` reads them, so the editor and the views draw the same colour.
 */
export const colorCss = (value: string) => (/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? `#${value}` : value).toLowerCase()

/**
 * @description The pop-up's swatches.
 * @param automatic - the colour the event has without a `Color` of its own (the first swatch)
 * @param own - the event's `Color` as stored, or null for none
 */
export function colorChoices(automatic: string, own: string | null): SwatchChoice[] {
	const seen = new Set<string>()
	const fixed: SwatchChoice[] = []
	const add = (css: string, label: string) => {
		const key = css.toLowerCase()
		if (seen.has(key)) return
		seen.add(key)
		fixed.push({ value: key, label, css: key })
	}
	for (const colour of PALETTE) add(colour.hex, colour.name)
	const custom = own && !seen.has(colorCss(own)) ? colorCss(own) : ''
	return [{ value: AUTOMATIC_COLOR, label: 'Automatic', css: automatic }, ...fixed, { value: CUSTOM_COLOR, label: 'Custom colour…', css: custom }]
}

/**
 * @description Which swatch is the event's colour now: Automatic when it has none of its own, else
 * the matching swatch, else the custom one.
 */
export function chosenColor(choices: readonly SwatchChoice[], own: string | null): string {
	if (!own) return AUTOMATIC_COLOR
	const css = colorCss(own)
	return choices.some((c) => c.value === css) ? css : CUSTOM_COLOR
}

/**
 * @description The colour button's name for a screen reader, naming the colour it shows: "Colour:
 * Automatic", "Colour: Tomato", or the custom colour as written.
 * @param own - the event's `Color` as stored, or null for none
 */
export function colorLabel(own: string | null): string {
	if (!own) return 'Colour: Automatic'
	const css = colorCss(own)
	return `Colour: ${PALETTE.find((c) => c.hex === css)?.name ?? `custom, ${css}`}`
}

/** @description What `Color` stores for a picked swatch: null for Automatic, else the hex without "#". */
export function storedColor(value: string): string | null {
	return value === AUTOMATIC_COLOR ? null : value.replace(/^#/, '')
}

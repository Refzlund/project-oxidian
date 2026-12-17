/*
	──────────────────────────────
	   Colour swatches in a picker
	──────────────────────────────
	A `visual-picker.ts` section of round colour swatches, the chosen one ringed in the accent colour, and
	"none" drawn crossed out, and "custom" (the system's colour picker) drawn as a little colour wheel. The
	drawing editor, the spreadsheet's style bar and the calendar's event colour all draw their swatches with it.
*/

import { opacityLevels, strokeCss, withAlpha } from './colors'
import { section, svgEl, type PickerSection } from './visual-picker'

/** One swatch: the value picked, its name (tooltip and screen readers), and the CSS colour drawn. */
export interface SwatchChoice {
	/** What `pick` receives; `none` is drawn crossed out (no colour). */
	value: string
	/** The colour's name, such as "Red" or "No fill". */
	label: string
	/** The CSS colour the swatch is filled with (ignored for `none`, `add` and `pipette`). */
	css: string
	/** Takes the swatch's colour away (one of the person's own, `color-palette.ts`); see `PickerOption.remove`. */
	remove?: () => void
	/** Picking it does something rather than choosing it ("Add colour…"); see `PickerOption.action`. */
	action?: boolean
	/** Drawn with a small plus: a colour picking adds (to one's own colours). */
	plus?: boolean
}

/**
 * A picker section of colour swatches, six to a row.
 *
 * @param choices - The swatches, in order.
 * @param now - The value chosen now (ringed); one matching no choice rings none.
 * @param pick - Called with the picked swatch's value.
 * @param title - Shown small above the swatches (and read out); none by default.
 */
export function swatchSection(choices: readonly SwatchChoice[], now: () => string, pick: (value: string) => void, title?: string): PickerSection<unknown> {
	return section({
		title,
		columns: 6,
		cell: { w: 30, h: 30 },
		options: choices.map((c) => ({ value: c.value, label: c.label, draw: (g: SVGGElement, w: number, h: number) => drawSwatch(g, w, h, c), remove: c.remove, action: c.action })),
		isOn: (v) => now() === v,
		pick
	})
}

/** Lucide's pipette, in its 24 × 24 box. */
const pipetteGlyph = ['m2 22 1-1h3l9-9', 'M3 21v-3l9-9', 'm15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z']

/**
 * Draws one swatch centred in a `w` × `h` cell: the ring (shown when chosen or hovered) round a filled disc.
 * `none` is drawn crossed out; `custom` (the system's colour picker) as a little colour wheel until a custom
 * colour is chosen, then as that colour; `add` (a colour added to one's own, `color-tabs.ts`) as a plus in a
 * dashed circle; `pipette` (a colour taken from the screen, `color-tabs.ts`) as a pipette. A swatch with
 * `plus` has a small plus in its corner.
 */
export function drawSwatch(g: SVGGElement, w: number, h: number, c: SwatchChoice) {
	svgEl('circle', { class: 'oxidian-picker-ring', cx: w / 2, cy: h / 2, r: 12 }, g)
	if (c.value === 'pipette') {
		const glyph = svgEl('g', { class: 'oxidian-picker-tool-glyph', transform: `translate(${w / 2 - 8} ${h / 2 - 8}) scale(${16 / 24})` }, g)
		for (const d of pipetteGlyph) svgEl('path', { d }, glyph)
	} else if (c.value === 'none') {
		svgEl('circle', { class: 'oxidian-picker-swatch is-none', cx: w / 2, cy: h / 2, r: 8.5 }, g)
		svgEl('line', { class: 'oxidian-picker-swatch-slash', x1: w / 2 - 6, y1: h / 2 + 6, x2: w / 2 + 6, y2: h / 2 - 6 }, g)
	} else if (c.value === 'add') {
		svgEl('circle', { class: 'oxidian-picker-swatch is-add', cx: w / 2, cy: h / 2, r: 8.5 }, g)
		svgEl('path', { class: 'oxidian-picker-swatch-plus', d: `M${w / 2 - 4.5},${h / 2} H${w / 2 + 4.5} M${w / 2},${h / 2 - 4.5} V${h / 2 + 4.5}` }, g)
	} else if (c.value === 'custom' && !c.css) {
		const hues = ['#e5484d', '#f5a524', '#f7d61c', '#30a46c', '#0091ff', '#8e4ec6']
		const r = 8.5
		hues.forEach((hue, k) => {
			const a0 = (k / hues.length) * Math.PI * 2
			const a1 = ((k + 1) / hues.length) * Math.PI * 2
			svgEl('path', { d: `M${w / 2},${h / 2} L${w / 2 + r * Math.cos(a0)},${h / 2 + r * Math.sin(a0)} A${r},${r} 0 0,1 ${w / 2 + r * Math.cos(a1)},${h / 2 + r * Math.sin(a1)} Z`, style: `fill: ${hue}; stroke: none` }, g)
		})
	} else svgEl('circle', { class: 'oxidian-picker-swatch', cx: w / 2, cy: h / 2, r: 8.5, style: `fill: ${swatchFill(c.css)}` }, g)
	if (c.plus) {
		svgEl('circle', { class: 'oxidian-picker-swatch-badge', cx: w / 2 + 6.5, cy: h / 2 + 6.5, r: 4.5 }, g)
		svgEl('path', { class: 'oxidian-picker-swatch-plus', d: `M${w / 2 + 4.5},${h / 2 + 6.5} H${w / 2 + 8.5} M${w / 2 + 6.5},${h / 2 + 4.5} V${h / 2 + 8.5}` }, g)
	}
}

/**
 * @description A swatch's colour made safe to write into a `style` attribute. The colour can come from a
 * note (an event's `Color`), so `x; filter: url(https://…)` would add declarations of its own and fetch
 * a URL when the pop-up opens. Only the characters a colour needs are let through (`#hex`, names,
 * `rgb(…)`, `var(--…)`, `color-mix(in srgb, …, 40%)`, and the `/` of `rgb(0 0 0 / 50%)`): no `;`,
 * `:`, quotes, backslashes (escapes), `*` (so no comments) or `url`. Anything else draws an empty swatch.
 * @param css - the swatch's colour as given
 */
export function swatchFill(css: string): string {
	return /^[\w\s#(),./%-]+$/.test(css) && !/url\s*\(/i.test(css) ? css : 'none'
}

/**
 * A picker section of opacity steps (`opacityLevels`, 100% to 20%): each a small tile of the colour at that
 * opacity over a checkerboard, so how see-through it is shows. The colour's own value is kept; only its
 * opacity changes (see `withAlpha`).
 *
 * @param cssAt - The CSS colour the tiles show at an opacity in percent (the current colour, faded).
 * @param now - The current opacity in percent (ringed when it is one of the steps).
 * @param pick - Called with the picked opacity in percent.
 * @param title - Shown small above the tiles (and read out); "Opacity" by default.
 */
export function opacitySection(cssAt: (alpha: number) => string, now: () => number, pick: (alpha: number) => void, title = 'Opacity'): PickerSection<unknown> {
	return section<number>({
		title,
		columns: opacityLevels.length,
		cell: { w: 36, h: 26 },
		options: opacityLevels.map((alpha) => ({ value: alpha, label: `${alpha}% opacity`, draw: (g: SVGGElement, w: number, h: number) => drawOpacity(g, w, h, cssAt(alpha)) })),
		isOn: (v) => now() === v,
		pick
	})
}

/**
 * The opacity row while there is no colour to fade ("No fill", no colour of its own): there, so the picker
 * doesn't change size when a colour is picked, but dimmed and doing nothing, its title saying why.
 *
 * @param title - Says what the row waits for: "Opacity (needs a fill)".
 */
export function idleOpacitySection(title: string): PickerSection<unknown> {
	return { ...opacitySection((alpha) => strokeCss(withAlpha('default', alpha)), () => -1, () => {}, title), disabled: true }
}

/** Size of a checkerboard square, in picker units. */
const checker = 4

/** Draws one opacity tile centred in a `w` × `h` cell: a checkerboard, the faded colour over it, and the ring. */
function drawOpacity(g: SVGGElement, w: number, h: number, css: string) {
	const tw = 28
	const th = 16
	const x = (w - tw) / 2
	const y = (h - th) / 2
	svgEl('rect', { class: 'oxidian-picker-ring', x: x - 3, y: y - 3, width: tw + 6, height: th + 6, rx: 6 }, g)
	svgEl('rect', { class: 'oxidian-picker-checker-light', x, y, width: tw, height: th, rx: 3 }, g)
	for (let row = 0; row < th / checker; row++) {
		for (let col = 0; col < tw / checker; col++) {
			if ((row + col) % 2) svgEl('rect', { class: 'oxidian-picker-checker-dark', x: x + col * checker, y: y + row * checker, width: checker, height: checker }, g)
		}
	}
	svgEl('rect', { class: 'oxidian-picker-swatch', x, y, width: tw, height: th, rx: 3, style: `fill: ${css}` }, g)
}

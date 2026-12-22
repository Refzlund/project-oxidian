import type { Menu } from 'obsidian'
import type { NumberRange } from '../../shared/number-field'
import { pickerMenu, section, svgEl, type PickerSection } from '../../shared/visual-picker'
import type { EdgeLook } from './line-style'
import type { StrokeEdges, StrokeElement } from './model'

/*
	──────────────────────────────
	   Sizes: text, lines, pens
	──────────────────────────────
	The style bar's *Text size*, *Line width* and *Pen size* menus: ready-made sizes, and a field for any other
	(`shared/number-field.ts`). `Drawing.svelte` says what they show and set.

	→ KEY: a size is in the drawing's units, which in a PDF are points. A form's own text is mostly 8 to 12 points, so
	  the text sizes start there, and a line can be as thin as a hairline.
	→ KEY: but a PEN's size is in pixels on screen, at any zoom (`penUnits`): zoomed in to write small, it writes fine.
	  The strokes it draws keep theirs in the drawing's units, as everything does.
*/

/** What a size menu shows and sets. */
export interface SizeMenu {
	/** The size now; undefined while the things selected have different ones. */
	value: number | undefined
	/** Sets it; `again` when it's part of the change just made (`NumberFieldSpec.set`). */
	pick: (value: number, again?: boolean) => void
}

/** A ready-made size. */
interface SizeChoice {
	value: number
	label: string
}

/** (Labels in shapes start at 16, text boxes at 20.) */
const textSizes: readonly number[] = [8, 10, 12, 14, 16, 20, 28, 40]
const lineWidths: readonly SizeChoice[] = [
	{ value: 0.5, label: 'Hairline' },
	{ value: 1, label: 'Thin' },
	{ value: 2, label: 'Medium' },
	{ value: 4, label: 'Thick' },
	{ value: 8, label: 'Extra thick' }
]
const penSizes: readonly SizeChoice[] = [
	{ value: 1, label: 'Extra fine' },
	{ value: 2, label: 'Fine' },
	{ value: 4, label: 'Medium' },
	{ value: 8, label: 'Thick' },
	{ value: 14, label: 'Extra thick' }
]

/** The sizes that can be typed. */
export const textSizeRange: NumberRange = { min: 1, max: 400, step: 1 }
export const lineWidthRange: NumberRange = { min: 0.25, max: 100, step: 0.25 }
export const penSizeRange: NumberRange = { min: 0.25, max: 100, step: 0.25 }

/** How large each text size's letter is drawn in the menu: closer together than the sizes are, to fit. */
const letterSizes: Record<number, number> = { 8: 9, 10: 11, 12: 13, 14: 15, 16: 17, 20: 20, 28: 25, 40: 31 }

/** A width's name and number, as it's read out: "Thin, 1". */
const labelled = ({ value, label }: SizeChoice) => `${label}, ${value}`

/** A choice's number, drawn at (x, y). */
function drawNumber(g: SVGGElement, value: number, x: number, y: number, anchor: 'middle' | 'end') {
	svgEl('text', { x, y, 'text-anchor': anchor, class: 'oxidian-picker-number' }, g).textContent = String(value)
}

/** The number field under a size menu's choices, chosen while none of them is the size now. */
const sizeField = (size: () => SizeMenu, choices: readonly number[], range: NumberRange, label: string) => ({
	...range,
	label,
	value: () => size().value,
	isOn: () => size().value !== undefined && !choices.includes(size().value!),
	set: (value: number, again: boolean) => size().pick(value, again)
})

/**
 * The *Text size* menu: letters of each size on two baselines, and a field.
 * @param size - asked again for each drawing of the menu
 */
export function textSizeMenu(size: () => SizeMenu): Menu {
	const columns = 4
	const cell = { w: 44, h: 44 }
	const base = cell.h - 16
	const sections = (): PickerSection<unknown>[] => [
		section({
			columns,
			cell,
			backdrop: (g, w) => {
				for (let row = 0; row < textSizes.length / columns; row++) svgEl('line', { class: 'oxidian-picker-frame', x1: 6, x2: w - 6, y1: row * cell.h + base, y2: row * cell.h + base }, g)
			},
			options: textSizes.map((value) => ({
				value,
				label: String(value),
				draw: (g: SVGGElement, w: number) => {
					svgEl('text', { x: w / 2, y: base, 'text-anchor': 'middle', 'font-size': letterSizes[value], class: 'oxidian-picker-letter' }, g).textContent = 'A'
					drawNumber(g, value, w / 2, base + 12, 'middle')
				}
			})),
			isOn: (v) => size().value === v,
			pick: (v) => size().pick(v)
		})
	]
	return pickerMenu('Text size', sections, sizeField(size, textSizes, textSizeRange, 'Size'))
}

/**
 * The *Line width* or *Pen size* menu: lines of each thickness, one above the other, and a field.
 * @param size - asked again for each drawing of the menu
 */
export function lineSizeMenu(kind: 'line' | 'pen', size: () => SizeMenu): Menu {
	const choices = kind === 'pen' ? penSizes : lineWidths
	const sections = (): PickerSection<unknown>[] => [
		section({
			columns: 1,
			cell: { w: 144, h: 25 },
			options: choices.map((c) => ({
				value: c.value,
				label: labelled(c),
				draw: (g: SVGGElement, w: number, h: number) => {
					svgEl('line', { x1: 14, x2: w - 38, y1: h / 2, y2: h / 2, style: `stroke-width: ${kind === 'pen' ? Math.min(12, c.value) : c.value * 1.5}` }, g)
					drawNumber(g, c.value, w - 10, h / 2 + 3.5, 'end')
				}
			})),
			isOn: (v) => size().value === v,
			pick: (v) => size().pick(v)
		})
	]
	return pickerMenu(kind === 'pen' ? 'Pen size' : 'Line width', sections, sizeField(size, choices.map((c) => c.value), kind === 'pen' ? penSizeRange : lineWidthRange, kind === 'pen' ? 'Size' : 'Width'))
}

/** The *Ends and corners* part of the line style menu: a corner of a thick line, rounded and square. */
export function edgesSection(now: () => StrokeEdges, pick: (edges: StrokeEdges) => void): PickerSection<unknown> {
	const looks: Record<StrokeEdges, EdgeLook> = { round: { cap: 'round', join: 'round' }, square: { cap: 'butt', join: 'miter' } }
	return section<StrokeEdges>({
		title: 'Ends and corners',
		columns: 2,
		cell: { w: 76, h: 30 },
		options: (['round', 'square'] as const).map((edges) => ({
			value: edges,
			label: edges === 'round' ? 'Rounded' : 'Square',
			draw: (g: SVGGElement, w: number, h: number) =>
				void svgEl('polyline', { points: `${w / 2 - 14},${h / 2 + 6} ${w / 2 - 14},${h / 2 - 5} ${w / 2 + 16},${h / 2 - 5}`, style: `stroke-width: 7; stroke-linecap: ${looks[edges].cap}; stroke-linejoin: ${looks[edges].join}` }, g)
		})),
		isOn: (v) => now() === v,
		pick
	})
}

/** What a highlighter's stroke is wider than its pen size (`Drawing.svelte` draws it so). */
export const highlighterWidth = 4

/** A pen's size on screen, in pixels, as the drawing units a stroke keeps, at a zoom; short enough to save. */
export const penUnits = (pixels: number, zoom: number) => Math.max(0.01, Math.round((pixels / zoom) * 1000) / 1000)

/** A stroke's size in drawing units as pixels on screen at a zoom (`penUnits`' way back, to the size picked). */
export const penPixels = (units: number, zoom: number) => Math.round(units * zoom * 100) / 100

/** A pen stroke's size as the *Pen size* menu has it: as seen at this zoom; a highlighter's is what its pen was set to. */
export const penSizeOf = (el: StrokeElement, zoom: number) => penPixels(el.highlighter ? el.size / highlighterWidth : el.size, zoom)

/** The stroke drawn at a pen size (`penSizeOf`'s way back). */
export const withPenSize = (el: StrokeElement, size: number, zoom: number): StrokeElement => ({ ...el, size: penUnits(el.highlighter ? size * highlighterWidth : size, zoom) })

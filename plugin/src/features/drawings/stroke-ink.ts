import { parseColor, strokeCss } from '../../shared/colors'
import { type InkLayer, inkLayers, inkPath, type InkOptions, widthSourcesOf } from './ink'
import type { StrokeElement } from './model'

/*
	──────────────────────────────
	   How a stroke's ink is painted
	──────────────────────────────
	Most strokes are one filled path. A pencil's, and one whose opacity follows the pen's pressure, are layers drawn
	one over the other in one colour (`inkLayers`), and a pencil's are seen through the paper's grain. The editor
	draws them itself (`Drawing.svelte`, `layeredInk`); the pen's menu and an embedded page do through `paintInk`.

	→ KEY: the grain is a MASK filled with one small repeating picture, not a filter. A filter (what it was) is worked
	  out for every pixel of the stroke each time it's drawn, and was cut into tiles where one stroke was large: zoomed
	  in, its noise turned into streaks and holes as wide as the pen.
	→ KEY: the grain is as fine as the SCREEN was where the stroke was drawn (`StrokeElement.grain`), so a pencil looks
	  the same drawn at any zoom, and scales with the drawing afterwards.
*/

/** The parts of a stroke its ink is drawn from. */
export type InkOf = Pick<StrokeElement, 'id' | 'points' | 'size' | 'pressure' | 'widthBy' | 'brush' | 'fadeBy' | 'highlighter'>

/**
 * Whether a stroke's points have the pen's pressure by itself, for its opacity to follow. A point has one recorded
 * value: with speed among what its width follows, that's the speed's (times the pressure, with both).
 */
export const hasPressure = (el: Pick<InkOf, 'pressure' | 'widthBy' | 'highlighter'>) => !!el.pressure && !widthSourcesOf(el).includes('speed') && !el.highlighter

/** Whether a stroke's opacity follows the pen's pressure: only ink that has some, and never a highlighter's, which is flat. */
export const fades = (el: Pick<InkOf, 'fadeBy' | 'pressure' | 'widthBy' | 'highlighter'>) => el.fadeBy === 'pressure' && hasPressure(el)

/** Whether a stroke is seen through the paper's grain. */
export const isPencil = (el: Pick<InkOf, 'brush' | 'highlighter'>) => el.brush === 'pencil' && !el.highlighter

/** Whether a stroke is drawn as layers (`strokeLayers`), rather than as one path (`strokePath`). */
export const isLayered = (el: Pick<InkOf, 'brush' | 'fadeBy' | 'pressure' | 'widthBy' | 'highlighter'>) => isPencil(el) || fades(el)

/** What the ink engine draws a stroke with. */
export const inkOptionsOf = (el: InkOf, complete = true): InkOptions => ({ size: el.size, widthBy: widthSourcesOf(el), brush: el.brush ?? 'clean', seed: el.id, complete })

/** A stroke's ink as layers, the first at the bottom: one solid one for a stroke that needs no more. */
export function strokeLayers(el: InkOf, complete = true): InkLayer[] {
	const options = inkOptionsOf(el, complete)
	return isLayered(el) ? inkLayers(el.points, { ...options, fades: fades(el) }) : [{ d: inkPath(el.points, options), opacity: 1 }]
}

/** The layers of strokes drawn before, by their points: a moved, recoloured or redrawn stroke keeps the same ones. */
const keptLayers = new WeakMap<InkOf['points'], { look: string; layers: InkLayer[] }>()

/**
 * @description A saved stroke's layers in its own frame (that of its `points`), worked out once for as long as neither
 *   its points nor its look change. The editor draws every stroke again whenever one changes, and an eraser's sweep
 *   changes one at every move: a page of fading ink would take most of a second each time.
 */
export function savedLayers(el: InkOf): InkLayer[] {
	const look = JSON.stringify([inkOptionsOf(el), isPencil(el), fades(el)])
	const known = keptLayers.get(el.points)
	if (known?.look === look) return known.layers
	const layers = strokeLayers(el)
	keptLayers.set(el.points, { look, layers })
	return layers
}

/**
 * A stroke's colour apart from its opacity: layers are filled with the colour alone and faded together, or they would
 * show through each other.
 */
export function layerColor(stroke: string | undefined): { fill: string; opacity: number | undefined } {
	if (!stroke) return { fill: strokeCss(undefined), opacity: undefined }
	const { base, alpha } = parseColor(stroke)
	return { fill: strokeCss(base), opacity: alpha < 100 ? alpha / 100 : undefined }
}

/*
	The paper's grain.
*/

/** How many pixels the grain's picture is wide and tall. */
const grainSide = 128
/** How many screen pixels it covers where the stroke was drawn: about six specks to a pencil line four pixels wide. */
const grainTile = 20
/** How much ink takes in the paper's deepest hollows. */
const grainFloor = 0.3

/** A number from 0 to 1 that only depends on where it is asked for. */
function speck(x: number, y: number, layer: number): number {
	let v = Math.imul((x * 374761393) ^ (y * 668265263) ^ (layer * 982451653) ^ 5, 1274126177)
	v = Math.imul(v ^ (v >>> 13), 1103515245)
	return ((v ^ (v >>> 16)) >>> 0) / 4294967296
}

/** Smooth noise with specks `cell` pixels wide, which meets itself at the picture's edges. */
function noiseAt(x: number, y: number, cell: number, layer: number): number {
	const around = grainSide / cell
	const [left, top] = [Math.floor(x / cell), Math.floor(y / cell)]
	const eased = (t: number) => t * t * (3 - 2 * t)
	const [tx, ty] = [eased(x / cell - left), eased(y / cell - top)]
	const at = (a: number, b: number) => speck(a % around, b % around, layer)
	const above = at(left, top) * (1 - tx) + at(left + 1, top) * tx
	const below = at(left, top + 1) * (1 - tx) + at(left + 1, top + 1) * tx
	return above * (1 - ty) + below * ty
}

/** How much of a pencil's ink the paper takes at each pixel of the grain's picture (0–1), row by row. */
export function grainValues(): number[] {
	return Array.from({ length: grainSide * grainSide }, (_, i) => {
		const [x, y] = [i % grainSide, Math.floor(i / grainSide)]
		const noise = noiseAt(x, y, 4, 1) * 0.5 + noiseAt(x, y, 2, 2) * 0.35 + noiseAt(x, y, 1, 3) * 0.15
		return grainFloor + (1 - grainFloor) * Math.min(1, Math.max(0, (noise - 0.3) / 0.28))
	})
}

/** How much of a pencil's ink the grain lets through on the whole (0–1), for what draws it without the grain. */
export const grainCover = () => (cover ??= grainValues().reduce((sum, v) => sum + v, 0) / grainSide ** 2)

let cover: number | undefined
let picture: string | undefined

/** The grain as a picture's address (a grey bitmap: white where all the ink takes). Worked out once. */
export function grainPicture(): string {
	if (picture) return picture
	const start = 54 + 256 * 4
	const bytes = new Uint8Array(start + grainSide * grainSide)
	const view = new DataView(bytes.buffer)
	bytes.set([0x42, 0x4d])
	view.setUint32(2, bytes.length, true)
	view.setUint32(10, start, true)
	view.setUint32(14, 40, true)
	view.setInt32(18, grainSide, true)
	view.setInt32(22, grainSide, true)
	view.setUint16(26, 1, true)
	view.setUint16(28, 8, true)
	view.setUint32(34, grainSide * grainSide, true)
	for (let i = 0; i < 256; i++) bytes.set([i, i, i, 0], 54 + i * 4)
	grainValues().forEach((v, i) => (bytes[start + i] = Math.round(255 * v)))
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return (picture = `data:image/bmp;base64,${btoa(binary)}`)
}

/**
 * @description How large the grain's picture is drawn for a pencil stroke, in drawing units: to the nearest of steps a
 *   factor of √2 apart, so strokes drawn at many zooms share a few masks.
 * @param el - the stroke; one drawn before `grain` was kept has it from its pen, as a pen of four pixels
 */
export function grainScale(el: Pick<StrokeElement, 'grain' | 'size'>): number {
	const pixel = el.grain && el.grain > 0 ? el.grain : el.size / 4
	return grainTile * 2 ** (Math.round(Math.log2(Math.max(1e-6, pixel)) * 2) / 2)
}

/** The grain's scale as part of an id. */
export const grainKey = (scale: number) => String(Math.round(Math.log2(scale / grainTile) * 2)).replace('-', 'm')

/** The turn that keeps the grain's rows from lining up with what is drawn. */
export const grainTurn = 'rotate(23)'
/** The box a grain mask is painted over, in drawing units: past any drawing (a mask only shows within its stroke). */
export const grainReach = 1e7

/** Masks made so far, for ids unique in the page. */
let masks = 0

/** The grain mask of a scale in an SVG, made when it has none yet: its id. */
function grainMask(svg: Element, scale: number): string {
	const known = svg.querySelector(`mask[data-grain="${scale}"]`)
	if (known) return known.id
	const make = (tag: string, attrs: Record<string, string | number>, parent: Element) => {
		const el = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag)
		for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value))
		parent.appendChild(el)
		return el
	}
	const id = `oxidian-grain-${++masks}`
	const defs = make('defs', {}, svg)
	const pattern = make('pattern', { id: `${id}-paper`, width: scale, height: scale, patternUnits: 'userSpaceOnUse', patternTransform: grainTurn }, defs)
	make('image', { href: grainPicture(), width: scale, height: scale, preserveAspectRatio: 'none' }, pattern)
	const mask = make('mask', { id, 'data-grain': scale }, defs)
	make('rect', { x: -grainReach, y: -grainReach, width: 2 * grainReach, height: 2 * grainReach, fill: `url(#${id}-paper)` }, mask)
	return id
}

/**
 * @description Paints a stroke's ink into an SVG group, as the editor draws it: its layers, its colour, and a pencil's
 *   grain (a mask added to the group's SVG, shared by its strokes).
 * @param el - the stroke, its points in the group's own units
 * @returns the group the ink is in
 */
export function paintInk(group: SVGGElement, el: InkOf & Pick<StrokeElement, 'stroke' | 'grain'>): SVGGElement {
	const { fill, opacity } = layerColor(el.stroke)
	const make = <K extends 'g' | 'path'>(tag: K, parent: Element) => parent.appendChild(group.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag)) as SVGElementTagNameMap[K]
	const ink = make('g', group)
	ink.style.fill = fill
	ink.style.stroke = 'none'
	if (opacity !== undefined) ink.setAttribute('opacity', String(opacity))
	if (isPencil(el)) ink.setAttribute('mask', `url(#${grainMask(group.ownerSVGElement ?? group, grainScale(el))})`)
	for (const layer of strokeLayers(el)) {
		const path = make('path', ink)
		path.setAttribute('d', layer.d)
		if (layer.opacity < 1) path.setAttribute('fill-opacity', String(layer.opacity))
	}
	return ink
}

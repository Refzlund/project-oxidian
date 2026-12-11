/*
	──────────────────────────────
	   An image's look, as written in the formatting section
	──────────────────────────────
	An image styled by the image bar is wrapped in a mark like any styled text (`<o-4>![[cell.png]]</o-4>`),
	and its rule in the note's formatting section holds its look:

		o-4: image centre; shadow; shape circle; crop 10% 0% 5% 0%
		o-5: caption

	A caption is its own line right under the image, wrapped in a mark whose rule is `caption`. Pure: no
	Obsidian or CodeMirror APIs. `marks.ts` reads and writes these parts through `readImagePart` and
	`imageStyleParts`; `extended.ts` turns them into classes through `imageAttributes`.

	→ KEY: every part is optional. A rule that says nothing about the image leaves it as Obsidian shows it
	  (the theme's own corners, shadow and background, on the left), so a note without a rule looks as it
	  always did.
*/
import { parsePictureStyle, pictureStyles, type PictureStyle } from '../image-properties/parse'

export const imageAligns = ['left', 'centre', 'right'] as const
/** Where the image sits on the page; missing: where Obsidian puts it (on the left). */
export type ImageAlign = (typeof imageAligns)[number]

export const imageShapes = pictureStyles
/** The image's corners, the same shapes a note's picture has; missing: the theme's own (slightly rounded). */
export type ImageShape = PictureStyle

/**
 * How much is cut off each side, in % of the image's own width (left, right) or height (top, bottom),
 * in CSS's order: top, right, bottom, left.
 */
export interface Crop {
	top: number
	right: number
	bottom: number
	left: number
}

/** An image's look; an empty object is an image shown as Obsidian shows it. */
export interface ImageLook {
	align?: ImageAlign
	/**
	 * `false` (`no-shadow`): none of the theme's shadow, background or border around the image, which on a
	 * transparent image outline its box. `true` (`shadow`): Oxidian's own drop shadow. Missing: the theme's.
	 */
	shadow?: boolean
	shape?: ImageShape
	crop?: Crop
}

/** What a rule can say about images: the image's look, or that the line is a caption. */
export interface ImageStyleFields {
	/** Set when the mark is around an image (even an empty look: `image`). */
	image?: ImageLook
	/** The mark is an image's caption: a line under it, smaller and muted, aligned with the image. */
	caption?: true
}

/*
	──────────────────────────────
	   Reading and writing a rule's parts
	──────────────────────────────
*/

/** Reads `centre` / `center` / `middle` and the other alignments, or null. */
function parseAlign(word: string): ImageAlign | null {
	switch (word.toLowerCase()) {
		case 'left':
			return 'left'
		case 'centre':
		case 'center':
		case 'middle':
			return 'centre'
		case 'right':
			return 'right'
		default:
			return null
	}
}

/** A shape as written, or null for a word that isn't one (`parsePictureStyle` falls back, so it's checked first). */
function parseShape(word: string): ImageShape | null {
	const known = /^(rounded|circle|circular|round|square|none)$/i.test(word.trim())
	return known ? parsePictureStyle(word, 'square') : null
}

const percent = /^(\d{1,2}(?:\.\d+)?|100)%?$/

/**
 * Reads `crop 10% 0% 5% 0%` (top, right, bottom, left; `%` optional). One to four values, as CSS's
 * shorthand: `crop 10%` cuts every side by 10%, `crop 10% 5%` top and bottom by 10%, the sides by 5%.
 * Null when a value isn't a percentage or the image would be cut away entirely.
 */
export function parseCrop(arg: string): Crop | null {
	const words = arg.trim().split(/\s+/).filter(Boolean)
	if (words.length < 1 || words.length > 4) return null
	const values: number[] = []
	for (const word of words) {
		const m = percent.exec(word)
		if (!m) return null
		values.push(Number(m[1]))
	}
	const [top, right = top, bottom = top, left = right] = values
	const crop = { top, right, bottom, left }
	return top + bottom < 100 && left + right < 100 ? crop : null
}

/** Rounds to at most one decimal, so a dragged crop doesn't write `12.3456789%`. */
const tidy = (n: number) => Math.round(n * 10) / 10

/** A crop as a rule writes it (always all four values), or '' when it cuts nothing. */
export function cropText(crop: Crop | undefined): string {
	if (!crop || isUncropped(crop)) return ''
	return `crop ${[crop.top, crop.right, crop.bottom, crop.left].map((n) => `${tidy(n)}%`).join(' ')}`
}

export const isUncropped = (crop: Crop) => crop.top === 0 && crop.right === 0 && crop.bottom === 0 && crop.left === 0

/**
 * Reads one part of a rule (`key` its first word, lowercased; `arg` the rest) into `style` when it's
 * about images. Returns false for parts that aren't, so the caller can try others or keep them as unknown.
 */
export function readImagePart(style: ImageStyleFields, key: string, arg: string): boolean {
	const look = () => (style.image ??= {})
	if (key === 'image' && !arg) {
		look()
		return true
	}
	if (key === 'image') {
		const align = parseAlign(arg)
		if (!align) return false
		look().align = align
		return true
	}
	if (key === 'shadow' && !arg) {
		look().shadow = true
		return true
	}
	if ((key === 'no-shadow' && !arg) || (key === 'shadow' && /^(none|off)$/i.test(arg))) {
		look().shadow = false
		return true
	}
	if (key === 'shape') {
		const shape = parseShape(arg)
		if (!shape) return false
		look().shape = shape
		return true
	}
	if (key === 'crop') {
		const crop = parseCrop(arg)
		if (!crop) return false
		if (!isUncropped(crop)) look().crop = crop
		else look()
		return true
	}
	if (key === 'caption' && !arg) {
		style.caption = true
		return true
	}
	return false
}

/** A style's image parts as a rule writes them, in a fixed order; none when it has none. */
export function imageStyleParts(style: ImageStyleFields): string[] {
	const parts: string[] = []
	const look = style.image
	if (look) {
		parts.push(look.align ? `image ${look.align}` : 'image')
		if (look.shadow !== undefined) parts.push(look.shadow ? 'shadow' : 'no-shadow')
		if (look.shape) parts.push(`shape ${look.shape}`)
		const crop = cropText(look.crop)
		if (crop) parts.push(crop)
	}
	if (style.caption) parts.push('caption')
	return parts
}

/*
	──────────────────────────────
	   How it's shown
	──────────────────────────────
	Classes and CSS variables, the same for Live Preview (on the mark and on its line) and Reading view (on
	the rendered `<o-N>` element); `styles.css` does the rest.
*/

/** The classes and CSS variables for a style's image parts. */
export function imageAttributes(style: ImageStyleFields): { cls: string[]; css: Record<string, string> } {
	const cls: string[] = []
	const css: Record<string, string> = {}
	const look = style.image
	if (look) {
		cls.push('oxidian-image')
		if (look.align) cls.push(`oxidian-image--${look.align}`)
		if (look.shadow !== undefined) cls.push(look.shadow ? 'oxidian-image--shadow' : 'oxidian-image--no-shadow')
		if (look.shape) cls.push(`oxidian-image--${look.shape}`)
		if (look.crop && !isUncropped(look.crop)) {
			cls.push('oxidian-image--cropped')
			css['--oxidian-crop'] = `inset(${[look.crop.top, look.crop.right, look.crop.bottom, look.crop.left].map((n) => `${tidy(n)}%`).join(' ')})`
		}
	}
	if (style.caption) cls.push('oxidian-caption')
	return { cls, css }
}

/** Whether a look shows the image as Obsidian does (so its mark can go). */
export const isPlainLook = (look: ImageLook) => !look.align && look.shadow === undefined && !look.shape && (!look.crop || isUncropped(look.crop))

/** A look with `changes` applied; a field set to undefined is removed. */
export function withLook(look: ImageLook, changes: Partial<ImageLook>): ImageLook {
	const next: ImageLook = { ...look, ...changes }
	for (const key of Object.keys(next) as (keyof ImageLook)[]) if (next[key] === undefined) delete next[key]
	if (next.crop && isUncropped(next.crop)) delete next.crop
	return next
}

/*
	──────────────────────────────
	   Cropping by dragging
	──────────────────────────────
*/

/** What is dragged in the crop window: an edge, a corner, or the whole kept area. */
export type CropHandle = 'n' | 'e' | 's' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move'

/** The smallest the kept area can get, in % of the image's width or height. */
export const minKept = 5

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/**
 * The crop after dragging `handle` by `dx`, `dy` (in % of the image's width and height) from `start`.
 * Edges stop at the image's edge and at `minKept` from the opposite edge; moving keeps the kept area's
 * size and stops at the image's edges.
 */
export function dragCrop(start: Crop, handle: CropHandle, dx: number, dy: number): Crop {
	const crop = { ...start }
	if (handle === 'move') {
		const x = clamp(dx, -start.left, start.right)
		const y = clamp(dy, -start.top, start.bottom)
		return { top: start.top + y, bottom: start.bottom - y, left: start.left + x, right: start.right - x }
	}
	if (handle.includes('n')) crop.top = clamp(start.top + dy, 0, 100 - start.bottom - minKept)
	if (handle.includes('s')) crop.bottom = clamp(start.bottom - dy, 0, 100 - start.top - minKept)
	if (handle.includes('w')) crop.left = clamp(start.left + dx, 0, 100 - start.right - minKept)
	if (handle.includes('e')) crop.right = clamp(start.right - dx, 0, 100 - start.left - minKept)
	return crop
}

export const noCrop: Crop = { top: 0, right: 0, bottom: 0, left: 0 }

export const alignLabels: Record<ImageAlign, string> = { left: 'Left', centre: 'Centre', right: 'Right' }
export const shapeLabels: Record<ImageShape, string> = { square: 'Square', rounded: 'Rounded', circle: 'Circle' }

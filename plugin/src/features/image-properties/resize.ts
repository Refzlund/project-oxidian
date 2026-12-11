import { parseSizeOption, type ReferenceSize } from '../variables/reference'
import { resizeHandleClass } from '../variables/render'
import { parsePictureStyle, type PictureStyle } from './parse'

export interface PictureOptions {
	size?: ReferenceSize
	/** Overrides the note's own style for this reference only. */
	style?: PictureStyle
}

/** Reads a picture reference's options (`{{Picture|100|circle}}`); unknown ones are ignored. */
export function referenceOptions(options: readonly string[]): PictureOptions {
	const result: PictureOptions = {}
	for (const option of options) {
		const size = parseSizeOption(option)
		// The last size wins; dragging replaces them all with one.
		if (size) {
			result.size = size
			continue
		}
		const style = parsePictureStyle(option, 'square')
		if (style !== 'square' || /^(square|none)$/i.test(option.trim())) result.style = style
	}
	return result
}

/** A picture shown at the image's own resolution (no size option). */
export const naturalClass = 'oxidian-picture--natural'

const minSize = 12
const maxSize = 2000

/**
 * The size a picture of `start` size becomes when its corner is dragged by `dx`, keeping its proportions,
 * at most `maxWidth` wide (the note's width).
 */
export function draggedSize(start: { width: number; height: number }, dx: number, maxWidth = maxSize): ReferenceSize {
	const ratio = start.width > 0 ? start.height / start.width : 1
	const widest = Math.max(minSize, Math.min(maxSize, maxWidth))
	let width = Math.round(Math.min(widest, Math.max(minSize, start.width + dx)))
	let height = Math.max(1, Math.round(width * ratio))
	if (height > maxSize) {
		height = maxSize
		width = Math.max(1, Math.round(height / ratio))
	}
	return { width, height }
}

/**
 * Gives a picture a size: its width, and its height through its proportions, so a picture wider than
 * the note (`max-width: 100%`) shrinks with them instead of being squashed.
 */
export function applySize(picture: HTMLElement, size: { width: number; height: number }) {
	picture.style.width = `${size.width}px`
	picture.style.height = 'auto'
	picture.style.aspectRatio = `${size.width} / ${size.height}`
}

/**
 * Wraps a picture with a corner to drag it bigger or smaller (shown on hover, like Obsidian's own
 * images in Live Preview). The new size is saved when the drag ends.
 */
export function resizable(picture: HTMLElement, onResize: (size: ReferenceSize) => void): HTMLElement {
	const wrapper = createSpan({ cls: 'oxidian-resizable' })
	wrapper.append(picture)
	const handle = wrapper.createSpan({ cls: resizeHandleClass, attr: { 'aria-label': 'Drag to resize' } })

	handle.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return
		event.preventDefault()
		event.stopPropagation()
		const rect = picture.getBoundingClientRect()
		const start = { width: rect.width, height: rect.height }
		const startX = event.clientX
		const { width, height, aspectRatio } = picture.style
		const original = { width, height, aspectRatio }
		// No wider than the note's line (Obsidian's own images are limited the same way).
		const maxWidth = wrapper.closest<HTMLElement>('.cm-line')?.clientWidth || undefined
		// A picture at its own resolution gets a fixed size while dragging.
		const natural = picture.hasClass(naturalClass)
		applySize(picture, start)
		picture.removeClass(naturalClass)
		let size: ReferenceSize | null = null
		handle.setPointerCapture(event.pointerId)
		wrapper.addClass('is-resizing')

		const move = (e: PointerEvent) => {
			size = draggedSize(start, e.clientX - startX, maxWidth)
			applySize(picture, size)
		}
		const end = (e: PointerEvent) => {
			handle.removeEventListener('pointermove', move)
			handle.removeEventListener('pointerup', end)
			handle.removeEventListener('pointercancel', end)
			wrapper.removeClass('is-resizing')
			if (e.type === 'pointerup' && size) onResize(size)
			else {
				Object.assign(picture.style, original)
				if (natural) picture.addClass(naturalClass)
			}
		}
		handle.addEventListener('pointermove', move)
		handle.addEventListener('pointerup', end)
		handle.addEventListener('pointercancel', end)
	})
	// Keep CodeMirror from moving the cursor into the reference when the corner is pressed.
	handle.addEventListener('mousedown', (event) => {
		event.preventDefault()
		event.stopPropagation()
	})
	return wrapper
}

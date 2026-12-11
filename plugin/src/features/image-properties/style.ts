import type { ImagePropertiesSettings } from '../../settings/settings'
import { getProperty, parsePictureStyle, type PictureStyle } from './parse'

type StyleSettings = Pick<ImagePropertiesSettings, 'pictureProperty' | 'styleProperty' | 'defaultStyle'>

/**
 * The property holding an Image property's style: the style setting (`Picture Style`) for the picture
 * property, and `<Name> Style` for any other (`Cover` → `Cover Style`).
 */
export function styleKeyFor(property: string, settings: Pick<StyleSettings, 'pictureProperty' | 'styleProperty'>) {
	const name = property.trim()
	return name.toLowerCase() === settings.pictureProperty.trim().toLowerCase()
		? settings.styleProperty.trim()
		: `${name} Style`
}

/** The style set for an Image property in a note, or the default. */
export function styleOf(
	frontmatter: Record<string, unknown> | undefined,
	property: string,
	settings: StyleSettings
): PictureStyle {
	return parsePictureStyle(getProperty(frontmatter, styleKeyFor(property, settings)), settings.defaultStyle)
}

export const styleLabel = (style: PictureStyle) => style[0].toUpperCase() + style.slice(1)

/**
 * The frontmatter change for choosing `style` for an Image property: the style property is removed
 * when the style is the default (so it only exists when it says something), and written otherwise.
 * Returns the key to set (with its value) or to delete, matching an existing key's capitals.
 */
export function styleChange(
	frontmatter: Record<string, unknown> | undefined,
	property: string,
	style: PictureStyle,
	settings: StyleSettings
): { key: string; value: string | undefined } {
	const keys = Object.keys(frontmatter ?? {})
	const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
	// Use the property's own capitals from the note (Bases may pass `cover` for `Cover`).
	const name = keys.find((k) => sameName(k, property.trim())) ?? property
	const wanted = styleKeyFor(name, settings)
	const existing = keys.find((k) => sameName(k, wanted))
	return { key: existing ?? wanted, value: style === settings.defaultStyle ? undefined : styleLabel(style) }
}

const attr = (value: string) => value.trim().toLowerCase().replace(/["\\]/g, '\\$&')

/**
 * The CSS that hides an Image property's style property (`Picture Style`, `Cover Style`, …) in the
 * Properties panel, because the shape is chosen in the Image property itself. Each pair is
 * [image property, its style property].
 *
 * - Only in notes where that property really is shown as an Image (Obsidian marks rows with their
 *   lowercase key in `data-property-key`, and the value with `data-property-type`).
 * - Visually hidden but still focusable, and shown while it has focus, so moving through the
 *   properties with the keyboard isn't stuck on it.
 */
export function hiddenStyleRowsCss(pairs: Iterable<[imageProperty: string, styleProperty: string]>, imageType: string): string {
	const seen = new Set<string>()
	const selectors: string[] = []
	for (const [image, style] of pairs) {
		const id = `${attr(image)}|${attr(style)}`
		if (!attr(image) || !attr(style) || seen.has(id)) continue
		seen.add(id)
		selectors.push(
			`.metadata-properties:has(.metadata-property[data-property-key="${attr(image)}"] .metadata-property-value[data-property-type="${attr(imageType)}"]) ` +
				`.metadata-property[data-property-key="${attr(style)}"]:not(:focus-within)`
		)
	}
	if (!selectors.length) return ''
	return `${selectors.join(',\n')} {\n\tposition: absolute;\n\twidth: 1px;\n\theight: 1px;\n\toverflow: hidden;\n\tclip-path: inset(50%);\n\twhite-space: nowrap;\n}`
}

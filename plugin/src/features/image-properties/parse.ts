export const pictureStyles = ['rounded', 'circle', 'square'] as const
export type PictureStyle = (typeof pictureStyles)[number]

export type PictureRef =
	| { kind: 'url'; url: string }
	| { kind: 'path'; linkpath: string }

const urlPattern = /^(https?:|data:image\/)/i
const wikilinkPattern = /^!?\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]$/
const markdownImagePattern = /^!?\[[^\]]*\]\(<?([^)>]+?)>?\)$/

/**
 * Reads a picture property value as written in frontmatter.
 * Accepts a vault path, a wikilink (`[[x.png]]` / `![[x.png]]`), a Markdown image
 * (`![](x.png)`), or a web/data URL. Lists use their first usable entry.
 */
export function parsePictureValue(raw: unknown): PictureRef | null {
	if (Array.isArray(raw)) {
		for (const item of raw) {
			const ref = parsePictureValue(item)
			if (ref) return ref
		}
		return null
	}
	if (typeof raw !== 'string') return null

	let value = raw.trim()
	if (!value) return null

	const markdown = markdownImagePattern.exec(value)
	if (markdown) value = markdown[1].trim()

	if (urlPattern.test(value)) return { kind: 'url', url: value }

	const wikilink = wikilinkPattern.exec(value)
	if (wikilink) value = wikilink[1].trim()

	if (!value) return null
	return { kind: 'path', linkpath: safeDecode(value) }
}

export function parsePictureStyle(raw: unknown, fallback: PictureStyle): PictureStyle {
	if (typeof raw !== 'string') return fallback
	switch (raw.trim().toLowerCase()) {
		case 'rounded':
			return 'rounded'
		case 'circle':
		case 'circular':
		case 'round':
			return 'circle'
		case 'square':
		case 'none':
			return 'square'
		default:
			return fallback
	}
}

export { getProperty } from '../../shared/frontmatter'

function safeDecode(value: string) {
	if (!value.includes('%')) return value
	try {
		return decodeURI(value)
	} catch {
		return value
	}
}

import { getLinkpath, type App, type TFile } from 'obsidian'
import type OxidianPlugin from '../../main'
import type { ImagePropertiesSettings } from '../../settings/settings'
import { propertiesOfType } from '../../shared/property-types'
import { getProperty, parsePictureValue, type PictureStyle } from './parse'
import { styleOf } from './style'

export { styleChange, styleKeyFor, styleLabel, styleOf } from './style'
export { pictureStyles } from './parse'

/** The "Image" property type's ID (see property-widget.ts). */
export const imageWidgetType = 'oxidian-image'

export interface Picture {
	src: string
	style: PictureStyle
}

/** The note that `linktext` (as written in `sourcePath`) points to. Links within the same note don't count. */
export function resolveNote(app: App, linktext: string, sourcePath: string): TFile | null {
	const linkpath = getLinkpath(linktext)
	if (!linkpath) return null
	const note = app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)
	return note && note.extension === 'md' ? note : null
}

/**
 * Where a note's picture comes from: the picture property (e.g. `Picture`), or else the first
 * property of type Image (`imageProperties`, lowercase names), in frontmatter order, whose value is
 * `usable` (by default: filled in; in the app: actually an image).
 */
export function pictureSource(
	frontmatter: Record<string, unknown> | undefined,
	pictureProperty: string,
	imageProperties: ReadonlySet<string> = new Set(),
	usable: (value: unknown) => boolean = (value) => parsePictureValue(value) !== null
): { property: string; value: unknown } | undefined {
	const own = getProperty(frontmatter, pictureProperty)
	if (usable(own)) return { property: pictureProperty, value: own }
	if (!frontmatter) return undefined
	for (const [key, value] of Object.entries(frontmatter)) {
		if (imageProperties.has(key.toLowerCase()) && usable(value)) return { property: key, value }
	}
	return undefined
}

/** The value of `pictureSource`. */
export function pictureValue(
	frontmatter: Record<string, unknown> | undefined,
	pictureProperty: string,
	imageProperties: ReadonlySet<string> = new Set(),
	usable?: (value: unknown) => boolean
): unknown {
	return pictureSource(frontmatter, pictureProperty, imageProperties, usable)?.value
}

/** The picture set in a note's frontmatter, if any. */
export function pictureOf(
	app: App,
	settings: ImagePropertiesSettings,
	note: TFile,
	imageProperties: ReadonlySet<string> = new Set()
): Picture | null {
	const frontmatter = app.metadataCache.getFileCache(note)?.frontmatter
	const isImage = (value: unknown) => imageSource(app, value, note.path, { trustUrls: true }) !== null
	const source = pictureSource(frontmatter, settings.pictureProperty, imageProperties, isImage)
	const src = source && imageSource(app, source.value, note.path, { trustUrls: true })
	if (!source || !src) return null
	return { src, style: styleOf(frontmatter, source.property, settings) }
}

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'])

export const isImageExtension = (extension: string) => imageExtensions.has(extension.toLowerCase())

const imageUrlPattern = /^data:image\/|\.(png|jpe?g|gif|webp|avif|svg|bmp)([?#].*)?$/i

/**
 * Turns a property value into an image the app can show: a URL, or the resource path of a
 * file in the vault (resolved relative to `notePath`). Values that aren't images give null.
 * Paths must point at an image file. URLs must look like an image (`.png`, `data:image/…`) unless
 * `trustUrls` is set, for properties that are known to hold a picture.
 */
export function imageSource(
	app: App,
	value: unknown,
	notePath: string,
	options: { trustUrls?: boolean } = {}
): string | null {
	const target = imageTarget(app, value, notePath, options)
	if (!target) return null
	return target.kind === 'url' ? target.url : app.vault.getResourcePath(target.file)
}

/** Like `imageSource`, but gives the image file itself (or the web address). */
export function imageTarget(
	app: App,
	value: unknown,
	notePath: string,
	{ trustUrls = false }: { trustUrls?: boolean } = {}
): { kind: 'url'; url: string } | { kind: 'file'; file: TFile } | null {
	const ref = parsePictureValue(value)
	if (!ref) return null
	if (ref.kind === 'url') return trustUrls || imageUrlPattern.test(ref.url) ? ref : null
	const image = app.vault.getFileByPath(ref.linkpath) ?? app.metadataCache.getFirstLinkpathDest(ref.linkpath, notePath)
	if (!image || !isImageExtension(image.extension)) return null
	return { kind: 'file', file: image }
}

const keyOf = (picture: Picture | null) => (picture ? `${picture.style} ${picture.src}` : '')

/**
 * Resolves pictures for links and remembers what was shown for each note,
 * so views are only redrawn when a note's picture actually changes.
 */
export class PictureTracker {
	#shown = new Map<string, string>()
	#plugin: OxidianPlugin

	constructor(plugin: OxidianPlugin) {
		this.#plugin = plugin
	}

	resolve(linktext: string, sourcePath: string): Picture | null {
		const { app } = this.#plugin
		const note = resolveNote(app, linktext, sourcePath)
		if (!note) return null
		const picture = this.#pictureOf(note)
		this.#shown.set(note.path, keyOf(picture))
		return picture
	}

	#pictureOf(note: TFile) {
		const { app } = this.#plugin
		return pictureOf(app, this.#plugin.settings.data.imageProperties, note, propertiesOfType(app, imageWidgetType))
	}

	/** Whether `note`'s picture differs from what views last showed for it. */
	hasChanged(note: TFile): boolean {
		const key = keyOf(this.#pictureOf(note))
		const previous = this.#shown.get(note.path)
		this.#shown.set(note.path, key)
		// A note no view has shown yet only matters if it now has a picture (e.g. a link target just created).
		return previous === undefined ? key !== '' : previous !== key
	}

	/** Forgets a deleted note. Returns whether views were showing a picture for it. */
	forget(path: string): boolean {
		const key = this.#shown.get(path)
		this.#shown.delete(path)
		return !!key
	}

	clear() {
		this.#shown.clear()
	}
}

export const pictureClass = 'oxidian-picture'

const retryDelays = [1000, 3000, 10000]
/** Obsidian's resource paths for vault files (desktop and mobile). */
const isVaultResource = (src: string) => /^(app|capacitor):\/\//i.test(src)

export function createPictureEl(picture: Picture): HTMLElement {
	const el = createSpan({ cls: [pictureClass, `${pictureClass}--${picture.style}`] })
	el.setAttr('aria-hidden', 'true')
	const img = el.createEl('img', {
		attr: { src: picture.src, alt: '', loading: 'lazy', draggable: 'false' }
	})
	// The picture is transparent behind the image; one that fails to load shows a grey box instead. A vault
	// image can fail while the file is still being written (sync, a pasted image), so it's tried again.
	let retries = 0
	img.addEventListener('error', () => {
		el.addClass('is-broken')
		if (retries >= retryDelays.length || !isVaultResource(picture.src)) return
		const delay = retryDelays[retries++]
		window.setTimeout(() => {
			if (img.isConnected) img.src = `${picture.src}${picture.src.includes('?') ? '&' : '?'}retry=${retries}`
		}, delay)
	})
	img.addEventListener('load', () => el.removeClass('is-broken'))
	return el
}

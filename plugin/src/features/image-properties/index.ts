import { debounce, MarkdownView, TFile, type TAbstractFile } from 'obsidian'
import type { EditorView } from '@codemirror/view'
import type OxidianPlugin from '../../main'
import { livePreviewExtension, refreshPictures } from './live-preview'
import type { VariablesService } from '../variables/service'
import { registerHiddenStyleRows } from './hidden-style-rows'
import { createPictureEl, imageTarget, isImageExtension, pictureClass, PictureTracker, styleOf } from './picture'
import type { RenderInfo } from '../variables/service'

/**
 * The image a `{{…}}` reference shows (a vault file or a web address), or null when it shows text: it
 * has no `|`, or its value isn't an image.
 */
export type ReferencedImage = (
	value: unknown,
	info: Pick<RenderInfo, 'notePath' | 'property' | 'options'>
) => ReturnType<typeof imageTarget>
import { createImageWidget, imageWidgetType } from './property-widget'
import { readingViewProcessor } from './reading-view'
import { applySize, naturalClass, referenceOptions, resizable } from './resize'
import {
	assignPropertyType,
	onPropertyTypesChanged,
	propertiesOfType,
	redrawPropertiesOfType,
	registerPropertyWidget
} from '../../shared/property-types'

export function registerImageProperties(plugin: OxidianPlugin, variables: VariablesService): { referencedImage: ReferencedImage } {
	const tracker = new PictureTracker(plugin)

	// The "Image" property type, and the picture property uses it unless the user chose another type.
	const removeWidget = registerPropertyWidget(plugin.app, createImageWidget(plugin))
	const assignPictureType = () =>
		assignPropertyType(plugin, plugin.settings.data.imageProperties.pictureProperty, imageWidgetType, plugin.settings.typesSetOnce)
	if (removeWidget) {
		// Once the type is gone, ask Obsidian to redraw Image properties with its own editor.
		plugin.register(() => {
			removeWidget()
			redrawPropertiesOfType(plugin.app, imageWidgetType)
		})
		assignPictureType()
		// Only once the settings tab is closed: the name field changes on every keystroke ("P", "Ph", …).
		plugin.settings.onClose(assignPictureType)
		// The shape is chosen inside the Image property, so its style property row is hidden.
		registerHiddenStyleRows(plugin)
	}

	// {{Picture|}}, {{People/Arthur:Picture|100}} and any other reference with a `|` whose value is an image
	// show the image; without a `|` the value shows as text.
	const isImageProperty = (name: string | undefined) => {
		const property = name?.trim().toLowerCase()
		if (!property) return false
		const settings = plugin.settings.data.imageProperties
		return property === settings.pictureProperty.trim().toLowerCase() || propertiesOfType(plugin.app, imageWidgetType).has(property)
	}
	const referencedImage: ReferencedImage = (value, info) => {
		if (!plugin.settings.data.imageProperties.enabled || !info.options) return null
		return imageTarget(plugin.app, value, info.notePath, { trustUrls: isImageProperty(info.property) })
	}

	variables.addRenderer((value, info) => {
		const settings = plugin.settings.data.imageProperties
		const target = referencedImage(value, info)
		if (!target) return null
		const src = target.kind === 'url' ? target.url : plugin.app.vault.getResourcePath(target.file)
		const imageProperty = isImageProperty(info.property)
		const options = referenceOptions(info.options ?? [])
		let style = options.style ?? settings.defaultStyle
		const note = plugin.app.vault.getFileByPath(info.notePath)
		if (!options.style && note && imageProperty && info.property) {
			style = styleOf(plugin.app.metadataCache.getFileCache(note)?.frontmatter, info.property, settings)
		}
		const el = createPictureEl({ src, style })
		el.addClass(`${pictureClass}--inline`)
		if (options.size) applySize(el, options.size)
		else {
			// Without a size, the image's own resolution.
			el.addClass(naturalClass)
			// Lazy loading waits for an element with a size; this one only gets its size from the image.
			const img = el.querySelector('img')
			img?.setAttribute('loading', 'eager')
			// A circle is cropped to the image's shorter side, not enlarged to its longer one.
			if (style === 'circle' && img) {
				img.addEventListener('load', () => {
					img.style.width = `${Math.min(img.naturalWidth, img.naturalHeight)}px`
				})
			}
		}
		return info.onResize ? resizable(el, info.onResize) : el
	})

	plugin.registerMarkdownPostProcessor(readingViewProcessor(plugin, tracker))
	plugin.registerEditorExtension(livePreviewExtension(plugin, tracker))

	const refresh = debounce(() => refreshAllViews(plugin), 250, true)

	// Only redraw when a note's picture actually changed, not on every edit in the vault.
	plugin.registerEvent(
		plugin.app.metadataCache.on('changed', (file) => {
			if (tracker.hasChanged(file)) refresh()
		})
	)
	plugin.registerEvent(
		plugin.app.metadataCache.on('deleted', (file) => {
			if (tracker.forget(file.path)) refresh()
		})
	)
	plugin.registerEvent(
		plugin.app.vault.on('rename', (file) => {
			if (file instanceof TFile && (file.extension === 'md' || isImage(file))) refresh()
		})
	)
	// A picture's image file can arrive (e.g. through sync) or disappear separately from its note.
	const onImageAddedOrRemoved = (file: TAbstractFile) => {
		if (file instanceof TFile && isImage(file) && plugin.app.workspace.layoutReady) refresh()
	}
	plugin.registerEvent(plugin.app.vault.on('create', onImageAddedOrRemoved))
	plugin.registerEvent(plugin.app.vault.on('delete', onImageAddedOrRemoved))

	// Notes opened before Obsidian finished indexing the vault get their pictures once it's done.
	const onResolved = plugin.app.metadataCache.on('resolved', () => {
		plugin.app.metadataCache.offref(onResolved)
		refresh()
	})
	plugin.registerEvent(onResolved)

	// Settings or a property's type (e.g. Cover becoming Image) can change which picture a note has.
	const recheckAll = () => {
		tracker.clear()
		refresh()
	}
	plugin.settings.onChange(recheckAll)
	onPropertyTypesChanged(plugin, recheckAll)

	plugin.register(() => removeReadingViewPictures(plugin))
	return { referencedImage }
}

const isImage = (file: TFile) => isImageExtension(file.extension)

/** Re-renders pictures in every open note. */
function refreshAllViews(plugin: OxidianPlugin) {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view
		if (!(view instanceof MarkdownView)) continue
		const cm = (view.editor as unknown as { cm?: EditorView }).cm
		cm?.dispatch({ effects: refreshPictures.of(null) })
		if (view.getMode() === 'preview') view.previewMode.rerender(true)
	}
}

/**
 * Reading view pictures live in Obsidian's rendered DOM. Without the plugin's CSS they would
 * show at full size, so they are removed when the plugin is disabled.
 */
function removeReadingViewPictures(plugin: OxidianPlugin) {
	plugin.app.workspace.iterateAllLeaves((leaf) => {
		for (const el of leaf.view.containerEl.querySelectorAll(`.${pictureClass}`)) el.remove()
	})
}

import type OxidianPlugin from '../../main'
import { mountPropertyEditor } from '../../shared/property-editors'
import { noteOf as noteOfIn } from '../../shared/property-note'
import type { PropertyWidget } from '../../shared/property-types'
import ImagePropertyEditor, { type ImageEditorHandle, type ShapeControl } from './ImagePropertyEditor.svelte'
import type { PictureStyle } from './parse'
import { imageSource, imageWidgetType, styleChange, styleOf } from './picture'

export { imageWidgetType }

const noteOf = (plugin: OxidianPlugin, el: HTMLElement) => noteOfIn(plugin.app, el)

/**
 * The "Image" property type: a thumbnail, a text field that only suggests images and marks anything
 * else as invalid, a shape dropdown, and buttons to pick an image from the vault or add one from this device.
 */
export function createImageWidget(plugin: OxidianPlugin): PropertyWidget {
	const { app } = plugin
	return {
		type: imageWidgetType,
		name: () => 'Image',
		icon: 'lucide-image',
		validate: (value) => value === null || value === undefined || typeof value === 'string',
		render(containerEl, value, context) {
			const handle: Partial<ImageEditorHandle> = {}
			const settings = () => plugin.settings.data.imageProperties

			const shape: ShapeControl = {
				current: () => {
					const note = noteOf(plugin, containerEl)
					if (!note) return null
					return styleOf(app.metadataCache.getFileCache(note)?.frontmatter, context.key, settings())
				},
				defaultStyle: () => settings().defaultStyle,
				set: (style: PictureStyle) => {
					const note = noteOf(plugin, containerEl)
					if (!note) return false
					void app.fileManager.processFrontMatter(note, (fm: Record<string, unknown>) => {
						const change = styleChange(fm, context.key, style, settings())
						if (change.value === undefined) delete fm[change.key]
						else fm[change.key] = change.value
					})
					return true
				},
				subscribe: (update: () => void) => {
					// The editor is attached to the page a moment after Obsidian renders it; read once it is,
					// timed by its own window (a pop-out window keeps running while the main one is minimised).
					const win = containerEl.win ?? window
					const frame = win.requestAnimationFrame(update)
					const refs = [
						app.metadataCache.on('changed', update),
						app.workspace.on('file-open', update),
						app.workspace.on('layout-change', update)
					]
					return () => {
						win.cancelAnimationFrame(frame)
						app.metadataCache.offref(refs[0])
						app.workspace.offref(refs[1])
						app.workspace.offref(refs[2])
					}
				}
			}

			mountPropertyEditor(containerEl, ImagePropertyEditor, {
				app,
				value,
				sourcePath: context.sourcePath,
				// Web addresses are accepted here and checked by actually loading them (red if they fail).
				resolve: (text: string) => imageSource(app, text, context.sourcePath, { trustUrls: true }),
				onchange: (next: string | null) => context.onChange(next),
				onblur: () => context.blur(),
				handle,
				shape
			})
			// The same shape as Obsidian's own property editors.
			return {
				type: imageWidgetType,
				focus: (mode) => {
					if (handle.focus) return handle.focus(mode)
					containerEl.querySelector<HTMLInputElement>('input[type="text"]')?.focus()
				},
				setValue: (next: unknown) => handle.setValue?.(next)
			}
		}
	}
}

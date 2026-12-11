import type OxidianPlugin from '../../main'
import { imageBar } from './image-bar'

/**
 * The image bar (position, caption, shadow, shape and crop for an image in a note) and images' looks in
 * Live Preview. Reading view needs nothing more: an image's mark is styled there like any other mark
 * (`formatting/reading-view.ts`), with the classes from `image-look.ts`.
 */
export function registerImageBar(plugin: OxidianPlugin) {
	const settings = () => plugin.settings.data
	plugin.registerEditorExtension(imageBar({ wysiwyg: () => settings().wysiwyg, textStyles: () => settings().textStyles }))
}

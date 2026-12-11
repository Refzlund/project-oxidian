import type OxidianPlugin from '../../main'
import { onPropertyTypesChanged, propertiesOfType } from '../../shared/property-types'
import { imageWidgetType } from './picture'
import { hiddenStyleRowsCss, styleKeyFor } from './style'

/** Keeps the CSS hiding Image properties' style rows up to date in every window. */
export function registerHiddenStyleRows(plugin: OxidianPlugin) {
	registerHiddenRows(plugin, 'oxidian-hidden-style-properties', imageWidgetType, () => {
		const settings = plugin.settings.data.imageProperties
		if (!settings.enabled) return []
		const imageProperties = [settings.pictureProperty, ...propertiesOfType(plugin.app, imageWidgetType)]
		return imageProperties.map((p): [string, string] => [p, styleKeyFor(p, settings)])
	})
}

/**
 * Hides helper properties (e.g. `Picture Style`, `Location Coordinates`) in the Properties panel of notes
 * where their main property has the type `type`. `pairs` gives [main property, helper property] pairs.
 */
export function registerHiddenRows(
	plugin: OxidianPlugin,
	styleElementId: string,
	type: string,
	pairs: () => [string, string][]
) {
	const apply = (doc: Document) => {
		let el = doc.getElementById(styleElementId)
		if (!el) el = doc.head.createEl('style', { attr: { id: styleElementId } })
		el.textContent = hiddenStyleRowsCss(pairs(), type)
	}

	const applyEverywhere = () => {
		for (const doc of openDocuments(plugin)) apply(doc)
	}

	applyEverywhere()
	plugin.settings.onChange(applyEverywhere)
	onPropertyTypesChanged(plugin, applyEverywhere)
	plugin.registerEvent(plugin.app.workspace.on('window-open', (_, win) => apply(win.document)))
	plugin.register(() => {
		for (const doc of openDocuments(plugin)) doc.getElementById(styleElementId)?.remove()
	})
}

function openDocuments(plugin: OxidianPlugin): Set<Document> {
	const docs = new Set<Document>([document])
	plugin.app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.ownerDocument))
	return docs
}

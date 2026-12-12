import type { EditorView } from '@codemirror/view'
import { debounce, MarkdownView } from 'obsidian'
import type OxidianPlugin from '../../main'
import { assignPropertyType, redrawPropertiesOfType, registerPropertyWidget } from '../../shared/property-types'
import { argumentSeparator } from './argument-separator'
import { autoEscapeDollar } from './auto-escape'
import { braceAutoClose, braceHelpOn, BraceSuggest } from './brace-editor'
import { registerExactToggle } from './exact-toggle'
import { functionArgumentHint, FunctionSuggest, functionSuggestKey } from './function-suggest'
import { refreshVariables, variablesLivePreview } from './live-preview'
import { variablesWidget } from './property-widget'
import { variablesReadingView } from './reading-view'
import { registerSaveAgain } from './save-again'
import { exactVariablesProperty } from './saved-values'
import { variablesProperty, VariablesService } from './service'
import { registerFrontmatterSync } from './sync'
import { registerHiddenRows } from '../image-properties/hidden-style-rows'
import { onRatesChanged } from '../math/units/currency'
import { triggerValuesArrived } from '../../shared/values-arrived'

export function registerVariables(plugin: OxidianPlugin): VariablesService {
	const service = new VariablesService(plugin.app)

	plugin.registerMarkdownPostProcessor(variablesReadingView(plugin, service))
	const functionSuggest = new FunctionSuggest(plugin)
	plugin.registerEditorExtension([
		variablesLivePreview(plugin, service),
		autoEscapeDollar(plugin),
		argumentSeparator(plugin),
		functionArgumentHint(plugin),
		functionSuggestKey(plugin, functionSuggest),
		braceAutoClose(() => braceHelpOn(plugin))
	])
	// Both follow the Inline maths setting themselves; the `{{` list follows the Variables setting.
	plugin.registerEditorSuggest(functionSuggest)
	plugin.registerEditorSuggest(new BraceSuggest(plugin, service))
	registerExactToggle(plugin)
	registerSaveAgain(plugin, {
		app: plugin.app,
		saveNow: registerFrontmatterSync(plugin, service),
		// Spreadsheets sets `cellReader` when it loads, and clears it when it unloads.
		sheetsActive: () => plugin.settings.data.spreadsheets.enabled && service.cellReader !== null
	})

	const removeWidget = registerPropertyWidget(plugin.app, variablesWidget)
	if (removeWidget) {
		plugin.register(() => {
			removeWidget()
			redrawPropertiesOfType(plugin.app, variablesWidget.type)
		})
		assignPropertyType(plugin, variablesProperty, variablesWidget.type, plugin.settings.typesSetOnce)
		// `variables exact` is only for Oxidian to read back; `variables` already lists every variable.
		registerHiddenRows(plugin, 'oxidian-hidden-exact-variables', variablesWidget.type, () => [[variablesProperty, exactVariablesProperty]])
	}

	// Values can come from other notes, so open editors re-check them when any note's metadata changes.
	const refresh = debounce(() => refreshEditors(plugin), 300, true)
	const changed = () => {
		service.invalidate()
		refresh()
	}
	plugin.registerEvent(plugin.app.metadataCache.on('changed', changed))
	// A referenced note or image can arrive after the reference was drawn (e.g. through sync).
	plugin.registerEvent(
		plugin.app.vault.on('create', () => {
			if (plugin.app.workspace.layoutReady) changed()
		})
	)
	// Notes opened before Obsidian finished indexing the vault get their values once it's done.
	const onResolved = plugin.app.metadataCache.on('resolved', () => {
		plugin.app.metadataCache.offref(onResolved)
		changed()
	})
	plugin.registerEvent(onResolved)
	plugin.registerEvent(plugin.app.vault.on('rename', changed))
	plugin.registerEvent(plugin.app.vault.on('delete', changed))
	plugin.settings.onChange(() => {
		changed()
		rerenderReadingViews(plugin)
	})
	// Currency rates arrived (`math/units/currency.ts`): answers converting currencies change. Notes aren't
	// saved for it, so a saved answer keeps the rate it was worked out with until its note is edited.
	plugin.register(
		onRatesChanged(() => {
			changed()
			rerenderReadingViews(plugin)
			triggerValuesArrived(plugin.app)
		})
	)

	return service
}

function refreshEditors(plugin: OxidianPlugin) {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		if (!(leaf.view instanceof MarkdownView)) continue
		const cm = (leaf.view.editor as unknown as { cm?: EditorView }).cm
		cm?.dispatch({ effects: refreshVariables.of(null) })
	}
}

function rerenderReadingViews(plugin: OxidianPlugin) {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		if (leaf.view instanceof MarkdownView && leaf.view.getMode() === 'preview') leaf.view.previewMode.rerender(true)
	}
}

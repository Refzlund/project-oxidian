import type { EditorView } from '@codemirror/view'
import { debounce, loadMathJax, MarkdownView } from 'obsidian'
import type OxidianPlugin from '../../main'
import { assignPropertyType, redrawPropertiesOfType, registerPropertyWidget } from '../../shared/property-types'
import { mathJobs } from '../math/jobs'
import { argumentSeparator } from './argument-separator'
import { autoEscapeDollar } from './auto-escape'
import { braceAutoClose, braceHelpOn, BraceSuggest } from './brace-editor'
import { registerExactToggle } from './exact-toggle'
import { registerStepsCommand } from './steps-command'
import { registerAnswerMenu } from './answer-menu'
import { registerCalculateInEditorMenu } from './formula-menu'
import { registerExamplesNote } from './examples-note'
import { registerInsertFunction } from './insert-function'
import { functionArgumentHint, FunctionSuggest, functionSuggestKey } from './function-suggest'
import { insertAnswerAsLatex, refreshVariables, variablesLivePreview } from './live-preview'
import { variablesWidget } from './property-widget'
import { variablesReadingView } from './reading-view'
import { registerSaveAgain } from './save-again'
import { exactVariablesProperty } from './saved-values'
import { variablesProperty, VariablesService } from './service'
import { registerFrontmatterSync } from './sync'
import { setAnswerFractions, typesettingLoader } from './typeset'
import { registerHiddenRows } from '../image-properties/hidden-style-rows'
import { onRatesChanged } from '../math/units/currency'

export function registerVariables(plugin: OxidianPlugin): VariablesService {
	const service = new VariablesService(plugin.app)
	plugin.register(() => service.refresh.dispose())
	// A maths job's answer arrived (or started showing "working…"): the notes waiting for it are refreshed.
	const jobs = mathJobs()
	if (jobs) plugin.register(jobs.onChange((keys) => service.refresh.pending(keys)))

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
	registerStepsCommand(plugin, service)
	// What maths can do, where it's needed: on an answer, by searching what functions do, and in a note of examples.
	registerAnswerMenu(plugin, service)
	// And the way back from its "Don't calculate", for a calculation with no formula to right-click.
	registerCalculateInEditorMenu(plugin)
	registerInsertFunction(plugin)
	registerExamplesNote(plugin)
	plugin.addCommand({
		id: 'insert-answer-as-latex',
		name: 'Insert answer as LaTeX',
		icon: 'lucide-sigma',
		editorCheckCallback: (checking, editor) => {
			if (!plugin.settings.data.math.enabled) return false
			const cm = (editor as unknown as { cm?: EditorView }).cm
			return !!cm && insertAnswerAsLatex(cm, checking)
		}
	})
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
	registerNoteChanges(plugin, service, refresh)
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
	// Typeset answers need MathJax, which Obsidian loads only to draw maths of its own; once it is here,
	// every answer (notes, Reading view, drawings) is drawn again.
	const typesetWhenAsked = typesettingLoader(loadMathJax, () => service.refresh.all())
	const typesettingWanted = () => plugin.settings.data.math.enabled && plugin.settings.data.math.typesetAnswers !== 'never'
	typesetWhenAsked(typesettingWanted())
	// Before the listener below, so a change of the setting redraws answers at the new size.
	followAnswerFractions(plugin.settings)
	plugin.settings.onChange(() => {
		changed()
		rerenderReadingViews(plugin)
		typesetWhenAsked(typesettingWanted())
	})
	// Currency rates arrived (`math/units/currency.ts`): answers converting currencies change, anywhere. Notes
	// aren't saved for it, so a saved answer keeps the rate it was worked out with until its note is edited.
	plugin.register(onRatesChanged(() => service.refresh.all()))

	return service
}

/**
 * @description Writes and draws answers' fractions (`setAnswerFractions`) at the size the settings choose ("Answers
 * as fractions"), now and whenever the settings change. Side effects: the size answers are written at, and a
 * listener on the settings (called in the order listeners were added: add it before one that redraws answers).
 * @param settings - the plugin's settings
 */
export function followAnswerFractions(settings: Pick<OxidianPlugin['settings'], 'data' | 'onChange'>) {
	const follow = () => setAnswerFractions(settings.data.math.answerFractions)
	follow()
	settings.onChange(follow)
}

/**
 * @description Any note's metadata changing drops every evaluation (values come from other notes) and
 * re-checks open editors; RAND and NOW are drawn afresh unless only that note's saved variables changed
 * (`VariablesService.noteChanged`). Side effects: registers the event on `plugin`.
 * @param refresh - re-checks the open editors (debounced)
 */
export function registerNoteChanges(plugin: OxidianPlugin, service: VariablesService, refresh: () => void) {
	plugin.registerEvent(
		plugin.app.metadataCache.on('changed', (file, data, cache) => {
			service.noteChanged(file, data, cache.frontmatter)
			refresh()
		})
	)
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

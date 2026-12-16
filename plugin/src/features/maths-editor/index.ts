import { editorLivePreviewField, MarkdownView, Notice, Platform, Scope, type App, type Editor, type Menu } from 'obsidian'
import type { EditorState, Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { MathfieldElement } from 'mathlive'
import type OxidianPlugin from '../../main'
import { configureClipboard } from './clipboard'
import { configureTyping } from './conversions'
import { fieldScope } from './field-scope'
import { dollarDollar, emptyPairOpensField, insertMaths, insertMathsChange } from './insert-maths'
import { latexSuggest } from './latex-dropdown'
import { mathsEditorExtension } from './live-preview'
import { mathsEditorCss } from './maths-css'
import { loadMathRuntime, undrawnClass, type MathRuntime } from './mathlive-runtime'
import { mathsPalette, type PaletteConfig, type PaletteSource } from './palette/palette-button'
import { mayShowMathsKeyboard, setUpPhoneKeyboard, showsMathsKeyboard, type InputDevice } from './phone-keyboard'
import { drawRenderedMaths, readingViewOrder } from './reading-view'
import { setStartedMathsEditor, type StartedMathsEditor } from './started-editor'
import { setAnswerDrawer, type AnswerDrawer } from '../variables/typeset'
import { namesAssignedBefore } from '../variables/live-preview'
import { functionsStartingWith } from '../sheets/engine/functions/registry'
import { fieldPlace } from './field-widget'
import type { FractionSize } from '../math/notation-symbols'
import type { MathSettings } from '../../settings/settings'

/*
	──────────────────────────────
	         Maths editor
	──────────────────────────────
	`Tasks/Maths editor in notes.md`: formulas drawn as typeset maths and edited in place as maths. It
	follows the setting "Maths editor" as it changes; the design and what is still open are in
	`Docs/Maths editor (design).md`.

	→ KEY: with the setting off, MathLive is never loaded: it and its stylesheets are dynamic imports,
	  which the build inlines into main.js (one file) but evaluates only when imported (`index.test.ts`
	  checks both). What stays registered while off (a command, an empty list of editor extensions, a
	  settings listener) costs nothing.
	→ NOTE: turned off after it has started, MathLive stays loaded until Obsidian closes, unused: its
	  custom element can't be taken back, and turning it on again then needs no second load.
*/

/** The CodeMirror editor behind Obsidian's `Editor` (not in Obsidian's typings, present since 1.0). */
const viewOf = (editor: Editor): EditorView | undefined => (editor as unknown as { cm?: EditorView }).cm

/** The device as the maths keyboard's choice reads it now (`showsMathsKeyboard`). */
const inputDevice = (): InputDevice => ({
	phone: !!Platform.isPhone,
	mobile: !!Platform.isMobile,
	coarsePointer: window.matchMedia('(pointer: coarse)').matches,
	touchScreen: window.matchMedia('(any-pointer: coarse)').matches
})

/** What the editor starts on: MathLive, loaded, and the palette's popover. */
export interface LoadedEditor {
	/** MathLive, with Oxidian's stylesheets. */
	runtime: MathRuntime
	/** Draws the palette's popover (`openPalettePopover`). */
	openPopover: PaletteConfig['openPopover']
}

/**
 * @description Loads what the editor starts on: the palette's Svelte popover first, so that a failure
 * there leaves no MathLive behind, then MathLive with its stylesheets.
 * @throws whatever a dynamic import throws (the caller reports it)
 */
async function loadEditor(): Promise<LoadedEditor> {
	const { openPalettePopover } = await import('./palette/palette-popover')
	const { fontCss, staticCss } = await import('virtual:mathlive-css')
	const runtime = await loadMathRuntime(() => import('mathlive'), { fontCss, staticCss, editorCss: mathsEditorCss })
	return { runtime, openPopover: openPalettePopover }
}

/**
 * @description Registers the maths editor, which follows its setting as it changes. Turned on, at start-up
 * or later, MathLive is loaded once the workspace is ready, the editor is started (`startMathsEditor`) and
 * every editor gets it, and notes open in Reading view are drawn again; a failure is logged and shown in a
 * notice, notes keep Obsidian's own maths, and the next time the setting is turned on it is tried again.
 * Turned off, every editor drops it and notes open in Reading view are drawn again by Obsidian. Side
 * effects: the command "Insert maths", the editors' extensions (none while off), the editor as started for
 * fields outside notes (`started-editor.ts`, null while off), a settings listener; on unload, what the
 * editor added.
 * @param plugin - the plugin, whose setting `math.editor` it follows
 * @param load - loads what the editor starts on (`loadEditor`; tests give their own)
 */
export function registerMathsEditor(plugin: OxidianPlugin, load: () => Promise<LoadedEditor> = loadEditor) {
	const { settings, app } = plugin
	const on = () => settings.data.math.editor
	// What every editor loads: the editor's extensions while the setting is on, none while it is off.
	// Obsidian reads the list again on `updateOptions()`, its documented way to change extensions.
	const extensions: Extension[] = []
	plugin.registerEditorExtension(extensions)
	plugin.addCommand({
		id: 'insert-maths',
		name: 'Insert maths',
		icon: 'lucide-sigma',
		// Offered only where it would open a field: not in Source mode, code or a read-only note, and not
		// while the setting is off or before MathLive has loaded (or when it failed to).
		editorCheckCallback: (checking, editor) => {
			const view = viewOf(editor)
			if (!view) return false
			return checking ? insertMathsChange(view.state) !== null : insertMaths(view)
		}
	})
	/**
	 * The editor once started: its extensions, and itself for fields outside a note (`started-editor.ts`);
	 * null when it failed to start. Started the first time the setting is on.
	 */
	let started: Promise<{ extensions: Extension[]; editor: StartedMathsEditor } | null> | null = null
	const start = async () => {
		await new Promise<void>((ready) => app.workspace.onLayoutReady(ready))
		try {
			const { runtime, openPopover } = await load()
			plugin.register(() => runtime.dispose())
			const editor: StartedMathsEditor = { runtime, mathsKeyboard: () => showsMathsKeyboard(inputDevice()), palette: paletteSource(plugin, runtime, openPopover) }
			return { extensions: startMathsEditor(plugin, runtime, openPopover), editor }
		} catch (error) {
			console.error('Oxidian: the maths editor could not start; notes keep Obsidian’s own maths.', error)
			new Notice('Oxidian: the maths editor could not start (see the console). Notes keep Obsidian’s own maths.')
			return null
		}
	}
	/**
	 * Gives every editor what the setting asks for now, and draws Reading view again when that changed: also
	 * at start-up, where notes open in it were drawn by Obsidian while MathLive loaded.
	 */
	const follow = async () => {
		if (on()) started ??= start()
		// A start that failed is tried again the next time the setting is turned on (not on every other change).
		else if (started && (await started) === null) started = null
		const loaded = started ? await started : null
		// The setting as it is now: it may have been turned off while MathLive loaded.
		const wanted = on() ? loaded : null
		const given = extensions.length > 0
		if (given === (wanted !== null)) return
		extensions.splice(0, extensions.length, ...(wanted?.extensions ?? []))
		setStartedMathsEditor(wanted?.editor ?? null)
		setAnswerDrawer(wanted ? answersDrawnBy(wanted.editor.runtime) : null)
		app.workspace.updateOptions()
		drawReadingViewsAgain(app)
	}
	void follow()
	plugin.register(settings.onChange(() => void follow()))
	plugin.register(() => setStartedMathsEditor(null))
	plugin.register(() => setAnswerDrawer(null))
}

/**
 * @description The names of the variables assigned above a note's field's formula, as Variables' Live Preview
 * read them: the words typed in the field that become names (part 3). None for a field of no note's formula.
 * @param field - the field
 */
export function namesAbove(field: MathfieldElement): ReadonlySet<string> {
	const place = fieldPlace(field)
	return place ? namesAssignedBefore(place.view, place.position) : new Set()
}

/**
 * @description Typeset answers drawn by MathLive's static renderer, as the formulas beside them are (part 3);
 * one it fails on (`undrawnClass`) is left to MathJax.
 * @param runtime - MathLive, loaded
 */
export function answersDrawnBy(runtime: MathRuntime): AnswerDrawer {
	return (doc, latex) => {
		const drawn = runtime.renderStatic(doc, latex, false)
		return drawn.classList.contains(undrawnClass) ? null : drawn
	}
}

/**
 * @description Draws every note open in Reading view again, so that its maths is drawn as the setting now
 * says (by Oxidian, or by Obsidian). Live Preview's formulas follow the editor's extensions; what it draws
 * as rendered Markdown (a callout, an embed) keeps its drawing until it is drawn again.
 * @param app - the app, whose open notes are drawn again
 */
function drawReadingViewsAgain(app: App) {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		if (leaf.view instanceof MarkdownView && leaf.view.getMode() === 'preview') leaf.view.previewMode.rerender(true)
	}
}

/**
 * @description Starts each part of the maths editor on a loaded runtime: the LaTeX entry dropdown, typing
 * conversions and copy and paste in every field, the maths keyboard where it may show, maths drawn in rendered Markdown, and the
 * Live Preview editor, `$$`, the palette and the fields' hold on Obsidian's hotkeys for every editor, and
 * "Maths" in the editor menu. Side effects: the runtime's field steps, the keyboard's set-up (undone on
 * unload), a Markdown post-processor (drawing only while the setting is on), and the editor-menu event.
 * @param plugin - the plugin (its settings are read as each field is made, and as they change)
 * @param runtime - MathLive, loaded
 * @param openPopover - draws the palette's popover (`openPalettePopover`)
 * @returns the editor extensions, for every editor to load while the setting is on
 */
export function startMathsEditor(plugin: OxidianPlugin, runtime: MathRuntime, openPopover: PaletteConfig['openPopover']): Extension[] {
	const { settings, app } = plugin
	// First: its keys come before every other step's (`latex-dropdown.ts`).
	runtime.configureField(latexSuggest({ runtime, functions: functionsStartingWith }))
	runtime.configureField((field) => {
		const { conversionsOff, timesSign } = settings.data.math
		configureTyping(field, new Set(conversionsOff), () => namesAbove(field), timesSign, typedFractionSize(settings.data.math))
	})
	runtime.configureField(configureClipboard(runtime))
	if (mayShowMathsKeyboard(inputDevice())) {
		const keyboard = setUpPhoneKeyboard(window.mathVirtualKeyboard, document, () => typedFractionSize(settings.data.math))
		plugin.register(() => keyboard.dispose())
		runtime.configureField(keyboard.configure)
	}
	// Reading view, embeds, hover previews, and the Markdown Live Preview draws as widgets (a callout, a
	// table's cells): all go through Obsidian's Markdown renderer.
	plugin.registerMarkdownPostProcessor((el) => {
		if (settings.data.math.editor) drawRenderedMaths(el, runtime)
	}, readingViewOrder)
	const isLivePreview = (state: EditorState) => state.field(editorLivePreviewField, false) ?? false
	// Obsidian's hotkeys that would change the note, held while a field has the focus (and given back on unload).
	const scope = fieldScope({
		newScope: () => new Scope(app.scope),
		pushScope: (held) => app.keymap.pushScope(held),
		popScope: (held) => app.keymap.popScope(held)
	})
	plugin.register(() => scope.leave())
	plugin.registerEvent(app.workspace.on('editor-menu', (menu, editor) => offerInsertMaths(menu, editor)))
	return [
		mathsEditorExtension({
			runtime,
			mathsKeyboard: () => showsMathsKeyboard(inputDevice()),
			mac: Platform.isMacOS,
			scope,
			isLivePreview,
			startUndoStep: (view) => plugin.sync?.bindings.startUndoStep(view)
		}),
		dollarDollar(),
		emptyPairOpensField(),
		mathsPalette({ ...paletteSource(plugin, runtime, openPopover), isLivePreview: (view) => isLivePreview(view.state) })
	]
}

/**
 * @description The size of a fraction made in a field, by `/` or the palette's Fraction, as the settings choose it.
 * @param math - the maths settings
 */
const typedFractionSize = (math: MathSettings): FractionSize => (math.fullSizeFractions ? 'dfrac' : 'frac')

/**
 * @description The maths palette as notes, drawings and sheets show it: opt-in ("Maths palette"), followed
 * as the settings change.
 * @param plugin - the plugin, whose setting `math.palette` it reads
 * @param runtime - MathLive, loaded (the items' previews)
 * @param openPopover - draws the palette's popover (`openPalettePopover`)
 */
function paletteSource(plugin: OxidianPlugin, runtime: MathRuntime, openPopover: PaletteConfig['openPopover']): PaletteSource {
	const { settings } = plugin
	return {
		runtime,
		enabled: () => settings.data.math.palette,
		fractionSize: () => typedFractionSize(settings.data.math),
		onSettingsChange: (listener) => settings.onChange(listener),
		openPopover
	}
}

/**
 * @description "Maths" in an editor menu's Insert, beside Obsidian's "Math block" (its section, app.js of
 * Obsidian 1.15.1), where "Insert maths" would open a field: as the command is offered.
 * @param menu - the editor menu being built
 * @param editor - the editor it is for
 */
function offerInsertMaths(menu: Menu, editor: Editor) {
	const view = viewOf(editor)
	if (!view || insertMathsChange(view.state) === null) return
	menu.addItem((item) => item.setSection('selection.insert.advanced').setTitle('Maths').setIcon('lucide-sigma').onClick(() => insertMaths(view)))
}

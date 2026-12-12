import { editorLivePreviewField, Notice, Platform, Scope, type Editor, type Menu } from 'obsidian'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type OxidianPlugin from '../../main'
import { configureClipboard } from './clipboard'
import { configureTyping } from './conversions'
import { fieldScope } from './field-scope'
import { dollarDollar, insertMaths, insertMathsChange } from './insert-maths'
import { mathsEditorExtension } from './live-preview'
import { mathsEditorCss } from './maths-css'
import { loadMathRuntime, type MathRuntime } from './mathlive-runtime'
import { mathsPalette, type PaletteConfig } from './palette/palette-button'
import { mayShowMathsKeyboard, setUpPhoneKeyboard, showsMathsKeyboard, type InputDevice } from './phone-keyboard'
import { drawRenderedMaths, readingViewOrder } from './reading-view'

/*
	──────────────────────────────
	   Maths editor (prototype)
	──────────────────────────────
	The design prototype of `Tasks/Maths editor in notes.md` part 1: formulas in Live Preview drawn and
	edited as maths. Off unless the setting "Maths editor (prototype)" is on; the design and what is still
	open are in `Docs/Maths editor (design).md`.

	→ KEY: with the setting off nothing here runs past the first line of `registerMathsEditor`: MathLive
	  and its stylesheets are dynamic imports, which the build inlines into main.js (one file) but
	  evaluates only when imported (`index.test.ts` checks both).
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

/**
 * @description Starts the maths editor prototype when its setting is on. Side effects: the command "Insert
 * maths"; once the workspace is ready, MathLive is loaded and the editor started (`startMathsEditor`; a
 * failure is logged and shown in a notice, and notes keep Obsidian's own maths); on unload, the
 * stylesheets the editor added are removed.
 */
export function registerMathsEditor(plugin: OxidianPlugin) {
	if (!plugin.settings.data.math.editor) return
	plugin.addCommand({
		id: 'insert-maths',
		name: 'Insert maths',
		icon: 'lucide-sigma',
		// Offered only where it would open a field: not in Source mode, code or a read-only note, and not
		// before MathLive has loaded (or when it failed to).
		editorCheckCallback: (checking, editor) => {
			const view = viewOf(editor)
			if (!view) return false
			return checking ? insertMathsChange(view.state) !== null : insertMaths(view)
		}
	})
	plugin.app.workspace.onLayoutReady(async () => {
		try {
			const { fontCss, staticCss } = await import('virtual:mathlive-css')
			const runtime = await loadMathRuntime(() => import('mathlive'), { fontCss, staticCss, editorCss: mathsEditorCss })
			plugin.register(() => runtime.dispose())
			// Svelte's popover only once the editor has started (it isn't needed before, and tests can't load it).
			const { openPalettePopover } = await import('./palette/palette-popover')
			startMathsEditor(plugin, runtime, openPalettePopover)
		} catch (error) {
			console.error('Oxidian: the maths editor could not start; notes keep Obsidian’s own maths.', error)
			new Notice('Oxidian: the maths editor could not start (see the console). Notes keep Obsidian’s own maths.')
		}
	})
}

/**
 * @description Starts each part of the maths editor on a loaded runtime: typing conversions and copy and
 * paste in every field, the maths keyboard where it may show, maths drawn in rendered Markdown, and the
 * Live Preview editor, `$$`, the palette and the fields' hold on Obsidian's hotkeys in every editor, and
 * "Maths" in the editor menu. Side effects: the runtime's field steps, the keyboard's set-up (undone on
 * unload), a Markdown post-processor, the plugin's editor extensions, and its editor-menu event.
 * @param plugin - the plugin (its settings are read as each field is made, and as they change)
 * @param runtime - MathLive, loaded
 * @param openPopover - draws the palette's popover (`openPalettePopover`)
 */
export function startMathsEditor(plugin: OxidianPlugin, runtime: MathRuntime, openPopover: PaletteConfig['openPopover']) {
	const { settings, app } = plugin
	runtime.configureField((field) => configureTyping(field, new Set(settings.data.math.conversionsOff)))
	runtime.configureField(configureClipboard)
	if (mayShowMathsKeyboard(inputDevice())) {
		const keyboard = setUpPhoneKeyboard(window.mathVirtualKeyboard, document)
		plugin.register(() => keyboard.dispose())
		runtime.configureField(keyboard.configure)
	}
	// Reading view, embeds, hover previews, and the Markdown Live Preview draws as widgets (a callout, a
	// table's cells): all go through Obsidian's Markdown renderer.
	plugin.registerMarkdownPostProcessor((el) => drawRenderedMaths(el, runtime), readingViewOrder)
	const isLivePreview = (state: EditorState) => state.field(editorLivePreviewField, false) ?? false
	// Obsidian's hotkeys that would change the note, held while a field has the focus (and given back on unload).
	const scope = fieldScope({
		newScope: () => new Scope(app.scope),
		pushScope: (held) => app.keymap.pushScope(held),
		popScope: (held) => app.keymap.popScope(held)
	})
	plugin.register(() => scope.leave())
	plugin.registerEditorExtension([
		mathsEditorExtension({ runtime, mathsKeyboard: () => showsMathsKeyboard(inputDevice()), mac: Platform.isMacOS, scope, isLivePreview }),
		dollarDollar(),
		mathsPalette({
			runtime,
			enabled: () => settings.data.math.palette,
			onSettingsChange: (listener) => settings.onChange(listener),
			isLivePreview: (view) => isLivePreview(view.state),
			openPopover
		})
	])
	plugin.registerEvent(app.workspace.on('editor-menu', (menu, editor) => offerInsertMaths(menu, editor)))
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

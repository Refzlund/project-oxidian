import { editorLivePreviewField, Notice, Platform, type Editor } from 'obsidian'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type OxidianPlugin from '../../main'
import { configureClipboard } from './clipboard'
import { configureTyping } from './conversions'
import { dollarDollar, insertMaths, insertMathsChange } from './insert-maths'
import { mathsEditorExtension } from './live-preview'
import { mathsEditorCss } from './maths-css'
import { loadMathRuntime } from './mathlive-runtime'
import { mathsPalette } from './palette/palette-button'
import { setUpPhoneKeyboard } from './phone-keyboard'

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

/**
 * @description Starts the maths editor prototype when its setting is on. Side effects: the command "Insert
 * maths"; once the workspace is ready, MathLive is loaded and the Live Preview extension registered (a
 * failure is logged and shown in a notice, and notes keep Obsidian's own maths); on unload, the stylesheets
 * the editor added are removed.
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
			runtime.configureField((field) => configureTyping(field, new Set(plugin.settings.data.math.conversionsOff)))
			runtime.configureField(configureClipboard)
			// Only a phone shows the maths keyboard (`mathVirtualKeyboardPolicy`), so only a phone sets it up.
			if (Platform.isPhone) {
				const keyboard = setUpPhoneKeyboard(window.mathVirtualKeyboard, document)
				plugin.register(() => keyboard.dispose())
				runtime.configureField(keyboard.configure)
			}
			const isLivePreview = (state: EditorState) => state.field(editorLivePreviewField, false) ?? false
			// Svelte's popover only once the editor has started (it isn't needed before, and tests can't load it).
			const { openPalettePopover } = await import('./palette/palette-popover')
			plugin.registerEditorExtension([
				mathsEditorExtension({ runtime, phone: Platform.isPhone, mac: Platform.isMacOS, isLivePreview }),
				dollarDollar(),
				mathsPalette({
					runtime,
					enabled: () => plugin.settings.data.math.palette,
					isLivePreview: (view) => isLivePreview(view.state),
					openPopover: openPalettePopover
				})
			])
		} catch (error) {
			console.error('Oxidian: the maths editor could not start; notes keep Obsidian’s own maths.', error)
			new Notice('Oxidian: the maths editor could not start (see the console). Notes keep Obsidian’s own maths.')
		}
	})
}

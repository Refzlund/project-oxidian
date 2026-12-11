import { editorLivePreviewField, Notice, Platform } from 'obsidian'
import type OxidianPlugin from '../../main'
import { mathsEditorExtension } from './live-preview'
import { loadMathRuntime } from './mathlive-runtime'

/*
	──────────────────────────────
	   Maths editor (prototype)
	──────────────────────────────
	The design prototype of `Tasks/Maths editor in notes.md` part 1: one formula in Live Preview as an
	editable MathLive field. Off unless the setting "Maths editor (prototype)" is on; the design and
	what is still open are in `Docs/Maths editor (design).md`.

	→ NOTE: MathLive and its fonts are dynamic imports. The build inlines them into main.js (one file),
	  but nothing of them is evaluated until the setting is on and the workspace is ready.
*/

/**
 * @description Starts the maths editor prototype when its setting is on. Side effects: once the workspace is
 * ready, loads MathLive and registers the Live Preview extension; a failure is logged and shown in a notice,
 * and notes keep Obsidian's own maths.
 */
export function registerMathsEditor(plugin: OxidianPlugin) {
	if (!plugin.settings.data.math.editor) return
	plugin.app.workspace.onLayoutReady(async () => {
		try {
			const { default: fontCss } = await import('virtual:mathlive-fonts')
			const runtime = await loadMathRuntime(() => import('mathlive'), fontCss)
			plugin.registerEditorExtension(
				mathsEditorExtension({
					runtime,
					phone: Platform.isPhone,
					mac: Platform.isMacOS,
					isLivePreview: (state) => state.field(editorLivePreviewField, false) ?? false
				})
			)
		} catch (error) {
			console.error('Oxidian: the maths editor could not start; notes keep Obsidian’s own maths.', error)
			new Notice('Oxidian: the maths editor could not start (see the console). Notes keep Obsidian’s own maths.')
		}
	})
}

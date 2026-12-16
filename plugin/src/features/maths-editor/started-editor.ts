/*
	──────────────────────────────
	  The maths editor, as started
	──────────────────────────────
	For features that edit maths outside a note's editor (a sheet's cell editor and formula bar,
	`sheets/cell-text-editor.ts`): MathLive, loaded, while the setting "Maths editor" is on. `index.ts` keeps it.

	→ NOTE: one per app, as there is one Oxidian per app; `index.ts` clears it when the setting is turned
	  off and on unload, so nothing outside makes a field while the editor is off.
*/

import type { MathRuntime } from './mathlive-runtime'
import type { PaletteSource } from './palette/palette-button'

/** The maths editor as started. */
export interface StartedMathsEditor {
	/** MathLive, loaded: a field made with it gets the typing conversions, copy and paste and the keyboard. */
	runtime: MathRuntime
	/** Whether a field shows the maths keyboard (`showsMathsKeyboard`), asked as each field is made. */
	mathsKeyboard(): boolean
	/**
	 * The maths palette, for an editor outside any note's editor to show its button by (a sheet's:
	 * `sheets/math-cell.ts`, `cellPalette`); it follows the palette setting itself. Absent where none is given
	 * (tests' stand-ins).
	 */
	palette?: PaletteSource
}

/** The editor while it is on and loaded. */
let started: StartedMathsEditor | null = null

/** The maths editor while it is on and MathLive has loaded; null while it is off, loading or failed to start. */
export const startedMathsEditor = (): StartedMathsEditor | null => started

/**
 * @description Records the maths editor as started, or as not (null). For `index.ts`, which follows the setting.
 * @param editor - the started editor, or null
 */
export function setStartedMathsEditor(editor: StartedMathsEditor | null) {
	started = editor
}

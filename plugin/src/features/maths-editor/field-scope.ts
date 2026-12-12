/*
	──────────────────────────────
	   Obsidian's hotkeys while a field has the focus
	──────────────────────────────
	CodeMirror ignores keys inside a widget, but Obsidian's hotkeys are the whole app's, and its editor
	commands act on the note at its cursor, which sits at the formula: Ctrl+B would put `**` around it,
	Ctrl+D would delete the paragraph it is in. While a field has the focus, a Scope of its own takes the
	default keys of Obsidian's editor commands that change the note, and Escape, and hands them to the
	field; every other key goes on to Obsidian (Ctrl+P, Ctrl+S, search).

	→ KEY: a key registered in a Scope ends Obsidian's search for one, whatever its handler returns
	  (app.js of Obsidian 1.15.1, `Scope.handleKey`); only `false` would also stop the key reaching the
	  field. So the handlers return nothing, and the field gets the key.
	→ NOTE: the keys are the commands' defaults (app.js: bold Mod+B, italics Mod+I, link Mod+K, checklist
	  Mod+L, comment Mod+/, delete paragraph Mod+D). One the user moved to another key still reaches the
	  note.
*/

import type { Modifier, Scope } from 'obsidian'

/** The default keys of Obsidian's editor commands that change the note at its cursor, and Escape. */
export const takenKeys: readonly (readonly [Modifier[], string])[] = [
	[['Mod'], 'b'],
	[['Mod'], 'i'],
	[['Mod'], 'k'],
	[['Mod'], 'l'],
	[['Mod'], '/'],
	[['Mod'], 'd'],
	// Escape reaches the field: a floating field closes on it, a field in place starts LaTeX entry.
	[[], 'Escape']
]

/** What the scope needs of Obsidian: a new Scope under the app's, and the keymap to push it on. */
export interface ScopeHost {
	newScope(): Scope
	pushScope(scope: Scope): void
	popScope(scope: Scope): void
}

/** The scope of the fields of one app: entered when a field takes the focus, left when it loses it. */
export interface FieldScope {
	/** A field has the focus: its keys are its own (once, however often called). */
	enter(): void
	/** No field has it any more (once, however often called). */
	leave(): void
}

/**
 * @description The fields' scope (see the file note).
 * @param host - Obsidian's keymap and scopes
 */
export function fieldScope(host: ScopeHost): FieldScope {
	const scope = host.newScope()
	for (const [modifiers, key] of takenKeys) scope.register(modifiers, key, () => undefined)
	let entered = false
	return {
		enter() {
			if (entered) return
			entered = true
			host.pushScope(scope)
		},
		leave() {
			if (!entered) return
			entered = false
			host.popScope(scope)
		}
	}
}

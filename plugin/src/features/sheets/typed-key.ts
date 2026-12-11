/*
	──────────────────────────────
	   A key that types a character
	──────────────────────────────
	Whether a key pressed on the grid types a character, which then starts editing the cell with it.
	Decided on the character the key produces, not on the keys held: on many layouts `{`, `}`, `$`, `@`
	and `€` need AltGr (Windows reports it as Ctrl+Alt) or, on a Mac, Option (Option+Shift+8 is `{` on a
	Danish Mac). Pure; `grid-input.ts` wires it.
*/

/** The parts of a key event read here. */
export interface KeyPress {
	key: string
	/** The physical key (`Digit7`, `KeyA`), when known. */
	code?: string
	ctrlKey: boolean
	metaKey: boolean
	altKey: boolean
	getModifierState?(key: string): boolean
}

/**
 * Whether the key types a character (rather than being a shortcut or a key that types nothing).
 * @param mac - on a Mac, Option with a key types a character; elsewhere Alt with a key is a shortcut
 *
 * @example startsTyping({ key: '{', ctrlKey: true, altKey: true, metaKey: false }, false) // true: AltGr+7
 */
export function startsTyping(e: KeyPress, mac: boolean): boolean {
	if (e.key.length !== 1 || e.metaKey) return false
	// AltGr (Windows reports it as Ctrl+Alt, a browser may name it AltGraph) types a character when the key
	// makes one other than its own: AltGr+7 is `{`, AltGr+A `ą`; Ctrl+Alt+7 giving `7` is a shortcut.
	if (e.getModifierState?.('AltGraph') || (e.ctrlKey && e.altKey)) return madeByAltGraph(e)
	if (e.ctrlKey) return false
	return !e.altKey || mac
}

/**
 * Whether a key pressed with AltGr (or Ctrl+Alt) made a character of its own, unlike the key alone: told
 * from its physical key's own letter or digit (`KeyA` is `a`, `Digit7` is `7`). Without one, any character
 * but a letter or digit counts.
 */
function madeByAltGraph(e: KeyPress): boolean {
	const own = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? '')
	if (own) return e.key.toLowerCase() !== (own[1] ?? own[2]).toLowerCase()
	return !/^[\p{L}\p{N}]$/u.test(e.key)
}

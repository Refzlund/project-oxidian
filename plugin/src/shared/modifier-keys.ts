/**
 * Whether an event is a modifier key (Ctrl, Cmd, Shift, Alt) pressed or let go on its own.
 *
 * → A view that keeps keys from the note around it (an embed edited in place) must still let these
 *   through: Obsidian previews the link under the pointer when Ctrl/Cmd is pressed after hovering it,
 *   listening on the document.
 */
export function isModifierAlone(e: Event): boolean {
	const key = (e as KeyboardEvent).key
	return (e.type === 'keydown' || e.type === 'keyup') && (key === 'Control' || key === 'Meta' || key === 'Shift' || key === 'Alt')
}

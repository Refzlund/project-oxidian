import { Platform } from 'obsidian'

/**
 * A menu item's title with its keyboard shortcut shown faintly at the right, as desktop menus do
 * (Obsidian's `MenuItem` has no place of its own for one).
 *
 * @param title - What the item does.
 * @param keys - The shortcut's keys, `Mod` for Ctrl (Cmd on macOS), e.g. `['Mod', 'Shift', 'C']`.
 * @returns A title for `MenuItem.setTitle`.
 */
export function titleWithShortcut(title: string, keys: string[]): DocumentFragment {
	const fragment = document.createDocumentFragment()
	fragment.append(title)
	fragment.createSpan({ cls: 'oxidian-menu-shortcut', text: shortcutText(keys) })
	return fragment
}

/** `Ctrl+Shift+C` on Windows and Linux, `⌘⇧C` on macOS. */
function shortcutText(keys: string[]): string {
	if (!Platform.isMacOS) return keys.map((key) => (key === 'Mod' ? 'Ctrl' : key)).join('+')
	const symbols: Record<string, string> = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' }
	return keys.map((key) => symbols[key] ?? key).join('')
}

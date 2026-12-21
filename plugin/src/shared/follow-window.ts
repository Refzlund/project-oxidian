/**
 * @description Listens on the window an element is in, and on the new one when the element is moved to another: Obsidian
 *   moves a view to a pop-out window as it is, never opening it again, so what listened on its window would be left behind.
 * @param listen - adds the listeners to a window, and returns what takes them away
 * @returns what stops listening
 *
 * → NOTE: the move is noticed as the pointer or the focus comes to the element, not at once. Obsidian's
 *   `onWindowMigrated` rests on a class it adds to the element, which Svelte's own `class` would take away.
 */
export function followWindow(el: HTMLElement, listen: (win: Window & typeof globalThis) => () => void): () => void {
	let win: Window | null = null
	let stop = () => {}
	const follow = () => {
		const now = el.ownerDocument.defaultView
		if (now === win) return
		stop()
		win = now
		stop = now ? listen(now as Window & typeof globalThis) : () => {}
	}
	const arrivals = ['pointerover', 'pointerdown', 'focusin'] as const
	for (const type of arrivals) el.addEventListener(type, follow, true)
	follow()
	return () => {
		for (const type of arrivals) el.removeEventListener(type, follow, true)
		stop()
	}
}

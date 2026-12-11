import type OxidianPlugin from '../../main'

/*
	Obsidian's status bar (backlinks, word count, sync) sits over the bottom-right corner of the
	workspace, where a drawing's own controls are. While a drawing is on screen it's hidden, whether or
	not the drawing has focus: hiding it only for the active pane brought it back, over the canvas and
	pushing the tools up, every time something else was clicked.

	→ A class on the main window's body (`oxidian-hides-status-bar`) does the hiding, in `styles.css`.
	→ Other views that fill the workspace the same way (spreadsheets) add their type to
	  `statusBarHidingViews`.
*/

/** The view types that hide the status bar while one is on screen. */
export const statusBarHidingViews = new Set<string>()

const hidingClass = 'oxidian-hides-status-bar'

/**
 * Keeps the status bar hidden while a view of `statusBarHidingViews` is shown in the main window, and
 * `wanted()` (the setting) is on.
 */
export function registerStatusBarHiding(plugin: OxidianPlugin, wanted: () => boolean) {
	const { app } = plugin
	let frame = 0

	const update = () => {
		let shown = false
		// (Pop-out windows have no status bar; only panes in the main window can be under it.)
		app.workspace.iterateAllLeaves((leaf) => {
			const el = leaf.view.containerEl
			if (statusBarHidingViews.has(leaf.view.getViewType()) && el.ownerDocument === document && el.isShown()) shown = true
		})
		document.body.toggleClass(hidingClass, shown && wanted())
	}
	// After Obsidian has shown and hidden the panes for the change.
	const later = () => {
		cancelAnimationFrame(frame)
		frame = requestAnimationFrame(update)
	}

	app.workspace.onLayoutReady(later)
	plugin.registerEvent(app.workspace.on('layout-change', later))
	plugin.registerEvent(app.workspace.on('active-leaf-change', later))
	plugin.register(plugin.settings.onChange(later))
	plugin.register(() => {
		cancelAnimationFrame(frame)
		document.body.removeClass(hidingClass)
	})
}

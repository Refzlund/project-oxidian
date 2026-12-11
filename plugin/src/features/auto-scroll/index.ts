import type OxidianPlugin from '../../main'
import { AutoScroll } from './controller'

/** Middle-button auto-scroll in every window, pop-outs included. */
export function registerAutoScroll(plugin: OxidianPlugin) {
	const { workspace } = plugin.app
	const enabled = () => plugin.settings.data.autoScroll.enabled
	const autoScroll = new AutoScroll(enabled)
	const detach = new Map<Window, () => void>()

	const attach = (win: Window | null) => {
		if (win && !detach.has(win)) detach.set(win, autoScroll.attach(win))
	}

	attach(window)
	workspace.onLayoutReady(() => workspace.iterateAllLeaves((leaf) => attach(leaf.view.containerEl.ownerDocument.defaultView)))
	plugin.registerEvent(workspace.on('window-open', (_, win) => attach(win)))
	plugin.registerEvent(
		workspace.on('window-close', (_, win) => {
			detach.get(win)?.()
			detach.delete(win)
		})
	)

	const unsubscribe = plugin.settings.onChange(() => {
		if (!enabled()) autoScroll.stop()
	})

	plugin.register(() => {
		unsubscribe()
		for (const off of detach.values()) off()
		detach.clear()
		autoScroll.stop()
	})
}

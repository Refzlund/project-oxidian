/** The comments panel's command (`comments/index.ts`), without the plugin's id. */
export const openPanelCommand = 'open-comments-panel'

/** What runs Obsidian's commands (`app.commands`, not in Obsidian's public types). */
interface Commands {
	executeCommandById(id: string): boolean
}

/**
 * @description Opens the comments panel, as its "Open comments panel" command does (the command is the one
 *   place that knows how: the panel already open, or a new one in the right sidebar).
 * @param app - Obsidian's app (its `commands`)
 * @param pluginId - this plugin's id (`manifest.id`), which Obsidian puts before its commands' ids
 */
export function openCommentsPanel(app: unknown, pluginId: string): void {
	const commands = (app as { commands?: Commands }).commands
	const id = `${pluginId}:${openPanelCommand}`
	// REPORT: a click that opens nothing; the command's id here and in `comments/index.ts` have parted.
	if (!commands?.executeCommandById(id)) console.error(`[Oxidian] Comments: the "Open comments panel" command (${id}) didn't run`)
}

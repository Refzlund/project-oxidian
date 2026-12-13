import type OxidianPlugin from '../../../main'
import { drawQuoteFooters, quoteFooterExtension } from './rendering'

/**
 * Quotes with a source (design → Quotes): a quote callout's `— [[source]]` line drawn as a muted footer in
 * Reading view and Live Preview, its words opening the passage in Reading view. On while `pdf.enabled` is:
 * without it the callout stays Obsidian's ordinary one.
 */
export function registerQuoteRendering(plugin: OxidianPlugin): void {
	const enabled = () => plugin.settings.data.pdf.enabled
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		if (!enabled()) return
		drawQuoteFooters(el, (linktext, newTab) => void plugin.app.workspace.openLinkText(linktext, ctx.sourcePath, newTab))
	})
	plugin.registerEditorExtension(quoteFooterExtension(enabled))
}

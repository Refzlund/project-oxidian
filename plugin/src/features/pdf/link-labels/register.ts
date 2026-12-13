import type { TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { pdfLinkLabel, renderedLinkToLabel } from './label'
import { pdfLinkLabelExtension } from './live-preview'

/**
 * Links to places in PDFs without an alias read `Paper, p. 3` (design → Links; `label.ts`): in Reading view
 * (and Live Preview's rendered blocks, which go through the same post-processors) by relabelling the rendered
 * link, and in Live Preview's text (`live-preview.ts`). Aliased links, embeds and links without a subpath keep
 * Obsidian's text. On while `pdf.enabled` is.
 * @param pageOfId - an annotation's page in a PDF's companion note, when one is already read (`label.ts`
 *   `PageOfId`): what an unaliased `#id=` link reads
 */
export function registerPdfLinkLabels(plugin: OxidianPlugin, pageOfId: (pdf: TFile, id: string) => number | null): void {
	const { app } = plugin
	const enabled = () => plugin.settings.data.pdf.enabled
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		if (!enabled()) return
		for (const a of el.querySelectorAll<HTMLAnchorElement>('a.internal-link')) {
			const link = renderedLinkToLabel(a.textContent ?? '', a.getAttribute('data-href') ?? '', a.hasAttribute('aria-label'))
			if (!link) continue
			const file = app.metadataCache.getFirstLinkpathDest(link.linkpath, ctx.sourcePath)
			if (file?.extension.toLowerCase() !== 'pdf') continue
			// Where it goes, as Obsidian says it for an aliased link (the tooltip on hover).
			a.setAttribute('aria-label', a.textContent ?? '')
			a.setAttribute('data-tooltip-position', 'top')
			a.textContent = pdfLinkLabel(file.name, link.subpath, (id) => pageOfId(file, id))
		}
	})
	plugin.registerEditorExtension(pdfLinkLabelExtension(app, enabled, pageOfId))
}

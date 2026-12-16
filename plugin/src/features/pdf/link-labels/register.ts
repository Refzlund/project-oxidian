import type { TAbstractFile, TFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { pdfLinkLabel, renderedLinkToLabel } from './label'
import { pdfLinkLabelExtension } from './live-preview'
import { PageLabelCache } from './page-labels'

/**
 * Links to places in PDFs without an alias read `Paper, p. 3` (design → Links; `label.ts`): in Reading view
 * (and Live Preview's rendered blocks, which go through the same post-processors) by relabelling the rendered
 * link, and in Live Preview's text (`live-preview.ts`). Aliased links, embeds and links without a subpath keep
 * Obsidian's text. On while `pdf.enabled` is. A page reads as the PDF's own label where its companion note
 * keeps them (`page-labels.ts`), read once per change of the note.
 * @param pageOfId - an annotation's page in a PDF's companion note, when one is already read (`label.ts`
 *   `PageOfId`): what an unaliased `#id=` link reads
 */
export function registerPdfLinkLabels(plugin: OxidianPlugin, pageOfId: (pdf: TFile, id: string) => number | null): void {
	const { app } = plugin
	const enabled = () => plugin.settings.data.pdf.enabled
	const pageLabels = new PageLabelCache(app.vault)
	const noteChanged = (file: TAbstractFile) => pageLabels.noteChanged(file.path)
	plugin.registerEvent(app.vault.on('create', noteChanged))
	plugin.registerEvent(app.vault.on('modify', noteChanged))
	plugin.registerEvent(app.vault.on('delete', noteChanged))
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
			const label = (labels: string[] | null) => pdfLinkLabel(file.name, link.subpath, (id) => pageOfId(file, id), labels)
			const shown = label(pageLabels.now(file))
			a.textContent = shown
			// The PDF's note not read yet (or changed since): labelled again once it is, unless the text was changed
			// meanwhile. (`fresh` never rejects.)
			void pageLabels.fresh(file).then((labels) => {
				const again = label(labels)
				if (again !== shown && a.textContent === shown) a.textContent = again
			})
		}
	})
	plugin.registerEditorExtension(pdfLinkLabelExtension(app, enabled, pageOfId, pageLabels))
}

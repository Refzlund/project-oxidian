import type OxidianPlugin from '../../../main'
import { registerEmbedHandler } from '../../../shared/embeds'
import { registerQuoteRendering } from '../quote/register'
import { setPdfPartService } from './part'
import { PdfEmbed } from './pdf-embed'
import { tagPdfEmbeds } from './section-tags'
import { PdfEmbeds } from './service'

/**
 * Using PDFs elsewhere (design → Links, quotes and embeds): `![[Paper.pdf#…]]` embeds in notes, hover
 * previews and Canvas file cards (through the wrapped `pdf` embed creator), PDF parts in drawings and
 * spreadsheets (`mountPdfPart`), and quotes' source footers. Everything follows `pdf.enabled`: while it's
 * off, PDFs embed as Obsidian draws them.
 * @returns the shared embed service (the comments system may set its `commentLayer`)
 */
export function registerPdfEmbeds(plugin: OxidianPlugin): PdfEmbeds {
	const embeds = new PdfEmbeds(plugin)
	registerEmbedHandler(
		plugin,
		{
			matches: (file) => embeds.enabled && file.extension.toLowerCase() === 'pdf',
			create: (ctx, file, subpath) => new PdfEmbed(embeds, ctx, file, subpath)
		},
		'PDFs',
		'pdf'
	)

	// Reading view: each section tags its PDF embeds, so an embed's menu can rewrite its own link (`section-tags.ts`).
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		const info = ctx.getSectionInfo(el)
		if (info) tagPdfEmbeds(el, info.lineStart)
	})

	setPdfPartService(embeds)
	plugin.register(() => setPdfPartService(null))
	registerQuoteRendering(plugin)
	return embeds
}

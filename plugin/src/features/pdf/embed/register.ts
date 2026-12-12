import type OxidianPlugin from '../../../main'
import { registerEmbedHandler } from '../../../shared/embeds'
import { registerQuoteRendering } from '../quote/register'
import { setPdfPartService } from './part'
import { PdfEmbed } from './pdf-embed'
import { PdfEmbeds } from './service'

/** Whether an embed's link text names a PDF (`Paper.pdf`, `Paper.pdf#page=3`). */
const pdfSrc = /\.pdf(?:#|$)/i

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

	// Reading view gives an embed no place in its note; each section tags its PDF embeds with the section's
	// first line and their order in it, so the embed's menu can rewrite its own link (`PdfEmbed.#hint`).
	plugin.registerMarkdownPostProcessor((el, ctx) => {
		const info = ctx.getSectionInfo(el)
		if (!info) return
		const seen = new Map<string, number>()
		for (const embed of el.querySelectorAll<HTMLElement>('.internal-embed[src]')) {
			const src = embed.getAttribute('src')?.trim() ?? ''
			if (!pdfSrc.test(src)) continue
			const ordinal = seen.get(src) ?? 0
			seen.set(src, ordinal + 1)
			embed.dataset.oxidianLine = String(info.lineStart)
			embed.dataset.oxidianOrdinal = String(ordinal)
		}
	})

	setPdfPartService(embeds)
	plugin.register(() => setPdfPartService(null))
	registerQuoteRendering(plugin)
	return embeds
}

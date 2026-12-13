import type { App, TFile } from 'obsidian'
import { linkText, safeAlias, writeTarget } from '../core/link'
import type { PdfTarget } from '../core/types'
import { escapeQuoted } from '../core/markdown-escape'

/** Whether the vault writes Markdown links (`[text](path)`) rather than wikilinks (Obsidian's *Use [[Wikilinks]]* off). */
export const usesMarkdownLinks = (app: App): boolean => (app.vault as unknown as { getConfig?(key: string): unknown }).getConfig?.('useMarkdownLinks') === true

/**
 * A link to a place in a PDF for the clipboard, in the vault's own link format: a wikilink (`core/link.ts`
 * `linkText`), or a Markdown link when the vault uses those (Obsidian's `generateMarkdownLink`). The PDF is
 * named as a link from anywhere names it (the shortest unique path), since where it's pasted isn't known.
 * @param alias - the text shown (often from the PDF's title, author and page labels, so untrusted): made safe on
 *   both paths, or a `]` in it would end a Markdown link's text early and let the rest choose where it goes. A
 *   Markdown link's text is read as Markdown (an `<img>` in it would load), so there it's escaped too
 *   (`escapeQuoted`); a wikilink's alias shows its Markdown as written (`core/source.ts`).
 * @param embed - `![[…]]`: an embed (a region, pages)
 */
export function pdfLink(app: App, file: TFile, target: PdfTarget, alias?: string, embed = false): string {
	if (!usesMarkdownLinks(app)) return linkText(app.metadataCache.fileToLinktext(file, '', false), target, alias, { embed })
	const link = app.fileManager.generateMarkdownLink(file, '', writeTarget(target), alias === undefined ? undefined : escapeQuoted(safeAlias(alias)))
	return embed && !link.startsWith('!') ? `!${link}` : link
}

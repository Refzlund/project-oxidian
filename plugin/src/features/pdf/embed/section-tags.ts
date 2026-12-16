import type { EmbedHint } from './plan'

/*
	Reading view gives an embed no place in its note, but its Markdown post-processors know each rendered
	section's first line (`getSectionInfo`). So each section tags its PDF embeds with that line and their order
	among the same embeds in it, and an embed's menu reads the tag back to rewrite its own link (`plan.ts`
	`locateEmbed`).
*/

/** Whether an embed's link text names a PDF (`Paper.pdf`, `Paper.pdf#page=3`). */
const pdfSrc = /\.pdf(?:#|$)/i

/** Tags the PDF embeds of a rendered section that starts at `lineStart` (0-based). */
export function tagPdfEmbeds(section: HTMLElement, lineStart: number): void {
	const seen = new Map<string, number>()
	for (const embed of section.querySelectorAll<HTMLElement>('.internal-embed[src]')) {
		const src = embed.getAttribute('src')?.trim() ?? ''
		if (!pdfSrc.test(src)) continue
		const ordinal = seen.get(src) ?? 0
		seen.set(src, ordinal + 1)
		embed.dataset.oxidianLine = String(lineStart)
		embed.dataset.oxidianOrdinal = String(ordinal)
	}
}

/** An embed's section tag as a hint for `locateEmbed`; empty when it has none (Live Preview, Canvas). */
export function sectionHint(embed: HTMLElement): EmbedHint {
	const line = Number.parseInt(embed.dataset.oxidianLine ?? '', 10)
	const ordinal = Number.parseInt(embed.dataset.oxidianOrdinal ?? '', 10)
	return Number.isInteger(line) ? { line, ordinal: Number.isInteger(ordinal) ? ordinal : 0 } : {}
}

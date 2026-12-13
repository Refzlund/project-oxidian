import type { UserRect } from '../core/types'
import type { PdfAnnotation } from './pdfjs-types'

/*
	──────────────────────────────
	      The PDF's own links
	──────────────────────────────
	Link annotations as hit areas: internal ones (contents, citations, "see page 12") move the view, outside
	ones open only when they are web or mail addresses, and then only from a menu showing the address
	(`view/web-link.ts`). Anything else a PDF can carry (`javascript:`, `file:`,
	`smb:`, launch actions) is shown as refused and never opened: Oxidian runs with Node access.
*/

/** Where a link goes. */
export type LinkTarget = { kind: 'url'; url: string } | { kind: 'dest'; dest: string | unknown[] } | { kind: 'refused'; url: string }

/** A link on a page: its area in user space, and where it goes. */
export interface PdfLink {
	rect: UserRect
	target: LinkTarget
}

/** The schemes a PDF's link may open. */
const allowedSchemes = new Set(['http:', 'https:', 'mailto:'])

/**
 * The address when it's a web or mail address that may be opened; null otherwise (unparsable ones too, and one
 * with a name or password before its site: `https://www.bank.com@example.invalid/` goes to `example.invalid`,
 * and reads as the bank).
 */
export function safeUrl(url: string): string | null {
	let parsed: URL
	try {
		parsed = new URL(url.trim())
	} catch {
		// Relative or broken addresses have no scheme to judge: refused.
		return null
	}
	if (parsed.username || parsed.password) return null
	return allowedSchemes.has(parsed.protocol) ? parsed.href : null
}

/** A page's links, from PDF.js's annotation data; other annotations and links going nowhere are left out. */
export function linksOf(annotations: readonly PdfAnnotation[]): PdfLink[] {
	const links: PdfLink[] = []
	for (const annotation of annotations) {
		if (annotation.subtype !== 'Link' || !Array.isArray(annotation.rect) || annotation.rect.length < 4) continue
		const [x1, y1, x2, y2] = annotation.rect
		const rect: UserRect = [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]
		// PDF.js drops addresses it thinks unsafe from `url` but keeps them in `unsafeUrl`: judge what was written.
		const written = annotation.unsafeUrl ?? annotation.url
		if (typeof written === 'string' && written) {
			const url = safeUrl(written)
			links.push({ rect, target: url ? { kind: 'url', url } : { kind: 'refused', url: written } })
		} else if (annotation.dest) links.push({ rect, target: { kind: 'dest', dest: annotation.dest } })
	}
	return links
}

/** The link under a user-space point; the last drawn wins where links overlap. */
export function linkAt(links: readonly PdfLink[], x: number, y: number): PdfLink | null {
	for (let i = links.length - 1; i >= 0; i--) {
		const [left, bottom, right, top] = links[i].rect
		if (x >= left && x <= right && y >= bottom && y <= top) return links[i]
	}
	return null
}

/*
	──────────────────────────────
	   Reading a PDF for Markdown
	──────────────────────────────
	Gathers what `convert/markdown.ts` `pdfToMarkdown` turns into a note, from PDF.js: each page's text
	items, what is known about its fonts (bold, italic, from the font's real name), its web links, and its
	pictures saved as attachments (Docs/PDFs (design).md → PDF to Markdown).

	→ KEY: a page with no text (a scan) is read by OCR when the caller passes `readScan` (`ocr/`), and
	  otherwise, or when OCR finds nothing, becomes one picture of the whole page; a picture smaller than
	  a stamp is left out, being a bullet or a rule, not a figure.
	→ KEY: a PDF can paint one image thousands of times, and each picture saved renders its page and writes a
	  file that syncs. So a picture painted twice at one place is saved once, at most `maxPictures` are saved
	  (the rest are counted for the notice), and the caller writes pictures with the same bytes once
	  (`savedOnce`). A page without text is one picture of the whole page, and those are capped too
	  (`maxPictures.wholePages`, their own limit, as they are the pages' content): a PDF can hold thousands of
	  pages of drawn shapes with no text, each a different JPEG. Past it they are left out and counted.
	→ NOTE: works on any PDF.js (Obsidian's in the plugin, `pdfjs-dist` in the tests); saving pictures is
	  passed in, so the tests read text without a canvas.
*/

import type { FontStyle, PageImage, PageLink, PageText, TextItem } from '../convert/markdown'
import type { UserRect } from '../core/types'
import { pictureRects, type Ops } from '../render/pictures'
import type { PdfDocument, PdfPage } from '../render/pdfjs-types'

/** The smallest picture kept, in points on each side: smaller ones are bullets, rules or logos' pieces. */
const minimumPicture = 24

/**
 * What a PDF.js font object says about its style. Real names carry the weight and slant
 * (`ABCDEF+Arial-BoldItalicMT`); PDF.js's own `bold` and `italic` flags count too.
 *
 * @param font - `page.commonObjs.get(fontName)`: `{ name, bold, italic }` as PDF.js fills them in
 */
export function fontStyleOf(font: { name?: unknown; bold?: unknown; italic?: unknown } | undefined, family?: string): FontStyle {
	const name = typeof font?.name === 'string' ? font.name : family
	const bare = name?.replace(/^[A-Z]{6}\+/, '') ?? ''
	return {
		...(name ? { name } : {}),
		bold: font?.bold === true || /bold|black|heavy|semibold|demi/i.test(bare),
		italic: font?.italic === true || /italic|oblique/i.test(bare)
	}
}

/**
 * The most pictures saved: of parts of pages, on one page and in the whole PDF; and of whole pages (those
 * without text), in the whole PDF.
 */
export const maxPictures = { perPage: 50, perPdf: 500, wholePages: 500 }

/** Saves a picture of part of a page (or the whole page, `rect` null) and returns its name to embed. */
export type SavePicture = (page: number, rect: UserRect | null, index: number) => Promise<string | null>

/**
 * Reads a scanned page's text (OCR), as text items in the page's user space.
 *
 * @returns the items; empty when it found no text
 */
export type ReadScan = (page: number) => Promise<TextItem[]>

/** What reading the pages gives `pdfToMarkdown`, and which pages were pictures only. */
export interface ExtractedPdf {
	pages: PageText[]
	fonts: Record<string, FontStyle>
	/** Pages with no text, written as one picture each (OCR wasn't asked for, or read nothing). */
	textless: number[]
	/** Pages with no text whose text OCR read (`readScan`). */
	recognised: number[]
	/** Pictures of parts of pages not saved, past `maxPictures`. */
	picturesLeftOut: number
	/** Pages without text left out as pictures too, past `maxPictures.wholePages` (they are still `textless`). */
	pagePicturesLeftOut: number
}

/** PDF.js objects a page shares, of which only fonts are read here. */
interface CommonObjects {
	has(id: string): boolean
	get(id: string): unknown
}

/**
 * Reads every page's text items, fonts, links and pictures.
 *
 * @param ops - `pdfjsLib.OPS`, so picture operators are this PDF.js's numbers
 * @param savePicture - saves pictures as attachments; without it pictures are left out
 * @param progress - told each page as it is read
 * @param readScan - reads a page that has no text (OCR); without it such a page is a picture
 */
export async function extractPdf(doc: PdfDocument, ops: Ops, savePicture?: SavePicture, progress?: (page: number, of: number) => void, readScan?: ReadScan): Promise<ExtractedPdf> {
	const pages: PageText[] = []
	const fonts: Record<string, FontStyle> = {}
	const textless: number[] = []
	const recognised: number[] = []
	let picturesKept = 0
	let picturesLeftOut = 0
	let pagePictures = 0
	let pagePicturesLeftOut = 0
	for (let number = 1; number <= doc.numPages; number++) {
		progress?.(number, doc.numPages)
		const page = await doc.getPage(number)
		const content = await page.getTextContent()
		// The operator list also makes PDF.js load the page's fonts into `commonObjs`, where their names are.
		const operators = await page.getOperatorList()
		const items: TextItem[] = []
		for (const item of content.items) if ('str' in item && typeof item.str === 'string') items.push(item)
		readFonts(page, items, content.styles, fonts)
		const links = await readLinks(page)
		const images: PageImage[] = []
		let hasText = items.some((item) => item.str.trim())
		if (!hasText && readScan) {
			const read = await readScan(number)
			if (read.length) {
				items.push(...read)
				fonts[read[0].fontName] ??= {}
				recognised.push(number)
				hasText = true
			}
		}
		if (!hasText) textless.push(number)
		// A read scan is text now; its pictures are the scan itself, so none is kept.
		if (savePicture && !recognised.includes(number)) {
			if (!hasText && pagePictures >= maxPictures.wholePages) pagePicturesLeftOut++
			else if (!hasText) {
				pagePictures++
				const name = await savePicture(number, null, 0)
				if (name) images.push({ name, y: page.view[3] })
			} else {
				const rects = distinctRects(pictureRects(operators.fnArray, operators.argsArray, ops).filter((r) => r[2] - r[0] >= minimumPicture && r[3] - r[1] >= minimumPicture))
				const room = Math.max(0, Math.min(maxPictures.perPage, maxPictures.perPdf - picturesKept))
				picturesLeftOut += Math.max(0, rects.length - room)
				picturesKept += Math.min(room, rects.length)
				for (const [index, rect] of rects.slice(0, room).entries()) {
					const name = await savePicture(number, rect, index)
					if (name) images.push({ name, y: rect[3], x: rect[0], width: rect[2] - rect[0], height: rect[3] - rect[1] })
				}
			}
		}
		pages.push({ items, links, images })
		page.cleanup()
	}
	return { pages, fonts, textless, recognised, picturesLeftOut, pagePicturesLeftOut }
}

/** Boxes without repeats: an image painted again at the same place (to half a point) is one picture. */
function distinctRects(rects: readonly UserRect[]): UserRect[] {
	const seen = new Set<string>()
	return rects.filter((rect) => {
		const key = rect.map((n) => Math.round(n * 2)).join(',')
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/**
 * Wraps a picture writer so pictures with the same bytes are written once: a later one gets the name the
 * first was written under (an image painted at many places crops to the same picture at each).
 * @param write - writes a picture's bytes under a name, and returns the name to embed
 * @param hash - a digest of a picture's bytes (SHA-256)
 */
export function savedOnce(write: (bytes: Uint8Array, name: string) => Promise<string>, hash: (bytes: Uint8Array) => Promise<string>): (bytes: Uint8Array, name: string) => Promise<string> {
	const written = new Map<string, Promise<string>>()
	return async (bytes, name) => {
		const digest = await hash(bytes)
		let saved = written.get(digest)
		if (!saved) {
			saved = write(bytes, name)
			written.set(digest, saved)
		}
		return saved
	}
}

/** Adds what is known about each font the items use. */
function readFonts(page: PdfPage, items: readonly TextItem[], styles: Record<string, unknown>, fonts: Record<string, FontStyle>) {
	const common = (page as PdfPage & { commonObjs?: CommonObjects }).commonObjs
	for (const { fontName } of items) {
		if (fonts[fontName]) continue
		// `has` first: `get` throws for an object PDF.js hasn't resolved (a font that failed to load).
		const font = common?.has(fontName) ? (common.get(fontName) as { name?: unknown; bold?: unknown; italic?: unknown }) : undefined
		const family = (styles[fontName] as { fontFamily?: string } | undefined)?.fontFamily
		fonts[fontName] = fontStyleOf(font, family)
	}
}

/** A page's links to the web (other links are dropped by the converter anyway). */
async function readLinks(page: PdfPage): Promise<PageLink[]> {
	const links: PageLink[] = []
	for (const annotation of await page.getAnnotations()) {
		const url = annotation.url ?? annotation.unsafeUrl
		if (annotation.subtype !== 'Link' || typeof url !== 'string' || annotation.rect?.length !== 4) continue
		const [x1, y1, x2, y2] = annotation.rect
		links.push({ rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)], url })
	}
	return links
}

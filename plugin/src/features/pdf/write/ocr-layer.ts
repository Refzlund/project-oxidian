/*
	──────────────────────────────
	   An invisible text layer (OCR)
	──────────────────────────────
	Writes recognised words under a page's own content as invisible text (render mode 3), each placed on
	the word it was read from and stretched to its width, so a scanned page can be searched, selected,
	copied and quoted, while it still looks exactly as it did (Docs/PDFs (design).md → Scan to PDF).

	→ KEY: the layer goes FIRST in the page's content, in its own `q … Q`, so it changes nothing drawn
	  after it, and a reader's selection finds the words in reading order.
	→ KEY: words are written in Liberation Sans when the caller passes it (subset-embedded: Latin, Greek,
	  Cyrillic), else Helvetica (Latin-1). A word with a letter the font can't write is left out and
	  counted, rather than written as something else that a search would then find.
	→ NOTE: each word gets its own text matrix: its baseline direction scaled to stretch the word over its
	  box, and its line's height as the font size. That keeps selection on the word even where the
	  recogniser's boxes and the font's widths disagree.
*/

import { PDFArray, PDFName, popGraphicsState, pushGraphicsState, beginText, endText, setFontAndSize, setTextMatrix, setTextRenderingMode, showText, TextRenderingMode, type PDFFont, type PDFOperator, type PDFPage, type PDFRef } from '@cantoo/pdf-lib'
import type { PageGeometry, PageNumber, UserRect } from '../core/types'
import { quarter } from '../core/coords'
import { placeWords } from '../ocr/placement'
import type { OcrWord } from '../ocr/words'
import { loadFont } from './annotations'
import { applyPasswordChoice, requirePasswordChoice, type PasswordChoice } from './encrypt'
import { openForWrite } from './load'

/** The words read from one page's picture. */
export interface OcrPage {
	page: PageNumber
	/** The picture's size in pixels: it shows the page's visible box as displayed (its `/Rotate`). */
	picture: { width: number; height: number }
	words: OcrWord[]
}

/** How the layer is written. */
export interface OcrLayerOptions extends PasswordChoice {
	/** The input's password, when it has one. */
	password?: string
	/** A TrueType/OpenType font covering the words' letters (Liberation Sans); Helvetica when not given. */
	font?: Uint8Array
}

/** What came of it. */
export interface OcrLayerResult {
	bytes: Uint8Array
	/** How many words were written. */
	words: number
	/** What the layer lacks, in words for the person. */
	notes: string[]
}

/**
 * A page's boxes and turn, as pdf-lib reads them (the page's own or inherited). A `/Rotate` that isn't a
 * quarter turn counts as none, as PDF.js shows it (and the words were read from PDF.js's picture).
 */
function geometryOf(page: PDFPage): PageGeometry {
	const { angle } = page.getRotation()
	const rect = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }): UserRect => [x, y, x + width, y + height]
	return { mediaBox: rect(page.getMediaBox()), cropBox: rect(page.getCropBox()), rotate: angle % 90 ? 0 : quarter(angle) }
}

/** Numbers as a content stream writes them: short, and never `-0` or exponents. */
const num = (n: number) => +n.toFixed(4) || 0

/** Puts a stream first in a page's content, before whatever the page already draws. */
function prependContent(page: PDFPage, stream: PDFRef) {
	const contents = page.node.Contents()
	const existing = contents instanceof PDFArray ? contents.asArray() : contents ? [page.node.get(PDFName.of('Contents'))!] : []
	page.node.set(PDFName.of('Contents'), page.doc.context.obj([stream, ...existing]))
}

/**
 * The operators that write one page's words invisibly.
 *
 * @param fontKey - the font's name in the page's resources
 * @returns the operators, and how many words were written and left out
 */
function layerOperators(words: OcrPage, geometry: PageGeometry, font: PDFFont, fontKey: PDFName): { operators: PDFOperator[]; written: number; unshowable: number } {
	const showable = new Set(font.getCharacterSet())
	const canShow = (text: string) => [...text].every((char) => showable.has(char.codePointAt(0)!))
	const operators: PDFOperator[] = [pushGraphicsState(), beginText(), setFontAndSize(fontKey, 1), setTextRenderingMode(TextRenderingMode.Invisible)]
	let written = 0
	let unshowable = 0
	for (const word of placeWords(words.words, words.picture, geometry)) {
		if (!canShow(word.word)) {
			unshowable++
			continue
		}
		// A space after every word but a line's last, so copied text has its spaces.
		const text = word.endsLine ? word.word : `${word.word} `
		const advance = font.widthOfTextAtSize(word.word, 1)
		if (!(advance > 0)) continue
		const stretch = word.width / advance
		operators.push(
			setTextMatrix(num(word.along.x * stretch), num(word.along.y * stretch), num(word.up.x * word.size), num(word.up.y * word.size), num(word.origin.x), num(word.origin.y)),
			showText(font.encodeText(text))
		)
		written++
	}
	operators.push(endText(), popGraphicsState())
	return { operators, written, unshowable }
}

/**
 * Writes recognised words as an invisible text layer under their pages, in a copy of a PDF.
 *
 * @param bytes - the original; never changed
 * @param pages - the words of each page to write; a page not in the PDF is skipped and noted
 * @throws {PasswordChoiceError} for a protected PDF without a password choice (`requirePasswordChoice`)
 * @example const { bytes: searchable } = await addOcrLayer(bytes, [{ page: 1, picture: { width: 2480, height: 3508 }, words }], { font })
 */
export async function addOcrLayer(bytes: Uint8Array, pages: readonly OcrPage[], options: OcrLayerOptions = {}): Promise<OcrLayerResult> {
	const { doc, encryption } = await openForWrite(bytes, options.password)
	requirePasswordChoice(encryption, options)
	const font = await loadFont(doc, options.font)
	const notes: string[] = []
	let words = 0
	let unshowable = 0
	const missing: PageNumber[] = []

	for (const entry of pages) {
		const page = doc.getPages()[entry.page - 1]
		if (!page) {
			missing.push(entry.page)
			continue
		}
		if (!entry.words.length) continue
		const fontKey = page.node.newFontDictionary('OxOcr', font.ref)
		const layer = layerOperators(entry, geometryOf(page), font, fontKey)
		words += layer.written
		unshowable += layer.unshowable
		if (layer.written) prependContent(page, doc.context.register(doc.context.contentStream(layer.operators)))
	}

	if (missing.length) notes.push(`${missing.length === 1 ? `Page ${missing[0]} isn’t` : `Pages ${missing.join(', ')} aren’t`} in the PDF, so ${missing.length === 1 ? 'its' : 'their'} text wasn’t added.`)
	if (unshowable) notes.push(`${unshowable === 1 ? 'One word uses' : `${unshowable} words use`} letters the text layer’s font can’t write, so ${unshowable === 1 ? 'it isn’t' : 'they aren’t'} searchable.`)
	return { bytes: await applyPasswordChoice(bytes, await doc.save(), encryption, options), words, notes }
}

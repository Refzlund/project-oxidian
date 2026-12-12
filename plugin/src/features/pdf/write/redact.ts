/*
	──────────────────────────────
	      Saving a redacted copy
	──────────────────────────────
	The pipeline of Docs/PDFs (design).md → Redact: strip the document of everything the strip list
	names, let the engine remove what lies under each mark, rewrite the file from scratch, CHECK the
	result (`redact-check.ts`), and only then draw the boxes and labels. The original is never touched.

	→ KEY: the engine is the picture fallback (`pictureEngine`): every page with a mark is replaced by a
	  picture of itself with the marked areas painted out, which can't leak. The spike (Which PDF
	  libraries to use) ran PDFium (`@embedpdf/pdfium` 2.15.1) through the check: it removes text and
	  image pixels but leaves vector drawings under the marks, so it fails, and the design then says
	  pictures. `RedactEngine` stays a parameter so a better engine can be dropped in once it passes.
	→ KEY: nothing is returned unless every check passed and the finished copy differs from the checked
	  one only inside the marks. A failure returns the report and no bytes.
	→ GOTCHA: the pictures are Flate (lossless), never JPEG: the check can then decode a picture under a
	  mark and prove its pixels there are blank. A JPEG would be refused as unreadable.
*/

import { PDFDict, PDFDocument, PDFName, PDFRef, PDFStream, rgb, StandardFonts, type PDFObject } from '@cantoo/pdf-lib'
import { zlibSync } from 'fflate'
import { parseContent } from './content'
import { reencryptLike, type Passwords } from './encrypt'
import { openForWrite, type EncryptionInfo } from './load'
import type { RenderPage } from './render'
import { checkRedaction, differsOnlyInside, strippedCatalogKeys, strippedPageKeys, type RedactionCheck, type RedactMark, type RenderArea } from './redact-check'
import { decodeStream, latin1 } from './streams'

/** One area to redact, with how its box looks in the copy. */
export interface RedactionArea extends RedactMark {
	/** The box colour (`#rrggbb`), black by default. */
	color?: string
	/** Words drawn inside the box (after the check, so never part of what is checked). */
	label?: string
}

/** Removes what lies under the marks. Takes and returns a stripped, unencrypted PDF. */
export type RedactEngine = (bytes: Uint8Array, marks: RedactMark[]) => Promise<Uint8Array>

/** What `saveRedactedCopy` needs. */
export interface RedactOptions {
	areas: RedactionArea[]
	/** The redacted text (selections, search matches), searched for everywhere in the copy. */
	phrases?: string[]
	/** The original's password, when it has one. */
	password?: string
	engine: RedactEngine
	/** The renderer for check 1; without it the check can't pass. */
	renderArea: RenderArea
	/** Keep the original's password on the copy: its passwords (the owner one keeps its limits). */
	keepPassword?: Passwords
}

/** What came of it. */
export interface RedactResult {
	/** The copy; only set when every check passed. */
	bytes?: Uint8Array
	check: RedactionCheck
	/** Problems found comparing the finished copy with the checked one (must be none). */
	finishProblems: string[]
	/** How the original was encrypted. */
	encryption: EncryptionInfo
}

/*
	──────────────────────────────
	          Stripping
	──────────────────────────────
*/

/** Entries removed from every object: metadata and private data that can repeat page content. */
const strippedEverywhere = ['Metadata', 'PieceInfo', 'StructParent', 'StructParents', 'OC', 'AF']

/** Rewrites marked-content operators without their property lists (`/Tag <<…>> BDC` → `/Tag BMC`). */
export function withoutMarkedProperties(content: Uint8Array): Uint8Array | undefined {
	const operations = parseContent(content)
	const edits = operations.filter((o) => o.op === 'BDC' || o.op === 'DP')
	if (!edits.length) return undefined
	const parts: string[] = []
	let at = 0
	const text = latin1(content)
	for (const edit of edits) {
		const tag = edit.operands[0]
		const name = typeof tag === 'object' && tag && 'name' in tag ? tag.name : 'Span'
		parts.push(text.slice(at, edit.start), `/${name.replace(/[^\x21-\x7e]|[()<>[\]{}/%#]/g, '')} ${edit.op === 'BDC' ? 'BMC' : 'MP'}`)
		at = edit.end
	}
	parts.push(text.slice(at))
	const joined = parts.join('')
	const out = new Uint8Array(joined.length)
	for (let i = 0; i < joined.length; i++) out[i] = joined.charCodeAt(i)
	return out
}

/** Replaces a stream object's contents with `contents`, Flate-compressed, keeping its other entries. */
function replaceStream(doc: PDFDocument, ref: PDFRef, stream: PDFStream, contents: Uint8Array) {
	const dict: Record<string, PDFObject> = {}
	for (const [key, value] of stream.dict.entries()) {
		const k = key.decodeText()
		if (k !== 'Filter' && k !== 'DecodeParms' && k !== 'Length') dict[k] = value
	}
	doc.context.assign(ref, doc.context.flateStream(contents, dict))
}

/**
 * Removes the strip list from a document, in place: metadata, attachments, forms, links, scripts,
 * outlines, named destinations, structure and its replacement text, layers, thumbnails, every
 * annotation, and marked-content properties inside content streams.
 */
export function stripDocument(doc: PDFDocument) {
	for (const key of strippedCatalogKeys) doc.catalog.delete(PDFName.of(key))
	delete doc.context.trailerInfo.Info
	for (const page of doc.getPages()) for (const key of strippedPageKeys) page.node.delete(PDFName.of(key))
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
		const dict = object instanceof PDFStream ? object.dict : object instanceof PDFDict ? object : undefined
		if (!dict) continue
		for (const key of strippedEverywhere) dict.delete(PDFName.of(key))
		// Marked-content property lists (resources' /Properties): dropped; the operators naming them become BMC.
		dict.delete(PDFName.of('Properties'))
		if (object instanceof PDFStream) {
			const type = object.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()
			if (type === 'Image') continue
			let decoded: Uint8Array | undefined
			try {
				decoded = decodeStream(object)
			} catch {
				decoded = undefined
			}
			const rewritten = decoded && withoutMarkedProperties(decoded)
			if (rewritten) replaceStream(doc, ref, object, rewritten)
		}
	}
}

/**
 * Writes the document's pages into a brand-new file: only what the pages use is copied, so nothing
 * unreferenced (old content, removed annotations, stripped data) can come along.
 */
export async function rewriteFromScratch(doc: PDFDocument): Promise<Uint8Array> {
	const fresh = await PDFDocument.create({ updateMetadata: false })
	const pages = await fresh.copyPages(doc, doc.getPageIndices())
	for (const page of pages) fresh.addPage(page)
	return fresh.save({ useObjectStreams: false })
}

/*
	──────────────────────────────
	   The engine: pages as pictures
	──────────────────────────────
*/

/**
 * The fallback engine: each page with a mark becomes a picture of itself (rendered unrotated over its
 * crop box) with the marked areas painted white, and nothing else. Its boxes and turn are kept.
 *
 * @param renderPage - renders a page to pixels (PDF.js in the plugin)
 * @param dpi - the pictures' resolution; 200 keeps small print readable
 */
export function pictureEngine(renderPage: RenderPage, dpi = 200): RedactEngine {
	return async (bytes, marks) => {
		const doc = await PDFDocument.load(bytes, { updateMetadata: false })
		const pagesWithMarks = [...new Set(marks.map((m) => m.page))]
		for (const pageNumber of pagesWithMarks) {
			const page = doc.getPage(pageNumber - 1)
			const pixels = await renderPage(bytes, pageNumber, dpi)
			const scale = pixels.width / (pixels.box[2] - pixels.box[0])
			const rgbBytes = new Uint8Array(pixels.width * pixels.height * 3)
			for (let i = 0, j = 0; i < pixels.data.length; i += 4, j += 3) {
				rgbBytes[j] = pixels.data[i]
				rgbBytes[j + 1] = pixels.data[i + 1]
				rgbBytes[j + 2] = pixels.data[i + 2]
			}
			for (const mark of marks.filter((m) => m.page === pageNumber)) {
				// One pixel beyond the mark on every side, so no pixel whose middle is inside survives.
				const x0 = Math.max(0, Math.floor((mark.rect[0] - pixels.box[0]) * scale) - 1)
				const x1 = Math.min(pixels.width, Math.ceil((mark.rect[2] - pixels.box[0]) * scale) + 1)
				const y0 = Math.max(0, Math.floor((pixels.box[3] - mark.rect[3]) * scale) - 1)
				const y1 = Math.min(pixels.height, Math.ceil((pixels.box[3] - mark.rect[1]) * scale) + 1)
				for (let y = y0; y < y1; y++) rgbBytes.fill(255, (y * pixels.width + x0) * 3, (y * pixels.width + x1) * 3)
			}
			const image = doc.context.register(
				doc.context.stream(zlibSync(rgbBytes), {
					Type: 'XObject',
					Subtype: 'Image',
					Width: pixels.width,
					Height: pixels.height,
					ColorSpace: 'DeviceRGB',
					BitsPerComponent: 8,
					Filter: 'FlateDecode'
				})
			)
			const [left, bottom, right, top] = pixels.box
			const content = doc.context.register(doc.context.flateStream(`q ${right - left} 0 0 ${top - bottom} ${left} ${bottom} cm /Page Do Q`))
			page.node.set(PDFName.of('Contents'), content)
			page.node.set(PDFName.of('Resources'), doc.context.obj({ XObject: { Page: image } }))
		}
		return doc.save({ useObjectStreams: false })
	}
}

/*
	──────────────────────────────
	        Boxes and labels
	──────────────────────────────
*/

/** `#rrggbb` as pdf-lib's colour. */
export const colorOf = (hex: string | undefined) => {
	const value = /^#?([0-9a-f]{6})$/i.exec(hex ?? '')?.[1] ?? '000000'
	return rgb(parseInt(value.slice(0, 2), 16) / 255, parseInt(value.slice(2, 4), 16) / 255, parseInt(value.slice(4, 6), 16) / 255)
}

/** Whether white or black reads better on a box of this colour (by its luminance). */
const labelColorOn = (hex: string | undefined) => {
	const { red, green, blue } = colorOf(hex) as unknown as { red: number; green: number; blue: number }
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue > 0.5 ? rgb(0, 0, 0) : rgb(1, 1, 1)
}

/** Draws each area's box and label onto the checked copy. */
export async function drawBoxes(bytes: Uint8Array, areas: RedactionArea[]): Promise<Uint8Array> {
	const doc = await PDFDocument.load(bytes, { updateMetadata: false })
	const font = await doc.embedFont(StandardFonts.Helvetica)
	for (const area of areas) {
		const page = doc.getPage(area.page - 1)
		const [l, b, r, t] = area.rect
		page.drawRectangle({ x: l, y: b, width: r - l, height: t - b, color: colorOf(area.color) })
		const label = (area.label ?? '').replace(/[^\x20-\x7e\xa0-\xff]/g, '?').trim()
		if (!label) continue
		// The label's glyphs (ascent to descent) must sit wholly inside the box.
		const ascent = 0.718
		const descent = 0.207
		let size = Math.min(10, (t - b) / (ascent + descent) - 0.5)
		const width = (s: number) => font.widthOfTextAtSize(label, s)
		if (width(size) > r - l - 2) size = size * ((r - l - 2) / width(size))
		if (size < 3) continue
		page.drawText(label, { x: l + (r - l - width(size)) / 2, y: b + (t - b - (ascent + descent) * size) / 2 + descent * size, size, font, color: labelColorOn(area.color) })
	}
	return doc.save({ useObjectStreams: false })
}

/*
	──────────────────────────────
	          The pipeline
	──────────────────────────────
*/

/**
 * The engine's half of the pipeline: strip, remove what is under the marks, strip again and rewrite.
 * Its output is what `checkRedaction` checks (no boxes yet).
 *
 * @param original - the PDF to redact; never changed
 * @returns the checked-to-be bytes, unencrypted, and how the original was encrypted
 */
export async function prepareRedaction(original: Uint8Array, options: Pick<RedactOptions, 'areas' | 'engine' | 'password'>): Promise<{ checked: Uint8Array; encryption: EncryptionInfo }> {
	const { doc, encryption } = await openForWrite(original, options.password)
	stripDocument(doc)
	const stripped = await rewriteFromScratch(doc)
	const engineOutput = await options.engine(stripped, options.areas)
	// The engine may add its own metadata or leave things behind: strip and rewrite once more.
	const afterEngine = await PDFDocument.load(engineOutput, { updateMetadata: false })
	stripDocument(afterEngine)
	return { checked: await rewriteFromScratch(afterEngine), encryption }
}

/**
 * Makes a redacted copy: strip, engine, rewrite, check, then boxes and labels. The bytes come back only
 * when every check passed; the report lists what passed and what didn't either way.
 *
 * @param original - the PDF to redact; never changed
 * @example
 * const result = await saveRedactedCopy(bytes, { areas, phrases, engine: pictureEngine(renderPage), renderArea })
 * if (result.bytes) await vault.createBinary(path, result.bytes)
 */
export async function saveRedactedCopy(original: Uint8Array, options: RedactOptions): Promise<RedactResult> {
	const { checked, encryption } = await prepareRedaction(original, options)
	const check = await checkRedaction(checked, { marks: options.areas, phrases: options.phrases, renderArea: options.renderArea })
	if (!check.passed) return { check, finishProblems: [], encryption }

	const finished = await drawBoxes(checked, options.areas)
	const finishProblems = await differsOnlyInside(checked, finished, options.areas)
	if (finishProblems.length) return { check, finishProblems, encryption }

	const bytes = options.keepPassword && encryption.encrypted ? await reencryptLike(original, finished, options.keepPassword) : finished
	return { bytes, check, finishProblems, encryption }
}

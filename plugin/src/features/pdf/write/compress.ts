/*
	──────────────────────────────
	         Compressing PDFs
	──────────────────────────────
	*Compress* (Docs/PDFs (design).md → PDF tools): pictures shown at more than the preset's resolution
	are downsampled and re-encoded as JPEG, uncompressed streams get Flate, and objects are packed into
	object streams. No library downsamples pictures, so the re-encoding is a parameter: the plugin passes
	one built on the canvas, the tests one built on `@napi-rs/canvas` (`pdfjs-in-tests.ts`).

	→ KEY: only pictures a canvas can round-trip without changing them are touched: 8-bit RGB or grey,
	  either JPEG or plain samples, no masks of their own, no decode arrays. Everything else is left as
	  it is and counted as skipped.
	→ KEY: the new picture's size and colours are read from the JPEG itself (its SOF marker), never
	  trusted from the re-encoder: a `/Width` that disagrees with the data breaks the page in readers.
	→ NOTE: never overwrites: it returns bytes and says whether they are smaller; the caller keeps the
	  original either way.
*/

import { PDFArray, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib'
import { walkPage } from './content'
import { applyPasswordChoice, requirePasswordChoice, type PasswordChoice } from './encrypt'
import { openForWrite } from './load'
import { dropUnreferenced } from './objects'
import { decodeStream, filtersOf } from './streams'

/** The presets: target resolution and JPEG quality. */
export const presets = {
	screen: { dpi: 72, quality: 0.6 },
	ebook: { dpi: 150, quality: 0.75 },
	print: { dpi: 300, quality: 0.85 }
} as const
export type Preset = keyof typeof presets

/** A picture handed to the re-encoder. */
export interface ImageForReencode {
	/** `jpeg`: the JPEG file as stored; `pixels`: 8-bit samples, row by row, `components` per pixel. */
	kind: 'jpeg' | 'pixels'
	bytes: Uint8Array
	width: number
	height: number
	/** 1 (grey) or 3 (RGB). */
	components: 1 | 3
}

/** The size and quality to re-encode to. */
export interface ReencodeTarget {
	width: number
	height: number
	/** JPEG quality, 0–1. */
	quality: number
}

/** Re-encodes a picture as a JPEG of the target size; undefined when it can't. */
export type ReencodeImage = (image: ImageForReencode, target: ReencodeTarget) => Promise<Uint8Array | undefined>

/** What compressing did. */
export interface CompressResult {
	bytes: Uint8Array
	before: number
	after: number
	/** Whether the new file is smaller; when it isn't, the caller keeps the original. */
	smaller: boolean
	/** Pictures re-encoded, and pictures left as they were (unsupported, or already small enough). */
	reencoded: number
	skipped: number
}

/** A JPEG's size and colour components, from its start-of-frame marker; undefined when it has none. */
export function jpegInfo(bytes: Uint8Array): { width: number; height: number; components: number } | undefined {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
	let at = 2
	while (at + 9 < bytes.length) {
		if (bytes[at] !== 0xff) return undefined
		const marker = bytes[at + 1]
		const length = (bytes[at + 2] << 8) | bytes[at + 3]
		// SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC).
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return { height: (bytes[at + 5] << 8) | bytes[at + 6], width: (bytes[at + 7] << 8) | bytes[at + 8], components: bytes[at + 9] }
		}
		at += 2 + length
	}
	return undefined
}

/** Colour components of an image's colour space, when it is one the canvas keeps (grey or RGB). */
function simpleComponents(doc: PDFDocument, space: PDFObject | undefined): 1 | 3 | undefined {
	const resolved = space instanceof PDFRef ? doc.context.lookup(space) : space
	if (resolved instanceof PDFName) return resolved.decodeText() === 'DeviceRGB' ? 3 : resolved.decodeText() === 'DeviceGray' ? 1 : undefined
	if (resolved instanceof PDFArray && resolved.lookup(0, PDFName).decodeText() === 'ICCBased') {
		const n = doc.context.lookupMaybe(resolved.get(1), PDFStream)?.dict.lookupMaybe(PDFName.of('N'), PDFNumber)?.asNumber()
		return n === 3 ? 3 : n === 1 ? 1 : undefined
	}
	return undefined
}

/** The largest size (points) each image XObject is drawn at anywhere in the document. */
function shownSizes(doc: PDFDocument): Map<PDFStream, { width: number; height: number }> {
	const sizes = new Map<PDFStream, { width: number; height: number }>()
	for (const page of doc.getPages()) {
		walkPage(page, (event) => {
			if (event.kind !== 'image' || !event.stream) return
			const [a, b, c, d] = event.matrix
			const width = Math.hypot(a, b)
			const height = Math.hypot(c, d)
			const known = sizes.get(event.stream)
			sizes.set(event.stream, { width: Math.max(width, known?.width ?? 0), height: Math.max(height, known?.height ?? 0) })
		})
	}
	return sizes
}

/**
 * Makes a smaller copy of a PDF.
 *
 * @param reencode - turns a picture into a JPEG of a given size (the canvas, in the plugin)
 * @throws {PasswordChoiceError} for a protected input without `keepPassword` or `dropPassword`
 * @example const result = await compressPdf(bytes, 'ebook', canvasReencoder)
 */
export async function compressPdf(bytes: Uint8Array, preset: Preset, reencode: ReencodeImage, options: PasswordChoice & { password?: string } = {}): Promise<CompressResult> {
	const { doc, encryption } = await openForWrite(bytes, options.password)
	requirePasswordChoice(encryption, options)
	const { dpi, quality } = presets[preset]
	let reencoded = 0
	let skipped = 0

	const refs = new Map<PDFObject, PDFRef>(doc.context.enumerateIndirectObjects().map(([ref, object]) => [object, ref]))
	for (const [stream, shown] of shownSizes(doc)) {
		const ref = refs.get(stream)
		const dict = stream.dict
		const number = (key: string) => dict.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber()
		const width = number('Width') ?? 0
		const height = number('Height') ?? 0
		const components = simpleComponents(doc, dict.lookup(PDFName.of('ColorSpace')))
		const filters = filtersOf(stream)
		const plain = filters.every((f) => f === 'FlateDecode' || f === 'LZWDecode' || f === 'RunLengthDecode')
		const jpeg = filters.length === 1 && filters[0] === 'DCTDecode'
		const eligible = ref && components && number('BitsPerComponent') === 8 && !dict.get(PDFName.of('Decode')) && !dict.get(PDFName.of('ImageMask')) && !dict.get(PDFName.of('Mask')) && (plain || jpeg) && stream instanceof PDFRawStream
		// Target size: the shown size at the preset's resolution; only pictures 25% sharper than that shrink.
		const target = { width: Math.max(1, Math.round((shown.width / 72) * dpi)), height: Math.max(1, Math.round((shown.height / 72) * dpi)), quality }
		if (!eligible || width < target.width * 1.25 || height < target.height * 1.25) {
			skipped++
			continue
		}
		const samples = jpeg ? stream.contents : decodeStream(stream)
		if (!samples || (!jpeg && samples.length < width * height * components)) {
			skipped++
			continue
		}
		const out = await reencode({ kind: jpeg ? 'jpeg' : 'pixels', bytes: samples, width, height, components }, target)
		const info = out && jpegInfo(out)
		if (!out || !info || (info.components !== 1 && info.components !== 3) || out.length >= stream.contents.length) {
			skipped++
			continue
		}
		const entries: Record<string, PDFObject> = {}
		for (const [key, value] of dict.entries()) {
			const name = key.decodeText()
			if (!['Filter', 'DecodeParms', 'Length', 'Width', 'Height', 'ColorSpace', 'BitsPerComponent'].includes(name)) entries[name] = value
		}
		doc.context.assign(
			ref,
			doc.context.stream(out, { ...entries, Width: info.width, Height: info.height, ColorSpace: info.components === 1 ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' })
		)
		reencoded++
	}

	// Streams written without any filter get Flate (content, fonts, pictures stored raw).
	for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
		if (!(object instanceof PDFRawStream) || filtersOf(object).length || object.contents.length < 64) continue
		const entries: Record<string, PDFObject> = {}
		for (const [key, value] of object.dict.entries()) if (key.decodeText() !== 'Length') entries[key.decodeText()] = value
		doc.context.assign(ref, doc.context.flateStream(object.contents, entries))
	}

	dropUnreferenced(doc)
	const saved = await doc.save({ useObjectStreams: true })
	const out = await applyPasswordChoice(bytes, saved, encryption, options)
	return { bytes: out, before: bytes.length, after: out.length, smaller: out.length < bytes.length, reencoded, skipped }
}

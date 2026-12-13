/*
	──────────────────────────────
	       Reading PDF streams
	──────────────────────────────
	Decodes a stream's bytes, filters and predictors included. pdf-lib decodes the filters but not the
	PNG/TIFF predictors that compressed images and cross-reference data use, so those are applied here.

	→ NOTE: picture codecs (DCT/JPEG, JPX, JBIG2, CCITT) are not decoded: `decodeStream` returns
	  `undefined` for them, and each caller says what that means for it (the redaction check can't vouch
	  for such a picture's pixels, compress hands JPEGs to the canvas instead).
*/

import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, type PDFObject, type PDFStream } from '@cantoo/pdf-lib'

/** Filters whose output is a picture codec's, which this module doesn't decode. */
const pictureFilters = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode'])

/** A stream's filter names, in the order they apply. */
export function filtersOf(stream: PDFStream): string[] {
	const filter = stream.dict.lookup(PDFName.of('Filter'))
	if (filter instanceof PDFName) return [filter.decodeText()]
	if (filter instanceof PDFArray) return filter.asArray().map((f) => (f instanceof PDFName ? f.decodeText() : '?'))
	return []
}

/** The decode parameters of the last filter, where predictors are given. */
function lastParams(stream: PDFStream): PDFDict | undefined {
	const params = stream.dict.lookup(PDFName.of('DecodeParms'))
	if (params instanceof PDFDict) return params
	if (params instanceof PDFArray) {
		const last = params.lookup(params.size() - 1)
		return last instanceof PDFDict ? last : undefined
	}
	return undefined
}

/** A number in a dictionary, or `fallback`. */
const numberIn = (dict: PDFDict | undefined, key: string, fallback: number) => dict?.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber() ?? fallback

/**
 * Undoes a PNG (10–15) or TIFF (2) predictor.
 *
 * @param data - the filter's output: rows of `columns × colors` samples, each row led by its PNG tag byte
 * @returns the samples without tag bytes
 * @throws when the data can't be a predicted image of that shape
 */
export function unpredict(data: Uint8Array, predictor: number, colors: number, bitsPerComponent: number, columns: number): Uint8Array {
	if (predictor < 2) return data
	const bytesPerPixel = Math.max(1, Math.ceil((colors * bitsPerComponent) / 8))
	const rowLength = Math.ceil((colors * bitsPerComponent * columns) / 8)
	if (predictor === 2) {
		if (bitsPerComponent !== 8) throw new Error(`TIFF predictor with ${bitsPerComponent} bits per sample isn't supported`)
		const out = data.slice()
		for (let row = 0; row * rowLength < out.length; row++) {
			const start = row * rowLength
			for (let i = bytesPerPixel; i < rowLength && start + i < out.length; i++) out[start + i] = (out[start + i] + out[start + i - bytesPerPixel]) & 0xff
		}
		return out
	}
	const rows = Math.floor(data.length / (rowLength + 1))
	const out = new Uint8Array(rows * rowLength)
	for (let row = 0; row < rows; row++) {
		const tag = data[row * (rowLength + 1)]
		const input = row * (rowLength + 1) + 1
		const at = row * rowLength
		for (let i = 0; i < rowLength; i++) {
			const raw = data[input + i]
			const left = i >= bytesPerPixel ? out[at + i - bytesPerPixel] : 0
			const up = row > 0 ? out[at - rowLength + i] : 0
			const upLeft = row > 0 && i >= bytesPerPixel ? out[at - rowLength + i - bytesPerPixel] : 0
			let value: number
			if (tag === 0) value = raw
			else if (tag === 1) value = raw + left
			else if (tag === 2) value = raw + up
			else if (tag === 3) value = raw + ((left + up) >> 1)
			else if (tag === 4) {
				const p = left + up - upLeft
				const pa = Math.abs(p - left)
				const pb = Math.abs(p - up)
				const pc = Math.abs(p - upLeft)
				value = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)
			} else throw new Error(`Unknown PNG predictor tag ${tag}`)
			out[at + i] = value & 0xff
		}
	}
	return out
}

/**
 * A stream's decoded bytes.
 *
 * @returns the bytes, or `undefined` when the last filter is a picture codec (JPEG and the like)
 * @throws when a filter is unknown or the data is damaged
 */
export function decodeStream(stream: PDFObject): Uint8Array | undefined {
	if (!(stream instanceof PDFRawStream)) {
		// A stream pdf-lib made itself (drawing on a page) holds its operators unencoded.
		const own = stream as unknown as { getUnencodedContents?: () => Uint8Array }
		if (own.getUnencodedContents) return own.getUnencodedContents()
		throw new Error('Not a stream')
	}
	const filters = filtersOf(stream)
	if (filters.some((f) => pictureFilters.has(f))) return undefined
	const decoded = filters.length ? decodePDFRawStream(stream).decode() : stream.contents
	const params = lastParams(stream)
	const predictor = numberIn(params, 'Predictor', 1)
	if (predictor < 2) return decoded
	return unpredict(decoded, predictor, numberIn(params, 'Colors', 1), numberIn(params, 'BitsPerComponent', 8), numberIn(params, 'Columns', 1))
}

/** Bytes as Latin-1 text: one character per byte, so offsets match and nothing is lost. */
export const latin1 = (bytes: Uint8Array) => {
	let text = ''
	for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192))
	return text
}

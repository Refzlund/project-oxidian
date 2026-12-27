import type { Matrix } from './content'

/*
	──────────────────────────────
	   A picture, for a copy of a PDF
	──────────────────────────────
	A PDF holds a JPEG as its file is. What such a file says about itself, beside its picture, isn't needed there,
	except for how it's turned: a PDF doesn't read that, so the page has to turn it. A PNG is written anew, as pixels, but
	it too can say how it's turned.
*/

/** A segment of a JPEG: its marker's second byte, and where it begins (at its marker) and ends. */
interface Segment {
	marker: number
	from: number
	to: number
}

/** The application segments a copy keeps, by marker, with how each begins: JFIF, a colour profile, and how Adobe wrote its colours. */
const keptApplications = new Map([
	[0xe0, 'JFIF\0'],
	[0xe2, 'ICC_PROFILE\0'],
	[0xee, 'Adobe']
])

/** Whether bytes begin with a word. */
const beginsWith = (bytes: Uint8Array, word: string) => [...word].every((c, i) => bytes[i] === c.charCodeAt(0))

/** Whether a marker stands alone, without a length: a restart between a picture's lines, or `TEM`. */
const standsAlone = (marker: number) => (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01

/** Whether a picture ends at a marker: at its end, or where another picture begins, as in a file whose first has lost its end. */
const endsPicture = (marker: number) => marker === 0xd9 || marker === 0xd8

/** Where the next marker begins, from a place on: a 0xff before a byte that is neither 0 nor 0xff; the file's end when there is none. */
function markerFrom(bytes: Uint8Array, at: number): number {
	while (at < bytes.length && (bytes[at] !== 0xff || !bytes[at + 1] || bytes[at + 1] === 0xff)) at++
	return at
}

/** Whether bytes are a JPEG's: they begin as one, and have a marker after that. */
const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && markerFrom(bytes, 2) < bytes.length

/**
 * A JPEG's segments, one by one (a file can have millions), up to the end of its picture or of a file that is cut short; a
 * scan's segment has its picture's data in it. As a browser reads them: bytes between two that belong to none (an extra 0xff
 * too) are passed over. None for bytes that aren't a JPEG's.
 */
function* segmentsOf(bytes: Uint8Array): Generator<Segment> {
	if (!isJpeg(bytes)) return
	let at = 2
	for (let from = markerFrom(bytes, at); from < bytes.length; from = markerFrom(bytes, at)) {
		const marker = bytes[from + 1]
		at = from + 2
		// (A length's own two bytes are its segment's, also where it says less.)
		if (!endsPicture(marker) && !standsAlone(marker)) at += Math.max(2, (bytes[at] << 8) | bytes[at + 1])
		// A scan's data goes on until a marker that doesn't stand alone.
		if (marker === 0xda) for (at = markerFrom(bytes, at); standsAlone(bytes[at + 1]); ) at = markerFrom(bytes, at + 2)
		yield { marker, from, to: Math.min(at, bytes.length) }
		if (endsPicture(marker)) return
	}
}

/**
 * How many bytes of a JPEG's segment a copy keeps, from its marker on. Comments go, and all an application wrote but what the
 * picture's colours need; of JFIF, its own 14 bytes after the marker and the length stay, without a small picture after them.
 */
function keptLength(bytes: Uint8Array, { marker, from, to }: Segment): number {
	if (marker === 0xfe) return 0
	if (marker < 0xe0 || marker > 0xef) return to - from
	const word = keptApplications.get(marker)
	if (!word || !beginsWith(bytes.subarray(from + 4, to), word)) return 0
	return marker === 0xe0 ? Math.min(to - from, 18) : to - from
}

/**
 * A JPEG with its picture alone: without its comments and what applications wrote in it (EXIF, XMP, IPTC, small pictures),
 * and without what follows its picture in the file (a phone's second picture, or a film). What the colours need (JFIF, ICC,
 * Adobe) and every segment of the picture stay.
 * @returns the same bytes when there is nothing to leave out, or when they aren't a JPEG's
 */
export function pictureOnly(bytes: Uint8Array): Uint8Array {
	if (!isJpeg(bytes)) return bytes
	// Each segment moves up to the end of what is kept before it.
	const out = bytes.slice()
	let at = 2
	for (const segment of segmentsOf(bytes)) {
		const { marker, from, to } = segment
		const length = keptLength(bytes, segment)
		out.copyWithin(at, from, from + length)
		// (Where another picture begins, this one ends.)
		if (endsPicture(marker)) out[at + 1] = 0xd9
		// (JFIF without its small picture says so: its length, and the picture's two sizes.)
		if (length > 0 && length < to - from) {
			out.set([0, 16], at + 2)
			out.set([0, 0], at + 16)
		}
		at += length
	}
	return at === bytes.length ? bytes : out.slice(0, at)
}

/** EXIF's name for how a picture is turned, in its first directory. */
const orientationTag = 0x0112

/**
 * How a JPEG or a PNG says it's turned, in its EXIF: 1 (as it is) to 8; 1 when it says nothing that can be read. As a browser
 * reads it: from the first EXIF, and only from what comes before the picture itself, so also when the file is cut short.
 */
export function orientationOf(bytes: Uint8Array): number {
	const exif = bytes[0] === 0x89 ? exifOfPng(bytes) : exifOfJpeg(bytes)
	return exif ? orientationIn(exif) : 1
}

/** The EXIF data (from its TIFF header) before a JPEG's first scan. */
function exifOfJpeg(bytes: Uint8Array): Uint8Array | undefined {
	for (const { marker, from, to } of segmentsOf(bytes)) {
		if (marker === 0xda) return undefined
		const data = bytes.subarray(from + 4, to)
		// (A sixth byte belongs to its name, whatever it is.)
		if (marker === 0xe1 && data.length > 6 && beginsWith(data, 'Exif\0')) return data.subarray(6)
	}
	return undefined
}

/** The EXIF data (from its TIFF header) before a PNG's pixels. Its chunks are a length, a name, that many bytes and a checksum. */
function exifOfPng(bytes: Uint8Array): Uint8Array | undefined {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
	for (let at = 8; at + 8 <= bytes.length; at += view.getUint32(at) + 12) {
		const name = bytes.subarray(at + 4, at + 8)
		if (beginsWith(name, 'IDAT')) return undefined
		if (beginsWith(name, 'eXIf')) return bytes.subarray(at + 8, at + 8 + view.getUint32(at))
	}
	return undefined
}

/** The first orientation in EXIF's data (a TIFF header and its first directory) that is one; 1 when none is. */
function orientationIn(tiff: Uint8Array): number {
	const little = beginsWith(tiff, 'II*\0')
	if ((!little && !beginsWith(tiff, 'MM\0*')) || tiff.length < 8) return 1
	const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
	const directory = view.getUint32(4, little)
	if (directory + 2 > tiff.length) return 1
	const count = view.getUint16(directory, little)
	for (let i = 0, entry = directory + 2; i < count && entry + 12 <= tiff.length; i++, entry += 12) {
		// (One number of 16 bits, or a browser doesn't follow it.)
		if (view.getUint16(entry, little) !== orientationTag || view.getUint16(entry + 2, little) !== 3 || view.getUint32(entry + 4, little) !== 1) continue
		const orientation = view.getUint16(entry + 8, little)
		if (orientation >= 1 && orientation <= 8) return orientation
	}
	return 1
}

/** Maps a PDF's unit square, where it draws a picture, onto itself so the picture is seen upright, by orientation from 1. */
const uprightBy: readonly Matrix[] = [
	[1, 0, 0, 1, 0, 0],
	[-1, 0, 0, 1, 1, 0],
	[-1, 0, 0, -1, 1, 1],
	[1, 0, 0, -1, 0, 1],
	[0, -1, -1, 0, 1, 1],
	[0, -1, 1, 0, 0, 1],
	[0, 1, 1, 0, 0, 0],
	[0, 1, -1, 0, 1, 0]
]

/** What turns a picture upright in a PDF, before it's put in its box (`cm`); null for one that is already. */
export function uprightMatrix(bytes: Uint8Array): Matrix | null {
	const orientation = orientationOf(bytes)
	return orientation === 1 ? null : uprightBy[orientation - 1]
}

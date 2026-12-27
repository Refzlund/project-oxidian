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

/**
 * A JPEG's segments, up to the end of its picture; a scan's segment has its picture's data in it, and an extra 0xff before a
 * marker is in none.
 * @returns `isWhole`: whether they follow each other to that end; if not, those before what doesn't parse (none for bytes
 *   that aren't a JPEG's); the last one may go past the file's end
 */
function segmentsOf(bytes: Uint8Array): { segments: Segment[]; isWhole: boolean } {
	const segments: Segment[] = []
	const broken = { segments, isWhole: false }
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return broken
	let at = 2
	while (at + 1 < bytes.length) {
		if (bytes[at] !== 0xff) return broken
		// (A marker may have more than one 0xff before it; a PDF's writer takes one.)
		while (bytes[at + 1] === 0xff) at++
		const from = at
		const marker = bytes[at + 1]
		at += 2
		if (marker === 0xd9) return { segments: [...segments, { marker, from, to: at }], isWhole: true }
		if (!standsAlone(marker)) {
			const length = (bytes[at] << 8) | bytes[at + 1]
			// (Its own two bytes are in it. One that goes past the file's end finds no end of the picture there.)
			if (length < 2) return broken
			at += length
		}
		// A scan's data goes on until a marker: 0xff with something else than the 0 that makes it a plain byte, or one more 0xff.
		if (marker === 0xda) while (at + 1 < bytes.length && (bytes[at] !== 0xff || bytes[at + 1] === 0 || bytes[at + 1] === 0xff || standsAlone(bytes[at + 1]))) at++
		segments.push({ marker, from, to: at })
	}
	return broken
}

/**
 * What a copy keeps of a JPEG's segment. Comments go, and all an application wrote but what the picture's colours need.
 * @param segment - its bytes, from its marker
 * @returns nothing when none of it stays
 */
function keptOf(marker: number, segment: Uint8Array): Uint8Array[] {
	if (marker === 0xfe) return []
	if (marker < 0xe0 || marker > 0xef) return [segment]
	const word = keptApplications.get(marker)
	if (!word || !beginsWith(segment.subarray(4), word)) return []
	// JFIF's own 14 bytes, after the marker and the length, end with the size of a small picture that may follow them.
	if (marker !== 0xe0 || segment.length <= 18) return [segment]
	const alone = segment.slice(0, 18)
	alone.set([0, 16], 2)
	alone.set([0, 0], 16)
	return [alone]
}

/**
 * A JPEG with its picture alone: without its comments and what applications wrote in it (EXIF, XMP, IPTC, small pictures),
 * and without what follows its picture in the file (a phone's second picture, or a film). What the colours need (JFIF, ICC,
 * Adobe) and every segment of the picture stay. Of a file cut short, or one that doesn't parse to its end, the rest is as it was.
 * @returns the same bytes when there is nothing to leave out, or when they aren't a JPEG's
 */
export function pictureOnly(bytes: Uint8Array): Uint8Array {
	const { segments, isWhole } = segmentsOf(bytes)
	if (!segments.length) return bytes
	const kept = [bytes.subarray(0, 2), ...segments.flatMap(({ marker, from, to }) => keptOf(marker, bytes.subarray(from, to)))]
	if (!isWhole) kept.push(bytes.subarray(segments.at(-1)!.to))

	const out = new Uint8Array(kept.reduce((sum, part) => sum + part.length, 0))
	let at = 0
	for (const part of kept) {
		out.set(part, at)
		at += part.length
	}
	return out.length === bytes.length ? bytes : out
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
	for (const { marker, from, to } of segmentsOf(bytes).segments) {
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

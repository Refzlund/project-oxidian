import type { Matrix } from './content'

/*
	──────────────────────────────
	   A JPEG, for a copy of a PDF
	──────────────────────────────
	A PDF holds a JPEG as its file is. What such a file says about itself, beside its picture, isn't needed there,
	except for how it's turned: a PDF doesn't read that, so the page has to turn it.
*/

/** A segment of a JPEG: its marker's second byte, and where it begins (at its marker) and ends. */
interface Segment {
	marker: number
	from: number
	to: number
}

/** The markers of what a file says about itself: a comment, EXIF and XMP (APP1), and IPTC (APP13). */
const about = new Set([0xfe, 0xe1, 0xed])

/** Whether a marker stands alone, without a length: a restart between a picture's lines, or `TEM`. */
const standsAlone = (marker: number) => (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01

/**
 * A JPEG's segments, up to the end of its picture; a scan's segment has its picture's data in it.
 * @returns `isWhole`: whether they follow each other to that end; if not, those before what doesn't parse (none for bytes
 *   that aren't a JPEG's)
 */
function segmentsOf(bytes: Uint8Array): { segments: Segment[]; isWhole: boolean } {
	const segments: Segment[] = []
	const broken = { segments, isWhole: false }
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return broken
	let at = 2
	while (at + 1 < bytes.length) {
		if (bytes[at] !== 0xff) return broken
		const from = at
		// (A marker may have more than one 0xff before it.)
		while (bytes[at + 1] === 0xff) at++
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
 * A JPEG with its picture alone: without its comments, EXIF, XMP and IPTC, and without what follows its picture in the
 * file (a phone's second picture, or a film). What the colours need (JFIF, ICC, Adobe) and every other segment stay.
 * @returns the bytes as they were when there is nothing to leave out, or when their segments don't parse
 */
export function pictureOnly(bytes: Uint8Array): Uint8Array {
	const { segments, isWhole } = segmentsOf(bytes)
	if (!isWhole) return bytes
	const kept = segments.filter(({ marker }) => !about.has(marker))
	if (kept.length === segments.length && segments.at(-1)!.to === bytes.length) return bytes

	const out = new Uint8Array(kept.reduce((sum, { from, to }) => sum + to - from, 2))
	out.set([0xff, 0xd8])
	let at = 2
	for (const { from, to } of kept) {
		out.set(bytes.subarray(from, to), at)
		at += to - from
	}
	return out
}

/** EXIF's name for how a picture is turned, in its first directory. */
const orientationTag = 0x0112

/**
 * How a JPEG's EXIF says it's turned: 1 (as it is) to 8; 1 when it says nothing that can be read. As a browser reads it: from
 * what comes before the picture's first scan, also when the file is cut short or doesn't parse after that.
 */
export function orientationOf(bytes: Uint8Array): number {
	for (const { marker, from, to } of segmentsOf(bytes).segments) {
		if (marker === 0xda) break
		if (marker !== 0xe1) continue
		// (Its marker's own two bytes and its length, after any more 0xff.)
		let start = from
		while (bytes[start + 1] === 0xff) start++
		const data = bytes.subarray(start + 4, to)
		if (String.fromCharCode(...data.subarray(0, 6)) !== 'Exif\0\0') continue
		return orientationIn(data.subarray(6))
	}
	return 1
}

/** The orientation in EXIF's data (a TIFF header and its first directory); 1 when it isn't there. */
function orientationIn(tiff: Uint8Array): number {
	const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
	const little = tiff[0] === 0x49
	try {
		const directory = view.getUint32(4, little)
		const count = view.getUint16(directory, little)
		for (let i = 0; i < count; i++) {
			const entry = directory + 2 + i * 12
			// (One number of 16 bits, or a browser doesn't follow it.)
			if (view.getUint16(entry, little) !== orientationTag || view.getUint16(entry + 2, little) !== 3 || view.getUint32(entry + 4, little) !== 1) continue
			const orientation = view.getUint16(entry + 8, little)
			return orientation >= 1 && orientation <= 8 ? orientation : 1
		}
	} catch {
		// (It ends before what it says is in it: no orientation to read.)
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

/** What turns a picture upright in a PDF, before it's put in its box (`cm`); null for one that is already, as any but a JPEG is. */
export function uprightMatrix(bytes: Uint8Array): Matrix | null {
	const orientation = orientationOf(bytes)
	return orientation === 1 ? null : uprightBy[orientation - 1]
}

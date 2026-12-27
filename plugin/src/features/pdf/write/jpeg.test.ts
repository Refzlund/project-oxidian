import { describe, expect, test } from 'bun:test'
import { latin1 } from './streams'
import { orientationOf, pictureOnly, uprightMatrix } from './jpeg'
import { exifSegment, quarters, segment, withSegments } from './jpeg-in-tests'

describe('a JPEG with its picture alone', () => {
	const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01colours')
	const adobe = segment(0xee, 'Adobe\0\x64\0\0\0\0\x01')
	const other = segment(0xec, 'Ducky')
	const said = [exifSegment(6), segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'), segment(0xed, 'Photoshop 3.0\x008BIM'), segment(0xfe, 'A comment')]

	test('what the colours need and every other segment stay, in their order', () => {
		const [exif, xmp, iptc, comment] = said
		expect(pictureOnly(withSegments(quarters, exif, icc, xmp, adobe, iptc, other, comment))).toEqual(withSegments(quarters, icc, adobe, other))
	})

	test('one with nothing to leave out, and bytes that don’t parse as one, are the same bytes', () => {
		const plain = withSegments(quarters, icc, adobe)
		expect(pictureOnly(plain)).toBe(plain)
		expect(pictureOnly(new Uint8Array([...plain, 1, 2, 3]))).toEqual(plain)
		const whole = withSegments(quarters, ...said)
		const wrong = [
			new Uint8Array(),
			new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
			// (Cut short in a segment, in its picture, and before its end.)
			whole.slice(0, 40),
			whole.slice(0, 5),
			whole.slice(0, -20),
			whole.slice(0, -2),
			// (Segments of no length, and one that isn't followed by another.)
			withSegments(quarters, said[0], [0xff, 0xe3, 0, 0]),
			withSegments(quarters, said[0], [0xff, 0xda, 0, 0]),
			withSegments(quarters, said[0], [0x12, 0x34])
		]
		for (const bytes of wrong) expect(pictureOnly(bytes)).toBe(bytes)
	})

	test('segments between scans, more than one 0xff before a marker, and what follows the picture', () => {
		const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 0xff, 0, 0xe1, 0xff, 0xd0, 3, 0xff, 0xff, 0xd1, 4]
		const [tables, end] = [[0xff, 0x01, ...segment(0xc4, [0, 1, 2])], [0xff, 0xd9]]
		const second = [...withSegments(quarters, ...said)]
		const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xff, ...said[3], ...scan, ...said[0], ...tables, ...scan, ...end, ...second])
		expect([...pictureOnly(bytes)]).toEqual([0xff, 0xd8, ...scan, ...tables, ...scan, ...end])
	})

	test('how it is turned is read in either order of bytes', () => {
		for (let orientation = 1; orientation <= 8; orientation++) {
			for (const little of [false, true]) expect(orientationOf(withSegments(quarters, said[1], [0xff, ...exifSegment(orientation, little)]))).toBe(orientation)
		}
		const cut = segment(0xe1, latin1(new Uint8Array(exifSegment(6).slice(4, 30))))
		for (const bytes of [quarters, withSegments(quarters, exifSegment(0)), withSegments(quarters, exifSegment(9)), withSegments(quarters, cut), new Uint8Array([0x89, 0x50])]) {
			expect(orientationOf(bytes)).toBe(1)
			expect(uprightMatrix(bytes)).toBeNull()
		}
	})

	test('how it is turned is read from before its first scan, whatever comes after', () => {
		const turned = withSegments(quarters, exifSegment(6))
		for (const bytes of [turned.slice(0, -2), turned.slice(0, -20), withSegments(quarters, exifSegment(6), [0x12, 0x34])]) {
			expect(orientationOf(bytes)).toBe(6)
			expect(pictureOnly(bytes)).toBe(bytes)
		}
		const after = new Uint8Array([...quarters.slice(0, -2), ...exifSegment(6), 0xff, 0xd9])
		expect(orientationOf(after)).toBe(1)
	})

	test('how it is turned is one number of 16 bits', () => {
		// (Its entry is the segment's second: its type, then how many there are.)
		const entry = 4 + 6 + 8 + 2 + 12
		const changed = (at: number, value: number) => exifSegment(6).map((byte, i) => (i === entry + at ? value : byte))
		expect(orientationOf(withSegments(quarters, changed(3, 3)))).toBe(6)
		for (const segment of [changed(3, 4), changed(3, 1), changed(7, 2), changed(7, 0)]) expect(orientationOf(withSegments(quarters, segment))).toBe(1)
	})
})

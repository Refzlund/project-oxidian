import { describe, expect, test } from 'bun:test'
import { orientationOf, pictureOnly, uprightMatrix } from './jpeg'
import { chunk, exifData, exifSegment, jfifSegment, quarters, quartersPng, segment, withSegments } from './jpeg-in-tests'

describe('a JPEG with its picture alone', () => {
	const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01colours')
	const adobe = segment(0xee, 'Adobe\0\x64\0\0\0\0\x01')
	const comment = segment(0xfe, 'A comment')
	/** What applications write in a JPEG that its picture doesn't need. */
	const said = [
		exifSegment(6),
		segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>'),
		segment(0xe0, 'JFXX\0\x10small'),
		segment(0xe2, 'MPF\0MM\0*'),
		segment(0xe2, 'ICC_PROFILES'),
		segment(0xeb, 'JP\0\x01'),
		segment(0xec, 'Ducky'),
		segment(0xed, 'Photoshop 3.0\x008BIM'),
		segment(0xee, 'Other'),
		segment(0xef, 'Adobe')
	]

	test('what the colours need stays, and every segment of the picture; the others go', () => {
		const tables = [...segment(0xdd, [0, 0]), ...segment(0xf7, [1])]
		expect(pictureOnly(withSegments(quarters, ...said, icc, comment, adobe, tables, ...said, icc))).toEqual(withSegments(quarters, icc, adobe, tables, icc))
		for (const other of [comment, ...said]) expect(pictureOnly(withSegments(quarters, other))).toEqual(quarters)
	})

	test('JFIF stays without its small picture', () => {
		expect(pictureOnly(withSegments(quarters, jfifSegment(3, 2), icc))).toEqual(withSegments(quarters, jfifSegment(0, 0), icc))
		const plain = withSegments(quarters, jfifSegment(0, 0))
		expect(pictureOnly(plain)).toBe(plain)
		// (One that is shorter than its own 14 bytes.)
		expect(pictureOnly(withSegments(quarters, segment(0xe0, 'JFIF\0\x01\x01'), icc, comment))).toEqual(withSegments(quarters, segment(0xe0, 'JFIF\0\x01\x01'), icc))
	})

	test('one with nothing to leave out, and bytes that aren’t one, are the same bytes', () => {
		const plain = withSegments(quarters, icc, adobe)
		for (const bytes of [plain, plain.slice(0, -2), plain.slice(0, -20), new Uint8Array(), new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array([0xff, 0xd8]), new Uint8Array([0xff, 0xd8, 0x12, 0x34])]) expect(pictureOnly(bytes)).toBe(bytes)
		expect(pictureOnly(new Uint8Array([...plain, 1, 2, 3]))).toEqual(plain)
	})

	test('one that is cut short', () => {
		const more = withSegments(quarters, ...said, icc, comment)
		const plain = withSegments(quarters, icc)
		// (Before its end, in its picture, and before its picture.)
		for (const cut of [1, 2, 20, 200]) expect(pictureOnly(more.slice(0, -cut))).toEqual(plain.slice(0, -cut))
		// (In a segment that would go, and in one that stays.)
		expect(pictureOnly(new Uint8Array([...quarters.slice(0, -2), ...comment.slice(0, -4)]))).toEqual(quarters.slice(0, -2))
		expect(pictureOnly(new Uint8Array([0xff, 0xd8, ...comment, ...icc.slice(0, -4)]))).toEqual(new Uint8Array([0xff, 0xd8, ...icc.slice(0, -4)]))
		// (At a marker's first byte, in its picture's data.)
		const data = [...quarters.slice(0, -2), 0xff]
		expect([...pictureOnly(withSegments(new Uint8Array(data), comment))]).toEqual(data)
	})

	test('bytes between two segments that belong to none go, as a browser passes over them', () => {
		const plain = withSegments(quarters, icc, adobe)
		for (const stray of [[0x12, 0x34], [0], [0xff, 0, 65], [0x12, 0xff, 0xff]]) expect(pictureOnly(withSegments(quarters, stray, comment, stray, icc, stray, comment, adobe, stray))).toEqual(plain)
		// (A length that says less than its own two bytes.)
		expect(pictureOnly(withSegments(quarters, [0xff, 0xdb, 0, 0], comment))).toEqual(withSegments(quarters, [0xff, 0xdb, 0, 0]))
		for (const length of [0, 1]) expect(pictureOnly(withSegments(quarters, icc, [0xff, 0xe3, 0, length], comment, adobe))).toEqual(plain)
		// (After its picture's data, with no end.)
		expect(pictureOnly(new Uint8Array([...quarters.slice(0, -2), ...comment, 0x12, 0x34]))).toEqual(quarters.slice(0, -2))
	})

	test('one that has lost its end ends where another picture begins', () => {
		expect(pictureOnly(new Uint8Array([...quarters.slice(0, -2), ...withSegments(quarters, ...said)]))).toEqual(quarters)
	})

	test('segments between scans, and what follows the picture', () => {
		const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 1, 2, 0xff, 0, 0xe1, 0xff, 0xd0, 3, 0xff, 0xff, 0xd1, 4, 0xff, 0xd7, 5]
		const [tables, end] = [[0xff, 0x01, ...segment(0xc4, [0, 1, 2])], [0xff, 0xd9]]
		const second = [...withSegments(quarters, ...said)]
		const bytes = new Uint8Array([0xff, 0xd8, ...comment, ...scan, ...said[0], ...tables, ...scan, ...end, ...second])
		expect([...pictureOnly(bytes)]).toEqual([0xff, 0xd8, ...scan, ...tables, ...scan, ...end])
	})

	test('a marker has one 0xff before it', () => {
		const more = [0xff, 0xff]
		expect(pictureOnly(withSegments(quarters, more, comment, more, icc, more, adobe, more))).toEqual(withSegments(quarters, icc, adobe))
	})
})

describe('how a picture is turned', () => {
	const said = (data: number[], name = 'Exif\0\0') => segment(0xe1, [...[...name].map((c) => c.charCodeAt(0)), ...data])
	const jpeg = (...segments: number[][]) => orientationOf(withSegments(quarters, ...segments))
	const png = (...chunks: number[][]) => orientationOf(quartersPng(...chunks))

	test('is read in either order of bytes, from a JPEG and from a PNG', () => {
		for (let orientation = 1; orientation <= 8; orientation++) {
			for (const little of [false, true]) {
				expect(jpeg(segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0'), [0xff, ...exifSegment(orientation, little)])).toBe(orientation)
				expect(png(chunk('tEXt', [65, 0, 66]), chunk('eXIf', exifData([orientation], little)))).toBe(orientation)
			}
		}
		for (const bytes of [quarters, quartersPng(), new Uint8Array([0x89, 0x50]), new Uint8Array()]) {
			expect(orientationOf(bytes)).toBe(1)
			expect(uprightMatrix(bytes)).toBeNull()
		}
	})

	test('is read from before the picture itself, whatever comes after', () => {
		const turned = withSegments(quarters, exifSegment(6))
		for (const bytes of [turned.slice(0, -2), turned.slice(0, -20), withSegments(quarters, exifSegment(6), [0x12, 0x34]), withSegments(quarters, segment(0xfe, 'A comment'), [0x12, 0x34], exifSegment(6))]) expect(orientationOf(bytes)).toBe(6)
		expect(orientationOf(new Uint8Array([...quarters.slice(0, -2), ...exifSegment(6), 0xff, 0xd9]))).toBe(1)
		const plain = quartersPng()
		expect(orientationOf(new Uint8Array([...plain.slice(0, -12), ...chunk('eXIf', exifData([6])), ...plain.slice(-12)]))).toBe(1)
	})

	test('is the first of an EXIF’s that is one, as one number of 16 bits', () => {
		const data = exifData([6])
		for (const [orientations, seen] of [[[9, 6], 6], [[0, 3, 6], 3], [[1, 6], 1], [[9], 1], [[], 1]] as const) expect(jpeg(said(exifData([...orientations])))).toBe(seen)
		// (Its entry is the second, 12 bytes each after a header of 8 and their number: its type, then how many there are.)
		const changed = (at: number, value: number) => data.map((byte, i) => (i === 22 + at ? value : byte))
		for (const other of [changed(3, 4), changed(3, 1), changed(7, 2), changed(7, 0)]) expect(jpeg(said(other))).toBe(1)
	})

	test('is read from the first EXIF alone, by its name and its header, as a browser does', () => {
		const data = exifData([6])
		expect(jpeg(said(data, 'Exif\0x'))).toBe(6)
		expect(jpeg(said([]), said(data))).toBe(6)
		expect(jpeg(said(data, 'Exifx\0'))).toBe(1)
		for (const first of [exifData([9]), exifData([1]), [1, 2, 3]]) expect(jpeg(said(first), said(data))).toBe(1)
		const little = exifData([6], true)
		for (const header of [[0x58, 0x58, 0, 42], [0x4d, 0x4d, 0, 43], [0x4d, 0x4d, 42, 0]]) expect(jpeg(said([...header, ...data.slice(4)]))).toBe(1)
		for (const header of [[0x49, 0x49, 43, 0], [0x49, 0x49, 0, 42]]) expect(jpeg(said([...header, ...little.slice(4)]))).toBe(1)
	})

	test('isn’t read from an entry that is cut off, nor from a directory past the end', () => {
		const data = exifData([6])
		// (Four bytes follow its entries.)
		expect(jpeg(said(data.slice(0, -4)))).toBe(6)
		for (const cut of [5, 6, 20, 26, 29, 33]) expect(jpeg(said(data.slice(0, -cut)))).toBe(1)
		expect(jpeg(said([...data.slice(0, 4), 0xff, 0xff, 0xff, 0xff, ...data.slice(8)]))).toBe(1)
		expect(png(chunk('eXIf', data.slice(0, -5)))).toBe(1)
		for (const end of [35, 50]) expect(orientationOf(quartersPng(chunk('eXIf', data)).slice(0, end))).toBe(1)
	})
})

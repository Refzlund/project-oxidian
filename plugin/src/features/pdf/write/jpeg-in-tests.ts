import { encode as encodePng } from '@cantoo/pdf-lib/upng'

/** A JPEG of 16 × 8 pixels, a colour in each quarter: red and green above, blue and yellow below. */
export const quarters = Uint8Array.from(
	atob(
		'/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAAIABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACv/EABwQAAEDBQAAAAAAAAAAAAAAAAAYGWZopqfm5//EABYBAQEBAAAAAAAAAAAAAAAAAAkKC//EAB4RAAEDBAMAAAAAAAAAAAAAAAAaaOcYGWenpqjm/9oADAMBAAIRAxEAPwA0aqoHdGuioJl3sdbp7GoUMtD39Cg7hnSovEXTzOnrhxhzXyRK3aCcNqaTD//Z'
	),
	(c) => c.charCodeAt(0)
)

/** A JPEG's segment: its marker, its length and its data. */
export const segment = (marker: number, data: string | number[]) => {
	const bytes = typeof data === 'string' ? [...data].map((c) => c.charCodeAt(0)) : data
	return [0xff, marker, (bytes.length + 2) >> 8, (bytes.length + 2) & 0xff, ...bytes]
}

/** The first 14 bytes of JFIF's segment, which say how large a small picture after them is; and as many pixels as that has. */
export const jfifSegment = (width: number, height: number) => segment(0xe0, [...[...'JFIF\0'].map((c) => c.charCodeAt(0)), 1, 1, 0, 0, 1, 0, 1, width, height, ...new Array(width * height * 3).fill(0x57)])

/** EXIF's data that says how a picture is turned (1 to 8; more than one: in as many entries), its numbers in either order of bytes. */
export function exifData(orientations: number[], little = false): number[] {
	const two = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff])
	const four = (n: number) => (little ? [...two(n), 0, 0] : [0, 0, ...two(n)])
	const header = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...two(42), ...four(8)]
	// Its entries: a width, and how it's turned.
	const all = [[0x0100, 16], ...orientations.map((orientation) => [0x0112, orientation])]
	const entries = all.flatMap(([tag, value]) => [...two(tag), ...two(3), ...four(1), ...two(value), 0, 0])
	return [...header, ...two(all.length), ...entries, ...four(0)]
}

/** An EXIF segment that says how a picture is turned (1 to 8), its numbers in either order of bytes. */
export const exifSegment = (orientation: number, little = false) => segment(0xe1, [...[...'Exif\0\0'].map((c) => c.charCodeAt(0)), ...exifData([orientation], little)])

/** A chunk of a PNG: its length, its name, its data and its checksum. */
export function chunk(name: string, data: number[]): number[] {
	const four = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
	const checked = [...[...name].map((c) => c.charCodeAt(0)), ...data]
	return [...four(data.length), ...checked, ...four(Bun.hash.crc32(new Uint8Array(checked)))]
}

/** A PNG of the same picture as `quarters`, with more chunks after its first. */
export function quartersPng(...chunks: number[][]): Uint8Array {
	const colours = [[255, 0, 0, 255], [0, 200, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]]
	const pixels = Uint8Array.from({ length: 16 * 8 }, (_, i) => (i >> 4 >= 4 ? 2 : 0) + (i % 16 >= 8 ? 1 : 0))
	const png = new Uint8Array(encodePng([new Uint8Array([...pixels].flatMap((quarter) => colours[quarter])).buffer], 16, 8, 0))
	// (Its signature and first chunk are 33 bytes.)
	return new Uint8Array([...png.subarray(0, 33), ...chunks.flat(), ...png.subarray(33)])
}

/** A JPEG with more segments, right after its beginning. */
export const withSegments = (bytes: Uint8Array, ...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), ...bytes.subarray(2)])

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

/** An EXIF segment that says how a picture is turned (1 to 8), its numbers in either order of bytes. */
export function exifSegment(orientation: number, little = false): number[] {
	const two = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff])
	const four = (n: number) => (little ? [...two(n), 0, 0] : [0, 0, ...two(n)])
	const header = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...two(42), ...four(8)]
	// Two entries: a width, and how it's turned.
	const entries = [[0x0100, 16], [0x0112, orientation]].flatMap(([tag, value]) => [...two(tag), ...two(3), ...four(1), ...two(value), 0, 0])
	return segment(0xe1, [...'Exif\0\0'].map((c) => c.charCodeAt(0)).concat(header, two(2), entries, four(0)))
}

/** A JPEG with more segments, right after its beginning. */
export const withSegments = (bytes: Uint8Array, ...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), ...bytes.subarray(2)])

import { describe, expect, test } from 'bun:test'
import type { Rect } from './geometry'
import { MermaidError, type MeasureLabel, type MermaidResult } from './mermaid-common'
import { packetToElements } from './mermaid-packet'
import { type BoxElement, isPath } from './model'

/** A stand-in for the editor's text measuring: half the font size a character, 1.25 a line. */
const measure: MeasureLabel = (text, size) => {
	const lines = text.split('\n')
	return { w: Math.max(...lines.map((line) => line.length)) * size * 0.5, h: lines.length * size * 1.25 }
}

/** A repeatable random source (mulberry32), so ids are the same every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0
	return () => {
		state = (state + 0x6d2b79f5) >>> 0
		let t = state
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

const convert = (source: string, at = { x: 0, y: 0 }) => packetToElements(source, at, measure, seeded(7))
const boxesOf = (result: MermaidResult) => result.elements as BoxElement[]
const fieldsOf = (result: MermaidResult) => boxesOf(result).filter((el) => el.type === 'rectangle')
const textsOf = (result: MermaidResult) => boxesOf(result).filter((el) => el.type === 'text')

/** The fields (pieces) whose label is `text`, in order. */
function piecesNamed(result: MermaidResult, text: string): BoxElement[] {
	const found = fieldsOf(result).filter((el) => el.text === text)
	if (!found.length) throw new Error(`no field labelled ${JSON.stringify(text)}`)
	return found
}

/** The one field labelled `text`. */
function field(result: MermaidResult, text: string): BoxElement {
	const found = piecesNamed(result, text)
	expect(found).toHaveLength(1)
	return found[0]
}

/** The bit numbers drawn for a field, in drawing order. */
const numbersOf = (result: MermaidResult, el: BoxElement) => textsOf(result).filter((text) => text.groups?.[0] === el.groups?.[0] && /^\d+$/.test(text.text ?? ''))

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

const tcp = `---
title: "TCP Packet"
---
packet
0-15: "Source Port"
16-31: "Destination Port"
32-63: "Sequence Number"
64-95: "Acknowledgment Number"
96-99: "Data Offset"
100-105: "Reserved"
106: "URG"
107: "ACK"
108: "PSH"
109: "RST"
110: "SYN"
111: "FIN"
112-127: "Window"
128-143: "Checksum"
144-159: "Urgent Pointer"
160-191: "(Options and Padding)"
192-255: "Data (variable length)"`

describe('packet', () => {
	test('the docs’ TCP example: rows of 32 bits, each field as wide as its bits, nothing overlapping', () => {
		const result = convert(tcp)
		expect(result.warnings).toEqual([])
		const source = field(result, 'Source Port')
		const destination = field(result, 'Destination Port')
		const sequence = field(result, 'Sequence Number')
		// Half a row each, side by side; the next field starts the next row, a whole row wide.
		expect(source.x).toBe(0)
		expect(destination.y).toBe(source.y)
		expect(destination.x).toBe(16 * 32)
		expect(source.w).toBe(16 * 32 - 4)
		expect(sequence.y).toBeGreaterThan(source.y + source.h)
		expect(sequence.x).toBe(0)
		expect(sequence.w).toBe(32 * 32 - 4)
		// One-bit fields are one bit wide, their names in smaller text to fit.
		const urg = field(result, 'URG')
		expect(urg.w).toBe(28)
		expect(urg.fontSize!).toBeLessThan(16)
		expect(measure('URG', urg.fontSize!).w).toBeLessThanOrEqual(urg.w)
		expect(field(result, 'Window').fontSize).toBe(16)
		// The 64-bit data field runs over two rows, split at the row's end.
		const data = piecesNamed(result, 'Data (variable length)')
		expect(data).toHaveLength(2)
		expect(data[1].y).toBeGreaterThan(data[0].y)
		expect(data[0].groups).toEqual(data[1].groups!)
		const all = boxesOf(result)
		for (const a of all) for (const b of all) if (a !== b) expect(overlaps(a, b)).toBe(false)
		expect(result.elements.some(isPath)).toBe(false)
	})

	test('each field’s first and last bit numbers sit above its ends, grouped with it; a one-bit field has one', () => {
		const result = convert(tcp)
		const source = field(result, 'Source Port')
		const [first, last] = numbersOf(result, source)
		expect([first.text, last.text]).toEqual(['0', '15'])
		expect(first.x).toBe(source.x)
		expect(last.x + last.w).toBe(source.x + source.w)
		expect(first.y + first.h).toBe(source.y)
		const urg = field(result, 'URG')
		const numbers = numbersOf(result, urg)
		expect(numbers.map((n) => n.text)).toEqual(['106'])
		expect(numbers[0].x + numbers[0].w / 2).toBeCloseTo(urg.x + urg.w / 2, 0)
		const data = piecesNamed(result, 'Data (variable length)')
		expect(numbersOf(result, data[0]).map((n) => n.text)).toEqual(['192', '223', '224', '255'])
	})

	test('the front matter’s title goes below the rows, centred', () => {
		const result = convert(tcp)
		const title = textsOf(result).find((el) => el.text === 'TCP Packet')!
		expect(title.fontSize).toBe(20)
		const bottom = Math.max(...fieldsOf(result).map((el) => el.y + el.h))
		expect(title.y).toBeGreaterThanOrEqual(bottom)
		expect(title.x + title.w / 2).toBeCloseTo((32 * 32 - 4) / 2, 0)
	})

	test('the docs’ UDP example: +N fields follow the one before; the title in the code', () => {
		const result = convert(`packet
title UDP Packet
+16: "Source Port"
+16: "Destination Port"
32-47: "Length"
48-63: "Checksum"
64-95: "Data (variable length)"`)
		expect(result.warnings).toEqual([])
		expect(numbersOf(result, field(result, 'Destination Port')).map((n) => n.text)).toEqual(['16', '31'])
		expect(field(result, 'Destination Port').x).toBe(16 * 32)
		expect(field(result, 'Length').x).toBe(0)
		expect(field(result, 'Data (variable length)').w).toBe(32 * 32 - 4)
		expect(textsOf(result).some((el) => el.text === 'UDP Packet')).toBe(true)
	})

	test('the docs’ settings example: 16 bits a row, mirrored so the lowest bit is on the right', () => {
		const result = convert(`---
config:
  packet:
    showBits: true
    bitOrder: descending
    bitsPerRow: 16
---
packet
0-7: "DATA"
8-11: "TYPE"
12: "EN"
13-15: "RESERVED"`)
		const data = field(result, 'DATA')
		const reserved = field(result, 'RESERVED')
		// Bits 0–7 at the right of the 16-bit row, 13–15 at its left.
		expect(data.x).toBe(8 * 32)
		expect(reserved.x).toBe(0)
		expect(field(result, 'EN').x).toBe(3 * 32)
		const [low, high] = numbersOf(result, data)
		expect([low.text, high.text]).toEqual(['0', '7'])
		expect(low.x + low.w).toBe(data.x + data.w)
		expect(high.x).toBe(data.x)
	})

	test('bit numbers can be turned off; a single row of fields is not grouped', () => {
		const result = convert('---\nconfig:\n  packet:\n    showBits: false\n---\npacket\n0-7: "A"\n8-15: "B"')
		expect(textsOf(result)).toHaveLength(0)
		expect(field(result, 'A').y).toBe(0)
		expect(field(result, 'A').groups).toBeUndefined()
	})

	test('single quotes, escapes, trailing comments and Markdown characters read as written', () => {
		const result = convert(`packet-beta
0: 'It\\'s' %% single bit
+3: "a <br> b"
+4: "List<int> *x*"`)
		expect(fieldsOf(result).map((el) => el.text)).toEqual(["It's", 'a\nb', 'List\\<int\\> \\*x\\*'])
		expect(result.warnings).toEqual([])
	})

	test('goes where it is pasted', () => {
		const result = convert('packet\n0-7: "A"', { x: 30, y: 40 })
		expect(Math.min(...result.elements.map((el) => el.x))).toBe(30)
		expect(Math.min(...result.elements.map((el) => el.y))).toBe(40)
	})

	test('a gap between fields is left empty with a warning; a line that can’t be read is skipped', () => {
		const result = convert('packet\n0-7: "A"\n12-15: "B"\n16-23 Missing colon')
		expect(field(result, 'B').x).toBe(12 * 32)
		expect(result.warnings).toEqual([
			'Bits no field covers were left as a gap: Mermaid wants each field to start right after the one before.',
			'A line that couldn’t be read was skipped: "16-23 Missing colon".'
		])
	})

	test('overlapping, backwards and +0 fields, no fields, or another diagram, are errors', () => {
		expect(() => convert('packet\n0-7: "A"\n4-9: "B"')).toThrow('The packet field “B” starts at bit 4, inside the field before it: it should start at bit 8.')
		expect(() => convert('packet\n7-3: "A"')).toThrow('The packet field “A” ends at bit 3, before it starts at bit 7.')
		expect(() => convert('packet\n+0: "A"')).toThrow('The packet field “A” is +0 bits wide: a field needs at least one bit.')
		expect(() => convert('packet\ntitle Nothing here')).toThrow('This packet diagram has no fields to draw.')
		expect(() => convert('pie\n"A" : 1')).toThrow(MermaidError)
	})
})

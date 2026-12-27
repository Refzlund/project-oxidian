/*
	──────────────────────────────
	   Walking a page's content
	──────────────────────────────
	Reads content streams the way a PDF reader draws them and reports what each operator puts where, in
	the page's user space: every glyph's box, every picture's placement, every painted path and shading.
	The redaction check (`redact-check.ts`) is built on it, so it works by POSITION: a glyph in a font
	without `/ToUnicode` is found as surely as plain text.

	→ KEY: when this module can't be sure where something is (an unknown font encoding, a missing
	  resource, a stream it can't decode), it reports a `problem` rather than guessing small. The check
	  fails a marked page with a problem, so not understanding a file can never pass as "nothing there".
	→ NOTE: boxes are deliberately generous where the format leaves room: a glyph is as wide as its
	  advance and as tall as the font's ascent to descent (not its line height), a stroke grows by half its
	  width times the miter limit, a path's box includes its curve control points.
	→ NOTE: ISO 32000-2 §8–9 is the reference for every operator here; tokenising follows §7.2–7.3.
*/

import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, StandardFontEmbedder, StandardFonts, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib'
import { isUpright, type Outline } from '../core/drawn-shapes'
import type { UserPoint, UserRect } from '../core/types'
import { decodeStream, latin1 } from './streams'

/*
	──────────────────────────────
	           Tokens
	──────────────────────────────
*/

/** A name operand (`/Name`), with `#hh` escapes undone. */
export interface NameOperand {
	name: string
}
/** A string operand: its raw bytes (literal or hex). */
export interface StringOperand {
	bytes: Uint8Array
}
/** A dictionary operand (`<< … >>`), as inline images and marked content carry them. */
export interface DictOperand {
	dict: Map<string, Operand>
}
/** One operand of a content-stream operator. */
export type Operand = number | boolean | null | NameOperand | StringOperand | DictOperand | Operand[]

/** One operator with its operands, and where it sits in the stream's bytes. */
export interface Operation {
	op: string
	operands: Operand[]
	/** Offset of its first operand (or of the operator when it has none). */
	start: number
	/** Offset just after the operator (after `EI` for an inline image). */
	end: number
	/** An inline image's data, for `BI` (its dictionary is the one operand). */
	data?: Uint8Array
}

const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32
const isDelimiter = (c: number) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37

export const isName = (o: Operand | undefined): o is NameOperand => typeof o === 'object' && o !== null && 'name' in o
export const isString = (o: Operand | undefined): o is StringOperand => typeof o === 'object' && o !== null && 'bytes' in o
export const isDict = (o: Operand | undefined): o is DictOperand => typeof o === 'object' && o !== null && 'dict' in o

/**
 * Splits a content stream into operators and their operands (ISO 32000-2 §7.2, §7.8.2).
 *
 * @throws never: damaged syntax ends the list early, and the walker reports what it couldn't read
 */
export function parseContent(bytes: Uint8Array): Operation[] {
	const operations: Operation[] = []
	let at = 0
	let stack: Operand[] = []
	let start = -1
	/** The arrays and dictionaries open here, and where each began: an operation starts where its first operand does. */
	const containers: { items: Operand[]; dict: boolean; from: number }[] = []

	const push = (operand: Operand, from: number) => {
		if (containers.length) containers[containers.length - 1].items.push(operand)
		else {
			if (start < 0) start = from
			stack.push(operand)
		}
	}

	const skipWhite = () => {
		while (at < bytes.length) {
			const c = bytes[at]
			if (isWhite(c)) at++
			else if (c === 37) while (at < bytes.length && bytes[at] !== 10 && bytes[at] !== 13) at++
			else break
		}
	}

	const readLiteral = (): Uint8Array => {
		const out: number[] = []
		let depth = 1
		at++
		while (at < bytes.length) {
			const c = bytes[at++]
			if (c === 92) {
				const n = bytes[at++]
				if (n === 110) out.push(10)
				else if (n === 114) out.push(13)
				else if (n === 116) out.push(9)
				else if (n === 98) out.push(8)
				else if (n === 102) out.push(12)
				else if (n === 13) {
					if (bytes[at] === 10) at++
				} else if (n === 10) {
					// a line continuation
				} else if (n >= 48 && n <= 55) {
					let value = n - 48
					for (let k = 0; k < 2 && bytes[at] >= 48 && bytes[at] <= 55; k++) value = value * 8 + (bytes[at++] - 48)
					out.push(value & 0xff)
				} else out.push(n)
			} else if (c === 40) {
				depth++
				out.push(c)
			} else if (c === 41) {
				if (--depth === 0) break
				out.push(c)
			} else out.push(c)
		}
		return Uint8Array.from(out)
	}

	const readHex = (): Uint8Array => {
		at++
		const digits: number[] = []
		while (at < bytes.length && bytes[at] !== 62) {
			const c = bytes[at++]
			const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1
			if (v >= 0) digits.push(v)
		}
		at++
		if (digits.length % 2) digits.push(0)
		const out = new Uint8Array(digits.length / 2)
		for (let i = 0; i < out.length; i++) out[i] = digits[2 * i] * 16 + digits[2 * i + 1]
		return out
	}

	const readRegular = (): string => {
		const from = at
		while (at < bytes.length && !isWhite(bytes[at]) && !isDelimiter(bytes[at])) at++
		return latin1(bytes.subarray(from, at))
	}

	const closeDict = (items: Operand[]): DictOperand => {
		const dict = new Map<string, Operand>()
		for (let i = 0; i + 1 < items.length; i += 2) {
			const key = items[i]
			if (isName(key)) dict.set(key.name, items[i + 1])
		}
		return { dict }
	}

	while (at < bytes.length) {
		skipWhite()
		if (at >= bytes.length) break
		const from = at
		const c = bytes[at]
		if (c === 40) push({ bytes: readLiteral() }, from)
		else if (c === 60 && bytes[at + 1] === 60) {
			at += 2
			containers.push({ items: [], dict: true, from })
		} else if (c === 62 && bytes[at + 1] === 62) {
			at += 2
			const open = containers.pop()
			if (open) push(closeDict(open.items), open.from)
		} else if (c === 60) push({ bytes: readHex() }, from)
		else if (c === 91) {
			at++
			containers.push({ items: [], dict: false, from })
		} else if (c === 93) {
			at++
			const open = containers.pop()
			if (open) push(open.items, open.from)
		} else if (c === 47) {
			at++
			const raw = readRegular()
			push({ name: raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) }, from)
		} else if (c === 123 || c === 125 || c === 41 || c === 62) at++
		else {
			const word = readRegular()
			if (!word) {
				at++
				continue
			}
			if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) push(Number(word), from)
			else if (word === 'true' || word === 'false') push(word === 'true', from)
			else if (word === 'null') push(null, from)
			else if (containers.length) {
				// An operator inside an array or dictionary is damaged syntax: drop the open containers.
				containers.length = 0
			} else if (word === 'BI') {
				const imageStart = start < 0 ? from : start
				const dictItems: Operand[] = []
				stack = []
				start = -1
				// Read the inline image's key/value pairs up to ID.
				while (at < bytes.length) {
					skipWhite()
					if (bytes[at] === 73 && bytes[at + 1] === 68 && (isWhite(bytes[at + 2]) || at + 2 >= bytes.length)) {
						at += 3
						break
					}
					const before = at
					// An inline image's values are simple: names, numbers, strings, flat arrays.
					if (bytes[at] === 47) {
						at++
						dictItems.push({ name: readRegular() })
					} else if (bytes[at] === 40) dictItems.push({ bytes: readLiteral() })
					else if (bytes[at] === 60 && bytes[at + 1] !== 60) dictItems.push({ bytes: readHex() })
					else if (bytes[at] === 91) {
						at++
						const items: Operand[] = []
						while (at < bytes.length && bytes[at] !== 93) {
							skipWhite()
							if (bytes[at] === 47) {
								at++
								items.push({ name: readRegular() })
							} else if (bytes[at] !== 93) {
								const word2 = readRegular()
								if (!word2) at++
								else items.push(Number.isNaN(Number(word2)) ? { name: word2 } : Number(word2))
							}
						}
						at++
						dictItems.push(items)
					} else {
						const word2 = readRegular()
						if (!word2) at++
						else dictItems.push(/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word2) ? Number(word2) : word2 === 'true' || word2 === 'false' ? word2 === 'true' : { name: word2 })
					}
					if (at === before) at++
				}
				// The data ends at EI with white space on both sides.
				let end = at
				while (end < bytes.length) {
					if (bytes[end] === 69 && bytes[end + 1] === 73 && isWhite(bytes[end - 1]) && (end + 2 >= bytes.length || isWhite(bytes[end + 2]))) break
					end++
				}
				const data = bytes.subarray(at, Math.max(at, end - 1))
				at = Math.min(bytes.length, end + 2)
				operations.push({ op: 'BI', operands: [closeDict(dictItems)], start: imageStart, end: at, data })
			} else {
				operations.push({ op: word, operands: stack, start: start < 0 ? from : start, end: at })
				stack = []
				start = -1
			}
		}
	}
	return operations
}

/** Colour spaces content names without a resource (the device spaces and their inline-image short names). */
const builtInSpaces = new Set(['DeviceGray', 'DeviceRGB', 'DeviceCMYK', 'Pattern', 'G', 'RGB', 'CMYK', 'I', 'Indexed'])

/**
 * The resource names content uses, by resource group (`Font`, `XObject`, `ExtGState`, `ColorSpace`,
 * `Pattern`, `Shading`, `Properties`).
 */
export function usedNames(operations: Operation[]): Map<string, Set<string>> {
	const used = new Map<string, Set<string>>()
	const add = (group: string, operand: Operand | undefined) => {
		if (!isName(operand)) return
		if (group === 'ColorSpace' && builtInSpaces.has(operand.name)) return
		let names = used.get(group)
		if (!names) used.set(group, (names = new Set()))
		names.add(operand.name)
	}
	for (const { op, operands } of operations) {
		if (op === 'Tf') add('Font', operands[0])
		else if (op === 'Do') add('XObject', operands[0])
		else if (op === 'gs') add('ExtGState', operands[0])
		else if (op === 'cs' || op === 'CS') add('ColorSpace', operands[0])
		else if (op === 'scn' || op === 'SCN') add('Pattern', operands[operands.length - 1])
		else if (op === 'sh') add('Shading', operands[0])
		else if (op === 'BDC' || op === 'DP') add('Properties', operands[1])
		else if (op === 'BI' && isDict(operands[0])) add('ColorSpace', operands[0].dict.get('ColorSpace') ?? operands[0].dict.get('CS'))
	}
	return used
}

/*
	──────────────────────────────
	           Geometry
	──────────────────────────────
*/

/** An affine matrix `[a b c d e f]`, applied as PDF does: `[x y 1] × M`. */
export type Matrix = [number, number, number, number, number, number]

export const identity: Matrix = [1, 0, 0, 1, 0, 0]

/** `first × second`: apply `first`, then `second`. */
export function multiply(first: Matrix, second: Matrix): Matrix {
	const [a, b, c, d, e, f] = first
	const [A, B, C, D, E, F] = second
	return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F]
}

/** A point through a matrix. */
export const apply = (m: Matrix, x: number, y: number): UserPoint => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] })

/** The inverse of a matrix, or undefined when it flattens everything. */
export function invert(m: Matrix): Matrix | undefined {
	const det = m[0] * m[3] - m[1] * m[2]
	if (Math.abs(det) < 1e-12) return undefined
	const [a, b, c, d, e, f] = m
	return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
}

/** The box around some points. */
export function boxOf(points: UserPoint[]): UserRect {
	let left = Infinity
	let bottom = Infinity
	let right = -Infinity
	let top = -Infinity
	for (const p of points) {
		left = Math.min(left, p.x)
		right = Math.max(right, p.x)
		bottom = Math.min(bottom, p.y)
		top = Math.max(top, p.y)
	}
	return [left, bottom, right, top]
}

/** A rectangle's corners through a matrix, as the box around them. */
export const transformBox = (m: Matrix, [x0, y0, x1, y1]: UserRect): UserRect =>
	boxOf([apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)])

/** The area two boxes share (0 when they only touch or don't meet). */
export function overlapArea(a: UserRect, b: UserRect): number {
	const width = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
	const height = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
	return width > 0 && height > 0 ? width * height : 0
}

/** Where two boxes overlap, or undefined. */
export function intersection(a: UserRect, b: UserRect): UserRect | undefined {
	const box: UserRect = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
	return box[2] > box[0] && box[3] > box[1] ? box : undefined
}

/** Whether `outer` holds all of `inner` (within `slack` points). */
export const contains = (outer: UserRect, inner: UserRect, slack = 0) =>
	inner[0] >= outer[0] - slack && inner[1] >= outer[1] - slack && inner[2] <= outer[2] + slack && inner[3] <= outer[3] + slack

/*
	──────────────────────────────
	            Fonts
	──────────────────────────────
*/

/** What the walker knows about a font: how to split its strings into codes, and each code's size. */
interface FontInfo {
	name: string
	/** Bytes per code, or a codespace to split by. */
	split: (bytes: Uint8Array) => number[]
	/** How many bytes each code takes; missing where that varies, or isn't known. */
	codeBytes?: number
	/** Advance width of a code, in text space per point of font size. */
	width: (code: number) => number
	/** Top and bottom of the glyphs, per point of font size. */
	ascent: number
	descent: number
	vertical: boolean
	/** Unicode for a code, when the font says (`/ToUnicode`, or a simple font's encoding); a guess or '' when it doesn't. */
	unicode: (code: number) => string
	/** Whether the font says what a code's letter is. */
	isKnown: (code: number) => boolean
	/** Whether a code is a space (no ink): by glyph name in simple fonts, by `/ToUnicode` otherwise. */
	blank: (code: number) => boolean
	/** Set when the walker had to guess: positions of its glyphs can't be trusted. */
	uncertain?: string
	/** The widths are the widest there could be, so where its letters are is a guess. */
	isGuessed?: boolean
}

/** A standard-14 font's metrics, as pdf-lib keeps them (its `@cantoo/pdf-lib/standard-fonts` export would
 * bundle a second copy of the same 140 KB of metrics). */
type StandardMetrics = ReturnType<typeof StandardFontEmbedder.for>['font']

/** A standard font by name (pdf-lib's `StandardFonts` and its embedder's `FontNames` are the same strings). */
const embedderFor = (name: string) => StandardFontEmbedder.for(name as Parameters<typeof StandardFontEmbedder.for>[0])

/** Code → glyph name for WinAnsi (pdf-lib's table, turned around), built on first use. */
let winAnsi: Map<number, string> | undefined
const winAnsiNames = () => {
	if (winAnsi) return winAnsi
	winAnsi = new Map()
	const table = (embedderFor(StandardFonts.Helvetica).encoding as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings
	for (const [code, name] of Object.values(table)) winAnsi.set(code, name)
	return winAnsi
}

/** Glyph name → what it's written as, of the names pdf-lib knows (Latin and Greek letters, signs), built on first use. */
let glyphLetters: Map<string, string> | undefined

/** The accents a glyph's name can end in (`rcaron`, `eogonek`), as characters that go on the letter before. */
const accents: Record<string, string> = {
	acute: '\u0301', breve: '\u0306', caron: '\u030C', cedilla: '\u0327', circumflex: '\u0302', commaaccent: '\u0327', dieresis: '\u0308',
	dotaccent: '\u0307', grave: '\u0300', hungarumlaut: '\u030B', macron: '\u0304', ogonek: '\u0328', ring: '\u030A', tilde: '\u0303'
}

/**
 * What a glyph's name says it is: `eacute`, `f_i`, `uni00E9`, `a.sc`; undefined for a name that says nothing (`g12`).
 */
function letterOfName(name: string): string | undefined {
	if (!glyphLetters) {
		glyphLetters = new Map(['ff', 'fi', 'fl', 'ffi', 'ffl'].map((ligature) => [ligature, ligature]))
		for (const [glyph, letter] of [['lslash', 'ł'], ['Lslash', 'Ł'], ['dcroat', 'đ'], ['Dcroat', 'Đ'], ['dmacron', 'đ'], ['dotlessi', 'ı'], ['Scommaaccent', 'Ș'], ['scommaaccent', 'ș']]) glyphLetters.set(glyph, letter)
		for (const standard of [StandardFonts.Symbol, StandardFonts.Helvetica]) {
			const table = (embedderFor(standard).encoding as unknown as { unicodeMappings: Record<number, [number, string]> }).unicodeMappings
			// (A name of two signs, a space and one that doesn't break, is the first of them.)
			for (const [unicode, [, glyph]] of Object.entries(table).reverse()) glyphLetters.set(glyph, String.fromCodePoint(Number(unicode)))
		}
	}
	const letters = name.split('.')[0].split('_').map((part) => {
		const hex = /^(?:uni((?:[\dA-F]{4})+)|u([\dA-F]{4,6}))$/.exec(part)
		if (hex?.[1]) return hex[1].match(/.{4}/g)!.map((unit) => String.fromCharCode(parseInt(unit, 16))).join('')
		if (hex) return parseInt(hex[2], 16) <= 0x10ffff ? String.fromCodePoint(parseInt(hex[2], 16)) : undefined
		if (glyphLetters!.has(part)) return glyphLetters!.get(part)
		// (`tcommaaccent` is `ț` in one font and `ţ` in another.)
		const [, letter, accent] = /^(?!tcomma)([a-z])([a-z]{4,})$/i.exec(part) ?? []
		const accented = Object.hasOwn(accents, accent ?? '') ? (letter + accents[accent]).normalize('NFC') : ''
		return accented.length === 1 ? accented : undefined
	})
	return letters.every((letter) => letter !== undefined) ? letters.join('') : undefined
}

/** Whether what `/ToUnicode` gives for a code is a letter or sign: not missing, nor one that stands for none. */
const saysLetter = (unicode: string | undefined) => !!unicode && (/^\s+$/.test(unicode) || !/[\p{Cc}\p{Co}\p{Cn}\uFFFD]/u.test(unicode))

/** Standard-14 metrics by base font name (subset prefix and common aliases removed). */
function standardFont(baseFont: string): StandardMetrics | undefined {
	const bare = baseFont.replace(/^[A-Z]{6}\+/, '')
	const aliases: Record<string, string> = {
		Arial: 'Helvetica',
		'Arial,Bold': 'Helvetica-Bold',
		'Arial,Italic': 'Helvetica-Oblique',
		'Arial,BoldItalic': 'Helvetica-BoldOblique',
		TimesNewRoman: 'Times-Roman',
		'TimesNewRoman,Bold': 'Times-Bold',
		CourierNew: 'Courier'
	}
	const name = aliases[bare] ?? bare
	return (Object.values(StandardFonts) as string[]).includes(name) ? embedderFor(name).font : undefined
}

/** Reads a ToUnicode CMap's single and range mappings (§9.10.3). */
export function parseToUnicode(text: string): Map<number, string> {
	const map = new Map<number, string>()
	const hex = (h: string) => parseInt(h || '0', 16)
	const utf16 = (h: string) => {
		let out = ''
		for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16))
		if (h.length === 2) out = String.fromCharCode(parseInt(h, 16))
		return out
	}
	for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
		for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(hex(m[1]), utf16(m[2]))
	}
	for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
		for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
			const low = hex(m[1])
			const high = Math.min(hex(m[2]), low + 65535)
			if (m[3].startsWith('[')) {
				const items = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16(x[1]))
				for (let code = low; code <= high && code - low < items.length; code++) map.set(code, items[code - low])
			} else {
				const base = m[3].slice(1, -1)
				const last = parseInt(base.slice(-4) || '0', 16)
				for (let code = low; code <= high; code++) map.set(code, utf16(base.slice(0, -4)) + String.fromCharCode(last + code - low))
			}
		}
	}
	return map
}

/** Reads a CMap's codespace ranges, to split strings into codes of the right length. */
function codespaceSplitter(text: string): ((bytes: Uint8Array) => number[]) | undefined {
	const ranges: { length: number; low: number; high: number }[] = []
	for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
		for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) ranges.push({ length: m[1].length / 2, low: parseInt(m[1], 16), high: parseInt(m[2], 16) })
	}
	if (!ranges.length) return undefined
	return (bytes) => {
		const codes: number[] = []
		for (let i = 0; i < bytes.length; ) {
			let taken = 0
			for (let length = 1; length <= 4 && !taken; length++) {
				let value = 0
				for (let k = 0; k < length; k++) value = value * 256 + (bytes[i + k] ?? 0)
				if (ranges.some((r) => r.length === length && value >= r.low && value <= r.high)) {
					codes.push(value)
					taken = length
				}
			}
			i += taken || 1
			if (!taken) codes.push(bytes[i - 1])
		}
		return codes
	}
}

/** Reads a CIDFont's `/W` array into a CID → width map (§9.7.4.3). */
function cidWidths(w: PDFArray | undefined): Map<number, number> {
	const widths = new Map<number, number>()
	const items = w?.asArray() ?? []
	const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : NaN)
	for (let i = 0; i < items.length; ) {
		const first = num(items[i])
		const next = items[i + 1]
		if (next instanceof PDFArray) {
			next.asArray().forEach((width, k) => widths.set(first + k, num(width)))
			i += 2
		} else {
			const last = num(next)
			const width = num(items[i + 2])
			for (let cid = first; cid <= last && cid - first < 65536; cid++) widths.set(cid, width)
			i += 3
		}
	}
	return widths
}

/**
 * Everything the walker needs about one font dictionary.
 *
 * @param resources - for Type 3 fonts, nothing more is needed; kept for symmetry with other lookups
 */
function readFont(doc: PDFDocument, font: PDFDict, key: string): FontInfo {
	const name = (d: PDFDict | undefined, k: string) => d?.lookupMaybe(PDFName.of(k), PDFName)?.decodeText()
	const numbers = (d: PDFDict | undefined, k: string) => d?.lookupMaybe(PDFName.of(k), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0))
	const num = (d: PDFDict | undefined, k: string) => d?.lookupMaybe(PDFName.of(k), PDFNumber)?.asNumber()
	const subtype = name(font, 'Subtype') ?? 'Type1'
	const baseFont = name(font, 'BaseFont') ?? key
	const toUnicodeStream = font.lookup(PDFName.of('ToUnicode'))
	let toUnicode: Map<number, string> | undefined
	if (toUnicodeStream instanceof PDFStream) {
		const decoded = safeDecode(toUnicodeStream)
		if (decoded) toUnicode = parseToUnicode(latin1(decoded))
	}

	if (subtype === 'Type0') {
		const descendant = doc.context.lookupMaybe(font.lookupMaybe(PDFName.of('DescendantFonts'), PDFArray)?.get(0), PDFDict)
		const descriptor = descendant?.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict)
		const encoding = font.lookup(PDFName.of('Encoding'))
		const encodingName = encoding instanceof PDFName ? encoding.decodeText() : undefined
		let split: FontInfo['split'] | undefined
		let codeBytes: number | undefined
		let uncertain: string | undefined
		if (encodingName === 'Identity-H' || encodingName === 'Identity-V') {
			codeBytes = 2
			split = (bytes) => {
				const codes: number[] = []
				for (let i = 0; i + 1 < bytes.length; i += 2) codes.push(bytes[i] * 256 + bytes[i + 1])
				return codes
			}
		} else if (encoding instanceof PDFStream) {
			const decoded = safeDecode(encoding)
			split = decoded ? codespaceSplitter(latin1(decoded)) : undefined
		}
		if (!split) {
			uncertain = `font ${key} uses an encoding (${encodingName ?? 'unreadable'}) whose code lengths aren't known here`
			split = (bytes) => [...bytes]
		}
		const widths = cidWidths(descendant?.lookupMaybe(PDFName.of('W'), PDFArray))
		const fallback = num(descendant, 'DW') ?? 1000
		const bbox = numbers(descriptor, 'FontBBox') ?? [0, -300, 1000, 1000]
		const widest = Math.max(fallback, ...widths.values(), bbox[2] - bbox[0])
		// Without Identity the code isn't the CID, so only the widest glyph is a safe width.
		const width = (code: number) => (uncertain || !(encodingName ?? '').startsWith('Identity') ? widest : (widths.get(code) ?? fallback)) / 1000
		return {
			name: baseFont,
			split,
			codeBytes,
			width,
			ascent: (num(descriptor, 'Ascent') || bbox[3]) / 1000,
			descent: (num(descriptor, 'Descent') || bbox[1]) / 1000,
			vertical: encodingName === 'Identity-V' || /-V$/.test(encodingName ?? ''),
			unicode: (code) => toUnicode?.get(code) ?? '',
			// (Where the code lengths aren't known, the codes themselves are a guess.)
			isKnown: (code) => !uncertain && saysLetter(toUnicode?.get(code)),
			blank: (code) => /^\s+$/.test(toUnicode?.get(code) ?? ''),
			uncertain,
			isGuessed: !!uncertain || !(encodingName ?? '').startsWith('Identity')
		}
	}

	// Simple fonts: one byte per code.
	const firstChar = num(font, 'FirstChar') ?? 0
	const widthsArray = numbers(font, 'Widths')
	const descriptor = font.lookupMaybe(PDFName.of('FontDescriptor'), PDFDict)
	const differences = new Map<number, string>()
	const encoding = font.lookup(PDFName.of('Encoding'))
	const encodingDict = encoding instanceof PDFDict ? encoding : undefined
	const diffArray = encodingDict?.lookupMaybe(PDFName.of('Differences'), PDFArray)
	let code = 0
	for (const item of diffArray?.asArray() ?? []) {
		if (item instanceof PDFNumber) code = item.asNumber()
		else if (item instanceof PDFName) differences.set(code++, item.decodeText())
	}
	const glyphName = (c: number) => differences.get(c) ?? winAnsiNames().get(c)
	/** What a code's name in `/Differences` says it is. */
	const named = (c: number) => (differences.has(c) ? letterOfName(differences.get(c)!) : undefined)

	if (subtype === 'Type3') {
		const matrix = numbers(font, 'FontMatrix') ?? [0.001, 0, 0, 0.001, 0, 0]
		const bbox = numbers(font, 'FontBBox') ?? [0, 0, 1000, 1000]
		const ys = [bbox[1] * matrix[3] + bbox[0] * matrix[1], bbox[3] * matrix[3] + bbox[2] * matrix[1]]
		return {
			name: baseFont,
			split: (bytes) => [...bytes],
			codeBytes: 1,
			width: (c) => (widthsArray?.[c - firstChar] ?? bbox[2] - bbox[0]) * matrix[0],
			ascent: Math.max(...ys),
			descent: Math.min(...ys, 0),
			vertical: false,
			unicode: (c) => toUnicode?.get(c) ?? named(c) ?? '',
			isKnown: (c) => saysLetter(toUnicode?.get(c) ?? named(c)),
			// A Type 3 glyph is a drawing of its own; only its procedure could tell it is empty.
			blank: () => false
		}
	}

	const standard = widthsArray ? undefined : standardFont(baseFont)
	const bbox = numbers(descriptor, 'FontBBox') ?? standard?.FontBBox ?? [0, -300, 1000, 1000]
	const missing = num(descriptor, 'MissingWidth')
	const widest = Math.max(missing ?? 0, bbox[2] - bbox[0], ...(widthsArray ?? [0]))
	let uncertain: string | undefined
	if (!widthsArray && !standard) uncertain = `font ${key} (${baseFont}) has no widths`
	const width = (c: number) => {
		const listed = widthsArray?.[c - firstChar]
		if (listed !== undefined) return listed / 1000
		if (standard) {
			const name = glyphName(c)
			const w = name ? standard.getWidthOfGlyph(name) : undefined
			if (typeof w === 'number') return w / 1000
		}
		return (missing ?? widest) / 1000
	}
	const baseEncoding = encoding instanceof PDFName ? encoding.decodeText() : name(encodingDict, 'BaseEncoding')
	// A font of signs, or one whose codes only its own file explains, which isn't read here: a code can be any letter. That
	// is one in the PDF without an encoding, or one flagged as of other than Latin letters (4), whose encoding doesn't count
	// when it's a TrueType one.
	const isEmbedded = ['FontFile', 'FontFile2', 'FontFile3'].some((file) => descriptor?.has(PDFName.of(file)))
	const isFlagged = ((num(descriptor, 'Flags') ?? 0) & 4) !== 0
	const isOwn = /^(?:[A-Z]{6}\+)?(?:Symbol|ZapfDingbats)$/.test(baseFont) || (!baseEncoding && isEmbedded) || (isFlagged && (!baseEncoding || subtype === 'TrueType'))
	/** The letter an encoding gives a code. (Up to 126 they agree; past it Windows' and the Mac's are known here.) */
	const encoded = (c: number) => {
		if (differences.has(c)) return named(c)
		if (isOwn || c < 32) return undefined
		if (c > 126 && baseEncoding === 'MacRomanEncoding') return new TextDecoder('macintosh').decode(new Uint8Array([c]))
		if (c > 126 && baseEncoding !== 'WinAnsiEncoding') return undefined
		return letterOfName(winAnsiNames().get(c) ?? '')
	}
	const ascent = (num(descriptor, 'Ascent') || (standard?.Ascender ?? undefined) || bbox[3]) / 1000
	const descent = (num(descriptor, 'Descent') || (standard?.Descender ?? undefined) || bbox[1]) / 1000
	return {
		name: baseFont,
		split: (bytes) => [...bytes],
		codeBytes: 1,
		width,
		ascent: Math.max(ascent, 0),
		descent: Math.min(descent, 0),
		vertical: false,
		unicode: (c) => toUnicode?.get(c) ?? encoded(c) ?? (c >= 32 ? String.fromCharCode(c) : ''),
		isKnown: (c) => saysLetter(toUnicode?.get(c) ?? encoded(c)),
		blank: (c) => {
			const name = glyphName(c)
			return name === 'space' || name === 'nbspace' || name === 'uni00A0'
		},
		uncertain,
		isGuessed: !!uncertain
	}
}

/** Decodes a stream, or undefined when it can't be read. */
export function safeDecode(stream: PDFObject): Uint8Array | undefined {
	try {
		return decodeStream(stream)
	} catch {
		// A damaged or unknown filter is reported by the caller as "couldn't read", never as empty.
		return undefined
	}
}

/*
	──────────────────────────────
	          The walker
	──────────────────────────────
*/

/** One thing the content draws (or could draw), in user space. */
export type ContentEvent =
	| {
			kind: 'glyph'
			box: UserRect
			/** The box its whole type fills, an accent over a capital too: as `box`, and where the font says less, a quarter below the line to the full size above. */
			type: UserRect
			/** The font's resource name and base name. */
			font: string
			code: number
			/** The glyph's Unicode, when the font says; a guess or '' when it doesn't. */
			unicode: string
			/** Whether the font says it. */
			isKnown: boolean
			/** Text render modes 3 and 7 draw nothing, but the text is still in the file. */
			invisible: boolean
			/** A space: the font names it `space` (or maps it to white space), so it puts no ink down. */
			blank: boolean
			/** Where a point of its type is: how far along it (0 to 1), and up from its line in shares of the type's size (upright type: from a quarter below to 1). */
			place(along: number, up: number): UserPoint
			/** Whether `box` is a guess, as its font doesn't say how wide its glyphs are. */
			isGuessed: boolean
	  }
	| {
			kind: 'image'
			box: UserRect
			/** Maps the unit square (the image) to user space. */
			matrix: Matrix
			/** The image XObject, or the inline image's dictionary and data. */
			stream?: PDFStream
			inline?: { dict: Map<string, Operand>; data: Uint8Array }
	  }
	| {
			kind: 'path'
			box: UserRect
			fill: boolean
			stroke: boolean
			/** Set when the path is one axis-aligned rectangle that is filled (a background or a box). */
			rectangle?: UserRect
			/** Filled with a pattern, which can draw anything (text, pictures) inside the path. */
			pattern: boolean
			/** What a pattern of drawn tiles fills of it, within the clip; null where none does. (The other patterns are gradients.) */
			tiled: UserRect | null
			/** What's seen of it has another shape: a pattern's, or that of what it's clipped by or masked with (`core/drawn-shapes.ts` `Painted`). */
			shaped: boolean
			/** Its outlines by themselves, and how thick the line around them is, in user space (0 without one). */
			outlines: Outline[]
			line: number
	  }
	| { kind: 'shading'; box: UserRect | null }
	| {
			kind: 'marked'
			tag: string
			/** The property list's keys and its text values (`/ActualText`, `/Alt`, `/E`). */
			keys: string[]
			texts: string[]
	  }
	| { kind: 'text'; text: string }
	| {
			kind: 'problem'
			message: string
			/**
			 * Only a font's glyphs can't be measured (code lengths or widths unknown, as with a predefined
			 * CJK CMap): what is drawn is still read, but glyph boxes are guesses.
			 */
			measuring?: true
	  }

/** The graphics state the walker tracks (§8.4). */
interface GraphicsState {
	ctm: Matrix
	lineWidth: number
	lineJoin: number
	/** The fill colour is a pattern (`/Pattern cs … scn`). */
	fillPattern: boolean
	/** That pattern draws tiles; it's no gradient. */
	fillTiles: boolean
	miterLimit: number
	clip: UserRect | null
	/** It's clipped by something else than one upright rectangle. */
	clipShaped: boolean
	/** It's drawn through a soft mask. */
	masked: boolean
	font?: FontInfo
	fontSize: number
	charSpacing: number
	wordSpacing: number
	scale: number
	leading: number
	rise: number
	render: number
}

/** A resource dictionary and how to look things up in it. */
interface Resources {
	dict: PDFDict | undefined
	get(kind: string, name: string): PDFObject | undefined
}

const resourcesOf = (doc: PDFDocument, dict: PDFDict | undefined): Resources => ({
	dict,
	get: (kind, name) => {
		const group = dict?.lookupMaybe(PDFName.of(kind), PDFDict)
		const value = group?.get(PDFName.of(name))
		return value instanceof PDFRef ? doc.context.lookup(value) : value
	}
})

/** Text of a PDF text-string object (PDFDocEncoding or UTF-16BE). */
const textOf = (bytes: Uint8Array) => {
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		let out = ''
		for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes[i] * 256 + bytes[i + 1])
		return out
	}
	return latin1(bytes)
}

/** One string shown by a text operator, for rewriting it (`ContentHooks`). */
export interface ShownString {
	operation: Operation
	/** Which item of a `TJ` array it is; 0 for the other operators' one string. */
	item: number
	bytes: Uint8Array
	/** Its glyphs' boxes in user space, in order, and the `TJ` number that moves on by as much as each does. */
	glyphs: { box: UserRect; moves: number }[]
	/** How many bytes each glyph's code takes; missing where the glyphs' places are guesses (their font's, or one's before them on the line). */
	codeBytes?: number
}

/** A form about to be walked, for rewriting it (`ContentHooks`). */
export interface WalkedForm {
	/** The `Do` drawing it. */
	operation: Operation
	xobject: PDFStream
	contents: Uint8Array
	/** The resources it draws with: its own, or what draws it has. */
	resources: PDFDict | undefined
	/** From its space to user space. */
	matrix: Matrix
	/** Hand it to a walk of this form (forms being walked, so one drawing itself isn't followed for ever). */
	seen: Set<PDFObject>
}

/** How far type reaches from its line, as shares of its size (`render/page-text.ts` `typeBox`). */
const typeReach = { below: -0.25, above: 1 }

/** The most a matrix stretches anything, in any direction: its larger singular value. */
function mostScale([a, b, c, d]: Matrix): number {
	const sum = a * a + b * b + c * c + d * d
	const area = a * d - b * c
	return Math.sqrt((sum + Math.sqrt(Math.max(0, sum * sum - 4 * area * area))) / 2) || 1
}

/** The operators that make, clip to and paint a path (§8.5). */
const pathOperators = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're', 'W', 'W*', 'S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n'])

/** The operators that draw something, or may (§8.5.3, §8.7.4.2, §8.8, §9.4.3). */
const drawingOperators = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh', 'Do', 'BI', 'Tj', 'TJ', "'", '"'])

/** What someone rewriting the content, not only reading what it draws, hears of besides (`piece-content.ts`). */
export interface ContentHooks {
	/** Each operator that draws something, or may; before what it draws is told. */
	draws?(operation: Operation): void
	/**
	 * A `q … Q` pair, with all between them: without what it draws, nothing would be lost with it. (Not one within a text
	 * object, whose place isn't put back by `Q`; nor one that begins or ends marked content.)
	 */
	enclosed?(at: { start: number; end: number }): void
	shown?(text: ShownString): void
	/** Returns true to walk the form itself; its glyphs and pictures aren't reported then. */
	form?(form: WalkedForm): boolean
	/**
	 * A path or a picture drawn: the bytes of its operators (which do nothing else: a path that also clips isn't
	 * reported), and the box it paints in, in user space.
	 */
	painted?(at: { start: number; end: number; box: UserRect }): void
}

/**
 * Walks one content stream and reports what it draws.
 *
 * @param contents - the decoded operators
 * @param resources - the resource dictionary the operators name things in
 * @param matrix - the transform from this stream's space to the page's user space
 * @param visit - called with each event, in drawing order
 * @param seen - streams already being walked (a form that draws itself is reported, not followed)
 * @param hooks - for rewriting this stream; not handed on to the forms it draws
 * @param shaped - whether all of it is clipped by something else than a rectangle, or drawn through a soft mask
 */
export function walkContent(doc: PDFDocument, contents: Uint8Array, resourcesDict: PDFDict | undefined, matrix: Matrix, visit: (event: ContentEvent) => void, seen = new Set<PDFObject>(), clip: UserRect | null = null, hooks: ContentHooks = {}, shaped = false) {
	const fonts = new Map<PDFObject, FontInfo>()
	const resources = resourcesOf(doc, resourcesDict)
	let gs: GraphicsState = { ctm: matrix, lineWidth: 1, lineJoin: 0, fillPattern: false, fillTiles: false, miterLimit: 10, clip, clipShaped: shaped, masked: false, fontSize: 0, charSpacing: 0, wordSpacing: 0, scale: 1, leading: 0, rise: 0, render: 0 }
	const saved: GraphicsState[] = []
	/** Where each `q` still open is, and what it was in. */
	const opened: { start: number; inText: boolean; marked: number }[] = []
	let inText = false
	/** How many marked-content sequences are open. */
	let marked = 0
	let textMatrix: Matrix = identity
	let lineMatrix: Matrix = identity
	/** What was shown since the line began took a guessed width, so where the text is now is a guess too. */
	let guessed = false
	let path: UserPoint[] = []
	/** The path's outlines, each with its points. */
	let outlines: Outline[] = []
	let pathShapes = 0
	let onlyRectangle: UserRect | undefined
	let pendingClip = false
	/** Text was shown that what comes after its block is clipped by. */
	let textClips = false
	/** Where the operators of the path being made begin. */
	let pathStart = 0
	let current: UserPoint | undefined

	const num = (o: Operand | undefined) => (typeof o === 'number' ? o : 0)
	const point = (x: number, y: number) => apply(gs.ctm, x, y)

	const fontFor = (name: string): FontInfo | undefined => {
		const font = resources.get('Font', name)
		if (!(font instanceof PDFDict)) {
			visit({ kind: 'problem', message: `font ${name} is missing from the resources` })
			return undefined
		}
		let info = fonts.get(font)
		if (!info) {
			info = readFont(doc, font, name)
			fonts.set(font, info)
			if (info.uncertain) visit({ kind: 'problem', message: info.uncertain, measuring: true })
		}
		return info
	}

	const showText = (bytes: Uint8Array, operation: Operation, item = 0) => {
		const font = gs.font
		if (!font) {
			visit({ kind: 'problem', message: 'text is shown before any font is set' })
			return
		}
		const size = gs.fontSize
		const scale = gs.scale
		const codes = font.split(bytes)
		// Word spacing applies to the single-byte code 32 only (§9.3.3).
		const singleByte = codes.length === bytes.length
		const glyphs: ShownString['glyphs'] = []
		let text = ''
		for (const code of codes) {
			const width = font.width(code)
			const spacing = gs.charSpacing + (singleByte && code === 32 ? gs.wordSpacing : 0)
			let glyph: UserRect
			if (font.vertical) glyph = [(-width / 2) * size * scale, -size + gs.rise, (width / 2) * size * scale, gs.rise]
			else glyph = [0, font.descent * size + gs.rise, width * size * scale, font.ascent * size + gs.rise]
			const unicode = font.unicode(code)
			const toUser = multiply(textMatrix, gs.ctm)
			const box = transformBox(toUser, glyph)
			const { rise } = gs
			const place = (along: number, up: number) => (font.vertical ? apply(toUser, (along - 0.5) * width * size * scale, ((up - typeReach.below) / (typeReach.above - typeReach.below) - 1) * size + rise) : apply(toUser, along * width * size * scale, up * size + rise))
			const type = font.vertical ? box : transformBox(toUser, [0, Math.min(font.descent, typeReach.below) * size + gs.rise, glyph[2], Math.max(font.ascent, typeReach.above) * size + gs.rise])
			text += unicode
			glyphs.push({ box, moves: size ? (-1000 * (font.vertical ? -size + spacing : width * size + spacing)) / size : 0 })
			visit({ kind: 'glyph', box, type, font: font.name, code, unicode, isKnown: font.isKnown(code), invisible: gs.render === 3 || gs.render === 7, blank: font.blank(code), place, isGuessed: guessed || !!font.isGuessed })
			// (Text can be clipped by as well, from where its block ends.)
			textClips ||= gs.render >= 4
			const advance = font.vertical ? -size + spacing : (width * size + spacing) * scale
			textMatrix = multiply(font.vertical ? [1, 0, 0, 1, 0, advance] : [1, 0, 0, 1, advance, 0], textMatrix)
		}
		if (text) visit({ kind: 'text', text })
		guessed ||= !!font.uncertain || font.codeBytes === undefined
		hooks.shown?.({ operation, item, bytes, glyphs, codeBytes: guessed ? undefined : font.codeBytes })
	}

	const nextLine = (tx: number, ty: number) => {
		lineMatrix = multiply([1, 0, 0, 1, tx, ty], lineMatrix)
		textMatrix = lineMatrix
		guessed = false
	}

	/** Adds points to the path being made: to its last outline, or as one that begins with them. */
	const addToPath = (points: UserPoint[], begins: boolean, curved = false) => {
		path.push(...points)
		const outline = outlines.at(-1)
		if (begins || !outline) outlines.push({ points, curved })
		else {
			outline.points.push(...points)
			outline.curved ||= curved
		}
	}

	const endPath = (fill: boolean, stroke: boolean, end: number) => {
		if (path.length && (fill || stroke)) {
			let box = boxOf(path)
			if (stroke) {
				// (A square cap's corner reaches √2 of half the width, a mitre as far as its limit.)
				const grow = (Math.max(gs.lineWidth, 0.5) * mostScale(gs.ctm) * (gs.lineJoin === 0 ? Math.max(Math.SQRT2, gs.miterLimit) : Math.SQRT2)) / 2
				box = [box[0] - grow, box[1] - grow, box[2] + grow, box[3] + grow]
			}
			const rectangle = fill && !stroke && pathShapes === 1 && onlyRectangle ? onlyRectangle : undefined
			visit({ kind: 'path', box, fill, stroke, rectangle, pattern: fill && gs.fillPattern, tiled: fill && gs.fillPattern && gs.fillTiles ? (gs.clip ? (intersection(gs.clip, box) ?? null) : box) : null, shaped: gs.clipShaped || gs.masked || (fill && gs.fillPattern), outlines, line: stroke ? Math.max(gs.lineWidth, 0.5) * mostScale(gs.ctm) : 0 })
			if (!pendingClip && pathStart >= 0) hooks.painted?.({ start: pathStart, end, box })
		}
		if (pendingClip && path.length) {
			const box = boxOf(path)
			gs.clipShaped ||= outlines.length !== 1 || outlines[0].curved || !isUpright(outlines[0].points)
			gs.clip = gs.clip ? (intersection(gs.clip, box) ?? [box[0], box[1], box[0], box[1]]) : box
		}
		pendingClip = false
		path = []
		outlines = []
		pathShapes = 0
		onlyRectangle = undefined
		current = undefined
	}

	const drawXObject = (name: string, operation: Operation) => {
		const xobject = resources.get('XObject', name)
		if (!(xobject instanceof PDFStream)) {
			visit({ kind: 'problem', message: `XObject ${name} is missing from the resources` })
			return
		}
		const subtype = xobject.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText()
		if (subtype === 'Image') {
			const box = transformBox(gs.ctm, [0, 0, 1, 1])
			visit({ kind: 'image', box, matrix: gs.ctm, stream: xobject })
			hooks.painted?.({ start: operation.start, end: operation.end, box })
			return
		}
		if (subtype !== 'Form') return
		if (seen.has(xobject)) {
			visit({ kind: 'problem', message: `form ${name} draws itself` })
			return
		}
		const decoded = safeDecode(xobject)
		if (!decoded) {
			visit({ kind: 'problem', message: `form ${name} can't be decoded` })
			return
		}
		const formMatrix = (xobject.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0)) as Matrix | undefined) ?? identity
		const toUser = multiply(formMatrix, gs.ctm)
		const bboxArray = xobject.dict.lookupMaybe(PDFName.of('BBox'), PDFArray)?.asArray().map((n) => (n instanceof PDFNumber ? n.asNumber() : 0))
		// The form's BBox clips it; what lies outside is still in the file, so it is reported anyway.
		const formClip = bboxArray ? transformBox(toUser, bboxArray as UserRect) : gs.clip
		const formResources = xobject.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? resources.dict
		seen.add(xobject)
		if (!hooks.form?.({ operation, xobject, contents: decoded, resources: formResources, matrix: toUser, seen })) walkContent(doc, decoded, formResources, toUser, visit, seen, formClip && gs.clip ? (intersection(formClip, gs.clip) ?? null) : (formClip ?? null), {}, gs.clipShaped || gs.masked)
		seen.delete(xobject)
	}

	const markedContent = (tag: Operand | undefined, properties: Operand | undefined) => {
		const keys: string[] = []
		const texts: string[] = []
		if (isDict(properties)) {
			for (const [key, value] of properties.dict) {
				keys.push(key)
				if (isString(value)) texts.push(textOf(value.bytes))
			}
		} else if (isName(properties)) {
			const dict = resources.get('Properties', properties.name)
			if (dict instanceof PDFDict) {
				for (const [key, value] of dict.entries()) {
					keys.push(key.decodeText())
					const resolved = value instanceof PDFRef ? doc.context.lookup(value) : value
					const asText = (resolved as { decodeText?: () => string } | undefined)?.decodeText
					if (asText && key.decodeText() !== 'Type') texts.push(asText.call(resolved))
				}
			}
		}
		visit({ kind: 'marked', tag: isName(tag) ? tag.name : '', keys, texts })
	}

	for (const operation of parseContent(contents)) {
		const { op, operands, data } = operation
		if (drawingOperators.has(op)) hooks.draws?.(operation)
		const [a, b, c, d, e, f] = operands
		// (An operator that has no place in a path is another's too: that path is never reported as doing nothing else.)
		if (!path.length) pathStart = operation.start
		else if (!pathOperators.has(op)) pathStart = -1
		switch (op) {
			case 'q':
				saved.push({ ...gs })
				opened.push({ start: operation.start, inText, marked })
				break
			case 'Q': {
				gs = saved.pop() ?? gs
				const from = opened.pop()
				if (from && !from.inText && !inText && from.marked === marked) hooks.enclosed?.({ start: from.start, end: operation.end })
				break
			}
			case 'cm':
				gs.ctm = multiply([num(a), num(b), num(c), num(d), num(e), num(f)], gs.ctm)
				break
			case 'w':
				gs.lineWidth = num(a)
				break
			case 'j':
				gs.lineJoin = num(a)
				break
			case 'M':
				gs.miterLimit = num(a)
				break
			case 'cs': {
				// A pattern colour space, named directly or through a resource ([/Pattern base]).
				const space = isName(a) && a.name !== 'Pattern' ? resources.get('ColorSpace', a.name) : undefined
				gs.fillPattern = isName(a) && (a.name === 'Pattern' || (space instanceof PDFArray && space.lookup(0) === PDFName.of('Pattern')))
				break
			}
			case 'scn':
				if (isName(operands[operands.length - 1])) {
					gs.fillPattern = true
					// (Tiles are a content of their own, so a stream.)
					gs.fillTiles = resources.get('Pattern', (operands[operands.length - 1] as { name: string }).name) instanceof PDFStream
				}
				break
			case 'g':
			case 'rg':
			case 'k':
				gs.fillPattern = false
				break
			case 'gs': {
				const state = isName(a) ? resources.get('ExtGState', a.name) : undefined
				if (state instanceof PDFDict) {
					const lw = state.lookupMaybe(PDFName.of('LW'), PDFNumber)
					if (lw) gs.lineWidth = lw.asNumber()
					gs.lineJoin = state.lookupMaybe(PDFName.of('LJ'), PDFNumber)?.asNumber() ?? gs.lineJoin
					gs.miterLimit = state.lookupMaybe(PDFName.of('ML'), PDFNumber)?.asNumber() ?? gs.miterLimit
					const mask = state.lookup(PDFName.of('SMask'))
					if (mask) gs.masked = mask instanceof PDFDict
					const fontEntry = state.lookupMaybe(PDFName.of('Font'), PDFArray)
					if (fontEntry) {
						const fontDict = doc.context.lookupMaybe(fontEntry.get(0), PDFDict)
						if (fontDict) gs.font = readFont(doc, fontDict, 'ExtGState font')
						gs.fontSize = (fontEntry.lookupMaybe(1, PDFNumber) as PDFNumber | undefined)?.asNumber() ?? gs.fontSize
					}
				}
				break
			}
			case 'ET':
				inText = false
				gs.clipShaped ||= textClips
				textClips = false
				break
			case 'BT':
				inText = true
				textMatrix = identity
				lineMatrix = identity
				guessed = false
				break
			case 'Tc':
				gs.charSpacing = num(a)
				break
			case 'Tw':
				gs.wordSpacing = num(a)
				break
			case 'Tz':
				gs.scale = num(a) / 100
				break
			case 'TL':
				gs.leading = num(a)
				break
			case 'Ts':
				gs.rise = num(a)
				break
			case 'Tr':
				gs.render = num(a)
				break
			case 'Tf':
				if (isName(a)) gs.font = fontFor(a.name)
				gs.fontSize = num(b)
				break
			case 'Td':
				nextLine(num(a), num(b))
				break
			case 'TD':
				gs.leading = -num(b)
				nextLine(num(a), num(b))
				break
			case 'Tm':
				lineMatrix = [num(a), num(b), num(c), num(d), num(e), num(f)]
				textMatrix = lineMatrix
				guessed = false
				break
			case 'T*':
				nextLine(0, -gs.leading)
				break
			case 'Tj':
				if (isString(a)) showText(a.bytes, operation)
				break
			case "'":
				nextLine(0, -gs.leading)
				if (isString(a)) showText(a.bytes, operation)
				break
			case '"':
				gs.wordSpacing = num(a)
				gs.charSpacing = num(b)
				nextLine(0, -gs.leading)
				if (isString(c)) showText(c.bytes, operation)
				break
			case 'TJ':
				for (const [i, item] of (Array.isArray(a) ? a : []).entries()) {
					if (isString(item)) showText(item.bytes, operation, i)
					else if (typeof item === 'number') {
						const shift = (-item / 1000) * gs.fontSize
						textMatrix = multiply(gs.font?.vertical ? [1, 0, 0, 1, 0, shift] : [1, 0, 0, 1, shift * gs.scale, 0], textMatrix)
					}
				}
				break
			case 'm':
				current = point(num(a), num(b))
				addToPath([current], true)
				pathShapes++
				onlyRectangle = undefined
				break
			case 'l':
			case 'c':
			case 'v':
			case 'y':
				for (let i = 0; i + 1 < operands.length; i += 2) addToPath([point(num(operands[i]), num(operands[i + 1]))], false, op !== 'l')
				if (op === 'v' && current) addToPath([current], false)
				break
			case 're': {
				const corners = [point(num(a), num(b)), point(num(a) + num(c), num(b)), point(num(a) + num(c), num(b) + num(d)), point(num(a), num(b) + num(d))]
				addToPath(corners, true)
				pathShapes++
				const straight = Math.abs(gs.ctm[1]) < 1e-9 && Math.abs(gs.ctm[2]) < 1e-9
				onlyRectangle = straight && pathShapes === 1 ? boxOf(corners) : undefined
				break
			}
			case 'h':
				break
			case 'S':
			case 's':
				endPath(false, true, operation.end)
				break
			case 'f':
			case 'F':
			case 'f*':
				endPath(true, false, operation.end)
				break
			case 'B':
			case 'B*':
			case 'b':
			case 'b*':
				endPath(true, true, operation.end)
				break
			case 'n':
				endPath(false, false, operation.end)
				break
			case 'W':
			case 'W*':
				pendingClip = true
				break
			case 'sh':
				visit({ kind: 'shading', box: gs.clip })
				break
			case 'Do':
				if (isName(a)) drawXObject(a.name, operation)
				break
			case 'BI':
				if (isDict(a) && data) {
					const box = transformBox(gs.ctm, [0, 0, 1, 1])
					visit({ kind: 'image', box, matrix: gs.ctm, inline: { dict: a.dict, data } })
					hooks.painted?.({ start: operation.start, end: operation.end, box })
				}
				break
			case 'BMC':
				marked++
				break
			case 'EMC':
				marked--
				break
			case 'BDC':
				marked++
				markedContent(a, b)
				break
			case 'DP':
				markedContent(a, b)
				break
		}
	}
}

/**
 * A page's content streams decoded and joined, as a reader draws them; `undefined` when one of them
 * can't be decoded (callers report that rather than read part of a page).
 * @param keep - which of the streams, by what's in them; all by default
 */
export function pageContentBytes(page: PDFPage, keep: (decoded: Uint8Array) => boolean = () => true): Uint8Array | undefined {
	const doc = page.doc
	const contents = page.node.Contents()
	const streams: PDFObject[] = []
	if (contents instanceof PDFArray) for (const item of contents.asArray()) streams.push(doc.context.lookup(item) as PDFObject)
	else if (contents) streams.push(contents)
	const parts: Uint8Array[] = []
	for (const stream of streams) {
		const decoded = stream instanceof PDFStream || stream instanceof PDFRawStream ? safeDecode(stream) : undefined
		if (!decoded) return undefined
		if (keep(decoded)) parts.push(decoded, new Uint8Array([10]))
	}
	const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
	let at = 0
	for (const part of parts) {
		all.set(part, at)
		at += part.length
	}
	return all
}

/**
 * Walks every content stream of a page (concatenated, as a reader draws them).
 *
 * @param visit - called with each event, in drawing order
 */
export function walkPage(page: PDFPage, visit: (event: ContentEvent) => void) {
	const contents = pageContentBytes(page)
	if (!contents) {
		visit({ kind: 'problem', message: "a content stream of the page can't be decoded" })
		return
	}
	walkContent(page.doc, contents, page.node.Resources(), identity, visit)
}

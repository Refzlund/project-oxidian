/*
	──────────────────────────────
	   Reading the tools' options
	──────────────────────────────
	What a person types into a tool's dialog, read into what the writers take, with a sentence for
	everything that can't be used. Every dialog checks its options here before it runs, so a mistake is
	named in the dialog rather than failing halfway through writing a file.

	→ KEY: each reader returns either a value or an `error` sentence, never both and never throws: the
	  dialog shows the sentence under the field and keeps its button off.
*/

import { formatNumber } from '../convert/page-numbers'
import type { PageNumber } from '../core/types'

/** A value read from the dialog, or the sentence saying why it can't be used. */
export type Read<T> = { value: T; error?: undefined } | { value?: undefined; error: string }

/** The most pages one typed range may name: a typo like `1-99999999` must not freeze the dialog. */
const maxPages = 100_000

/**
 * Pages as a person types them: `1-3, 5, 8-` (an open end runs to the last page, `-4` from the first),
 * separated by commas or spaces. Empty means every page. Pages come back in the order typed; a page
 * typed twice is kept twice only when `allowRepeats`.
 *
 * @param count - the pages in the PDF
 * @example parsePages('1-3, 5, 8-', 10).value // [1, 2, 3, 5, 8, 9, 10]
 */
export function parsePages(text: string, count: number, allowRepeats = false): Read<PageNumber[]> {
	const trimmed = text.trim()
	if (!trimmed) return { value: Array.from({ length: count }, (_, i) => i + 1) }
	const pages: PageNumber[] = []
	// Spaces around a dash belong to the range (`1 - 3`); other spaces separate parts.
	for (const part of trimmed.replace(/\s*-\s*/g, '-').split(/[\s,]+/).filter(Boolean)) {
		const match = /^(\d*)-(\d*)$|^(\d+)$/.exec(part)
		if (!match || part === '-') return { error: `“${part}” isn’t a page or a range like 2-5.` }
		const first = match[3] ? Number(match[3]) : match[1] ? Number(match[1]) : 1
		const last = match[3] ? first : match[2] ? Number(match[2]) : count
		if (first < 1 || last < 1) return { error: 'Pages are counted from 1.' }
		if (first > count || last > count) return { error: `This PDF has ${count} ${count === 1 ? 'page' : 'pages'}; there is no page ${Math.max(first, last)}.` }
		if (last < first) return { error: `“${part}” runs backwards; write ${last}-${first}.` }
		if (pages.length + (last - first + 1) > maxPages) return { error: 'That is too many pages.' }
		for (let p = first; p <= last; p++) pages.push(p)
	}
	return { value: allowRepeats ? pages : [...new Set(pages)] }
}

/**
 * Several page lists, one per file of a split: separated by semicolons or new lines (`1-3; 4-6; 7-`).
 *
 * @example parseRangeList('1-3; 4-', 6).value // [[1, 2, 3], [4, 5, 6]]
 */
export function parseRangeList(text: string, count: number): Read<PageNumber[][]> {
	const parts = text
		.split(/[;\n]+/)
		.map((part) => part.trim())
		.filter(Boolean)
	if (!parts.length) return { error: 'Type at least one range, like 1-3; 4-6.' }
	const lists: PageNumber[][] = []
	for (const part of parts) {
		const read = parsePages(part, count)
		if (read.error !== undefined) return read
		lists.push(read.value)
	}
	return { value: lists }
}

/**
 * A whole number typed into a field, within limits.
 *
 * @param label - the field's name, for the sentence (`Resolution`)
 */
export function readWhole(text: string, label: string, min: number, max: number): Read<number> {
	const trimmed = text.trim()
	if (!/^\d+$/.test(trimmed)) return { error: `${label} must be a whole number.` }
	const n = Number(trimmed)
	if (n < min || n > max) return { error: `${label} must be between ${min} and ${max}.` }
	return { value: n }
}

/** Resolution of page pictures, in dots per inch: below 36 text can't be read, above 600 a page is ~20 MB. */
export const dpiLimits = { min: 36, max: 600 } as const

/** A resolution typed for *PDF to images*. */
export const readDpi = (text: string) => readWhole(text, 'Resolution', dpiLimits.min, dpiLimits.max)

/**
 * A new password and its repetition.
 *
 * @param required - an open password is required; an owner password may be left empty
 */
export function readNewPassword(password: string, repeat: string, required: boolean): Read<string | undefined> {
	if (!password) return required ? { error: 'Type a password.' } : { value: undefined }
	if (password !== repeat) return { error: 'The two passwords aren’t the same.' }
	return { value: password }
}

/** What *Page numbers* reads from its fields. */
export interface NumberFields {
	from: string
	firstNumber: string
	fontSize: string
	margin: string
	format: 'number' | 'page-of' | 'roman'
}

/** *Page numbers*' fields read for `addPageNumbers`, against a PDF of `count` pages. */
export function readNumberFields(fields: NumberFields, count: number): Read<{ from: number; firstNumber: number; fontSize: number; margin: number }> {
	const from = readWhole(fields.from, 'The first numbered page', 1, count)
	if (from.error !== undefined) return from
	// Roman numerals have no zero; the other formats may start at 0 (a cover counted as page 0).
	const firstNumber = readWhole(fields.firstNumber, 'The first number', fields.format === 'roman' ? 1 : 0, 99_999)
	if (firstNumber.error !== undefined) return firstNumber
	const fontSize = readWhole(fields.fontSize, 'The size', 4, 72)
	if (fontSize.error !== undefined) return fontSize
	const margin = readWhole(fields.margin, 'The margin', 0, 200)
	if (margin.error !== undefined) return margin
	return { value: { from: from.value, firstNumber: firstNumber.value, fontSize: fontSize.value, margin: margin.value } }
}

/**
 * The page *Page numbers* previews: the page in view when it gets a number, else the first numbered page.
 * @param inView - the page the PDF view shows, when the tool was opened from it
 */
export function numbersPreviewPage(from: number, count: number, inView?: number): number {
	const numbered = inView !== undefined && inView >= from && inView <= count
	return numbered ? inView : from
}

/**
 * The label *Page numbers* draws on a page, as `addPageNumbers` writes it: its number counted from the first
 * numbered page, as `7`, `Page 7 of 24` or `vii`.
 */
export function pageNumberLabel(page: number, numbering: { from: number; firstNumber: number; format: NumberFields['format'] }, count: number): string {
	const n = numbering.firstNumber + (page - numbering.from)
	if (numbering.format === 'page-of') return `Page ${n} of ${numbering.firstNumber + (count - numbering.from)}`
	return numbering.format === 'roman' ? formatNumber(n, 'roman') : String(n)
}

/** What *Watermark* reads from its fields. */
export interface WatermarkFields {
	kind: 'text' | 'image'
	text: string
	/** The picture's bytes, once one is chosen. */
	image?: Uint8Array
	fontSize: string
	/** 0–100 as the slider gives it. */
	opacity: number
	angle: string
}

/** *Watermark*'s fields read, with what a watermark needs: some text, or a PNG or JPEG picture. */
export function readWatermarkFields(fields: WatermarkFields): Read<{ text?: string; image?: Uint8Array; fontSize: number; opacity: number; angle: number }> {
	if (fields.kind === 'text' && !fields.text.trim()) return { error: 'Type the watermark’s text.' }
	if (fields.kind === 'image') {
		if (!fields.image) return { error: 'Choose a picture.' }
		if (!isPng(fields.image) && !isJpeg(fields.image)) return { error: 'The picture must be a PNG or a JPEG.' }
	}
	const fontSize = readWhole(fields.fontSize, 'The size', 6, 400)
	if (fontSize.error !== undefined) return fontSize
	const angle = /^-?\d+$/.test(fields.angle.trim()) ? Number(fields.angle.trim()) : NaN
	if (!Number.isFinite(angle) || angle < -360 || angle > 360) return { error: 'The angle must be a whole number of degrees, from -360 to 360.' }
	return {
		value: {
			...(fields.kind === 'text' ? { text: fields.text.trim() } : { image: fields.image }),
			fontSize: fontSize.value,
			opacity: Math.min(1, Math.max(0, fields.opacity / 100)),
			angle
		}
	}
}

/** Whether bytes start like a PNG file. */
export const isPng = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47

/** Whether bytes start like a JPEG file. */
export const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff

/** A byte count for people: `812 KB`, `4.2 MB`. */
export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

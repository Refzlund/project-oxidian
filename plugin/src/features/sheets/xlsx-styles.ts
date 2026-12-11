/*
	──────────────────────────────
	   Excel number formats and colours
	──────────────────────────────
	The two translations between our styles and Excel's that both reading and writing need: number
	formats (Excel's format codes ↔ our `NumberFormat` kinds) and colours (Excel's rgb, theme and
	indexed colours ↔ our theme colour names and `#rrggbb`).

	→ KEY: a theme colour name is written as one fixed hex (the colour Obsidian's default light theme
	  gives it; a fill as the tint the grid draws), and reading turns exactly those hexes back into
	  the name. Any other colour stays `#rrggbb`: snapping a user's colour to the nearest name would
	  change it.
	→ NOTE: a code becomes one of our kinds only when that kind writes the very same code back (`0.00`,
	  `#,##0`, `0%`, `@`, `[h]:mm:ss`), so nothing is lost; any other code (sections, colours, literal
	  text, conditions, fractions, a date layout of its own) is kept exactly as a `custom` format, which
	  shows it as Excel does and writes it back verbatim. A code our reader can't parse still maps to
	  the nearest kind (`formatFromCode`), so the cell shows something sensible.
*/

import { parseColor, withAlpha } from '../../shared/colors'
import { excelColorPalette, parseFormatCode } from './format-code'
import type { ColorName, NumberFormat } from './model'
import { attr, child, children, type XmlElement } from './xlsx-xml'

// ─── Sizes ──────────────────────────────────────────────────────────────────────────────────

/** Pixels per character of column width (Calibri 11's digit width), plus Excel's padding: px = width × 7 + 5. */
export const pixelsPerChar = 7
export const columnPadding = 5

/** Pixels per point, for row heights (Excel stores them in points). */
export const pixelsPerPoint = 4 / 3

// ─── Number formats ───────────────────────────────────────────────────────────────────────

/**
 * Excel's built-in format ids (ECMA-376 §18.8.30): our kind where one shows it as Excel does (dates and
 * times follow the device's locale, as Excel's built-in date formats follow the system's), else the
 * built-in's code as a custom format. Other built-ins read as automatic.
 */
const builtinFormats: Record<number, NumberFormat> = {
	1: { kind: 'number', decimals: 0, grouping: false },
	2: { kind: 'number', decimals: 2, grouping: false },
	3: { kind: 'number', decimals: 0, grouping: true },
	4: { kind: 'number', decimals: 2, grouping: true },
	9: { kind: 'percent', decimals: 0 },
	10: { kind: 'percent', decimals: 2 },
	11: { kind: 'scientific', decimals: 2 },
	12: { kind: 'custom', code: '# ?/?' },
	13: { kind: 'custom', code: '# ??/??' },
	14: { kind: 'date' },
	15: { kind: 'custom', code: 'd-mmm-yy' },
	16: { kind: 'custom', code: 'd-mmm' },
	17: { kind: 'custom', code: 'mmm-yy' },
	18: { kind: 'time' },
	19: { kind: 'time' },
	20: { kind: 'time' },
	21: { kind: 'time' },
	22: { kind: 'datetime' },
	37: { kind: 'custom', code: '#,##0 ;(#,##0)' },
	38: { kind: 'custom', code: '#,##0 ;[Red](#,##0)' },
	39: { kind: 'custom', code: '#,##0.00;(#,##0.00)' },
	40: { kind: 'custom', code: '#,##0.00;[Red](#,##0.00)' },
	45: { kind: 'custom', code: 'mm:ss' },
	46: { kind: 'duration' },
	47: { kind: 'custom', code: 'mmss.0' },
	48: { kind: 'custom', code: '##0.0E+0' },
	49: { kind: 'text' }
}

/** The codes of the built-ins our kinds are written as, to tell whether a kind writes a file's code back unchanged. */
const builtinCodes: Record<number, string> = {
	1: '0',
	2: '0.00',
	3: '#,##0',
	4: '#,##0.00',
	9: '0%',
	10: '0.00%',
	11: '0.00E+00',
	14: 'mm-dd-yy',
	21: 'h:mm:ss',
	22: 'm/d/yy h:mm',
	46: '[h]:mm:ss',
	49: '@'
}

/** The first id Excel leaves free for a workbook's own format codes. */
export const firstCustomFormatId = 164

/** Currency symbols in format codes, and the ISO code each means. */
const symbolCurrencies: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR', '₩': 'KRW', '₽': 'RUB', 'CHF': 'CHF' }

/** Windows locale ids of `[$kr-406]`-style codes, for symbols several currencies share. */
const localeCurrencies: Record<string, string> = { '406': 'DKK', '41d': 'SEK', '414': 'NOK', '814': 'NOK', '40b': 'EUR', '807': 'CHF', '100c': 'CHF' }

/** The symbol written for a currency, where one is unambiguous; other codes are written as the code. */
const currencySymbols: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥' }

/**
 * Our number format for a cell's Excel format id and the workbook's own codes.
 *
 * @param id - The cell's `numFmtId`.
 * @param codes - The workbook's `<numFmt>` codes by id.
 * @returns Undefined for General and for codes that say nothing we keep.
 */
export function readNumberFormat(id: number, codes: ReadonlyMap<number, string>): NumberFormat | undefined {
	const code = codes.get(id)
	if (code !== undefined) return readFormatCode(code)
	return builtinFormats[id] ? { ...builtinFormats[id] } : undefined
}

/**
 * Our number format for a file's own format code: the kind it maps to when that kind writes the same
 * code back, else the code itself as `custom` (see the module note). General is undefined (automatic).
 *
 * @example readFormatCode('0.00%') // { kind: 'percent', decimals: 2 }
 * @example readFormatCode('#,##0.00;[Red]-#,##0.00') // { kind: 'custom', code: '#,##0.00;[Red]-#,##0.00' }
 */
export function readFormatCode(code: string): NumberFormat | undefined {
	if (/^\s*general\s*$/i.test(code)) return undefined
	const kind = formatFromCode(code)
	if (!parseFormatCode(code).ok) return kind
	const written = kind && writeNumberFormat(kind)
	const writtenCode = written && ('code' in written ? written.code : builtinCodes[written.id])
	return writtenCode === code ? kind : { kind: 'custom', code }
}

/**
 * Our number format for an Excel format code: a date if it shows a year, month or day; a time if
 * hours, minutes or seconds; a duration for `[h]`; else percent, scientific, currency, text or number
 * by what the code shows. Only the code's first section (positive numbers) is read.
 */
export function formatFromCode(code: string): NumberFormat | undefined {
	const first = firstSection(code)
	const bare = first.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/_.|\*./g, '')
	const brackets = [...bare.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1])
	const plain = bare.replace(/\[[^\]]*\]/g, '')
	const lower = plain.toLowerCase()

	if (lower.trim() === 'general' || lower.trim() === '') return undefined
	if (brackets.some((b) => /^(h+|m+|s+)$/i.test(b))) return { kind: 'duration' }
	const hasDate = /[yd]/.test(lower) || (/m/.test(lower) && !/[hs]/.test(lower))
	const hasTime = /[hs]/.test(lower) || /am\/pm|a\/p/.test(lower)
	if (hasDate && hasTime) return { kind: 'datetime' }
	if (hasDate) return { kind: 'date' }
	if (hasTime) return { kind: 'time' }
	if (plain.includes('@') && !/[0#?]/.test(plain)) return { kind: 'text' }

	const decimals = decimalsIn(plain)
	if (/E[+-]/i.test(plain)) return { kind: 'scientific', decimals }
	if (plain.includes('%')) return { kind: 'percent', decimals }
	const currency = currencyIn(first, brackets)
	const grouping = /[0#?],[0#?]/.test(plain)
	if (currency) return grouping ? { kind: 'currency', currency, decimals } : { kind: 'currency', currency, decimals, grouping: false }
	if (!/[0#?]/.test(plain)) return undefined
	return { kind: 'number', decimals, grouping }
}

/**
 * The Excel format for one of ours: a built-in id where one fits exactly, else a code to register
 * under a custom id. Undefined for automatic.
 */
export function writeNumberFormat(format: NumberFormat | undefined): { id: number } | { code: string } | undefined {
	if (!format || format.kind === 'automatic') return undefined
	// A custom code goes out as typed; one that doesn't parse (a merge gone wrong) goes out as General.
	if (format.kind === 'custom') return typeof format.code === 'string' && parseFormatCode(format.code).ok ? { code: format.code } : undefined
	const decimals = Math.min(20, Math.max(0, Math.round(format.decimals ?? 2)))
	const digits = decimals ? `0.${'0'.repeat(decimals)}` : '0'
	switch (format.kind) {
		case 'number': {
			const grouping = format.grouping ?? true
			if (decimals === 0) return { id: grouping ? 3 : 1 }
			if (decimals === 2) return { id: grouping ? 4 : 2 }
			return { code: grouping ? `#,##${digits}` : digits }
		}
		case 'percent':
			return decimals === 0 ? { id: 9 } : decimals === 2 ? { id: 10 } : { code: `${digits}%` }
		case 'scientific':
			return decimals === 2 ? { id: 11 } : { code: `${digits}E+00` }
		case 'currency': {
			const code = (format.currency ?? 'USD').toUpperCase()
			const number = format.grouping === false ? digits : `#,##${digits}`
			const symbol = currencySymbols[code]
			return { code: symbol ? `[$${symbol}]${number}` : `${number} [$${code}]` }
		}
		case 'date':
			return { id: 14 }
		case 'time':
			return { id: 21 }
		case 'datetime':
			return { id: 22 }
		case 'duration':
			return { id: 46 }
		case 'text':
			return { id: 49 }
		default:
			return undefined
	}
}

/**
 * The Excel code a format is shown with: a custom format's own code, a kind's code (`#,##0.00`,
 * `0.0%`), or undefined for automatic. The custom format editor starts from it.
 */
export function numberFormatCode(format: NumberFormat | undefined): string | undefined {
	const written = writeNumberFormat(format)
	if (!written) return format?.kind === 'custom' && typeof format.code === 'string' ? format.code : undefined
	return 'code' in written ? written.code : builtinCodes[written.id]
}

/** The section of a format code for positive numbers (codes may have up to four, split by `;` outside quotes). */
function firstSection(code: string): string {
	let quoted = false
	for (let i = 0; i < code.length; i++) {
		const ch = code[i]
		if (ch === '"') quoted = !quoted
		else if (ch === '\\') i++
		else if (ch === ';' && !quoted) return code.slice(0, i)
	}
	return code
}

/** Digit placeholders after the decimal point. */
function decimalsIn(plain: string): number {
	const dot = plain.indexOf('.')
	if (dot === -1) return 0
	return (/^[0#?]+/.exec(plain.slice(dot + 1))?.[0] ?? '').length
}

/** The ISO code of a currency named in a format code (`[$€-x]`, `[$DKK]`, `"$"#,##0`), or undefined. */
function currencyIn(section: string, brackets: readonly string[]): string | undefined {
	for (const bracket of brackets) {
		const match = /^\$([^-]*)(?:-([0-9a-f]+))?$/i.exec(bracket)
		if (!match) continue
		const symbol = match[1].trim()
		if (/^[A-Z]{3}$/.test(symbol)) return symbol
		if (symbolCurrencies[symbol]) return symbolCurrencies[symbol]
		const byLocale = match[2] && localeCurrencies[match[2].toLowerCase()]
		if (byLocale) return byLocale
	}
	const quoted = [...section.matchAll(/"([^"]*)"/g)].map((m) => m[1].trim())
	for (const text of [...quoted, section.replace(/"[^"]*"|\[[^\]]*\]/g, '')]) {
		for (const [symbol, iso] of Object.entries(symbolCurrencies)) if (text.includes(symbol)) return iso
	}
	return undefined
}

// ─── Colours ──────────────────────────────────────────────────────────────────────────────

/** The hex each named text colour is written as: Obsidian's default light theme. `default` is no colour. */
const textHex: Record<string, string> = {
	muted: '#5c5c5c',
	accent: '#8a5cf5',
	red: '#e93147',
	orange: '#ec7500',
	yellow: '#e0ac00',
	green: '#08b94e',
	cyan: '#00bfbc',
	blue: '#086ddd',
	purple: '#7852ee',
	pink: '#d53984'
}

/** The hex each named fill is written as: the 22 % tint over white the grid draws, and Obsidian's secondary background for `default`. */
const fillHex: Record<string, string> = {
	default: '#f6f6f6',
	...Object.fromEntries(Object.entries(textHex).map(([name, hex]) => [name, mix(hex, '#ffffff', 0.22)]))
}

/** What a colour is for: text and lines, or a cell's background. */
export type ColorUse = 'text' | 'fill'

/**
 * The `#rrggbb` to write for one of our colours, or undefined for none (`default` text, an unknown
 * name).
 */
export function colorToHex(color: ColorName | undefined, use: ColorUse): string | undefined {
	if (!color) return undefined
	// Excel's cell colours have no transparency: a faded colour (`red/50`) is written as it looks over white.
	const { base, alpha } = parseColor(color)
	const solid = solidHex(base, use) ?? (alpha < 100 && base === 'default' && use === 'text' ? '#000000' : undefined)
	return solid && alpha < 100 ? mix(solid, '#ffffff', alpha / 100) : solid
}

/** The `#rrggbb` of a fully opaque colour (see `colorToHex`). */
function solidHex(color: string, use: ColorUse): string | undefined {
	if (color === 'none') return undefined
	if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase()
	if (/^#[0-9a-f]{3}$/i.test(color)) return `#${[...color.slice(1)].map((ch) => ch + ch).join('')}`.toLowerCase()
	return (use === 'fill' ? fillHex : textHex)[color]
}

/** Our colour for a `#rrggbb` read from a file: the theme name it was written for, else the hex. */
export function hexToColor(hex: string, use: ColorUse): ColorName {
	// (A see-through colour from `readColor`, `#rrggbb/NN`, keeps its opacity on the theme name.)
	const { base, alpha } = parseColor(hex.toLowerCase())
	const table = use === 'fill' ? fillHex : textHex
	return withAlpha(Object.keys(table).find((name) => table[name] === base) ?? base, alpha)
}

/** A workbook's colours: its theme's twelve, and the indexed palette (its own when it overrides Excel's). */
export interface ExcelPalette {
	/** Theme colours in Excel's index order: lt1, dk1, lt2, dk2, accent1–6, hlink, folHlink. */
	theme: string[]
	/** The 64 legacy indexed colours. */
	indexed: string[]
}

/** Office's default theme (2013 and later), in Excel's index order. */
const officeTheme = ['#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47', '#0563c1', '#954f72']

/** Excel's legacy palette of 64 indexed colours: eight repeated, then the 56 format codes' `[ColorN]` use. */
const defaultIndexed = [...excelColorPalette.slice(0, 8), ...excelColorPalette]

/**
 * A workbook's palette from its theme part and the `<colors>` of its styles part, falling back to
 * Office's defaults for whatever they don't say.
 */
export function readPalette(theme: XmlElement | undefined, styles: XmlElement | undefined): ExcelPalette {
	const scheme = child(child(theme, 'themeElements'), 'clrScheme')
	const named = new Map<string, string>()
	for (const node of scheme?.children ?? []) {
		if (typeof node === 'string') continue
		const srgb = child(node, 'srgbClr')
		const sys = child(node, 'sysClr')
		const hex = attr(srgb, 'val') ?? attr(sys, 'lastClr')
		if (hex && /^[0-9a-f]{6}$/i.test(hex)) named.set(node.name, `#${hex.toLowerCase()}`)
	}
	// Excel swaps light and dark: index 0 is lt1, 1 is dk1, 2 is lt2, 3 is dk2.
	const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink']
	const themeColors = order.map((name, i) => named.get(name) ?? officeTheme[i])

	const custom = children(child(child(styles, 'colors'), 'indexedColors'), 'rgbColor').map((c) => argbToHex(attr(c, 'rgb')))
	const indexed = defaultIndexed.map((hex, i) => custom[i] ?? hex)
	return { theme: themeColors, indexed }
}

/**
 * The `#rrggbb` of an Excel colour element (`<color rgb|theme|indexed [tint]/>`), with `/NN` when its
 * `rgb`'s alpha makes it see-through (see `argbAlpha`), or undefined for automatic and anything it
 * can't resolve.
 */
export function readColor(element: XmlElement | undefined, palette: ExcelPalette): string | undefined {
	if (!element || attr(element, 'auto') === '1') return undefined
	let hex: string | undefined
	const rgb = attr(element, 'rgb')
	const theme = attr(element, 'theme')
	const indexed = attr(element, 'indexed')
	if (rgb) hex = argbToHex(rgb)
	else if (theme !== undefined) hex = palette.theme[Number(theme)]
	else if (indexed !== undefined) {
		const index = Number(indexed)
		// 64 and 65 are the system's text and window colours.
		hex = index === 64 ? '#000000' : index === 65 ? '#ffffff' : palette.indexed[index]
	}
	if (!hex) return undefined
	const tint = Number(attr(element, 'tint') ?? 0)
	return withAlpha(tint ? applyTint(hex, tint) : hex, rgb ? argbAlpha(rgb) : 100)
}

/** `FFRRGGBB` (or `RRGGBB`) → `#rrggbb`, its alpha left out; undefined for anything else. */
function argbToHex(argb: string | undefined): string | undefined {
	if (!argb) return undefined
	const digits = argb.length === 8 ? argb.slice(2) : argb
	return /^[0-9a-f]{6}$/i.test(digits) ? `#${digits.toLowerCase()}` : undefined
}

/**
 * The opacity in percent of an `AARRGGBB` colour's alpha, to the nearest whole percent (`80` → 50).
 * → GOTCHA: an alpha of `00` is read as SOLID, not invisible: Excel ignores the alpha and draws such
 *   colours solid, and common writers (openpyxl among them) put `00` before every colour they write.
 */
function argbAlpha(argb: string): number {
	if (!/^[0-9a-f]{8}$/i.test(argb)) return 100
	const alpha = Number.parseInt(argb.slice(0, 2), 16)
	return alpha === 0 ? 100 : Math.round((alpha / 255) * 100)
}

/**
 * Excel's tint: lightens (tint > 0) or darkens (tint < 0) a colour's HSL lightness, as ECMA-376
 * describes (§18.8.19).
 */
function applyTint(hex: string, tint: number): string {
	const [h, s, l] = rgbToHsl(hex)
	const lightness = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint
	return hslToHex(h, s, Math.min(1, Math.max(0, lightness)))
}

/** `#rrggbb` → [hue 0–1, saturation 0–1, lightness 0–1]. */
function rgbToHsl(hex: string): [number, number, number] {
	const [r, g, b] = channels(hex).map((c) => c / 255)
	const max = Math.max(r, g, b)
	const min = Math.min(r, g, b)
	const l = (max + min) / 2
	if (max === min) return [0, 0, l]
	const d = max - min
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
	const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
	return [h / 6, s, l]
}

/** Hue, saturation and lightness (each 0–1) → `#rrggbb`. */
function hslToHex(h: number, s: number, l: number): string {
	if (s === 0) return toHex([l, l, l].map((c) => c * 255))
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s
	const p = 2 * l - q
	const hue = (t: number) => {
		const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t
		if (x < 1 / 6) return p + (q - p) * 6 * x
		if (x < 1 / 2) return q
		if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
		return p
	}
	return toHex([hue(h + 1 / 3), hue(h), hue(h - 1 / 3)].map((c) => c * 255))
}

/** `amount` of `color` over `base`, per channel. */
function mix(color: string, base: string, amount: number): string {
	const a = channels(color)
	const b = channels(base)
	return toHex(a.map((c, i) => c * amount + b[i] * (1 - amount)))
}

/** `#rrggbb` → its three channels, 0–255. */
function channels(hex: string): number[] {
	return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}

/** Three channels (0–255, rounded here) → `#rrggbb`. */
function toHex(rgb: number[]): string {
	return `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`
}

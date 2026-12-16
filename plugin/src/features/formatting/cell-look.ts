/*
	──────────────────────────────
	   A table cell's look, as written in the formatting section
	──────────────────────────────
	A cell of a Markdown table styled like a spreadsheet's has its content wrapped in a mark like any styled
	text (`| <o-5>1234.5</o-5> |`), and the mark's rule says how the whole cell looks:

		o-5: fill yellow; border bottom thick red; align right; valign top; number "#,##0.00 kr"; merge 2x3

	Pure: no Obsidian or CodeMirror APIs. `marks.ts` reads and writes these parts through `readCellPart` and
	`cellStyleParts`, as it does the image bar's; `cell-render.ts` draws them.

	→ KEY: every part is optional and acts on the cell around the mark (the `<td>`), not on the words: a mark
	  outside a table draws no cell look. Text colour, underline and the rest stay the mark's own parts.
	→ KEY: the cell keeps the value as typed (`1234.5`) and `number` only changes what Oxidian shows, so
	  other Markdown apps show the plain number. A merge keeps the cells it covers in the table, empty.
	→ GOTCHA: a number format can hold `;` (one section per sign), so it is quoted, and the section splits
	  rules at `;` outside quotes only (`splitRuleParts`). A code holding `-->` or a line break can't be
	  written at all: it would end the section's HTML comment.
*/
import { fullHex, isColor, parseColor } from '../../shared/colors'

/** A border line, from thinnest; the same lines a spreadsheet's border picker offers. */
export const borderLines = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'] as const
export type BorderLine = (typeof borderLines)[number]

/** One side of a cell's border. */
export interface CellBorder {
	line: BorderLine
	/** A colour as the spreadsheets write it (a theme name or `#hex`, optionally `/NN` opacity); missing: the text colour. */
	color?: string
}

export const borderSides = ['top', 'right', 'bottom', 'left'] as const
export type BorderSideName = (typeof borderSides)[number]

/** How a table cell looks; an empty object is a cell as Obsidian draws it. */
export interface CellLook {
	/** The cell's background, as `CellBorder.color`. Theme colours are a light tint, as in a sheet. */
	fill?: string
	border?: Partial<Record<BorderSideName, CellBorder>>
	align?: 'left' | 'center' | 'right'
	valign?: 'top' | 'middle' | 'bottom'
	/** An Excel number format code (`#,##0.00`, `0%`, `0.0;[Red]-0.0`) the cell's number is shown with. */
	number?: string
	/** The cell spans this many columns and rows (each at least 1, not both 1). */
	merge?: { cols: number; rows: number }
}

/** What a rule can say about table cells. */
export interface CellStyleFields {
	/** Set when the rule has any cell part. */
	cell?: CellLook
}

/** The largest merge read, so a typo can't make a cell span thousands of others. */
const maxSpan = 1000

/**
 * Splits a rule's text into its parts at `;`, except inside double quotes (where `\"` and `\\` are a quote
 * and a backslash). The parts are trimmed; empty ones are left out.
 * @example splitRuleParts('fill red; number "0;-0"') // ['fill red', 'number "0;-0"']
 */
export function splitRuleParts(text: string): string[] {
	const parts: string[] = []
	let current = ''
	let quoted = false
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (quoted && ch === '\\' && i + 1 < text.length) {
			current += ch + text[++i]
			continue
		}
		if (ch === '"') quoted = !quoted
		if (ch === ';' && !quoted) {
			parts.push(current)
			current = ''
			continue
		}
		current += ch
	}
	parts.push(current)
	// (A quote never closed is a typo, not a quoted code: the text splits at every `;`, as before quotes.)
	const split = quoted ? text.split(';') : parts
	return split.map((p) => p.trim()).filter(Boolean)
}

/** A quoted string's text (`"a\"b"` → `a"b`), or null when `arg` isn't one quoted string. */
function unquote(arg: string): string | null {
	const m = /^"((?:[^"\\]|\\.)*)"$/.exec(arg)
	return m ? m[1].replace(/\\(.)/g, '$1') : null
}

/** A text as a quoted string the rule can hold. */
const quote = (text: string) => `"${text.replace(/[\\"]/g, '\\$&')}"`

/** Whether a number format code can be written into the section (see the GOTCHA above). */
export const writableCode = (code: string) => code.length > 0 && !code.includes('-->') && !/[\r\n]/.test(code)

/** A colour a cell part accepts: a theme name or `#hex`, optionally with `/NN` opacity; never `none`. */
const cellColor = (word: string) => (word !== 'none' && isColor(word) ? word : null)

/**
 * Reads one part of a rule into `style` when it's a cell part.
 * @param key - The part's first word, in lower case.
 * @param arg - The rest of the part, trimmed (a quoted number code exactly as written).
 * @returns Whether it was a cell part (when false, `style` is untouched).
 */
export function readCellPart(style: CellStyleFields, key: string, arg: string): boolean {
	const look = () => (style.cell ??= {})
	const words = arg.toLowerCase().split(/\s+/).filter(Boolean)
	switch (key) {
		case 'fill': {
			const color = words.length === 1 ? cellColor(words[0]) : null
			if (!color) return false
			look().fill = color
			return true
		}
		case 'border': {
			const [side, line, color, ...extra] = words
			const sides = side === 'all' ? borderSides : (borderSides as readonly string[]).includes(side) ? [side as BorderSideName] : null
			if (!sides || !(borderLines as readonly string[]).includes(line) || extra.length) return false
			const parsed = color === undefined ? undefined : cellColor(color)
			if (parsed === null) return false
			const border: CellBorder = parsed ? { line: line as BorderLine, color: parsed } : { line: line as BorderLine }
			const target = (look().border ??= {})
			for (const s of sides) target[s] = border
			return true
		}
		case 'align': {
			const value = words.length === 1 ? (words[0] === 'centre' ? 'center' : words[0]) : ''
			if (value !== 'left' && value !== 'center' && value !== 'right') return false
			look().align = value
			return true
		}
		case 'valign': {
			const value = words.length === 1 ? words[0] : ''
			if (value !== 'top' && value !== 'middle' && value !== 'bottom') return false
			look().valign = value
			return true
		}
		case 'number': {
			const code = unquote(arg)
			if (code === null || !writableCode(code)) return false
			look().number = code
			return true
		}
		case 'merge': {
			const m = words.length === 1 ? /^(\d{1,4})[x×](\d{1,4})$/.exec(words[0]) : null
			const cols = m ? Number(m[1]) : 0
			const rows = m ? Number(m[2]) : 0
			if (cols < 1 || rows < 1 || cols > maxSpan || rows > maxSpan || (cols === 1 && rows === 1)) return false
			look().merge = { cols, rows }
			return true
		}
	}
	return false
}

/** A border side as a part's tail: `thick red`. */
const borderText = (b: CellBorder) => (b.color ? `${b.line} ${b.color}` : b.line)

/** A style's cell parts as written in a rule, in a fixed order (`border all` when the four sides agree). */
export function cellStyleParts(style: CellStyleFields): string[] {
	const look = style.cell
	if (!look) return []
	const parts: string[] = []
	if (look.fill) parts.push(`fill ${look.fill}`)
	if (look.border) {
		const sides = borderSides.map((s) => look.border![s])
		const first = sides[0]
		if (first && sides.every((b) => b && borderText(b) === borderText(first))) parts.push(`border all ${borderText(first)}`)
		else borderSides.forEach((s, i) => sides[i] && parts.push(`border ${s} ${borderText(sides[i]!)}`))
	}
	if (look.align) parts.push(`align ${look.align}`)
	if (look.valign) parts.push(`valign ${look.valign}`)
	if (look.number && writableCode(look.number)) parts.push(`number ${quote(look.number)}`)
	if (look.merge) parts.push(`merge ${look.merge.cols}x${look.merge.rows}`)
	return parts
}

/** Whether a cell look draws anything (an empty `cell` is left out of a style). */
export const hasCellLook = (look: CellLook | undefined): look is CellLook => !!look && Object.keys(look).length > 0

/**
 * The text colour that reads on a `#hex` fill: black on a light one, white on a dark one. Undefined for a
 * theme colour (drawn as a light tint the theme's own text reads on) and a fill under half opacity.
 *
 * → A spreadsheet's fills are picked for its black text, so in a dark theme a pasted pale fill under the
 *   theme's light text can't be read; the cell's own text colour (a mark's colour) still wins.
 */
export function textOnFill(fill: string): string | undefined {
	const { base, alpha } = parseColor(fill)
	// (The short form too: `#f80` is `#ff8800`.)
	const hex = fullHex(base)
	if (!hex || alpha < 50) return undefined
	// Relative luminance (WCAG): each channel made linear, weighted by how bright it looks.
	const linear = (at: number) => {
		const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
	}
	const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
	// (Where black and white text contrast equally: (L + 0.05) * (L + 0.05) = 1.05 * 0.05.)
	return luminance > 0.179 ? '#000000' : '#ffffff'
}

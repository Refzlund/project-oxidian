/*
	──────────────────────────────
	   Spreadsheet cells as a styled Markdown table
	──────────────────────────────
	Cells copied from Google Sheets, Excel, LibreOffice or an Oxidian sheet arrive as an HTML table. Pasted
	into a note they become a Markdown table whose styled cells are wrapped in marks, each mark's rule
	holding the cell's look (`cell-look.ts`), so the table looks as it did in the spreadsheet. Pure apart from
	`DOMParser`, which can be passed in.

	→ KEY: what Markdown has stays Markdown: bold, italic and strikethrough are written around the text, and
	  a column whose cells all line up the same way gets its alignment in the table's alignment row. Only the
	  rest goes into rules.
	→ KEY: a number keeps its value as typed when the source says what it is (Sheets' `data-sheets-value`,
	  Excel's `x:num`, LibreOffice's `sdval`, an Oxidian sheet's `data-oxidian-cell`), with its format in the rule; otherwise, and
	  for dates and times (a date's value is a serial number other apps would show as `45000`), the cell
	  holds the text as shown.
	→ GOTCHA: Excel keeps a cell's look in its `<style>` block (`.xl65 { … }`), Sheets on the cell itself;
	  both are read, the cell's own winning. A `td { … }` rule is the sheet's gridlines and defaults, not a
	  look, so element rules are ignored.
	→ GOTCHA: sources write their defaults on every cell (black text, white fill, `vertical-align: bottom`).
	  Those are dropped: black text would stay black in a dark theme.
*/
import { escapeTableCell, escapeTextCell, parseColor as parseCssColor, parseHtmlTableCells, type HtmlParser, type PastedCell } from '../sheets/clipboard'
import { formatCodeShows } from '../sheets/format-code'
import type { CellStyle } from '../sheets/model'
import { formatCellDisplay } from '../sheets/number-format'
import { typedNumber } from './cell-render'
import { borderSides, writableCode, type BorderLine, type CellBorder, type CellLook } from './cell-look'
import type { TextStyle } from './extended'
import { anchorClose, anchorOpen, isThreadId } from './mark-tags'
import { parseStyleText, styleText } from './marks'

/** One cell of a pasted table. */
export interface TableCell {
	/** The cell's text: the value as typed (a number with `look.number`), or the text as shown. */
	text: string
	bold?: boolean
	italic?: boolean
	strike?: boolean
	/** Its text is words, never Markdown (a sheet's risky text from another note, `table-convert.ts`): written escaped as words. */
	asText?: boolean
	/** An Oxidian sheet's quote cell (`PastedCell.quote`): a note's paste holding one is Oxidian's own (`table-paste.ts`). */
	quote?: true
	/** Everything a mark's rule carries: text colour, underline and the cell's look. Absent: no mark. */
	style?: TextStyle
	/** Thread ids of comments on the cell, written as anchors around all of it (outside the mark), first outermost. */
	anchors?: string[]
}

/** A pasted table: rows of cells (the first the header row), every row as wide as the widest. */
export interface StyledTable {
	rows: TableCell[][]
	/** Each column's alignment, written in the alignment row. */
	align: ('left' | 'center' | 'right' | undefined)[]
}

/** Whether clipboard HTML is cells copied from a spreadsheet (not just any table, such as a web page's). */
export function isSpreadsheetHtml(html: string): boolean {
	if (!/<table[\s>]/i.test(html)) return false
	return /google-sheets-html-origin|data-sheets-value|urn:schemas-microsoft-com:office:excel|ProgId"?\s+content="?Excel|content="LibreOffice|data-oxidian-cell|data-oxidian-sheet/i.test(html)
}

/*
	──────────────────────────────
	   Reading the HTML
	──────────────────────────────
*/

/** An Oxidian sheet's own description of a copied cell (written on its `<td>` as `data-oxidian-cell`). */
interface OxidianCell {
	style?: CellStyle
	value?: number
	code?: string
}

/** Excel's names for its built-in number formats, as `mso-number-format` writes them. */
const namedFormats: Record<string, string | null> = {
	general: null,
	fixed: '0.00',
	standard: '#,##0.00',
	percent: '0.00%',
	scientific: '0.00E+00'
}

/**
 * Reads spreadsheet HTML into a styled table.
 * @param parser - What parses the HTML; the global `DOMParser` by default.
 * @returns The table, or null when the HTML holds none.
 */
export function readSpreadsheetTable(html: string, parser: HtmlParser = new DOMParser()): StyledTable | null {
	const texts = parseHtmlTableCells(html, parser)
	const doc = parser.parseFromString(html, 'text/html')
	const table = doc.querySelector('table')
	if (!texts || !table) return null
	// Only cells: HTML holding more than the table (an email or web page around it) is left to Obsidian.
	if (textOutside(doc.body, table).trim()) return null
	const classes = classRules(Array.from(doc.querySelectorAll('style'), (s) => s.textContent ?? '').join('\n'))

	const width = texts[0]?.length ?? 0
	const rows: TableCell[][] = texts.map((row) => row.map(() => ({ text: '' })))
	const covered = new Set<string>()
	// The same walk `parseHtmlTableCells` makes, so each element lands on the cell its text did.
	const trs = Array.from(table.querySelectorAll('tr')).filter((tr) => tr.closest('table') === table)
	trs.forEach((tr, r) => {
		let c = 0
		for (const el of Array.from(tr.children)) {
			if (el.tagName !== 'TD' && el.tagName !== 'TH') continue
			while (covered.has(`${r},${c}`)) c++
			const cols = span(el.getAttribute('colspan'), width - c)
			const spanRows = span(el.getAttribute('rowspan'), texts.length - r)
			for (let dr = 0; dr < spanRows; dr++) for (let dc = 0; dc < cols; dc++) covered.add(`${r + dr},${c + dc}`)
			if (rows[r]?.[c]) rows[r][c] = readCell(el, texts[r][c], declarationsOf(el, tr, classes), cols, spanRows)
			c += cols
		}
	})
	return withColumnAlignment(rows)
}

/** The text under `root` that isn't inside `table` (or a `<style>`/`<script>`). */
function textOutside(root: Element | null, table: Element): string {
	let text = ''
	for (const child of Array.from(root?.childNodes ?? [])) {
		if (child === table) continue
		if (child.nodeType === 3) text += child.textContent ?? ''
		else if (child.nodeType === 1 && !['STYLE', 'SCRIPT'].includes((child as Element).tagName)) text += textOutside(child as Element, table)
	}
	return text
}

/** A `colspan`/`rowspan` as a count from 1 up to `max` (the cells left in the table). */
function span(value: string | null, max: number): number {
	const n = Number.parseInt(value ?? '', 10)
	return Number.isFinite(n) && n > 1 ? Math.max(1, Math.min(n, max)) : 1
}

/** The look a cell's element gives, its text as read by the sheets' clipboard reader. */
function readCell(el: Element, pasted: PastedCell, css: Map<string, string>, cols: number, rows: number): TableCell {
	const own = oxidianCell(el)
	const look: CellLook = {}
	const style: TextStyle = {}
	const cell: TableCell = pasted.quote ? { text: pasted.text, quote: true } : { text: pasted.text }

	// Text: emphasis and colour.
	const weight = css.get('font-weight')
	if (own?.style?.bold ?? (pasted.style?.bold || (weight !== undefined && /^(bold|bolder|[6-9]00)$/.test(weight)))) cell.bold = true
	if (own?.style?.italic ?? (pasted.style?.italic || css.get('font-style') === 'italic')) cell.italic = true
	const decoration = css.get('text-decoration-line') ?? css.get('text-decoration') ?? ''
	if (own?.style?.strike ?? (pasted.style?.strike || decoration.includes('line-through'))) cell.strike = true
	if (own?.style?.underline ?? (pasted.style?.underline || decoration.includes('underline'))) style.underline = 'underline'
	const color = own?.style?.color ?? pasted.style?.color ?? inkColor(css.get('color'))
	if (color) style.color = color

	// The cell: fill, borders, alignment.
	const fill = own?.style?.fill ?? pasted.style?.fill ?? fillColor(css.get('background-color') ?? css.get('background') ?? el.getAttribute('bgcolor'))
	if (fill && fill !== 'none') look.fill = fill
	const border = own?.style?.border ? fromSheetBorders(own.style.border) : bordersOf(css)
	if (border) look.border = border
	const align = own?.style?.align ?? alignOf(css.get('text-align') ?? el.getAttribute('align'))
	if (align) look.align = align
	const valign = own?.style?.valign ?? (css.get('vertical-align') ?? el.getAttribute('valign') ?? '').toLowerCase()
	if (valign === 'top' || valign === 'middle') look.valign = valign
	// (Excel writes `colspan` with `mso-ignore: colspan` for text spilling over empty cells: no merge.)
	const ignored = css.get('mso-ignore') ?? ''
	const mergedCols = ignored.includes('colspan') ? 1 : cols
	const mergedRows = ignored.includes('rowspan') ? 1 : rows
	if (mergedCols > 1 || mergedRows > 1) look.merge = { cols: mergedCols, rows: mergedRows }

	// The number.
	const number = numberOf(el, own, css, pasted.text)
	if (number) {
		cell.text = number.text
		if (number.code) look.number = number.code
	}
	// (Numbers line up on the right in a spreadsheet unless told otherwise; `00123` stored as text doesn't.)
	if (!look.align && (number?.numeric || (!storedAsText(el) && typedNumber(pasted.text) !== null))) look.align = 'right'

	if (Object.keys(look).length) style.cell = look
	const checked = checkedStyle(style)
	if (checked) cell.style = checked
	return cell
}

/**
 * A style as the section would read it back: written as a rule and read again, so only parts the rule reader
 * accepts are kept. Clipboard HTML is anyone's (a web page can carry `data-oxidian-cell` too), and a colour
 * holding `-->` or a line break would otherwise end the section's comment early. Undefined when nothing is left.
 */
export function checkedStyle(style: TextStyle): TextStyle | undefined {
	const { style: read } = parseStyleText(styleText(style))
	return Object.keys(read).length ? read : undefined
}

/** Whether the source says a cell holds text, even text that looks like a number (Sheets' type 2, Excel's `x:str`). */
function storedAsText(el: Element): boolean {
	return readJson(el.getAttribute('data-sheets-value'))?.['1'] === 2 || el.hasAttribute('x:str')
}

/** A cell's `data-oxidian-cell`, when it has one that reads. */
function oxidianCell(el: Element): OxidianCell | null {
	const raw = el.getAttribute('data-oxidian-cell')
	if (!raw) return null
	try {
		const parsed: unknown = JSON.parse(raw)
		return parsed && typeof parsed === 'object' ? (parsed as OxidianCell) : null
	} catch (error) {
		// Recovered: the cell is read from its HTML alone, as any other source's.
		console.warn('[Oxidian] Formatting: a copied cell’s data-oxidian-cell didn’t read as JSON.', error)
		return null
	}
}

/**
 * A cell's number: its value as typed and its format code, when the source says both; the text as shown
 * (and no code) for a date or time, or a code that can't be written. Null when the source says nothing.
 */
function numberOf(el: Element, own: OxidianCell | null, css: Map<string, string>, shown: string): { text: string; code?: string; numeric: boolean } | null {
	let value: number | undefined
	let code: string | undefined
	if (own && typeof own.value === 'number') {
		value = own.value
		code = typeof own.code === 'string' ? own.code : undefined
	} else if (el.hasAttribute('data-sheets-value')) {
		const sheetsValue = readJson(el.getAttribute('data-sheets-value'))
		if (sheetsValue?.['1'] === 3 && typeof sheetsValue['3'] === 'number') value = sheetsValue['3']
		const format = readJson(el.getAttribute('data-sheets-numberformat'))
		if (typeof format?.['2'] === 'string') code = format['2']
	} else if (el.hasAttribute('sdval')) {
		// LibreOffice: `sdnum="1033;0;#,##0.00"` is a language, a format number and the code.
		value = typedNumber(el.getAttribute('sdval') ?? '') ?? undefined
		code = (el.getAttribute('sdnum') ?? '').split(';').slice(2).join(';') || undefined
	} else if (el.hasAttribute('x:num')) {
		const raw = el.getAttribute('x:num')
		value = typedNumber(raw || shown) ?? undefined
		code = excelCode(css.get('mso-number-format'))
	}
	if (value === undefined || !Number.isFinite(value)) return null

	const shows = code ? formatCodeShows(code) : null
	if (shows === 'date' || shows === 'time' || shows === 'elapsed') return { text: shown, numeric: true }
	// (`toPrecision(15)` drops float noise a spreadsheet never shows: 0.1 + 0.2 is 0.3.)
	const typed = String(Number(value.toPrecision(15)))
	if (!code || !writableCode(code)) return { text: shown, numeric: true }
	// A code that shows the number as typed anyway is left out.
	if (formatCellDisplay(value, { kind: 'custom', code }).text === typed) return { text: typed, numeric: true }
	return { text: typed, code, numeric: true }
}

/** A JSON attribute (Sheets' `data-sheets-…`) as an object, or null. */
function readJson(raw: string | null): Record<string, unknown> | null {
	if (!raw) return null
	try {
		const parsed: unknown = JSON.parse(raw)
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
	} catch {
		// Recovered: the attribute is Sheets' own, and without it the cell keeps the text as shown.
		return null
	}
}

/** Excel's `mso-number-format` as a format code: unquoted and unescaped, named formats looked up; undefined for General. */
export function excelCode(value: string | undefined): string | undefined {
	if (!value) return undefined
	const unquoted = value.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1')
	const named = namedFormats[unquoted.toLowerCase()]
	if (named !== undefined) return named ?? undefined
	// (Its other names are dates and times, shown as text anyway.)
	if (/^(short|medium|long) (date|time)$/i.test(unquoted)) return 'yyyy-mm-dd'
	return unquoted.replace(/\\(.)/g, '$1')
}

/** A text colour, unless it's the default black. */
function inkColor(value: string | undefined): string | undefined {
	const color = cssColor(value)
	return color && color !== '#000000' ? color : undefined
}

/** A fill colour, unless it's the default white. */
function fillColor(value: string | null | undefined): string | undefined {
	const color = cssColor(value ?? undefined)
	return color && color !== '#ffffff' ? color : undefined
}

/** A CSS colour as `#rrggbb` (Excel's `windowtext` and `auto` are black); undefined for anything else. */
function cssColor(value: string | undefined): string | undefined {
	if (!value) return undefined
	const word = cssWords(value).find((w) => w !== 'none') ?? ''
	if (word === 'windowtext' || word === 'auto') return '#000000'
	return parseCssColor(word) ?? namedCss[word]
}

/** A CSS value's words, in lower case; `rgb(0, 0, 255)` is one word, spaces and all. */
const cssWords = (value: string): string[] => [...(value.trim().toLowerCase().match(/rgba?\([^)]*\)|\S+/g) ?? [])]

/** The CSS colour names Excel writes. */
const namedCss: Record<string, string> = { red: '#ff0000', yellow: '#ffff00', blue: '#0000ff', green: '#008000', lime: '#00ff00', silver: '#c0c0c0', gray: '#808080', navy: '#000080', teal: '#008080', purple: '#800080', maroon: '#800000', olive: '#808000', aqua: '#00ffff', fuchsia: '#ff00ff', orange: '#ffa500' }

/** `text-align` / `align` as a cell alignment. */
function alignOf(value: string | null | undefined): CellLook['align'] {
	const v = value?.trim().toLowerCase()
	if (v === 'center' || v === 'centre') return 'center'
	if (v === 'right' || v === 'left') return v
	return undefined
}

/** An Oxidian sheet's borders as a cell look's. */
function fromSheetBorders(border: NonNullable<CellStyle['border']>): CellLook['border'] {
	const out: NonNullable<CellLook['border']> = {}
	for (const side of borderSides) {
		const b = border[side]
		if (b) out[side] = b.color ? { line: b.style, color: b.color } : { line: b.style }
	}
	return Object.keys(out).length ? out : undefined
}

/** The borders a cell's CSS draws (`border`, `border-<side>`), or undefined for none. */
function bordersOf(css: Map<string, string>): CellLook['border'] {
	const out: NonNullable<CellLook['border']> = {}
	const all = css.get('border')
	for (const side of borderSides) {
		const value = css.get(`border-${side}`) ?? all
		const border = value ? readBorder(value) : null
		if (border) out[side] = border
	}
	return Object.keys(out).length ? out : undefined
}

/**
 * One border side's CSS (`1px solid #000000`, `.5pt solid windowtext`, `2.0pt double black`) as a line and
 * colour; null for none, a see-through line or one of width 0. Black is the default line colour, so it's left out.
 */
export function readBorder(value: string): CellBorder | null {
	const words = cssWords(value)
	if (words.includes('none') || words.includes('hidden')) return null
	let px = 1
	let kind = 'solid'
	let color: string | undefined
	for (const w of words) {
		const size = /^(\d*\.?\d+)(px|pt)$/.exec(w)
		if (size) px = Number(size[1]) * (size[2] === 'pt' ? 4 / 3 : 1)
		else if (['solid', 'dashed', 'dotted', 'double', 'hairline'].includes(w)) kind = w
		else if (w === 'thin') px = 1
		else if (w === 'medium') px = 2
		else if (w === 'thick') px = 3
		else if (w === 'transparent') return null
		else color = cssColor(w) ?? color
	}
	if (!(px > 0)) return null
	const line: BorderLine = kind === 'dashed' || kind === 'dotted' || kind === 'double' ? kind : px < 1.5 ? 'thin' : px < 2.5 ? 'medium' : 'thick'
	return color && color !== '#000000' ? { line, color } : { line }
}

/*
	──────────────────────────────
	   CSS
	──────────────────────────────
*/

/** A cell's CSS: its classes' rules (Excel), then its row's and its own inline style, the later winning. */
function declarationsOf(el: Element, tr: Element, classes: Map<string, Map<string, string>>): Map<string, string> {
	const css = new Map<string, string>()
	for (const name of (el.getAttribute('class') ?? '').split(/\s+/)) for (const [k, v] of classes.get(name) ?? []) css.set(k, v)
	for (const [k, v] of declarations(tr.getAttribute('style') ?? '')) if (k !== 'height') css.set(k, v)
	for (const [k, v] of declarations(el.getAttribute('style') ?? '')) css.set(k, v)
	return css
}

/** The `.class { … }` rules of a style sheet's text, by class name (element rules are left out: see above). */
export function classRules(text: string): Map<string, Map<string, string>> {
	const rules = new Map<string, Map<string, string>>()
	const withoutComments = text.replace(/<!--|-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
	for (const m of withoutComments.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
		const body = declarations(m[2])
		for (const selector of m[1].split(',')) {
			const name = /^\s*(?:td|th)?\.([\w-]+)\s*$/.exec(selector)?.[1]
			if (!name) continue
			const merged = rules.get(name) ?? new Map<string, string>()
			for (const [k, v] of body) merged.set(k, v)
			rules.set(name, merged)
		}
	}
	return rules
}

/**
 * CSS declarations (`a: b; c: "d;e"`) as lower-case property → value, `;` inside quotes kept (Excel's number
 * formats hold them). Values keep their case: a number format's `[Red]` and `"kr"` are case-sensitive.
 */
export function declarations(text: string): Map<string, string> {
	const out = new Map<string, string>()
	let current = ''
	let quote: string | null = null
	const flush = () => {
		const colon = current.indexOf(':')
		if (colon > 0) {
			const value = current.slice(colon + 1).replace(/!important/i, '').trim()
			if (value) out.set(current.slice(0, colon).trim().toLowerCase(), value)
		}
		current = ''
	}
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]
		if (ch === '\\' && i + 1 < text.length) {
			current += ch + text[++i]
			continue
		}
		if (quote ? ch === quote : ch === '"' || ch === "'") quote = quote ? null : ch
		if (ch === ';' && !quote) flush()
		else current += ch
	}
	flush()
	return out
}

/*
	──────────────────────────────
	   Writing the table
	──────────────────────────────
*/

/**
 * Moves alignment that a whole column shares into the alignment row: a column whose body cells all line up
 * the same way (left being the default) gets it there, and only cells lining up differently (the header
 * cell, say) keep their own.
 */
export function withColumnAlignment(rows: TableCell[][]): StyledTable {
	const width = rows[0]?.length ?? 0
	const effective = (cell: TableCell) => cell.style?.cell?.align ?? 'left'
	const covered = coveredCells(rows)
	const align: StyledTable['align'] = []
	for (let c = 0; c < width; c++) {
		const open = rows.slice(1).filter((row, i) => !covered.has(`${i + 1},${c}`))
		const filled = open.filter((row) => row[c].text !== '').map((row) => effective(row[c]))
		// A column with nothing in its body lines up as its empty cells say, else as its header does (a table of
		// only a header keeps its alignment row).
		const emptyAligned = open.map((row) => row[c].style?.cell?.align).filter((a) => a !== undefined)
		const head0 = rows[0]?.[c]
		const body = filled.length ? filled : emptyAligned.length ? emptyAligned : head0 && !covered.has(`0,${c}`) ? [effective(head0)] : []
		const shared = body.length && body.every((a) => a === body[0]) ? body[0] : undefined
		align.push(shared === 'left' ? undefined : shared)
		const head = rows[0]?.[c]
		const headAlign = head ? effective(head) : 'left'
		rows.forEach((row) => {
			const look = row[c].style?.cell
			if (!look?.align) return
			if (look.align === (align[c] ?? 'left')) delete look.align
		})
		// A header over a right- or centre-aligned column keeps lining up as it did.
		if (head && align[c] && headAlign === 'left' && !covered.has(`0,${c}`) && head.text) {
			head.style ??= {}
			head.style.cell ??= {}
			head.style.cell.align = 'left'
		}
	}
	for (const row of rows) for (const cell of row) tidy(cell)
	return { rows, align }
}

/** The cells (`row,col`) a merge covers, not counting the merged cell itself. */
function coveredCells(rows: readonly TableCell[][]): Set<string> {
	const covered = new Set<string>()
	rows.forEach((row, r) =>
		row.forEach((cell, c) => {
			const merge = cell.style?.cell?.merge
			if (!merge) return
			for (let dr = 0; dr < merge.rows; dr++) for (let dc = 0; dc < merge.cols; dc++) if (dr || dc) covered.add(`${r + dr},${c + dc}`)
		})
	)
	return covered
}

/** Drops a cell's empty look and style, so a cell that ends up plain gets no mark. */
function tidy(cell: TableCell) {
	if (cell.style?.cell && !Object.keys(cell.style.cell).length) delete cell.style.cell
	if (cell.style && !Object.keys(cell.style).length) delete cell.style
}

/**
 * A cell's text as a table cell: escaped (a literal `<o-1>` or `<oc-…>` too, so it can't become a mark or a
 * comment anchor; words that are never Markdown as words, `escapeTextCell`, which escapes every `<` before a letter), with
 * its emphasis.
 */
function cellMarkdown(cell: TableCell): string {
	const text = cell.asText ? escapeTextCell(cell.text) : escapeTableCell(cell.text).replace(/<(?=\/?oc?-[a-z0-9])/g, '\\<')
	if (!text.trim()) return ''
	const stars = (cell.bold ? '**' : '') + (cell.italic ? '*' : '')
	const tilde = cell.strike ? '~~' : ''
	return `${tilde}${stars}${text}${[...stars].reverse().join('')}${tilde}`
}

const alignmentMarkers = { left: ':--', center: ':-:', right: '--:' } as const

/**
 * The table as Markdown, each styled cell wrapped in the mark `markersFor` gives its style, and each commented
 * cell in its comment anchors (outside the mark). Anchors need no rule, so they're written whatever
 * `markersFor` does; an id that isn't a thread id's shape is left out.
 * @param markersFor - A style's opening and closing tags (`StyleWriter.markersFor`), which also records the rule.
 */
export function styledTableMarkdown(table: StyledTable, markersFor: (style: TextStyle) => [string, string]): string {
	const cellText = (cell: TableCell) => {
		let text = cellMarkdown(cell)
		if (cell.style) {
			const [open, close] = markersFor(cell.style)
			text = `${open}${text}${close}`
		}
		for (const thread of [...(cell.anchors ?? [])].reverse()) if (isThreadId(thread)) text = `${anchorOpen(thread)}${text}${anchorClose(thread)}`
		return text
	}
	const line = (row: TableCell[]) => `| ${row.map(cellText).join(' | ')} |`
	const markers = `| ${table.align.map((a) => (a ? alignmentMarkers[a] : '---')).join(' | ')} |`
	const [head, ...body] = table.rows
	if (!head?.length) return ''
	return [line(head), markers, ...body.map(line)].join('\n')
}

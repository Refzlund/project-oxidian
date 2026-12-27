import { isTextItem, type PdfPage, type TextChar, type TextContent, type TextItem } from './pdfjs-types'

/*
	──────────────────────────────
	   Where each character sits
	──────────────────────────────
	PDF.js's text content gives a page's text as runs: a string, where the run starts and how wide it is. Where
	each CHARACTER of a run sits isn't in it, yet a selection, a highlight and the text layer all need it.
	Spreading a run's width evenly over its characters, or over a stand-in font's letters as PDF.js's text layer
	does, puts an `i` where a space is drawn as soon as the PDF's font isn't the stand-in. So characters are
	placed from the page's own drawing: PDF.js's operator list carries every glyph it draws with its width, and
	following the text state as PDF.js's canvas does (`showText` in its `canvas.js`) gives each glyph's place on
	the page. A run's characters are then matched to those glyphs, in order.

	Obsidian's own PDF.js (5.3.34 in Obsidian 1.15.1) hands each run's glyphs over with its text content when asked
	(`includeChars`, `TextItem.chars`): their boxes, worked out in its worker as it reads the text. That is the first
	source (`charsEdges`), and the page's drawing is read only with a PDF.js without it (`pdfjs-dist` in the tests):
	reading the drawing evaluates the whole page a second time, pictures decoded again included.

	→ KEY: a run's edges are distances along it from its start (user space units), one more than its characters:
	  character k runs from edge k to edge k + 1, in DRAWING order (a right-to-left run's string is reversed).
	→ KEY: a character with no glyph of its own (a space PDF.js puts in a gap) takes the gap around it.
	→ NOTE: a run whose characters can't all be matched to glyphs in order (vertical writing, text mixing
	  directions, glyphs whose text PDF.js changed beyond NFKC) gets no edges, and readers spread its width
	  evenly as before.
	→ NOTE: a run drawn at an angle to the page's axes gets no edges from glyph boxes (a turned box mixes a glyph's
	  advance with its height); it is spread evenly, as a run the drawing can't place is.
	→ GOTCHA: mirrors PDF.js 4.2–5.3's operator list. `setTextMatrix` comes as one array in 5.x and as six numbers
	  before; glyphs inside an annotation's appearance are skipped, as the text content has none of them.
*/

/** What the edges need from a font PDF.js loaded (its `page.commonObjs` entry). */
export interface GlyphFont {
	/** Glyph space to text space: [0.001, 0, 0, 0.001, 0, 0] for most fonts, anything for Type 3 ones. */
	fontMatrix?: ArrayLike<number>
	/** Vertical writing: glyphs advance down the page, which no edges follow. */
	vertical?: boolean
	/** A vertical font's metrics for glyphs without their own (`vmetric`). */
	defaultVMetrics?: number[]
	isType3Font?: boolean
}

/** One glyph PDF.js draws: its text, and where its advance starts and ends on the page (user space). */
export interface PlacedGlyph {
	text: string
	x0: number
	y0: number
	x1: number
	y1: number
}

/** A page's drawing as `getOperatorList` gives it. */
export interface Operators {
	fnArray: readonly number[]
	argsArray: readonly unknown[]
}

/** A glyph as the operator list carries it (PDF.js's `Glyph`, the parts used here). */
interface OpGlyph {
	unicode: string
	width: number
	isSpace?: boolean
	vmetric?: number[] | null
}

type Matrix = [number, number, number, number, number, number]

const identity: Matrix = [1, 0, 0, 1, 0, 0]
const defaultFontMatrix = [0.001, 0, 0, 0.001, 0, 0]

/** `first` then `second`, as PDF.js's `Util.transform` (a point is mapped by `second`, then by `first`). */
const multiply = (first: readonly number[], second: readonly number[]): Matrix => [
	first[0] * second[0] + first[2] * second[1],
	first[1] * second[0] + first[3] * second[1],
	first[0] * second[2] + first[2] * second[3],
	first[1] * second[2] + first[3] * second[3],
	first[0] * second[4] + first[2] * second[5] + first[4],
	first[1] * second[4] + first[3] * second[5] + first[5]
]

/** Six numbers given as one array (PDF.js 5) or as six arguments (4.x). */
const matrixArg = (args: readonly unknown[]): readonly number[] => (args.length === 1 ? (args[0] as readonly number[]) : (args as readonly number[]))

/** The text state PDF.js's canvas keeps with its graphics state (its `CanvasExtraState`, the text part). */
interface TextState {
	ctm: Matrix
	textMatrix: Matrix
	/** Where the next glyph goes, in the line's text space. */
	x: number
	y: number
	lineX: number
	lineY: number
	charSpacing: number
	wordSpacing: number
	/** `Tz` as a share (1 = 100%). */
	hScale: number
	/** PDF.js keeps the leading negated (`TL` 12 → -12). */
	leading: number
	rise: number
	size: number
	/** -1 for a negative font size: the glyphs are drawn mirrored. */
	direction: 1 | -1
	/** `Tr`: 3 is invisible text (which PDF.js doesn't move past in a Type 3 font, so neither does this). */
	renderingMode: number
	font: GlyphFont | null
}

const freshState = (): TextState => ({
	ctm: [...identity],
	textMatrix: [...identity],
	x: 0,
	y: 0,
	lineX: 0,
	lineY: 0,
	charSpacing: 0,
	wordSpacing: 0,
	hScale: 1,
	leading: 0,
	rise: 0,
	size: 0,
	direction: 1,
	renderingMode: 0,
	font: null
})

/** The fonts a page's drawing sets (`setFont`, and `Font` in a graphics state), by PDF.js's loaded names. */
export function fontNames(operators: Operators, OPS: Record<string, number>): Set<string> {
	const names = new Set<string>()
	for (let i = 0; i < operators.fnArray.length; i++) {
		const fn = operators.fnArray[i]
		const args = operators.argsArray[i] as unknown[]
		if (fn === OPS.setFont && typeof args?.[0] === 'string') names.add(args[0])
		if (fn !== OPS.setGState || !Array.isArray(args?.[0])) continue
		for (const [key, value] of args[0] as [string, unknown][]) if (key === 'Font' && Array.isArray(value) && typeof value[0] === 'string') names.add(value[0])
	}
	return names
}

/** How long a font may take to arrive from PDF.js's worker before it's read as a font with the usual matrix (ms). */
const fontWait = 10_000

/**
 * The fonts PDF.js loaded for a page's drawing, by name, once each has arrived from its worker. A font that
 * failed to load arrives as its error, and one that never arrives is given up after `fontWait`: both are read as
 * fonts with the usual matrix, so a page's edges never wait forever.
 */
export async function loadedFonts(page: Pick<PdfPage, 'commonObjs'>, names: Iterable<string>): Promise<Map<string, GlyphFont>> {
	const fonts = new Map<string, GlyphFont>()
	await Promise.all(
		[...names].map(
			(name) =>
				new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, fontWait)
					page.commonObjs.get(name, (font) => {
						clearTimeout(timer)
						fonts.set(name, typeof font === 'object' && font ? (font as GlyphFont) : {})
						resolve()
					})
				})
		)
	)
	return fonts
}

/**
 * Every glyph a page draws in its own content (not its annotations' appearances), in drawing order, with where
 * its advance runs in user space: PDF.js's canvas text state, followed operator by operator.
 * @param OPS - PDF.js's operator numbers (`pdfjsLib.OPS`)
 * @param fontOf - a loaded font by name (`loadedFonts`)
 */
export function placedGlyphs(operators: Operators, OPS: Record<string, number>, fontOf: (name: string) => GlyphFont | undefined): PlacedGlyph[] {
	const glyphs: PlacedGlyph[] = []
	const saved: TextState[] = []
	let state = freshState()
	// (Inside an annotation's appearance: its glyphs aren't the page's text.)
	let annotation = 0

	const setFont = (name: unknown, size: unknown) => {
		state.font = (typeof name === 'string' && fontOf(name)) || {}
		const value = typeof size === 'number' ? size : 0
		state.direction = value < 0 ? -1 : 1
		state.size = Math.abs(value)
	}
	const moveText = (x: number, y: number) => {
		state.x = state.lineX += x
		state.y = state.lineY += y
	}

	for (let i = 0; i < operators.fnArray.length; i++) {
		const fn = operators.fnArray[i]
		const args = (operators.argsArray[i] ?? []) as unknown[]
		switch (fn) {
			case OPS.save:
			case OPS.beginGroup:
				saved.push({ ...state })
				break
			case OPS.restore:
			case OPS.endGroup:
			case OPS.paintFormXObjectEnd:
				state = saved.pop() ?? state
				break
			case OPS.transform:
				state.ctm = multiply(state.ctm, matrixArg(args))
				break
			case OPS.paintFormXObjectBegin:
				saved.push({ ...state })
				if (args[0]) state.ctm = multiply(state.ctm, args[0] as readonly number[])
				break
			case OPS.beginAnnotation:
				annotation++
				break
			case OPS.endAnnotation:
				annotation = Math.max(0, annotation - 1)
				break
			case OPS.beginText:
				state.textMatrix = [...identity]
				state.x = state.lineX = 0
				state.y = state.lineY = 0
				break
			case OPS.setCharSpacing:
				state.charSpacing = args[0] as number
				break
			case OPS.setWordSpacing:
				state.wordSpacing = args[0] as number
				break
			case OPS.setHScale:
				state.hScale = (args[0] as number) / 100
				break
			case OPS.setLeading:
				state.leading = -(args[0] as number)
				break
			case OPS.setFont:
				setFont(args[0], args[1])
				break
			case OPS.setGState:
				for (const [key, value] of (args[0] ?? []) as [string, unknown][]) if (key === 'Font' && Array.isArray(value)) setFont(value[0], value[1])
				break
			case OPS.setTextRise:
				state.rise = args[0] as number
				break
			case OPS.setTextRenderingMode:
				state.renderingMode = args[0] as number
				break
			case OPS.moveText:
				moveText(args[0] as number, args[1] as number)
				break
			case OPS.setLeadingMoveText:
				state.leading = args[1] as number
				moveText(args[0] as number, args[1] as number)
				break
			case OPS.setTextMatrix:
				state.textMatrix = [...matrixArg(args)] as Matrix
				state.x = state.lineX = 0
				state.y = state.lineY = 0
				break
			case OPS.nextLine:
				moveText(0, state.leading)
				break
			case OPS.showText:
				showText(state, (args[0] ?? []) as (OpGlyph | number)[], annotation ? null : glyphs)
				break
		}
	}
	return glyphs
}

/**
 * One `showText`: its glyphs placed (into `out`, unless null) and the text position moved past them, as PDF.js's
 * canvas does (`showText`, `showType3Text`).
 */
function showText(state: TextState, items: readonly (OpGlyph | number)[], out: PlacedGlyph[] | null): void {
	const font = state.font
	if (!font || !state.size) return
	// (PDF.js's `showType3Text` returns before moving for invisible text: what follows is drawn where it starts.)
	if (font.isType3Font && state.renderingMode === 3) return
	const matrix = font.fontMatrix ?? defaultFontMatrix
	const hScale = state.hScale * state.direction
	// Type 3 glyph widths go through their whole font matrix, other fonts' through its first number; and PDF.js
	// doesn't turn a Type 3 font's spacing by the sign of its size.
	const advanceOf = (width: number) => (font.isType3Font ? matrix[0] * width + matrix[4] : matrix[0] * width) * state.size
	const spacingSign = font.isType3Font ? 1 : state.direction

	if (font.vertical) {
		// Kept only so the position stays right for what follows: vertical runs get no edges.
		let y = 0
		for (const item of items) {
			if (typeof item === 'number') y += (item * state.size) / 1000
			else {
				const vmetric = item.vmetric ?? font.defaultVMetrics
				y += (vmetric ? -vmetric[0] : item.width) * matrix[0] * state.size - ((item.isSpace ? state.wordSpacing : 0) + state.charSpacing) * state.direction
			}
		}
		state.y -= y
		return
	}

	// Text space of this line to user space: the glyph at `x` starts at `place(x)`.
	const toUser = multiply(multiply(state.ctm, state.textMatrix), [hScale, 0, 0, 1, state.x, state.y + state.rise])
	const place = (x: number) => [toUser[0] * x + toUser[4], toUser[1] * x + toUser[5]]
	let x = 0
	for (const item of items) {
		if (typeof item === 'number') {
			x -= (item * state.size) / 1000
			continue
		}
		const spacing = (item.isSpace ? state.wordSpacing : 0) + state.charSpacing
		const advance = advanceOf(item.width)
		if (out) {
			const [x0, y0] = place(x)
			const [x1, y1] = place(x + advance)
			out.push({ text: item.unicode ?? '', x0, y0, x1, y1 })
		}
		x += advance + spacing * spacingSign
	}
	state.x += x * hScale
}

/*
	──────────────────────────────
	      Runs onto glyphs
	──────────────────────────────
*/

/** Glyphs with no text a run shows: whitespace (PDF.js puts its own spaces in gaps) and invisible format marks. */
const blankGlyph = /^[\s\p{Cf}]*$/u
const space = /\s/

/** Reverses a string by its UTF-16 units, as a right-to-left run's characters are matched in drawing order. */
const reversed = (text: string) => text.split('').reverse().join('')

/** How far off its run's line a glyph may start and still be the run's, in shares of the run's type height. */
const offLine = 0.3
/** How far before a run's start (or past its end) its first glyph may start, in shares of its type height. */
const offStart = 0.5
/** Glyphs a run may pass over (drawn, yet not in its text) before its matching is given up. */
const passable = 3
/** How far a run's matched width may differ from PDF.js's width for it: a share of it, and at least points. */
const widthSlack = 0.05
const widthSlackPoints = 0.5

/**
 * Each run's character edges (see the file's notes): for every text run of a page's text content, in its
 * order, its edges, or null when its characters can't be placed on glyphs.
 * @param items - the page's text runs (`isTextItem`), in PDF.js's order
 * @param styles - the text content's font styles, by font name (vertical runs get none)
 * @param glyphs - the page's glyphs (`placedGlyphs`)
 */
export function runEdges(items: readonly TextItem[], styles: Readonly<Record<string, unknown>>, glyphs: readonly PlacedGlyph[]): (number[] | null)[] {
	const formsOf = glyphForms()
	let next = 0
	return items.map((item) => {
		if (isVertical(item, styles)) return null
		const found = edgesOf(item, glyphs, next, formsOf)
		if (!found) return null
		next = found.next
		return found.edges
	})
}

/**
 * The forms of a glyph's text a run's characters may show (none for a blank glyph; its NFKC form too, as PDF.js
 * puts a ligature's letters in the text), kept per text: pages repeat few glyphs many times.
 */
function glyphForms(): (text: string) => string[] {
	const forms = new Map<string, string[]>()
	return (text) => {
		let known = forms.get(text)
		if (!known) {
			const nfkc = text.normalize('NFKC')
			known = blankGlyph.test(text) ? [] : nfkc === text ? [text] : [text, nfkc]
			forms.set(text, known)
		}
		return known
	}
}

/** Whether a run is written top to bottom (its font's style says so), which no edges follow. */
export const isVertical = (item: TextItem, styles: Readonly<Record<string, unknown>>) => !!(styles[item.fontName] as { vertical?: boolean } | undefined)?.vertical

/**
 * One run's edges, matching its characters to glyphs from `from` on (where the run before ended), else from
 * anywhere on the page.
 * @returns the edges and the glyph after the run's last; null when its characters can't all be placed
 */
function edgesOf(item: TextItem, glyphs: readonly PlacedGlyph[], from: number, formsOf: (text: string) => string[]): { edges: number[]; next: number } | null {
	const { str, width } = item
	const [a, b, c, d, e, f] = item.transform
	const length = Math.hypot(a, b)
	const height = Math.hypot(c, d)
	const first = str.search(/\S/)
	if (first < 0 || !length || !height) return null

	const rtl = item.dir === 'rtl'
	const text = rtl ? reversed(str) : str
	const start = rtl ? text.search(/\S/) : first
	const ux = a / length
	const uy = b / length
	const along = (x: number, y: number) => (x - e) * ux + (y - f) * uy
	const onLine = (g: PlacedGlyph) => Math.abs((g.y0 - f) * ux - (g.x0 - e) * uy) <= height * offLine
	// The part of the run's text a glyph shows at `at`: how many characters, 0 for none.
	const matchAt = (g: PlacedGlyph, at: number) => {
		for (const form of formsOf(g.text)) {
			const shown = rtl ? reversed(form) : form
			if (text.startsWith(shown, at)) return shown.length
		}
		return 0
	}
	const opens = (g: PlacedGlyph) => {
		if (!onLine(g) || !matchAt(g, start)) return false
		const at = along(g.x0, g.y0)
		// A run starting with its text starts at its first glyph; one starting with spaces, somewhere in it.
		return start === 0 ? Math.abs(at) <= height * offStart : at >= -height * offStart && at <= width + height * offStart
	}

	// Its first glyph: from where the last run ended, else anywhere (a page drawn out of reading order).
	let j = -1
	for (let k = from; k < glyphs.length && j < 0; k++) if (opens(glyphs[k])) j = k
	for (let k = 0; k < from && j < 0; k++) if (opens(glyphs[k])) j = k
	if (j < 0) return null

	const starts = new Float64Array(text.length).fill(Number.NaN)
	const ends = new Float64Array(text.length).fill(Number.NaN)
	let at = start
	let passed = 0
	while (at < text.length) {
		if (space.test(text[at])) {
			at++
			continue
		}
		const glyph = glyphs[j++]
		if (!glyph) return null
		if (!formsOf(glyph.text).length) continue
		const count = onLine(glyph) ? matchAt(glyph, at) : 0
		if (!count) {
			if (++passed > passable) return null
			continue
		}
		// A glyph showing several characters (a ligature) shares its advance among them.
		const s = along(glyph.x0, glyph.y0)
		const t = along(glyph.x1, glyph.y1)
		for (let k = 0; k < count; k++) {
			starts[at + k] = s + ((t - s) * k) / count
			ends[at + k] = s + ((t - s) * (k + 1)) / count
		}
		at += count
	}

	const edges = gapsFilled(starts, ends, width)
	if (Math.abs(edges[edges.length - 1] - edges[0] - width) > Math.max(widthSlackPoints, width * widthSlack)) return null
	return { edges, next: j }
}

/**
 * Edges from the characters' starts and ends, where characters with no glyph (NaN) share the gap between their
 * neighbours' glyphs; never running backwards (an overlapping kern makes a character narrower, not negative).
 */
function gapsFilled(starts: Float64Array, ends: Float64Array, width: number): number[] {
	const n = starts.length
	const edges = new Array<number>(n + 1)
	for (let k = 0; k < n; ) {
		if (!Number.isNaN(starts[k])) {
			edges[k] = starts[k]
			k++
			continue
		}
		let q = k
		while (q < n && Number.isNaN(starts[q])) q++
		const left = k > 0 ? ends[k - 1] : 0
		const right = q < n ? starts[q] : Math.max(width, left)
		for (let i = k; i < q; i++) edges[i] = left + ((right - left) * (i - k)) / (q - k)
		k = q
	}
	edges[n] = Number.isNaN(ends[n - 1]) ? Math.max(width, edges[n - 1]) : ends[n - 1]
	for (let i = 1; i <= n; i++) edges[i] = Math.max(edges[i], edges[i - 1])
	return edges
}

/*
	──────────────────────────────
	   Glyph boxes from the text
	──────────────────────────────
	Obsidian's PDF.js gives a run's glyphs with its text content (`includeChars`): each one's text, and the box of
	its advance from the font's descent to its ascent, as an upright rectangle on the page. Read along the run,
	a box's two ends are where its glyph's advance starts and ends; matched to the run's characters as the
	drawing's glyphs are (`edgesOf`), they give the same edges without reading the drawing.

	→ KEY: each run carries its own glyphs, so a run is matched to its own and nothing is searched for.
	→ GOTCHA: PDF.js puts a space it makes up between runs (a run of its own, with no glyphs) among the NEXT
	  run's glyphs, and boxes a space it adds inside a run on the glyph after it. Blank glyphs are passed over,
	  as the drawing's are: a space takes the gap around it.
	→ GOTCHA: Obsidian's PDF.js gives no boxes for text drawn in a form (a Form XObject): its `getTextContent`
	  doesn't pass `includeChars` on when it reads a form's text (5.3.34, read in Obsidian 1.15.1's app.asar). Such a
	  run has letters and an empty `chars`, and its page is placed from its drawing instead (`charsEdges` gives null).
	→ GOTCHA: a slanted run (a shear in its matrix, as a made-up italic) leans its box, which then reaches
	  further along than the advance by its lean over the box's height. That lean is taken off.
*/

/**
 * A run's glyph from its box (see the section's notes): its advance as two points on the run's baseline.
 * @returns null when the run isn't drawn along one of the page's axes, or has no height
 */
function glyphOfChar(char: TextChar, item: TextItem): PlacedGlyph | null {
	const [a, b, c, d, e, f] = item.transform
	const [x1, y1, x2, y2] = char.r
	const alongX = b === 0 && a !== 0
	if (!alongX && !(a === 0 && b !== 0)) return null
	// The axis the run runs along, and the one across it: the box's range on each, where the run starts, its baseline.
	const [lo, hi, acrossLo, acrossHi, origin, base, across, slant] = alongX ? [x1, x2, y1, y2, e, f, d, c] : [y1, y2, x1, x2, f, e, c, d]
	if (!across) return null
	const lean = slant / across
	const leanLo = Math.min(lean * (acrossLo - base), lean * (acrossHi - base))
	const leanHi = Math.max(lean * (acrossLo - base), lean * (acrossHi - base))
	const from = lo - leanLo
	const to = Math.max(from, hi - leanHi)

	// Distances along the run from its start; a run drawn against its axis (a, or b, negative) counts down it.
	const sign = Math.sign(alongX ? a : b)
	const [s, t] = sign > 0 ? [from - origin, to - origin] : [origin - to, origin - from]
	const [ux, uy] = alongX ? [sign, 0] : [0, sign]
	return { text: char.c, x0: e + s * ux, y0: f + s * uy, x1: e + t * ux, y1: f + t * uy }
}

/**
 * @description Each run's edges from the glyph boxes its text content carries (see the section's notes), in the
 *   order `runEdges` gives them: null for a run they can't place.
 * @returns null when the boxes don't cover the page's words: none at all (a PDF.js without `includeChars`, or
 *   content read without it), or a run with letters and no boxes (text in a form, see the section's notes). The
 *   page's drawing is read for it then.
 */
export function charsEdges(content: TextContent): (number[] | null)[] | null {
	const items = content.items.filter(isTextItem)
	if (!items.some((item) => Array.isArray(item.chars))) return null
	if (items.some((item) => item.str.trim() && !item.chars?.length)) return null
	const formsOf = glyphForms()
	return items.map((item) => {
		if (isVertical(item, content.styles) || !item.chars?.length) return null
		const glyphs: PlacedGlyph[] = []
		for (const char of item.chars) {
			const glyph = glyphOfChar(char, item)
			if (!glyph) return null
			glyphs.push(glyph)
		}
		return edgesOf(item, glyphs, 0, formsOf)?.edges ?? null
	})
}

/**
 * @description Drops the glyph boxes from a page's text content once its edges are read (`charsEdges`): they
 *   take about a hundred bytes a character, and the text content is kept for every page read (find reads them
 *   all), where its edges take eight.
 * @returns the same text content, changed in place
 */
export function withoutChars(content: TextContent): TextContent {
	for (const item of content.items) if (isTextItem(item)) delete item.chars
	return content
}

/**
 * A page's runs' edges, in its text content's run order (`runEdges`): from the glyph boxes its text content
 * carries when it has them (`charsEdges`), else read from its drawing. A page without words (a scan) has none to
 * read, and its drawing isn't read for them.
 * @param OPS - PDF.js's operator numbers (`pdfjsLib.OPS`)
 * @throws what PDF.js throws reading the page's drawing
 */
export async function pageEdges(page: Pick<PdfPage, 'getOperatorList' | 'commonObjs'>, content: TextContent, OPS: Record<string, number>): Promise<(number[] | null)[]> {
	const fromChars = charsEdges(content)
	if (fromChars) return fromChars
	const items = content.items.filter(isTextItem)
	if (!items.some((item) => item.str.trim())) return items.map(() => null)
	const operators = await page.getOperatorList()
	try {
		const fonts = await loadedFonts(page, fontNames(operators, OPS))
		return runEdges(items, content.styles, placedGlyphs(operators, OPS, (name) => fonts.get(name)))
	} finally {
		releaseOperators(page, operators)
	}
}

/** PDF.js's page state for one intent, the parts `releaseOperators` reads (its `_intentStates` values). */
interface IntentState {
	operatorList?: unknown
	renderTasks?: Set<unknown>
}

/**
 * Lets PDF.js forget a page's drawing read with `getOperatorList` once its glyphs are placed. It keeps every
 * operator list it hands out until the page is cleaned up, beside the one its canvas render keeps; a page of
 * dense text holds about a megabyte, so every page read would otherwise stay twice in memory. The price: a
 * later `getOperatorList` for the page (its pictures, in Theme mode or for the Region tool, `page-layer.ts`
 * `#factsOf`) has PDF.js's worker read the page again, once.
 *
 * → NOTE: only a PDF.js without glyph boxes reads the drawing (`charsEdges`). There, reading it evaluates the
 *   page a second time beside its render, decoding its pictures again, and PDF.js keeps those decoded copies
 *   (its `page.objs`) while the page has a render state. This lets go of the list, not of them.
 *
 * → GOTCHA: `_intentStates` isn't PDF.js's public API (4.2–5.3 have it). Only the state that handed out these
 *   operators is dropped, and only when nothing is using it, as PDF.js's own cleanup drops them all; a PDF.js
 *   without it keeps the list, which costs memory and nothing else.
 */
function releaseOperators(page: object, operators: unknown): void {
	const states = (page as { _intentStates?: unknown })._intentStates
	if (!(states instanceof Map)) return
	for (const [key, state] of states as Map<unknown, IntentState>) if (state?.operatorList === operators && !state.renderTasks?.size) states.delete(key)
}

/*
	──────────────────────────────
	       A run's height
	──────────────────────────────
*/

/** A run's glyph box across its line: its font's ascent and descent, in shares of its type height (descent below 0). */
export interface RunBox {
	ascent: number
	descent: number
}

/** The box used when a font's own numbers are missing or beyond belief (most fonts' are near it). */
export const usualBox: RunBox = { ascent: 0.8, descent: -0.2 }

/**
 * A run's glyph box from its font's style in PDF.js's text content (`ascent`, `descent`: the font's own, as
 * shares of its size). Numbers out of the range real fonts use (a missing descriptor reads as 0) fall back to
 * `usualBox`, each on its own.
 */
export function runBox(style: unknown): RunBox {
	const { ascent, descent } = (style ?? {}) as { ascent?: unknown; descent?: unknown }
	return {
		ascent: typeof ascent === 'number' && ascent >= 0.5 && ascent <= 1.2 ? ascent : usualBox.ascent,
		descent: typeof descent === 'number' && descent <= -0.05 && descent >= -0.5 ? descent : usualBox.descent
	}
}

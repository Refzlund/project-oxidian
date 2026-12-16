import type { RunBox } from './glyph-edges'
import { isTextItem, type TextContent, type TextItem } from './pdfjs-types'

/*
	──────────────────────────────
	   The text layer on its glyphs
	──────────────────────────────
	PDF.js's text layer writes each run in a stand-in font (`sans-serif`, `serif`) and stretches it to the run's
	width, so the letters inside fall where the STAND-IN's widths put them: in a PDF set in any other font a
	selection covers the space beside an `i`, and the gap grows along the run. Each run whose characters have
	edges (`glyph-edges.ts`) is laid out again here, its box from its font's descent to its ascent (the box a mark
	made from the selection has, `page-text.ts` `matchRects`), and along it either stretched, when that lands every
	stand-in letter on its glyph (a font the stand-in matches), or with every character in its own inline span
	whose letter spacing makes its advance exactly its glyph's. Selecting text then covers the glyphs drawn.

	→ KEY: a stand-in letter's own width is measured on a canvas (`LetterWidths`), which matches what the page
	  lays out only with kerning and ligatures off: `.oxidian-pdf-text` in styles.css turns them off (Obsidian
	  turns them on, and they moved letters by up to half a point along a 9 pt line).
	→ KEY: a run is laid out at 100px and scaled down to its size: Chrome rounds a font's ascent and descent to
	  whole pixels, which at a 9px run would move the selection's edges by a twentieth of a line.
	→ NOTE: a run keeps its span, `data-idx` and text: only its children change, and selections are read through
	  them (`view/text-selection.ts`). A run without edges keeps PDF.js's own layout.
	→ NOTE: a span per letter costs the page that many elements to lay out (about a tenth of a second for a page
	  of 8,000 letters), so the page layer lays runs out a slice at a time (`page-layer.ts` `#fitText`), and a run
	  that stretching places is only stretched.
	→ GOTCHA: the text layer is at one world unit per point (`--total-scale-factor: 1`); the sizes set here are
	  plain pixels, and would need that factor if the layer were ever drawn at another scale.
*/

/** The size runs are laid out at, before being scaled to theirs (px). */
const layoutSize = 100

/** A stand-in font's numbers at `layoutSize`: its ascent and descent (both positive) and its letters' widths. */
interface FamilyMetrics {
	ascent: number
	descent: number
	widths: Map<string, number>
}

/** How wide stand-in letters are laid out, at `layoutSize` (px): what `fitRun` needs to make up the difference. */
export interface Letters {
	/** A family's ascent and descent (both positive); null when letters can't be measured. */
	metrics(family: string): { ascent: number; descent: number } | null
	/** One character's (grapheme's) advance in a family; or a whole run's, as shaped, for one only stretched. */
	width(family: string, letter: string): number
}

/**
 * Stand-in letters' widths as the page lays them out (kerning off), measured on a canvas at `layoutSize` and
 * kept per font family: a page's letters are measured once each.
 */
export class LetterWidths implements Letters {
	#context: CanvasRenderingContext2D | null
	#families = new Map<string, FamilyMetrics>()

	constructor(doc: Document) {
		this.#context = doc.createElement('canvas').getContext('2d')
	}

	#family(family: string): FamilyMetrics | null {
		const context = this.#context
		if (!context) return null
		let metrics = this.#families.get(family)
		if (!metrics) {
			this.#use(family)
			const { fontBoundingBoxAscent, fontBoundingBoxDescent } = context.measureText('')
			metrics = { ascent: fontBoundingBoxAscent, descent: Math.abs(fontBoundingBoxDescent), widths: new Map() }
			this.#families.set(family, metrics)
		}
		return metrics
	}

	#use(family: string): void {
		const context = this.#context
		if (!context) return
		context.font = `${layoutSize}px ${family}`
		context.fontKerning = 'none'
	}

	/** A family's ascent and descent (px, both positive); null without a canvas (runs then keep PDF.js's layout). */
	metrics(family: string): { ascent: number; descent: number } | null {
		return this.#family(family)
	}

	/** One character's (grapheme's) advance in a family (px). */
	width(family: string, letter: string): number {
		const metrics = this.#family(family)
		if (!metrics) return 0
		let width = metrics.widths.get(letter)
		if (width === undefined) {
			this.#use(family)
			width = this.#context?.measureText(letter).width ?? 0
			metrics.widths.set(letter, width)
		}
		return width
	}
}

const lettersByDocument = new WeakMap<Document, LetterWidths>()

/** The letter widths of a window's document, made once: a pop-out window measures with its own canvas. */
export function lettersFor(doc: Document): LetterWidths {
	let letters = lettersByDocument.get(doc)
	if (!letters) lettersByDocument.set(doc, (letters = new LetterWidths(doc)))
	return letters
}

/** The page's box the text layer covers: its width and height and its lower left corner (user space). */
export interface LayerBox {
	width: number
	height: number
	x: number
	y: number
}

const printable = /^[\x20-\x7e]*$/
let graphemes: Intl.Segmenter | null = null

/** A string's characters as the reader sees them (grapheme clusters): where each starts and ends (UTF-16). */
export function letterSpans(text: string): [number, number][] {
	if (printable.test(text)) return Array.from({ length: text.length }, (_, i) => [i, i + 1])
	graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
	return [...graphemes.segment(text)].map(({ index, segment }) => [index, index + segment.length])
}

/**
 * Lays one run's span out on its glyphs (see the file's notes): stretched, or a span per letter.
 * @param span - PDF.js's span for the run: its text and stand-in font family as PDF.js set them
 * @param item - the run
 * @param edges - its characters' edges (`runEdges`)
 * @param box - its font's ascent and descent (`runBox`)
 * @param layer - the page's box the layer covers (the viewport's `rawDims`)
 * @returns whether it was laid out again: false (PDF.js's layout kept) for edges that don't fit its text, a run
 *   with no size or turned mirror-wise, letters with no width, or no canvas to measure them on
 */
export function fitRun(span: HTMLElement, item: TextItem, edges: readonly number[], box: RunBox, layer: LayerBox, letters: Letters): boolean {
	const text = item.str
	const family = span.style.fontFamily || 'sans-serif'
	const metrics = letters.metrics(family)
	const [a, b, c, d, e, f] = item.transform
	const length = Math.hypot(a, b)
	const height = Math.hypot(c, d)
	// (Mirrored text, rare and drawn backwards, keeps PDF.js's layout: a turned box can't follow it.)
	if (!metrics || edges.length !== text.length + 1 || !length || !height || a * d - b * c <= 0) return false

	// Along the run and up from it, in user space; the box's top left corner is at the first edge, `ascent` up.
	const [ux, uy] = [a / length, b / length]
	const [vx, vy] = [-uy, ux]
	const top = box.ascent * height
	const x = e + ux * edges[0] + vx * top
	const y = f + uy * edges[0] + vy * top
	// Laid out at `layoutSize`, its line exactly its font's ascent and descent, then scaled to the run's box.
	const line = metrics.ascent + metrics.descent
	const scale = ((box.ascent - box.descent) * height) / line
	const angle = (Math.atan2(-uy, ux) * 180) / Math.PI

	// Each character's glyph (`cell`, from the run's start) and its stand-in letter's width at `layoutSize`.
	const rtl = item.dir === 'rtl'
	const pieces = letterSpans(text).map(([from, to]) => {
		// (A right-to-left run's edges are in drawing order, its text in reading order.)
		const [left, right] = rtl ? [edges[text.length - to], edges[text.length - from]] : [edges[from], edges[to]]
		const letter = text.slice(from, to)
		return { letter, left: left - edges[0], right: right - edges[0], width: letters.width(family, letter) }
	})
	const across = edges[text.length] - edges[0]
	// Letters shaped together (joined, reordered) can't be measured one by one: such a run is only stretched,
	// by its whole width as shaped.
	const whole = separable.test(text) ? null : letters.width(family, text)
	if (whole === 0) return false
	const stretch = whole === null ? stretchOf(pieces, across, rtl, height) : across / whole

	const style = span.style
	style.left = `${((100 * (x - layer.x)) / layer.width).toFixed(4)}%`
	style.top = `${((100 * (layer.y + layer.height - y)) / layer.height).toFixed(4)}%`
	style.fontSize = `${layoutSize}px`
	style.lineHeight = `${line}px`
	style.transform = `${Math.abs(angle) > 1e-6 ? `rotate(${angle.toFixed(4)}deg) ` : ''}${stretch ? `scale(${stretch}, ${scale})` : `scale(${scale})`}`
	if (stretch) return true

	const doc = span.ownerDocument
	span.replaceChildren(
		...pieces.map(({ letter: text, left, right, width }) => {
			const letter = doc.createElement('span')
			letter.className = 'oxidian-pdf-char'
			letter.textContent = text
			letter.style.letterSpacing = `${((right - left) / scale - width).toFixed(3)}px`
			return letter
		})
	)
	return true
}

/**
 * Text whose letters are drawn one by one, so one measured alone is as wide as in a word: Latin, Greek, Cyrillic,
 * Armenian, Hebrew, the CJK scripts, and what any script shares (digits, punctuation, combining marks). Joined
 * (Arabic) and reordering (Indic) scripts aren't.
 */
const separable = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Hebrew}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Common}\p{Script=Inherited}]*$/u

/** How far a stand-in letter may sit from its glyph when a run is only stretched, in shares of its type height. */
const straySlack = 0.005

/**
 * How much stretching a run's stand-in letters along it lands each within `straySlack` of its glyph (user units per
 * layout pixel); null when some letter would stray further, and the run needs a span per letter. A PDF set in a
 * font the stand-in matches (Helvetica and Arial, Times) is only stretched: far fewer elements for the page.
 * @param pieces - its characters in reading order: their glyphs from the run's start, and their letters' widths
 * @param across - how long the run is (user units)
 */
function stretchOf(pieces: readonly { left: number; width: number }[], across: number, rtl: boolean, height: number): number | null {
	const natural = pieces.reduce((sum, piece) => sum + piece.width, 0)
	if (!natural || !across) return null
	const stretch = across / natural
	let before = 0
	for (const piece of pieces) {
		// (Right to left, a letter's place is counted from the run's far end.)
		const at = rtl ? across - (before + piece.width) * stretch : before * stretch
		if (Math.abs(at - piece.left) > straySlack * height) return null
		before += piece.width
	}
	return stretch
}

/*
	──────────────────────────────
	    A page's layer, run by run
	──────────────────────────────
	→ KEY: a run laid out a span per letter gets new children, and the DOM moves a selection's end inside a
	  removed child to the start of the run. So a run holding either end of the selection (a drag under way, or
	  one finished with its pop-up open) waits: it's laid out once the selection has left it.
	→ NOTE: a caret left in a run by a click holds it the same way, until the selection next changes. It keeps
	  PDF.js's layout meanwhile, which selects as it always did.
*/

/** What laying a page's text layer out needs (`fitLayer`). */
export interface LayerFit {
	/** The layer's spans, one per text run (PDF.js's `textDivs`): a marked-content marker has none. */
	divs: readonly HTMLElement[]
	/** The page's text content: its runs, and the markers among them. */
	content: TextContent
	/** Each run's edges, in run order (`glyph-edges.ts`): null for a run they can't place. */
	edges: readonly (readonly number[] | null)[]
	/** Lays one run out (`fitRun` with its box and the page's). */
	fit: (span: HTMLElement, item: TextItem, edges: readonly number[]) => void
	/** Whether the layer is still shown: once gone, what's left isn't laid out. */
	alive: () => boolean
	/** Waits between slices, so the browser draws a frame. */
	pause: () => Promise<void>
	/** How long one slice may run (ms). */
	slice: number
}

/** Whether a span holds either end of its document's selection (a node inside it, or the span itself). */
export function holdsSelectionEnd(span: HTMLElement): boolean {
	const selection = span.ownerDocument.getSelection()
	if (!selection?.rangeCount) return false
	return [selection.anchorNode, selection.focusNode].some((node) => !!node && span.contains(node))
}

/**
 * @description Lays a page's text layer out on its glyphs, a slice at a time (see the section's notes): each span
 *   with its run's edges, the runs holding the selection's ends left until it leaves them.
 * @returns once every run not held is laid out (or the layer is gone); the held ones follow on their own
 * @example await fitLayer({ divs, content, edges, fit, alive: () => shown, pause: () => idle(view), slice: 4 })
 */
export async function fitLayer({ divs, content, edges, fit, alive, pause, slice }: LayerFit): Promise<void> {
	// (Spans and edges count runs only: the markers among the content's items have neither.)
	const items = content.items.filter(isTextItem)
	const held: number[] = []
	for (let i = 0; i < divs.length; ) {
		const until = performance.now() + slice
		for (; i < divs.length && performance.now() < until; i++) {
			const item = items[i]
			const found = edges[i]
			if (!item || !found) continue
			if (holdsSelectionEnd(divs[i])) held.push(i)
			else fit(divs[i], item, found)
		}
		if (i < divs.length) await pause()
		if (!alive()) return
	}
	if (held.length) fitWhenLeft(held, { divs, items, edges, fit, alive })
}

/** Lays the held runs out as the selection leaves them: on each change of the selection, and as a press ends. */
function fitWhenLeft(held: number[], { divs, items, edges, fit, alive }: Pick<LayerFit, 'divs' | 'edges' | 'fit' | 'alive'> & { items: readonly TextItem[] }): void {
	const doc = divs[held[0]].ownerDocument
	const waiting = new Set(held)
	const check = () => {
		if (alive())
			for (const i of waiting) {
				if (holdsSelectionEnd(divs[i])) continue
				waiting.delete(i)
				fit(divs[i], items[i], edges[i]!)
			}
		if (waiting.size && alive()) return
		doc.removeEventListener('selectionchange', check)
		doc.removeEventListener('pointerup', check, true)
	}
	doc.addEventListener('selectionchange', check)
	doc.addEventListener('pointerup', check, true)
}

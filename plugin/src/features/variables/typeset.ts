/*
	──────────────────────────────
	   Answers as rendered maths
	──────────────────────────────
	An answer drawn as typeset maths with Obsidian's own MathJax, in the answer colour, where that reads
	better than a line of text: fractions stacked, powers raised, matrices as grids ([[Answers as rendered
	maths]]). The setting picks when: only for answers that need it (the default), always, or never.

	  answerLatex(value, fraction)  a value's LaTeX, and whether it needs typesetting (pure)
	  typesetLatex(answer, mode)    the LaTeX to draw for an answer, or null to show its text
	  setAnswerContent(el, …)       fills an answer's element with its text or its drawn maths
	  latexToWrite(answer, size?)   the second way to write an answer: `$…$` (Tab and a click write note syntax)
	  setAnswerFractions(size)      the size an answer's fractions are written at, from the settings
	  answerFractionSize()          that size, now

	→ KEY: the LaTeX comes from `math/symbolic/print.ts`'s printer for expressions, and its `latexText` for
	  any text, so a `\text{…}` holds what it shows (F4).
	→ NOTE: until MathJax is on the page (`variables/index.ts` loads it), answers show as text; loading redraws them.
	→ NOTE: while the maths editor is on, it draws typeset answers (`setAnswerDrawer`), so an answer looks like
	  the formula beside it; MathJax draws one it fails on (MathLive draws an unknown command in red rather
	  than failing). Answers drawn before it started keep their drawing until they are drawn again (MathJax
	  is still loaded, and still waited for, either way).
	→ NOTE: the drawing's stylesheets go into the document the answer's element was made in: the editor's
	  own in Live Preview (a pop-out window's, there); Reading view and drawings make theirs with Obsidian's
	  `createSpan`, in the main window's.
	→ GOTCHA: drawn maths takes `currentColor`, so it is the answer colour without a style of its own.
	→ KEY: an answer's fractions are `\dfrac` (full size) or `\frac`, as the settings choose
	  (`setAnswerFractions`, Arthur 2026-12-16, `\dfrac` by default), both where it is written as LaTeX and
	  where it is drawn: the drawing shows what "Insert the answer as LaTeX" would write. A power's are
	  `\frac` either way (`math/symbolic/print.ts`). Held here, as the answer drawer is, so the many places
	  that draw or write an answer need not each be handed the setting.
*/

import { finishRenderMath, renderMath } from 'obsidian'
import { latexSyntax, latexText } from '../math/symbolic/print'
import type { TextStyle } from '../math/text-style'
import type { FractionSize } from '../math/notation-symbols'
import { isRich } from '../math/value'
import { noteNumber, noteText } from '../math/value-text'
import { isCellError } from '../sheets/model'
import type { Answer } from './evaluate'
import { formatValue } from './expression'
import { answerSpacing } from './render'
import type { TypesetMode } from './typeset-modes'

/** A value's LaTeX, and whether typesetting it reads better than its text (a fraction does, 5 doesn't). */
export interface AnswerLatex {
	latex: string
	/** Typesetting changes how it reads: a fraction, a power of ten, a matrix, an expression, an interval, a unit with a power. */
	needed: boolean
}

/** How constants inside an expression are written: as a note shows them, 12 digits. */
const latexStyle: TextStyle = {
	number: noteNumber,
	scalar: (value) => formatValue(value),
	symbol: (name) => name,
	spaced: true
}

/**
 * A value as LaTeX for rendered maths: `\dfrac{1}{3}`, `1.26765060023 \times 10^{30}`, a matrix in brackets,
 * an expression by `latexSyntax`. Null for a value with nothing to show (an empty answer).
 * @param fraction - the size its fractions are written at: `dfrac` full size, `frac` the line's
 * @example answerLatex(exact(1n, 2n), 'dfrac') // { latex: '\\dfrac{1}{2}', needed: true }
 * @example answerLatex(5, 'dfrac') // { latex: '5', needed: false }
 */
export function answerLatex(value: unknown, fraction: FractionSize): AnswerLatex | null {
	if (value === null || value === undefined) return null
	if (typeof value === 'number') return numberLatex(value)
	if (typeof value === 'boolean' || typeof value === 'string' || isCellError(value)) return plainText(formatValue(value))
	if (Array.isArray(value)) return listLatex(value, fraction)
	if (!isRich(value)) return plainText(formatValue(value))
	switch (value.kind) {
		case 'exact': {
			if (value.den === 1n) return { latex: String(value.num), needed: false }
			const sign = value.num < 0n ? '-' : ''
			const num = value.num < 0n ? -value.num : value.num
			return { latex: `${sign}\\${fraction}{${num}}{${value.den}}`, needed: true }
		}
		case 'complex':
			// `5 - 1i` is LaTeX as it is.
			return { latex: noteText(value), needed: false }
		case 'quantity':
			return quantityLatex(noteText(value))
		case 'date':
			return plainText(noteText(value))
		case 'expression':
			return { latex: latexSyntax(value.node, latexStyle, fraction), needed: true }
		case 'solutions':
			return joined(value.items.map((item) => answerLatex(item, fraction)))
		case 'interval': {
			const lo = answerLatex(value.lo, fraction)?.latex ?? ''
			const hi = answerLatex(value.hi, fraction)?.latex ?? ''
			return { latex: `\\left${value.loOpen ? '(' : '['}${lo}, ${hi}\\right${value.hiOpen ? ')' : ']'}`, needed: true }
		}
	}
}

/** A number: E notation as a power of ten, which reads better typeset; anything else as it shows. */
function numberLatex(value: number): AnswerLatex {
	if (value === Number.POSITIVE_INFINITY) return { latex: '\\infty', needed: false }
	if (value === Number.NEGATIVE_INFINITY) return { latex: '-\\infty', needed: false }
	const [mantissa, exponent] = noteNumber(value).split('e')
	if (exponent === undefined) return { latex: mantissa, needed: false }
	// A number stays as a note shows it unless typesetting is always on (Math Q5: `2 ^ 100 =` shows E notation).
	return { latex: `${mantissa} \\times 10^{${Number(exponent)}}`, needed: false }
}

/** Text as LaTeX shows text. */
function plainText(text: string): AnswerLatex {
	return { latex: `\\text{${latexText(text)}}`, needed: false }
}

/** A quantity as a note shows it (`3.5 km`, `5 m^2`, `30°`): its unit upright, a power raised (which reads better typeset). */
function quantityLatex(text: string): AnswerLatex {
	const space = text.indexOf(' ')
	if (space === -1) return plainText(text)
	const amount = text.slice(0, space)
	const unit = text.slice(space + 1)
	const powered = /\^/.test(unit)
	// Each part of the unit upright, its power raised: `m^2` is \mathrm{m}^{2}, `km/h` stays one piece.
	const latex = unit.replace(/([^^*/·\s]+)(?:\^(-?\d+))?/g, (_, name: string, power?: string) => `\\mathrm{${latexText(name)}}${power ? `^{${power}}` : ''}`)
	// An amount in E notation (`1e+30`) as a power of ten, not an italic e.
	const number = Number(amount)
	return { latex: `${Number.isFinite(number) ? numberLatex(number).latex : latexText(amount)}\\,${latex}`, needed: powered }
}

/** A list: a grid (rows of the same length, more than one each) as a matrix in brackets, else its items in a row. */
function listLatex(value: unknown[], fraction: FractionSize): AnswerLatex | null {
	const isGrid = value.length > 1 && value.every((row) => Array.isArray(row) && row.length > 1 && row.length === (value[0] as unknown[]).length)
	if (!isGrid) return joined(value.flat().map((item) => answerLatex(item, fraction)))
	// A blank cell (a range of a sheet) is an empty entry.
	const rows = (value as unknown[][]).map((row) => row.map((cell) => answerLatex(cell, fraction)?.latex ?? '').join(' & '))
	return { latex: `\\begin{bmatrix} ${rows.join(' \\\\ ')} \\end{bmatrix}`, needed: true }
}

/**
 * Items in a row, comma-separated as a note shows them; typeset where any of them needs it. Null for no
 * items: empty LaTeX would be written as `$$`, which opens display maths.
 */
function joined(items: (AnswerLatex | null)[]): AnswerLatex | null {
	const shown = items.filter((item): item is AnswerLatex => item !== null && item.latex !== '')
	if (shown.length === 0) return null
	return { latex: shown.map((item) => item.latex).join(',\\ '), needed: shown.some((item) => item.needed) }
}

/*
	──────────────────────────────
	   Drawing answers
	──────────────────────────────
*/

/**
 * Whether MathJax can draw, which `renderMath` needs: its `tex2chtml` is there once Obsidian's `loadMathJax`
 * has finished (`typesettingLoader`), or Obsidian drew maths of its own.
 * → GOTCHA: Obsidian sets the global `MathJax` to a settings object the moment loading starts, so the global
 *   alone means nothing yet; `renderMath` calls `MathJax.tex2chtml`, which arrives with the script.
 */
const mathJaxLoaded = () => typeof (globalThis as { MathJax?: { tex2chtml?: unknown } }).MathJax?.tex2chtml === 'function'

/**
 * Loads MathJax the first time typesetting is wanted, and redraws every answer once it is here. Obsidian
 * loads MathJax only to draw maths of its own, so without this a note with no `$…$` would never typeset.
 * @param load - Obsidian's `loadMathJax`, or a stand-in in tests
 * @param redraw - draws every answer again (notes, Reading view, drawings)
 * @returns a function to call whenever the settings may have changed, with whether typesetting is wanted
 *   (inline maths on and the setting not Never); it loads at most once
 */
export function typesettingLoader(load: () => Promise<void>, redraw: () => void): (wanted: boolean) => void {
	let loading: Promise<void> | null = null
	return (wanted) => {
		if (loading || !wanted) return
		loading = load().then(redraw, (error: unknown) => console.error('[Oxidian maths] MathJax did not load, so answers stay text', error))
	}
}

/** The size an answer's fractions are written at now (see the file note): the settings' default until they are read. */
let answerFractions: FractionSize = 'dfrac'

/**
 * @description Sets the size an answer's fractions are written at from now on, as the settings choose it.
 * Side effect: every answer drawn or written after it (answers already drawn keep theirs until redrawn).
 * @param size - `dfrac` full size, or `frac`
 */
export function setAnswerFractions(size: FractionSize) {
	answerFractions = size
}

/** The size an answer's fractions are written at now, as the settings chose it (`setAnswerFractions`). */
export const answerFractionSize = (): FractionSize => answerFractions

/**
 * The LaTeX to draw for an answer, or null when it shows as text: the mode says so, MathJax isn't loaded
 * yet, the answer is an error or already written, or it is in code (where nothing is maths).
 * @param mode - the setting; absent counts as never
 */
export function typesetLatex(answer: Answer, mode: TypesetMode | undefined): string | null {
	if (!mathJaxLoaded() || (mode !== 'always' && mode !== 'needed')) return null
	if (!('value' in answer.result) || answer.query.written || answer.query.inCode) return null
	const latex = answerLatex(answer.result.value, answerFractions)
	if (!latex || (mode === 'needed' && !latex.needed)) return null
	return latex.latex
}

/**
 * Draws an answer's LaTeX as static maths in a document, or gives null to leave it to MathJax: the maths
 * editor's drawing, while it is on (`maths-editor/index.ts`).
 */
export type AnswerDrawer = (doc: Document, latex: string) => HTMLElement | null

/** What draws typeset answers now; none: Obsidian's MathJax. */
let answerDrawer: AnswerDrawer | null = null

/**
 * @description Sets what draws typeset answers from now on (null: Obsidian's MathJax). Side effect: every
 * answer drawn after it, in notes, Reading view and drawings.
 * @param drawer - the drawer, or null
 */
export function setAnswerDrawer(drawer: AnswerDrawer | null) {
	answerDrawer = drawer
}

let finishing = false

/**
 * Draws LaTeX for an answer in `doc`: with the answer drawer while there is one and it can, else with
 * Obsidian's MathJax, whose stylesheet is flushed once the drawing is on the page.
 */
function drawLatex(latex: string, doc: Document): HTMLElement {
	const own = answerDrawer?.(doc, latex)
	if (own) return own
	const drawn = renderMath(latex, false)
	if (!finishing) {
		finishing = true
		queueMicrotask(() => {
			finishing = false
			finishRenderMath().catch((error: unknown) => console.error('[Oxidian maths] Could not finish drawing typeset answers', error))
		})
	}
	return drawn
}

/**
 * Fills an answer's element: its text, or its spacing and its drawn maths when `latex` is given (see
 * `typesetLatex`). Side effect: replaces the element's content.
 * @param text - the answer as text, with its spacing (`answerText`)
 * @param spacing - what goes before the drawn maths (`answerSpacing`, or a space where rendering trims it)
 */
export function setAnswerContent(el: HTMLElement, text: string, spacing: string, latex: string | null) {
	if (latex === null) {
		el.textContent = text
		return
	}
	el.textContent = spacing
	el.append(drawLatex(latex, el.ownerDocument))
}

/**
 * The second way to write an answer into the note: as LaTeX, `$\dfrac{1}{2}$` (its fractions at the size the
 * settings choose), after its spacing. Null for an answer with no value, one already written, or one in code
 * (where `$` is no maths): those write as usual.
 * @param fraction - the size its fractions are written at; the settings' by default. The answer menu offers the
 *   other size too ("Insert the answer as LaTeX, small fraction", `answer-actions.ts`).
 */
export function latexToWrite(answer: Answer, fraction: FractionSize = answerFractions): string | null {
	if (!('value' in answer.result) || answer.query.written || answer.query.inCode) return null
	const latex = answerLatex(answer.result.value, fraction)
	return latex ? `${answerSpacing(answer)}$${latex.latex}$` : null
}

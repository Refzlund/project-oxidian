/*
	──────────────────────────────
	   Answers as rendered maths
	──────────────────────────────
	An answer drawn as typeset maths with Obsidian's own MathJax, in the answer colour, where that reads
	better than a line of text: fractions stacked, powers raised, matrices as grids ([[Answers as rendered
	maths]]). The setting picks when: only for answers that need it (the default), always, or never.

	  answerLatex(value)            a value's LaTeX, and whether it needs typesetting (pure)
	  typesetLatex(answer, mode)    the LaTeX to draw for an answer, or null to show its text
	  setAnswerContent(el, …)       fills an answer's element with its text or its drawn maths
	  latexToWrite(answer)          the second way to write an answer: `$…$` (Tab and a click write note syntax)

	→ KEY: the LaTeX comes from `math/symbolic/print.ts`'s printer for expressions, and its `latexText` for
	  any text, so a `\text{…}` holds what it shows (F4).
	→ NOTE: until MathJax is on the page (`variables/index.ts` loads it), answers show as text; loading redraws them.
	→ GOTCHA: drawn maths takes `currentColor`, so it is the answer colour without a style of its own.
*/

import { finishRenderMath, renderMath } from 'obsidian'
import { latexSyntax, latexText } from '../math/symbolic/print'
import type { TextStyle } from '../math/text-style'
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
 * A value as LaTeX for rendered maths: `\frac{1}{3}`, `1.26765060023 \times 10^{30}`, a matrix in brackets,
 * an expression by `latexSyntax`. Null for a value with nothing to show (an empty answer).
 * @example answerLatex(exact(1n, 2n)) // { latex: '\\frac{1}{2}', needed: true }
 * @example answerLatex(5) // { latex: '5', needed: false }
 */
export function answerLatex(value: unknown): AnswerLatex | null {
	if (value === null || value === undefined) return null
	if (typeof value === 'number') return numberLatex(value)
	if (typeof value === 'boolean' || typeof value === 'string' || isCellError(value)) return plainText(formatValue(value))
	if (Array.isArray(value)) return listLatex(value)
	if (!isRich(value)) return plainText(formatValue(value))
	switch (value.kind) {
		case 'exact': {
			if (value.den === 1n) return { latex: String(value.num), needed: false }
			const sign = value.num < 0n ? '-' : ''
			const num = value.num < 0n ? -value.num : value.num
			return { latex: `${sign}\\frac{${num}}{${value.den}}`, needed: true }
		}
		case 'complex':
			// `5 - 1i` is LaTeX as it is.
			return { latex: noteText(value), needed: false }
		case 'quantity':
			return quantityLatex(noteText(value))
		case 'date':
			return plainText(noteText(value))
		case 'expression':
			return { latex: latexSyntax(value.node, latexStyle), needed: true }
		case 'solutions':
			return joined(value.items.map(answerLatex))
		case 'interval': {
			const lo = answerLatex(value.lo)?.latex ?? ''
			const hi = answerLatex(value.hi)?.latex ?? ''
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
	return { latex: `${mantissa} \\times 10^{${Number(exponent)}}`, needed: true }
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
	return { latex: `${amount}\\,${latex}`, needed: powered }
}

/** A list: a grid (rows of the same length, more than one each) as a matrix in brackets, else its items in a row. */
function listLatex(value: unknown[]): AnswerLatex | null {
	const isGrid = value.length > 1 && value.every((row) => Array.isArray(row) && row.length > 1 && row.length === (value[0] as unknown[]).length)
	if (!isGrid) return joined(value.flat().map(answerLatex))
	const rows = (value as unknown[][]).map((row) => row.map((cell) => answerLatex(cell)?.latex ?? '').join(' & '))
	return { latex: `\\begin{bmatrix} ${rows.join(' \\\\ ')} \\end{bmatrix}`, needed: true }
}

/** Items in a row, comma-separated as a note shows them; typeset where any of them needs it. */
function joined(items: (AnswerLatex | null)[]): AnswerLatex {
	const shown = items.filter((item): item is AnswerLatex => item !== null)
	return { latex: shown.map((item) => item.latex).join(',\\ '), needed: shown.some((item) => item.needed) }
}

/*
	──────────────────────────────
	   Drawing answers
	──────────────────────────────
*/

/**
 * Whether MathJax is on the page, which `renderMath` needs: MathJax 3 sets its global `MathJax` once loaded,
 * by Obsidian's `loadMathJax` (`variables/index.ts` asks for it) or by Obsidian drawing maths of its own.
 */
const mathJaxLoaded = () => (globalThis as { MathJax?: unknown }).MathJax !== undefined

/**
 * The LaTeX to draw for an answer, or null when it shows as text: the mode says so, MathJax isn't loaded
 * yet, the answer is an error or already written, or it is in code (where nothing is maths).
 * @param mode - the setting; absent counts as never
 */
export function typesetLatex(answer: Answer, mode: TypesetMode | undefined): string | null {
	if (!mathJaxLoaded() || (mode !== 'always' && mode !== 'needed')) return null
	if (!('value' in answer.result) || answer.query.written || answer.query.inCode) return null
	const latex = answerLatex(answer.result.value)
	if (!latex || (mode === 'needed' && !latex.needed)) return null
	return latex.latex
}

let finishing = false

/** Draws LaTeX with Obsidian's MathJax, and flushes MathJax's stylesheet once the drawing is on the page. */
function drawLatex(latex: string): HTMLElement {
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
	el.append(drawLatex(latex))
}

/**
 * The second way to write an answer into the note: as LaTeX, `$\frac{1}{2}$`, after its spacing. Null for an
 * answer with no value, one already written, or one in code (where `$` is no maths): those write as usual.
 */
export function latexToWrite(answer: Answer): string | null {
	if (!('value' in answer.result) || answer.query.written || answer.query.inCode) return null
	const latex = answerLatex(answer.result.value)
	return latex ? `${answerSpacing(answer)}$${latex.latex}$` : null
}

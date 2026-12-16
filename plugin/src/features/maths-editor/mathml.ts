/*
	──────────────────────────────
	        MathML as LaTeX
	──────────────────────────────
	Reads MathML pasted into a field and gives the LaTeX the field takes. MathML comes from a web page
	(Wikipedia, MathJax), from Word ("copy as MathML") and from Obsidian's own reading view, whose MathJax
	keeps MathML beside the drawing for screen readers. A TeX annotation, where the MathML carries one
	(Wikipedia's does), is the author's own LaTeX and wins; otherwise the layout elements are written out.
	Symbols are written as the notation table spells them (`≤` → `\le`), so pasted maths reads like typed.

	→ NOTE: layout ("presentation") MathML only. Content MathML (`<apply>`, `<ci>`) has no layout to
	  read and comes out as its text. A fraction without a line (`linethickness="0"`, a binomial's inside)
	  comes out as a fraction. One in a display style of its own (`<mstyle displaystyle="true">`, MathJax's
	  `\dfrac`) comes out full size, `\dfrac`.
	→ GOTCHA: an HTML parser keeps a namespace prefix in the element's name (`mml:mi`, from Word), so
	  names are compared without it.
*/

import { combiningOperators, divideSign, minusSign, symbolWords, timesSigns, type FractionSize, type PaperSymbol } from '../math/notation-symbols'

/** The table's symbols that stand alone (not templates with boxes), by their character. */
const tableSymbols = new Map(
	[...combiningOperators, ...symbolWords, ...Object.values<PaperSymbol>(timesSigns), divideSign, minusSign]
		.filter((entry) => !entry.latex.includes('#?'))
		.map((entry) => [entry.symbol, entry.latex])
)

/** Characters the table has only as templates, or not at all. */
const moreSymbols = new Map(
	Object.entries({
		'∑': '\\sum',
		'∏': '\\prod',
		'∐': '\\coprod',
		'∫': '\\int',
		'∬': '\\iint',
		'∭': '\\iiint',
		'∮': '\\oint',
		'⋃': '\\bigcup',
		'⋂': '\\bigcap',
		'√': '\\surd',
		'∗': '*',
		'∂': '\\partial',
		'∇': '\\nabla',
		'∪': '\\cup',
		'∩': '\\cap',
		'⊂': '\\subset',
		'⊃': '\\supset',
		'⊆': '\\subseteq',
		'⊇': '\\supseteq',
		'∉': '\\notin',
		'∋': '\\ni',
		'∅': '\\emptyset',
		'¬': '\\neg',
		'∧': '\\land',
		'∨': '\\lor',
		'≡': '\\equiv',
		'∼': '\\sim',
		'≅': '\\cong',
		'∝': '\\propto',
		'≪': '\\ll',
		'≫': '\\gg',
		'⋯': '\\cdots',
		'⋮': '\\vdots',
		'⋱': '\\ddots',
		'′': "'",
		'″': "''",
		'°': '^\\circ',
		'↔': '\\leftrightarrow',
		'⇐': '\\Leftarrow',
		'↦': '\\mapsto',
		'⟨': '\\langle',
		'⟩': '\\rangle',
		'‖': '\\|',
		'∣': '|',
		'ε': '\\varepsilon',
		'φ': '\\varphi',
		'ϑ': '\\vartheta',
		'ℝ': '\\mathbb{R}',
		'ℕ': '\\mathbb{N}',
		'ℤ': '\\mathbb{Z}',
		'ℚ': '\\mathbb{Q}',
		'ℂ': '\\mathbb{C}',
		'ℏ': '\\hbar',
		'ℓ': '\\ell',
		'{': '\\{',
		'}': '\\}',
		'#': '\\#',
		'$': '\\$',
		'%': '\\%',
		'&': '\\&',
		_: '\\_',
		'\\': '\\backslash',
		'~': '\\sim'
	})
)

/** MathML's invisible operators (function application, invisible times, separator, plus): nothing to write. */
const invisible = /[⁡-⁤]/gu

/** Multi-letter identifiers that are LaTeX operator names (`sin` → `\sin`). */
const operatorNames = new Set(
	'sin cos tan sec csc cot sinh cosh tanh coth arcsin arccos arctan log ln lg exp lim max min sup inf det gcd deg dim ker arg hom Pr liminf limsup'.split(
		' '
	)
)

/** The operators whose limits go under and over them (`∑` with `munderover` → `\sum_{…}^{…}`). */
const takesLimits = /^\\(?:sum|prod|coprod|int|iint|iiint|oint|bigcup|bigcap|lim|max|min|sup|inf|liminf|limsup)$/

/** A `mathvariant` and the LaTeX style that writes it. */
const variants: Record<string, string> = {
	bold: '\\mathbf',
	'double-struck': '\\mathbb',
	fraktur: '\\mathfrak',
	script: '\\mathcal',
	normal: '\\mathrm'
}

/** Accents written over a base, by the character `mover` puts there. */
const overAccents: Record<string, string> = {
	'¯': '\\overline',
	'‾': '\\overline',
	_: '\\overline',
	'^': '\\hat',
	ˆ: '\\hat',
	'→': '\\vec',
	'⃗': '\\vec',
	'˙': '\\dot',
	'.': '\\dot',
	'¨': '\\ddot',
	'~': '\\tilde',
	'˜': '\\tilde',
	ˇ: '\\check',
	'´': '\\acute',
	'`': '\\grave',
	'˘': '\\breve',
	'⏞': '\\overbrace'
}

/** Marks written under a base, by the character `munder` puts there. */
const underAccents: Record<string, string> = {
	_: '\\underline',
	'¯': '\\underline',
	'‾': '\\underline',
	'⏟': '\\underbrace'
}

/** The matrix environment for a table between two fences (`(` … `)` → `pmatrix`). */
const fencedMatrices: Record<string, string> = {
	'()': 'pmatrix',
	'[]': 'bmatrix',
	'{}': 'Bmatrix',
	'||': 'vmatrix',
	'‖‖': 'Vmatrix',
	'{': 'cases'
}

/**
 * An element's name without a namespace prefix (`mml:mi` → `mi`). From its tag name, which has the prefix
 * in every DOM (happy-dom takes it out of the local name, browsers don't).
 */
const nameOf = (element: Element) => element.tagName.toLowerCase().replace(/^.*:/, '')

/** An element's child elements. */
const childrenOf = (element: Element) => [...element.children]

/** The text of a token element, without the spaces around it. */
const textOf = (element: Element) => (element.textContent ?? '').trim()

/**
 * @description Joins LaTeX pieces, with a space where a command would otherwise run into a letter
 * (`\alpha` and `x` → `\alpha x`, not the command `\alphax`).
 */
function joinLatex(pieces: string[]): string {
	let result = ''
	for (const piece of pieces) {
		if (!piece) continue
		result += /\\[A-Za-z]+$/.test(result) && /^[A-Za-z]/.test(piece) ? ` ${piece}` : piece
	}
	return result
}

/** A character as LaTeX: the table's command for it, an escaped special character, or itself. */
const symbolLatex = (char: string) => tableSymbols.get(char) ?? moreSymbols.get(char) ?? char

/** The text of a number or an operator as LaTeX, symbol by symbol. */
const tokenLatex = (text: string) => joinLatex([...text.replace(invisible, '')].map(symbolLatex))

/** Text for `\text{…}`, with LaTeX's special characters escaped. */
const textLatex = (text: string) => text.replace(/[\\{}$&#^_%~]/g, (char) => (char === '\\' ? '\\textbackslash{}' : `\\${char}`))

/** A base for a script or an accent: braced unless it is one symbol or one command. */
const asBase = (latex: string) => (/^(?:[^\\{}\s]|\\[A-Za-z]+|\\.)$/u.test(latex) ? latex : `{${latex}}`)

/** `mi`: one letter (in its style, if it has one), an operator name, or a word set upright. */
function identifierLatex(element: Element): string {
	const text = textOf(element)
	const variant = variants[element.getAttribute('mathvariant') ?? '']
	if ([...text].length === 1) return variant ? `${variant}{${symbolLatex(text)}}` : symbolLatex(text)
	if (operatorNames.has(text)) return `\\${text}`
	return `${variant ?? '\\mathrm'}{${textLatex(text)}}`
}

/** `mover`: an accent, limits over a large operator, or one thing set over another. */
function overLatex(base: string, over: Element | undefined): string {
	const mark = over && nameOf(over) === 'mo' ? overAccents[textOf(over)] : undefined
	if (mark) return `${mark}{${base}}`
	const above = over ? write(over) : ''
	return takesLimits.test(base) ? `${base}^{${above}}` : `\\overset{${above}}{${base}}`
}

/** `munder`: a line or brace, limits under a large operator, or one thing set under another. */
function underLatex(base: string, under: Element | undefined): string {
	const mark = under && nameOf(under) === 'mo' ? underAccents[textOf(under)] : undefined
	if (mark) return `${mark}{${base}}`
	const below = under ? write(under) : ''
	return takesLimits.test(base) ? `${base}_{${below}}` : `\\underset{${below}}{${base}}`
}

/** `mtable`: a matrix, in `environment` (`matrix` unless fences around it name another). */
function tableLatex(table: Element, environment = 'matrix'): string {
	const rows = childrenOf(table).map((row) => {
		// A labelled row's first cell is its equation number.
		const cells = childrenOf(row).slice(nameOf(row) === 'mlabeledtr' ? 1 : 0)
		return cells.map((cell) => joinLatex(childrenOf(cell).map(write))).join(' & ')
	})
	return `\\begin{${environment}}${rows.join(' \\\\ ')}\\end{${environment}}`
}

/**
 * @description A table between fences as one matrix environment (`(` table `)` → `pmatrix`), when the
 * pieces are exactly that.
 * @returns the LaTeX, or null when they aren't a fenced table
 */
function fencedTable(open: string, table: Element | undefined, close: string): string | null {
	const environment = fencedMatrices[open + close]
	return table && nameOf(table) === 'mtable' && environment ? tableLatex(table, environment) : null
}

/** `mrow` and the like: their children in a row, or a matrix when the row is a fenced table. */
function rowLatex(element: Element): string {
	const children = childrenOf(element)
	const isFence = (child: Element | undefined) => child !== undefined && nameOf(child) === 'mo'
	const [first, second, third] = children
	if (children.length === 3 && isFence(first) && isFence(third)) {
		const matrix = fencedTable(textOf(first), second, textOf(third))
		if (matrix) return matrix
	}
	// Cases: a brace on the left only.
	if (children.length === 2 && isFence(first)) {
		const cases = fencedTable(textOf(first), second, '')
		if (cases) return cases
	}
	return joinLatex(children.map(write))
}

/**
 * @description An `mfrac` as a fraction of the size given: `\frac`, or `\dfrac` where a display style makes it full size.
 * @param fraction - the `mfrac` element
 * @param size - its command
 */
function fractionLatex(fraction: Element, size: FractionSize): string {
	const [over, under] = childrenOf(fraction)
	return `\\${size}{${over ? write(over) : ''}}{${under ? write(under) : ''}}`
}

/** One MathML element as LaTeX (see the file note for what each becomes). */
function write(element: Element): string {
	const children = childrenOf(element)
	const [first, second, third] = children
	switch (nameOf(element)) {
		case 'mi':
			return identifierLatex(element)
		case 'mn':
			return tokenLatex(textOf(element))
		case 'mo': {
			// MathJax writes `lim`, `max` and the like as operators (`<mo movablelimits="true">lim</mo>`).
			const text = textOf(element)
			return operatorNames.has(text) ? `\\${text}` : tokenLatex(text)
		}
		case 'mtext': {
			const text = (element.textContent ?? '').replace(/\s+/g, ' ')
			return text.trim() ? `\\text{${textLatex(text)}}` : ''
		}
		case 'ms':
			return `\\text{"${textLatex(textOf(element))}"}`
		case 'mspace':
		case 'annotation':
		case 'annotation-xml':
		case 'none':
		case 'mprescripts':
			return ''
		case 'semantics':
			return first ? write(first) : ''
		case 'mfrac':
			return fractionLatex(element, 'frac')
		case 'mstyle':
			// A full-size fraction: MathJax writes `\dfrac` so, and it stays one (any other style is the note's).
			if (children.length === 1 && nameOf(first) === 'mfrac' && element.getAttribute('displaystyle') === 'true') return fractionLatex(first, 'dfrac')
			return rowLatex(element)
		case 'msqrt':
			return `\\sqrt{${joinLatex(children.map(write))}}`
		case 'mroot':
			return `\\sqrt[${second ? write(second) : ''}]{${first ? write(first) : ''}}`
		case 'msup':
			return `${asBase(first ? write(first) : '')}^{${second ? write(second) : ''}}`
		case 'msub':
			return `${asBase(first ? write(first) : '')}_{${second ? write(second) : ''}}`
		case 'msubsup':
			return `${asBase(first ? write(first) : '')}_{${second ? write(second) : ''}}^{${third ? write(third) : ''}}`
		case 'mover':
			return overLatex(first ? write(first) : '', second)
		case 'munder':
			return underLatex(first ? write(first) : '', second)
		case 'munderover': {
			const base = first ? write(first) : ''
			const below = second ? write(second) : ''
			const above = third ? write(third) : ''
			return takesLimits.test(base) ? `${base}_{${below}}^{${above}}` : `\\underset{${below}}{\\overset{${above}}{${asBase(base)}}}`
		}
		case 'mtable':
			return tableLatex(element)
		case 'mfenced': {
			const open = element.getAttribute('open') ?? '('
			const close = element.getAttribute('close') ?? ')'
			const matrix = children.length === 1 ? fencedTable(open, first, close) : null
			if (matrix) return matrix
			const separator = (element.getAttribute('separators') ?? ',').trim().charAt(0)
			return `${symbolLatex(open)}${children.map(write).join(separator)}${symbolLatex(close)}`
		}
		default:
			// A leaf no case above knows (content MathML's `<ci>`): its text.
			return children.length > 0 ? rowLatex(element) : tokenLatex(textOf(element))
	}
}

/** The encodings of an annotation that holds LaTeX. */
const texEncoding = /^(?:application\/x-tex|application\/x-latex|text\/x-tex|tex|latex)$/i

/** Whether every `{` in `latex` is closed, and nothing closes what wasn't opened. */
function isBalanced(latex: string): boolean {
	let depth = 0
	for (let i = 0; i < latex.length; i++) {
		if (latex[i] === '\\') i++
		else if (latex[i] === '{') depth++
		else if (latex[i] === '}' && --depth < 0) return false
	}
	return depth === 0
}

/**
 * @description An annotation's LaTeX without the style group wrapped around it (Wikipedia's
 * `{\displaystyle x^{2}}` → `x^{2}`): a formula's style is the note's to choose, `$` or `$$`.
 */
function unwrapStyle(latex: string): string {
	const inner = /^\{\\(?:display|text)style\b\s*([\s\S]*)\}$/.exec(latex)?.[1]
	return inner !== undefined && isBalanced(inner) ? inner.trim() : latex
}

/** A `math` element as LaTeX: its TeX annotation, or else its layout written out. */
function mathLatex(math: Element): string {
	const annotation = [...math.getElementsByTagName('*')].find(
		(element) => nameOf(element) === 'annotation' && texEncoding.test(element.getAttribute('encoding') ?? '')
	)
	return annotation ? unwrapStyle(textOf(annotation)) : joinLatex(childrenOf(math).map(write))
}

/** The elements that hold text no reader sees (a pasted page's styles and scripts). */
const unseen = new Set(['style', 'script', 'template'])

/**
 * @description Reads MathML (the file note) as LaTeX.
 * @param markup - MathML, or HTML with MathML in it (the clipboard's `text/html`)
 * @param parser - a parser of the field's window
 * @returns the LaTeX of the `math` elements, in order; or null when there are none, or when the HTML also
 * has text outside them (a paragraph with a formula in it is prose, not maths to paste into a formula)
 * @example mathmlToLatex('<math><mfrac><mi>a</mi><mn>2</mn></mfrac></math>', new DOMParser()) // '\\frac{a}{2}'
 */
export function mathmlToLatex(markup: string, parser: DOMParser): string | null {
	if (!markup) return null
	const body = parser.parseFromString(markup, 'text/html').body
	const maths: Element[] = []
	let prose = false
	const visit = (node: Node) => {
		if (node.nodeType === 3 && node.textContent?.trim()) prose = true
		if (node.nodeType !== 1) return
		const element = node as Element
		if (nameOf(element) === 'math') maths.push(element)
		else if (!unseen.has(nameOf(element))) node.childNodes.forEach(visit)
	}
	body.childNodes.forEach(visit)
	if (maths.length === 0 || prose) return null
	return maths.map(mathLatex).join(' ').trim()
}

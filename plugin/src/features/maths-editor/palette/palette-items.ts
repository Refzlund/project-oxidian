/*
	──────────────────────────────
	   The maths palette's catalogue
	──────────────────────────────
	What the palette offers, grouped as Maple's palettes are (Calculus, Operators, Relations, Sets, Logic,
	Greek), with the calculations' functions (Functions), and how its search finds an item. Pure: no editor,
	no MathLive.

	→ KEY: a template's boxes are `#?` (MathLive's placeholder), each in a group or a matrix cell of its
	  own, so an unfilled box is written into the note as an empty group or an empty cell (`latex-edit.ts`).
	→ NOTE: the symbols a word also types (`alpha`, `sqrt`, `>=`) come from `math/notation-symbols.ts`, so
	  the palette and typing write the same LaTeX for them; so do `×`, `·` and `÷`, which calculations read.
*/

import { combiningOperators, divideSign, greekLetters, symbolWords, timesSigns, type NotationSymbol, type PaperSymbol } from '../../math/notation-symbols'

/** One template or symbol the palette offers. */
export interface PaletteItem {
	/** What it is called, for its tooltip and the search. */
	name: string
	/** What it writes, with `#?` for each empty box. */
	latex: string
	/** Other words the search finds it by (what is typed for it, a symbol's character). */
	keywords: string[]
}

/** A group of the palette, as Maple groups them. */
export interface PaletteGroup {
	name: string
	items: PaletteItem[]
}

/** The shared table's entry for what is typed (`>=`, `sqrt`), for an item made from it. */
function shared(typed: string, name: string): PaletteItem {
	const symbol = [...combiningOperators, ...symbolWords].find((entry) => entry.typed === typed) as NotationSymbol
	return { name, latex: symbol.latex, keywords: [typed, symbol.symbol] }
}

/** The shared table's symbol that nothing typed becomes (`×`), for an item made from it. */
const paper = (symbol: PaperSymbol, name: string, ...keywords: string[]): PaletteItem => ({ name, latex: symbol.latex, keywords: [symbol.symbol, ...keywords] })

/** An item with its own LaTeX (not in the shared table). */
const item = (name: string, latex: string, ...keywords: string[]): PaletteItem => ({ name, latex, keywords })

/** The palette, in order. */
export const paletteGroups: readonly PaletteGroup[] = [
	{
		name: 'Calculus',
		items: [
			item('Fraction', '\\frac{#?}{#?}', '/', 'divide', 'over'),
			item('Power', '{#?}^{#?}', '^', 'exponent', 'superscript'),
			item('Subscript', '{#?}_{#?}', '_', 'index'),
			shared('sqrt', 'Square root'),
			item('Root', '\\sqrt[{#?}]{#?}', 'nth root', 'cube root'),
			shared('int', 'Integral'),
			item('Indefinite integral', '\\int{#?}\\,\\mathrm{d}{#?}', 'antiderivative'),
			shared('sum', 'Sum'),
			shared('prod', 'Product'),
			shared('lim', 'Limit'),
			item('Derivative', '\\frac{\\mathrm{d}}{\\mathrm{d}{#?}}{#?}', 'differentiate', 'd/dx'),
			item('Partial derivative', '\\frac{\\partial}{\\partial{#?}}{#?}', 'partial'),
			item('Absolute value', '\\left|{#?}\\right|', 'abs', 'modulus'),
			item('Brackets', '\\left({#?}\\right)', 'parentheses'),
			item('Matrix', '\\begin{pmatrix}#? & #?\\\\#? & #?\\end{pmatrix}', 'pmatrix', 'array'),
			item('Binomial', '\\binom{#?}{#?}', 'choose', 'combinations'),
			shared('inf', 'Infinity')
		]
	},
	{
		// The calculations' own functions, written as typing a name and `(` writes them (`calculation-words.ts`).
		name: 'Functions',
		items: [
			item('Solve', '\\operatorname{SOLVE}\\left({#?},{#?}\\right)', 'SOLVE', 'equation', 'unknown'),
			item('Derivative of', '\\operatorname{D}\\left({#?},{#?}\\right)', 'D', 'differentiate'),
			item('Antiderivative', '\\operatorname{INTEGRAL}\\left({#?},{#?}\\right)', 'INTEGRAL'),
			item('Limit of', '\\operatorname{LIMIT}\\left({#?},{#?},{#?}\\right)', 'LIMIT'),
			item('Sum of terms', '\\operatorname{SUMOF}\\left({#?},{#?},{#?},{#?}\\right)', 'SUMOF', 'series')
		]
	},
	{
		name: 'Operators',
		items: [
			paper(timesSigns.cross, 'Times', 'multiply'),
			paper(divideSign, 'Divided by'),
			paper(timesSigns.dot, 'Dot', 'multiply'),
			shared('+-', 'Plus or minus'),
			item('Minus or plus', '\\mp', '∓'),
			item('Compose', '\\circ', '∘'),
			item('Nabla', '\\nabla', '∇', 'gradient', 'del'),
			item('Partial', '\\partial', '∂'),
			item('Factorial', '!', 'factorial'),
			shared('...', 'Ellipsis')
		]
	},
	{
		name: 'Relations',
		items: [
			item('Equals', '=', '='),
			shared('!=', 'Not equal'),
			shared('<=', 'Less or equal'),
			shared('>=', 'Greater or equal'),
			shared('~=', 'Approximately'),
			item('Identical', '\\equiv', '≡', 'congruent'),
			item('Proportional', '\\propto', '∝'),
			item('Much less', '\\ll', '≪'),
			item('Much greater', '\\gg', '≫'),
			shared('->', 'Tends to'),
			shared('=>', 'Implies'),
			shared('<=>', 'If and only if')
		]
	},
	{
		name: 'Sets',
		items: [
			shared('elem', 'Element of'),
			item('Not an element of', '\\notin', '∉'),
			item('Subset', '\\subset', '⊂'),
			item('Subset or equal', '\\subseteq', '⊆'),
			item('Union', '\\cup', '∪'),
			item('Intersection', '\\cap', '∩'),
			item('Minus', '\\setminus', '∖', 'difference'),
			item('Empty set', '\\emptyset', '∅'),
			item('Natural numbers', '\\mathbb{N}', 'ℕ'),
			item('Integers', '\\mathbb{Z}', 'ℤ'),
			item('Rationals', '\\mathbb{Q}', 'ℚ'),
			item('Reals', '\\mathbb{R}', 'ℝ'),
			item('Complex numbers', '\\mathbb{C}', 'ℂ'),
			item('Set', '\\left\\{{#?}\\right\\}', 'braces')
		]
	},
	{
		name: 'Logic',
		items: [
			item('And', '\\land', '∧'),
			item('Or', '\\lor', '∨'),
			item('Not', '\\lnot', '¬'),
			shared('forall', 'For all'),
			shared('exists', 'There exists'),
			item('There is none', '\\nexists', '∄'),
			item('Therefore', '\\therefore', '∴'),
			item('Because', '\\because', '∵')
		]
	},
	{
		name: 'Greek',
		items: greekLetters.map((letter) => ({ name: letter.typed, latex: letter.latex, keywords: [letter.symbol] }))
	}
]

/**
 * @description The palette's items matching a search: every word of the search starts a word of an item's
 * name or of one of its keywords (`int` finds Integral, `less eq` finds Less or equal, `>=` finds it too).
 * @param query - what was typed in the search; blank gives every group
 * @returns the groups with matching items, empty groups left out
 */
export function searchPalette(query: string): PaletteGroup[] {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
	if (terms.length === 0) return [...paletteGroups]
	const matches = (entry: PaletteItem) => {
		const words = [entry.name, ...entry.keywords].flatMap((text) => text.toLowerCase().split(/\s+/))
		return terms.every((term) => words.some((word) => word.startsWith(term)))
	}
	return paletteGroups.map((group) => ({ name: group.name, items: group.items.filter(matches) })).filter((group) => group.items.length > 0)
}

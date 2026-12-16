/*
	──────────────────────────────
	   The maths palette's catalogue
	──────────────────────────────
	What the palette offers, grouped as Maple's palettes are (Calculus, Operators, Relations, Sets, Logic,
	Greek), with the calculations' functions (Functions), and how its search finds an item. Pure: no editor,
	no MathLive.

	→ KEY: a template's boxes are `#?` (MathLive's placeholder), each in a group or a matrix cell of its
	  own, so an unfilled box is written into the note as an empty group or an empty cell (`latex-edit.ts`).
	→ KEY: a template's tile shows it with example letters in its boxes (`previewOf`: a/b for a fraction),
	  as Maple's palettes do. Drawn with its boxes empty, a fraction was a dot and a sum a bare ∑: MathLive
	  draws an empty group, and even its own `\placeholder{}`, as nothing in static maths.
	→ KEY: a function shows as a row, not a tile: its name in full, its arguments and what it gives, from
	  the function registry (`functionRow`). Drawn as maths, `\operatorname{INTEGRAL}(…)` was wider than any
	  tile and showed as "TEGRAL".
	→ KEY: the Fraction is a fraction the user writes out, as typing `/` makes one, so a pick writes it at the
	  size the settings choose for typed fractions (`pickedLatex`: `\dfrac` by default). Its tile shows it
	  `\frac`, the size that fits a tile. The derivatives' fractions are notation, and stay `\frac`.
	→ NOTE: the symbols a word also types (`alpha`, `sqrt`, `>=`) come from `math/notation-symbols.ts`, so
	  the palette and typing write the same LaTeX for them; so do `×`, `·` and `÷`, which calculations read.
*/

import { functionDefinitions } from '../../sheets/engine/functions/registry'
import { combiningOperators, divideSign, greekLetters, symbolWords, timesSigns, type FractionSize, type NotationSymbol, type PaperSymbol } from '../../math/notation-symbols'

/** One template, symbol or function the palette offers. */
export interface PaletteItem {
	/** What it is called: its tooltip, its name for a screen reader, and what the search finds it by. */
	name: string
	/** What it writes, with `#?` for each empty box. */
	latex: string
	/** What its tile shows in each box, in order (`a`, `b` for a fraction): one per `#?`. */
	examples: readonly string[]
	/** Other words the search finds it by (what is typed for it, a symbol's character). */
	keywords: string[]
	/** A calculations function's name in the function registry, for its row (`functionRow`). */
	functionName?: string
	/** It is a fraction written out, `\frac` in `latex`: a pick writes it at the typed fractions' size (`pickedLatex`). */
	typedFraction?: true
}

/** A group of the palette, as Maple groups them. */
export interface PaletteGroup {
	name: string
	/** How its items show: tiles of drawn maths, or rows of a function's name and what it gives. */
	layout: 'tiles' | 'rows'
	items: PaletteItem[]
}

/** The shared table's entry for what is typed (`>=`, `sqrt`), for an item made from it. */
function shared(typed: string, name: string, examples: readonly string[] = [], ...keywords: string[]): PaletteItem {
	const symbol = [...combiningOperators, ...symbolWords].find((entry) => entry.typed === typed) as NotationSymbol
	return { name, latex: symbol.latex, examples, keywords: [typed, symbol.symbol, ...keywords] }
}

/** The shared table's symbol that nothing typed becomes (`×`), for an item made from it. */
const paper = (symbol: PaperSymbol, name: string, ...keywords: string[]): PaletteItem => ({ name, latex: symbol.latex, examples: [], keywords: [symbol.symbol, ...keywords] })

/** A symbol with its own LaTeX (not in the shared table). */
const item = (name: string, latex: string, ...keywords: string[]): PaletteItem => ({ name, latex, examples: [], keywords })

/** A template with its own LaTeX: `examples` fill its boxes on its tile. */
const template = (name: string, latex: string, examples: readonly string[], ...keywords: string[]): PaletteItem => ({ name, latex, examples, keywords })

/**
 * A calculations function, written as typing its name and `(` writes it (`calculation-words.ts`), a box for
 * each argument it needs: `boxes` of them.
 */
const call = (functionName: string, boxes: number, ...keywords: string[]): PaletteItem => ({
	name: functionName,
	latex: `\\operatorname{${functionName}}\\left(${Array.from({ length: boxes }, () => '{#?}').join(',')}\\right)`,
	examples: [],
	keywords,
	functionName
})

/** The palette, in order. */
export const paletteGroups: readonly PaletteGroup[] = [
	{
		name: 'Calculus',
		layout: 'tiles',
		items: [
			{ ...template('Fraction', '\\frac{#?}{#?}', ['a', 'b'], '/', 'divide', 'over'), typedFraction: true },
			template('Power', '{#?}^{#?}', ['x', 'n'], '^', 'exponent', 'superscript'),
			template('Subscript', '{#?}_{#?}', ['x', 'n'], '_', 'index'),
			shared('sqrt', 'Square root', ['x']),
			template('nth root', '\\sqrt[{#?}]{#?}', ['n', 'x'], 'root', 'cube root'),
			shared('int', 'Definite integral', ['a', 'b', 'f', 'x']),
			template('Antiderivative', '\\int{#?}\\,\\mathrm{d}{#?}', ['f', 'x'], 'indefinite integral'),
			shared('sum', 'Sum', ['i=1', 'n', 'a_i'], 'series'),
			shared('prod', 'Product', ['i=1', 'n', 'a_i']),
			shared('lim', 'Limit', ['x', 'a', 'f']),
			template('Derivative', '\\frac{\\mathrm{d}}{\\mathrm{d}{#?}}{#?}', ['x', 'f'], 'differentiate', 'd/dx'),
			template('Partial derivative', '\\frac{\\partial}{\\partial{#?}}{#?}', ['x', 'f'], 'partial'),
			template('Absolute value', '\\left|{#?}\\right|', ['x'], 'abs', 'modulus'),
			template('Brackets', '\\left({#?}\\right)', ['x'], 'parentheses'),
			template('Matrix', '\\begin{pmatrix}#? & #?\\\\#? & #?\\end{pmatrix}', ['a', 'b', 'c', 'd'], 'pmatrix', 'array'),
			template('Binomial', '\\binom{#?}{#?}', ['n', 'k'], 'choose', 'combinations'),
			shared('inf', 'Infinity')
		]
	},
	{
		// The calculations' own functions.
		name: 'Functions',
		layout: 'rows',
		items: [
			call('SOLVE', 2, 'equation', 'unknown'),
			call('D', 2, 'derivative', 'differentiate'),
			call('INTEGRAL', 2, 'antiderivative'),
			call('LIMIT', 3),
			call('SUMOF', 4, 'series', 'sum')
		]
	},
	{
		name: 'Operators',
		layout: 'tiles',
		items: [
			paper(timesSigns.cross, 'Times', 'multiply'),
			paper(divideSign, 'Divided by'),
			paper(timesSigns.dot, 'Dot', 'multiply'),
			shared('+-', 'Plus or minus'),
			shared('-+', 'Minus or plus'),
			item('Compose', '\\circ', '∘'),
			item('Nabla', '\\nabla', '∇', 'gradient', 'del'),
			item('Partial', '\\partial', '∂'),
			item('Factorial', '!', 'factorial'),
			shared('...', 'Ellipsis')
		]
	},
	{
		name: 'Relations',
		layout: 'tiles',
		items: [
			item('Equals', '=', '='),
			// `<>` too, which typing makes ≠ as well (Sheets' not-equal).
			shared('!=', 'Not equal', [], '<>'),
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
		layout: 'tiles',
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
			template('Set', '\\left\\{{#?}\\right\\}', ['x'], 'braces')
		]
	},
	{
		name: 'Logic',
		layout: 'tiles',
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
		layout: 'tiles',
		items: greekLetters.map((letter) => ({ name: letter.typed, latex: letter.latex, examples: [], keywords: [letter.symbol] }))
	}
]

/**
 * @description What an item's tile draws: its LaTeX with each box filled by its example (`\frac{a}{b}`), so
 * every box shows; a symbol is its own LaTeX.
 * @param entry - the item
 * @returns LaTeX with no `#?` in it
 */
export function previewOf(entry: PaletteItem): string {
	let box = 0
	return entry.latex.replace(/#\?/g, () => entry.examples[box++] ?? '#?')
}

/**
 * @description What a pick of an item writes: its LaTeX, a written-out fraction at the size the settings
 * choose for typed fractions (see the file note).
 * @param entry - the item picked
 * @param size - the typed fractions' size
 * @example pickedLatex(fraction, 'dfrac') // '\\dfrac{#?}{#?}'
 */
export function pickedLatex(entry: PaletteItem, size: FractionSize): string {
	return entry.typedFraction ? entry.latex.replace(/^\\frac(?![a-zA-Z])/, `\\${size}`) : entry.latex
}

/** What a function's row shows besides its name. */
export interface FunctionRow {
	/** Its arguments as the registry names them: `(equation, unknown)`. */
	args: string
	/** What it gives, in a sentence or less: the registry's description up to its example or its first full stop. */
	description: string
}

/**
 * @description A function item's row (see the file note), read from the function registry when asked: the
 * registry fills itself on first use, which mustn't happen while modules load (`registry.ts`).
 * @param entry - a function item (`functionName` set)
 * @returns its arguments and what it gives; null for an item that is no function, or one the registry lacks
 */
export function functionRow(entry: PaletteItem): FunctionRow | null {
	const definition = entry.functionName ? functionDefinitions.get(entry.functionName) : undefined
	if (!definition) return null
	return { args: definition.signature.slice(definition.name.length), description: firstClause(definition.description) }
}

/**
 * @description A description's opening, short enough for a row: up to its example (`Every solution: SOLVE(…) is …`) or
 * its first full stop.
 * @param description - the registry's description
 */
function firstClause(description: string): string {
	const end = description.search(/[:.](\s|$)/)
	return end < 0 ? description : description.slice(0, end)
}

/**
 * @description The palette's items matching a search: every word of the search starts a word of an item's
 * name, of one of its keywords, or of what a function gives (`int` finds Definite integral, `less eq` finds
 * Less or equal, `>=` finds it too, `solution` finds SOLVE).
 * @param query - what was typed in the search; blank gives every group
 * @returns the groups with matching items, empty groups left out
 */
export function searchPalette(query: string): PaletteGroup[] {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
	if (terms.length === 0) return [...paletteGroups]
	const matches = (entry: PaletteItem) => {
		const words = [entry.name, ...entry.keywords, functionRow(entry)?.description ?? ''].flatMap((text) => text.toLowerCase().split(/[\s(),]+/))
		return terms.every((term) => words.some((word) => word.startsWith(term)))
	}
	return paletteGroups.map((group) => ({ ...group, items: group.items.filter(matches) })).filter((group) => group.items.length > 0)
}

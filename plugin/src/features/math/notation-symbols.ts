/*
	──────────────────────────────
	   Maths notation symbols
	──────────────────────────────
	The one table of what typed characters and words stand for in maths: `>=` is `≥`, `alpha` is `α`,
	`sqrt` is `√` with a box. The maths editor converts from it as you type
	(`features/maths-editor/conversions.ts`). Maths notation in calculations reads the same symbols from
	this table (`variables/note-syntax/notation.ts`), so that `≥` means the same in a maths region and in a
	calculation. It reads from here too the symbols no entry of the table becomes (`×`, `∛`, `²`), which are
	at the end. Of those, the times signs are what `*` becomes, by a conversion of its own (`typedTimesSigns`).

	→ KEY: an entry's `typed` form is its conversion's id: the settings store the ids of the conversions
	  turned off. Renaming one turns it back on for whoever had turned it off.
	→ NOTE: `in` is not here, and must never be: it is the unit keyword in calculations (`5 cm in m`).
	  `elem` is `∈`.
*/

/** One piece of notation: what is typed, and what it stands for. */
export interface NotationSymbol {
	/** What is typed: an operator's characters, or a word. Also its conversion's id. */
	typed: string
	/** How it reads as text and in calculations: the character (`≥`), or a template's sign (`√`, `lim`). */
	symbol: string
	/** What the maths editor writes: LaTeX, with `#?` for each empty box (MathLive's placeholder). */
	latex: string
}

/**
 * Operators typed as two or three characters that are one symbol. Typed in a maths region, each becomes
 * its symbol at once; a longer one wins over a shorter one it starts with (`<=>` over `<=`). Two wait for
 * what comes around them (`conversions.ts`): `!=` and `<-`.
 */
export const combiningOperators: readonly NotationSymbol[] = [
	{ typed: '>=', symbol: '≥', latex: '\\ge' },
	{ typed: '<=', symbol: '≤', latex: '\\le' },
	// Not after a digit, letter or `)`, where `!` is a factorial: `5!=` is 5! followed by `=`.
	{ typed: '!=', symbol: '≠', latex: '\\ne' },
	// Sheets' not-equal, which calculations read already.
	{ typed: '<>', symbol: '≠', latex: '\\ne' },
	{ typed: '~=', symbol: '≈', latex: '\\approx' },
	{ typed: '->', symbol: '→', latex: '\\to' },
	// Only once a space follows: typed straight on, `x<-1` is x < −1.
	{ typed: '<-', symbol: '←', latex: '\\leftarrow' },
	{ typed: '=>', symbol: '⇒', latex: '\\Rightarrow' },
	{ typed: '<=>', symbol: '⇔', latex: '\\Leftrightarrow' },
	{ typed: '+-', symbol: '±', latex: '\\pm' },
	{ typed: '-+', symbol: '∓', latex: '\\mp' },
	{ typed: '...', symbol: '…', latex: '\\ldots' }
]

/** The Greek letters' names and letters, with the capitals that differ from Latin ones. */
const greekNames: [name: string, letter: string][] = [
	['alpha', 'α'],
	['beta', 'β'],
	['gamma', 'γ'],
	['delta', 'δ'],
	// `\epsilon` is the lunate ϵ; the open ε is `\varepsilon`.
	['epsilon', 'ϵ'],
	['zeta', 'ζ'],
	['eta', 'η'],
	['theta', 'θ'],
	['iota', 'ι'],
	['kappa', 'κ'],
	['lambda', 'λ'],
	['mu', 'μ'],
	['nu', 'ν'],
	['xi', 'ξ'],
	['pi', 'π'],
	['rho', 'ρ'],
	['sigma', 'σ'],
	['tau', 'τ'],
	['upsilon', 'υ'],
	['phi', 'ϕ'],
	['chi', 'χ'],
	['psi', 'ψ'],
	['omega', 'ω'],
	['Gamma', 'Γ'],
	['Delta', 'Δ'],
	['Theta', 'Θ'],
	['Lambda', 'Λ'],
	['Xi', 'Ξ'],
	['Pi', 'Π'],
	['Sigma', 'Σ'],
	['Upsilon', 'Υ'],
	['Phi', 'Φ'],
	['Psi', 'Ψ'],
	['Omega', 'Ω']
]
/** The Greek letters, each typed as its name (`alpha` → `α`). */
export const greekLetters: readonly NotationSymbol[] = greekNames.map(([typed, symbol]) => ({ typed, symbol, latex: `\\${typed}` }))

/**
 * Words that become a symbol or a template with boxes. Typed in a maths region, a word becomes its
 * symbol only as a whole word, at a word boundary or after a short pause (`conversions.ts`).
 */
export const symbolWords: readonly NotationSymbol[] = [
	{ typed: 'sqrt', symbol: '√', latex: '\\sqrt{#?}' },
	{ typed: 'int', symbol: '∫', latex: '\\int_{#?}^{#?}{#?}\\,\\mathrm{d}{#?}' },
	{ typed: 'sum', symbol: '∑', latex: '\\sum_{#?}^{#?}{#?}' },
	{ typed: 'prod', symbol: '∏', latex: '\\prod_{#?}^{#?}{#?}' },
	{ typed: 'lim', symbol: 'lim', latex: '\\lim_{{#?}\\to{#?}}{#?}' },
	{ typed: 'inf', symbol: '∞', latex: '\\infty' },
	{ typed: 'forall', symbol: '∀', latex: '\\forall' },
	{ typed: 'exists', symbol: '∃', latex: '\\exists' },
	{ typed: 'elem', symbol: '∈', latex: '\\in' },
	...greekLetters
]

/*
	──────────────────────────────
	   Symbols nothing typed becomes
	──────────────────────────────
	Written on paper, and read by calculations, but no entry of the table above makes them: they come from a
	keyboard that has them, a paste or the palette, so none has a conversion of its own to turn off. The one
	exception: `*` becomes `·` or `×` as the settings choose (`typedTimesSigns`), the maths editor's
	conversion with the id `*` (`conversions.ts`).
*/

/** A symbol nothing typed becomes. */
export interface PaperSymbol {
	/** The character, as calculations read it. */
	symbol: string
	/** What the maths editor writes for it. */
	latex: string
}

/** The times signs, each read as `*`: the cross, the middle dot, and the dot operator Word and MathML use. */
export const timesSigns = {
	cross: { symbol: '×', latex: '\\times' },
	dot: { symbol: '·', latex: '\\cdot' },
	dotOperator: { symbol: '⋅', latex: '\\cdot' }
} as const satisfies Record<string, PaperSymbol>

/**
 * The times signs `*` may become as it is typed in a maths field (a setting): the middle dot, the default,
 * or the cross. The others stay what a paste or the palette brings.
 */
export const typedTimesSigns = ['dot', 'cross'] as const satisfies readonly (keyof typeof timesSigns)[]
export type TypedTimesSign = (typeof typedTimesSigns)[number]

/**
 * The two sizes a fraction is written in, by their LaTeX commands (settings choose one for typed fractions and
 * one for answers): `dfrac`, full size, as display maths draws any fraction; `frac`, the size of where it
 * stands, smaller in a line of text (`$\frac12$`) and in a power. Calculations read both alike.
 */
export const fractionSizes = ['dfrac', 'frac'] as const
export type FractionSize = (typeof fractionSizes)[number]

/** The division sign, read as `/`. */
export const divideSign: PaperSymbol = { symbol: '÷', latex: '\\div' }

/** The minus sign, which is not the hyphen `-`: read as `-`, between two operands and as a sign. */
export const minusSign: PaperSymbol = { symbol: '−', latex: '-' }

/** The cube and fourth roots, written before their operand as `√` is (`∛27`). */
export const rootSigns = { cube: '∛', fourth: '∜' } as const

/** A power written in superscript straight after a number (`3²`, `10⁻³`). */
export const superscripts = {
	/** The digits, each at its own value's index (`²` at 2). */
	digits: '⁰¹²³⁴⁵⁶⁷⁸⁹',
	/** The signs, before the digits only. */
	minus: '⁻',
	plus: '⁺'
} as const

/** The subscript digits, each at its own value's index (`₂` at 2): a fraction's denominator in `¹⁄₂`. */
export const subscriptDigits = '₀₁₂₃₄₅₆₇₈₉'

/** The fraction slash (U+2044), not the solidus `/`: `3⁄4` and `¹⁄₂` are one set fraction. */
export const fractionSlash = '⁄'

/** A fraction Unicode writes as one character (`½`). */
export interface VulgarFraction extends PaperSymbol {
	/** Its numerator. */
	num: number
	/** Its denominator. */
	den: number
}

/** The fractions Unicode writes as one character, each read as its numerator over its denominator. */
export const vulgarFractions: readonly VulgarFraction[] = (
	[
		['½', 1, 2],
		['⅓', 1, 3],
		['⅔', 2, 3],
		['¼', 1, 4],
		['¾', 3, 4],
		['⅕', 1, 5],
		['⅖', 2, 5],
		['⅗', 3, 5],
		['⅘', 4, 5],
		['⅙', 1, 6],
		['⅚', 5, 6],
		['⅐', 1, 7],
		['⅛', 1, 8],
		['⅜', 3, 8],
		['⅝', 5, 8],
		['⅞', 7, 8],
		['⅑', 1, 9],
		['⅒', 1, 10],
		// Zero thirds, from baseball scoring: Unicode has it, so it reads as written.
		['↉', 0, 3]
	] as const
).map(([symbol, num, den]) => ({ symbol, num, den, latex: `\\frac{${num}}{${den}}` }))

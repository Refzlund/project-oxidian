/*
	──────────────────────────────
	   Maths notation symbols
	──────────────────────────────
	The one table of what typed characters and words stand for in maths: `>=` is `≥`, `alpha` is `α`,
	`sqrt` is `√` with a box. The maths editor converts from it as you type
	(`features/maths-editor/conversions.ts`). Maths notation in calculations is to read the same symbols
	in calculations from this table, so that `≥` means the same in a maths region and in a calculation.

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
 * its symbol at once; a longer one wins over a shorter one it starts with (`<=>` over `<=`).
 */
export const combiningOperators: readonly NotationSymbol[] = [
	{ typed: '>=', symbol: '≥', latex: '\\ge' },
	{ typed: '<=', symbol: '≤', latex: '\\le' },
	// Not after a digit, letter or `)`, where `!` is a factorial: `5!=` is 5! followed by `=`.
	{ typed: '!=', symbol: '≠', latex: '\\ne' },
	{ typed: '~=', symbol: '≈', latex: '\\approx' },
	{ typed: '->', symbol: '→', latex: '\\to' },
	{ typed: '=>', symbol: '⇒', latex: '\\Rightarrow' },
	{ typed: '<=>', symbol: '⇔', latex: '\\Leftrightarrow' },
	{ typed: '+-', symbol: '±', latex: '\\pm' },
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

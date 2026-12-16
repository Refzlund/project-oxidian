import { hasComparison, parseStrict, variablesOf } from './expression'
import { variableNameSource } from './reference'

/*
	──────────────────────────────
	   What reads as an equation
	──────────────────────────────
	The scanner's rules for a bold equation (`scan.ts`): a bold span, and what in one is an equation. Here on
	their own so code outside the scanner can ask the same question without importing it: the scanner reaches
	the sheets, and through them the PDF feature, whose escaping (`pdf/core/markdown-escape.ts`) asks it.

	→ KEY: the scanner reads these and nothing else; change a rule here and both change together.
*/

// `\$` is accepted too, for when a plain `$` would be read as the start of inline maths. The expression
// keeps the spaces after `=`: they tell `$x = =10%` (a formula value) from `$x ==10%` (see `formulaValue`).
/** A line that is one assignment: group 1 its name, group 2 its expression. */
export const assignmentLine = new RegExp(`^\\s*\\\\?\\$(${variableNameSource})\\s*=(.*?)\\s*$`, 'u')

/**
 * A bold span on one line, `**…**` or `__…__`: group 1 its marker, group 2 what is inside. Like Markdown, the
 * opening marker is followed directly by text, and the first same marker after it closes it.
 * → GOTCHA: global; read it with `matchAll` (which copies it), never `exec` across callers.
 */
export const boldSpan = /(\*\*|__)(?=[^\s*_])((?:(?!\1)[^\n])+?)\1/g

/**
 * `$x + 2 = 3`: exactly one `=`, maths on both sides, at least one variable, and not an assignment. A side
 * that compares (`$a < $b = 3`) is TRUE or FALSE, so the line is no equation.
 */
export function parseEquation(text: string): { left: string; right: string } | null {
	const content = text.trim()
	if (assignmentLine.test(content)) return null
	const parts = content.split('=')
	if (parts.length !== 2) return null
	const [left, right] = parts.map((p) => p.trim())
	if (!left || !right || /[!<>]$/.test(left)) return null
	const l = parseStrict(left)
	const r = parseStrict(right)
	if (!l || !r || hasComparison(l) || hasComparison(r)) return null
	const all = () => true
	const used = variablesOf(r, all, variablesOf(l, all))
	return used.size > 0 ? { left, right } : null
}

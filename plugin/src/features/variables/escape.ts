import { linePrefixSource } from './query'
import { variableNameSource } from './reference'
import { inlineSpans, opensInlineMaths } from './inline'
import { readsAsNoteMaths } from './expression'

/**
 * Whether a `$` typed after `before` (the line's text up to the cursor) starts a variable that should be
 * written as `\$`. Obsidian reads text between two `$` as inline maths, which would swallow
 * variables; the backslash stops that and is hidden when the note isn't being edited.
 *
 * Escaped:
 * - inside an open reference or calculation: `{{|`, `{{People/Arthur|`, `{{People/Arthur:|`, `{{=|`,
 *   `{{$t = {{$a}} + |` (after a nested `{{…}}` the outer one is still open)
 * - right after an opening bold marker (`**`, `__`, or bold-italic `***`, `___`) at the start of the line,
 *   or after a space, bracket or quote
 * - in a plain assignment's value, right after a bracket, separator or operator: `$avg = AVERAGE(|`,
 *   `$total = $a+|`. There Obsidian would read the `$` as closing inline maths opened by the line's first
 *   `$`, which shows the line as maths and makes it no assignment (see `opensInlineMaths` in inline.ts).
 *   Never after a letter, digit or closing bracket, so maths typed at a line's start (`$E = mc^2$`) stays maths.
 * - in a calculation, in the same places, when the `$` would close inline maths a `$` before it opened, on
 *   this line or an earlier line of the paragraph (Reading view reads maths across them): `$a+|`,
 *   `SIN($x) + COS(|`, `{$x,|`, and `SUM(|` below `$a = 1` and `\$b = 2`. Answering it would show part of the
 *   text as maths. Only when what it would close reads as note maths (see `closesCalculationMaths`), so
 *   LaTeX typed between two `$` (`$x^*$`, `$\mathbb{R}^+$`, `$f(x)=$`) stays maths. A `$` that would close
 *   nothing (the first one in `SIN(|`) is left as typed.
 * - at the start of a line going on with a paragraph whose line above starts with a variable (`$a = 1`,
 *   then `|`): Reading view, unlike Live Preview, closes that line's open `$` with this one and shows both
 *   lines as maths. A line above that closes its own maths (`$E = mc^2$`) leaves the `$` alone.
 * Never inside inline code.
 * @param above - the lines above the cursor's line in its paragraph, joined with `\n` ('' for none; see
 *   `paragraphAbove`). Its last line is the line just above.
 */
export function shouldEscapeDollar(before: string, above = ''): boolean {
	if (before.endsWith('\\')) return false
	const outsideCode = withoutInlineCode(before)
	if (outsideCode === null) return false
	if (isInOpenBraces(outsideCode)) return true
	if (afterOperator.test(outsideCode)) {
		if (plainAssignmentStart.test(outsideCode)) return true
		// A code span crossing into this line can't be told from here: then only this line is read.
		if (closesCalculationMaths(outsideCode, withoutInlineCode(above) ?? '')) return true
	}
	if (quoteMarkersOnly.test(outsideCode) && leavesDollarOpen(above.slice(above.lastIndexOf('\n') + 1))) return true
	return /(^|[\s([>|,;:"'“‘])(\*{2,3}|_{2,3})$/.test(outsideCode)
}

// A bracket, separator or operator: a `$` typed after one can close maths, as it follows no space.
const afterOperator = /[([{,;+\-*/^%&<>=]$/
// Maths ending in a superscript or subscript (`x^`, `x^*`, `Z_+`): LaTeX, not a calculation.
const scriptEnd = /[\^_][-+*/%^<>=]?$/

/**
 * Whether a `$` typed after `before` (a line's text, its code spans blanked) would close inline maths that
 * a `$` before it opened, as Obsidian reads the paragraph (see `inlineSpans`), and that maths is a
 * calculation being typed rather than LaTeX: it holds no `\` but in `\$`, doesn't end in a superscript or
 * subscript, and its part on this line reads as note maths (`$a+`, `SUM(`; an `=` counts, as in
 * `$x = (`). The variable's name comes after the `$`, so a letter stands in for what follows.
 * @param above - the paragraph's lines above, joined with `\n`, their code spans blanked
 */
function closesCalculationMaths(before: string, above: string): boolean {
	const lead = above ? `${above}\n` : ''
	const text = lead + before
	const span = inlineSpans(`${text}$x`).find((s) => s.to === text.length + 1 && text[s.from] === '$')
	if (!span) return false
	const maths = text.slice(span.from)
	if (/\\(?!\$)/.test(maths) || scriptEnd.test(maths.replace(/\s+/g, ''))) return false
	return readsAsNoteMaths(text.slice(Math.max(span.from, lead.length)).replace(/=/g, ' '))
}

// A line that starts a block of its own (a list item, a heading), so nothing above it is in its paragraph.
const startsBlock = /^\s*(?:>\s*)*(?:[-*+]\s|\d+[.)]\s|#{1,6}(?:\s|$))/
// A line no paragraph runs across: blank (in a quote too), a heading, or a code fence.
const endsParagraph = /^\s*(?:>\s*)*(?:$|#{1,6}(?:\s|$)|```|~~~)/

/**
 * The lines above the cursor's line that are in its paragraph, joined with `\n`, as Reading view reads
 * inline maths across them. They stop at a blank line, a heading or a code fence, and above a line that
 * starts a list item or heading of its own.
 * @param linesAbove - the lines above the cursor's line, the nearest last (a few dozen are plenty)
 * @param line - the cursor's line
 */
export function paragraphAbove(linesAbove: string[], line: string): string {
	const taken: string[] = []
	let below = line
	for (let i = linesAbove.length - 1; i >= 0; i--) {
		const above = linesAbove[i].replace(/\r$/, '')
		if (startsBlock.test(below) || endsParagraph.test(above)) break
		taken.unshift(above)
		below = above
	}
	return taken.join('\n')
}

// A line starting with a plain assignment, as the scanner reads one (`- $total =`).
const plainAssignmentStart = new RegExp(`^${linePrefixSource}\\\\?\\$${variableNameSource}[ \\t]*=(?![=>])`, 'u')
// Nothing but quote markers yet: the line goes on with the paragraph above (a list marker or `#` starts a block).
const quoteMarkersOnly = /^\s*(?:>\s*)*$/
// A line starting with a variable after its markers (`$a = 1`, `- \$b = 2`, `$a + 1 =`); group 1 runs from its `$`.
const startsWithVariable = new RegExp(`^${linePrefixSource}(\\\\?\\$${variableNameSource}.*)$`, 'u')

/**
 * Whether `line` starts with a variable whose `$` it doesn't close itself, so Reading view would close it
 * with a `$` starting the next line. An escaped `\$b` counts too: in a run of such lines every `$` after the
 * first is escaped, and the first one's `$` stays open. A heading is a block of its own.
 */
function leavesDollarOpen(line: string): boolean {
	const variable = startsWithVariable.exec(line.replace(/\r$/, ''))
	if (!variable || /^\s*(?:>\s*)*#/.test(line)) return false
	return !opensInlineMaths(variable[1])
}

/** Whether `text` ends inside a `{{` (not `\{{`) that no `}}` has closed yet, counting nested pairs. */
function isInOpenBraces(text: string): boolean {
	let depth = 0
	for (let i = 0; i < text.length - 1; i++) {
		if (text[i] === '{' && text[i + 1] === '{' && text[i - 1] !== '\\') {
			depth++
			i++
		} else if (text[i] === '}' && text[i + 1] === '}' && depth > 0) {
			depth--
			i++
		}
	}
	return depth > 0
}

/** The text with complete inline code spans removed, or null if it ends inside an open code span. */
export function withoutInlineCode(text: string): string | null {
	let result = ''
	let i = 0
	while (i < text.length) {
		if (text[i] !== '`') {
			result += text[i++]
			continue
		}
		let run = 0
		while (text[i + run] === '`') run++
		const fence = '`'.repeat(run)
		const close = text.indexOf(fence, i + run)
		if (close === -1) return null
		result += ' '
		i = close + run
	}
	return result
}

/**
 * After an auto-escape at `cursor`, Backspace should turn `\$` back into a plain `$` (like undoing
 * an autocorrect), e.g. for maths in bold: `**$E=mc^2$**`. Not with rendered editing in Live Preview: the
 * `\` is hidden there, so Backspace deletes the `$` as seen (see auto-escape.ts).
 */
export function isUndoableEscape(textBeforeCursor: string): boolean {
	return textBeforeCursor.endsWith('\\$')
}

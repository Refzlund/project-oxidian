import { paragraphAbove, shouldEscapeDollar } from './escape'
import { separatesArguments } from './function-context'

/** Which of the editor's typing rules are on (they follow the plugin's settings). */
export interface TypingRules {
	/** A `$` that starts a variable is written `\$` (Variables: Escape $ while typing). */
	escapeDollar: boolean
	/** A `;` between a function's arguments is written `,` (Inline maths). */
	separateArguments: boolean
}

/** The typing rules the settings turn on, as the editor's own handlers read them. */
export function typingRulesOf(settings: {
	variables: { enabled: boolean; autoEscape: boolean }
	math: { enabled: boolean }
}): TypingRules {
	return {
		escapeDollar: settings.variables.enabled && settings.variables.autoEscape,
		separateArguments: settings.math.enabled
	}
}

// A code fence's line: text between two of them is code, where neither rule applies.
const fence = /^\s*(?:>\s*)*(?:```|~~~)/

/**
 * What a typed `$` or `;` is written as in a plain text field, which has no editor of its own (a drawing's
 * text when Obsidian's editor can't be opened): `\$` where auto-escape writes it in a note, `,` where a `;`
 * separates a function's arguments, as `auto-escape.ts` and `argument-separator.ts` do in the editor. Null
 * when it is written as typed, also inside a fenced code block.
 * @param textBefore - the field's text before the cursor
 * @param typed - the character typed
 */
export function plainFieldTyping(textBefore: string, typed: string, rules: TypingRules): string | null {
	if (typed !== '$' && typed !== ';') return null
	const lines = textBefore.split('\n')
	const line = lines.pop()!
	if (lines.filter((l) => fence.test(l)).length % 2 === 1) return null

	if (typed === '$') return rules.escapeDollar && shouldEscapeDollar(line, paragraphAbove(lines, line)) ? '\\$' : null
	return rules.separateArguments && separatesArguments(line) ? ',' : null
}

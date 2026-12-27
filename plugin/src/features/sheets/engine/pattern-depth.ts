/** The most groups one inside the other that a regular expression typed by somebody may have. */
const deepest = 100

/** Whether a regular expression is nested deeper than any reader follows. It's then taken as one that can't be read. */
export function nestedTooDeep(pattern: string): boolean {
	let depth = 0
	let inClass = false
	for (let i = 0; i < pattern.length; i++) {
		const char = pattern[i]
		// (What an escape is followed by stands for itself.)
		if (char === '\\') i++
		else if (inClass) inClass = char !== ']'
		else if (char === '[') inClass = true
		else if (char === ')') depth--
		else if (char === '(' && ++depth > deepest) return true
	}
	return false
}

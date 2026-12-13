/**
 * Splits the inside of a list or a call (`-7, 5+1i, INTERVAL(0, 1)`) at its top-level commas, so a
 * comma inside brackets, braces or quotes stays with its item. Items come back trimmed.
 * @param separator - the character to split at; `;` splits a matrix's text into its rows
 * @returns the items, or null when the brackets or quotes don't balance
 * @example splitTopLevel('1, INTERVAL(0, 1), "a,b"') // ['1', 'INTERVAL(0, 1)', '"a,b"']
 */
export function splitTopLevel(text: string, separator = ','): string[] | null {
	const items: string[] = []
	let depth = 0
	let quote: string | null = null
	let start = 0
	for (let i = 0; i < text.length; i++) {
		const char = text[i]
		// A quote inside quotes is doubled (`"a ""b"""`), which closes and opens again, so it needs no case of
		// its own; `\` is an ordinary character there (rule 10), and text saved with `\"` still splits.
		if (quote) {
			if (char === quote) quote = null
			continue
		}
		if (char === '"' || char === "'") quote = char
		else if (char === '(' || char === '{' || char === '[') depth++
		else if (char === ')' || char === '}' || char === ']') {
			if (--depth < 0) return null
		} else if (char === separator && depth === 0) {
			items.push(text.slice(start, i).trim())
			start = i + 1
		}
	}
	if (depth !== 0 || quote) return null
	items.push(text.slice(start).trim())
	return items
}

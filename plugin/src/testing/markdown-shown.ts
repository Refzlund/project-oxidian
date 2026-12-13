/*
	What a Markdown paragraph shows, for tests of text written into notes: Reading view reads `{{…}}` from the
	rendered page (`variables/page-braces.ts`), so a test of what a note writes can ask what its page shows.
	→ NOTE: only what the PDF escapes need: CommonMark's backslash escapes and entities, as Obsidian renders
	  them. No emphasis, links or blocks: what they take out of the text only ever splits it over elements,
	  where one `{{…}}` the note doesn't write is never worked out.
*/

/** The characters entities name here, by name (CommonMark knows them all; these are the ones tests write). */
const named: Record<string, string> = { lbrace: '{', lcub: '{', amp: '&', lt: '<', gt: '>' }

/**
 * @description The text Markdown shows of `markdown`: a backslash before ASCII punctuation dropped, and an
 * entity (`&#123;`, `&#x7B;`, `&lbrace;`) the character it names. Left to right in one pass, as a parser reads
 * it, so `\&#123;` shows `&#123;`.
 * @example shownByMarkdown('\\{&#123;') === '{{'
 */
export function shownByMarkdown(markdown: string): string {
	return markdown.replace(
		/\\([!-/:-@[-`{-~])|&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z]+));/g,
		(whole, escaped?: string, decimal?: string, hex?: string, name?: string) => {
			if (escaped) return escaped
			if (decimal) return String.fromCodePoint(Number(decimal))
			if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
			return named[name ?? ''] ?? whole
		}
	)
}

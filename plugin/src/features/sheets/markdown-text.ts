/**
 * Whether cell text holds Markdown worth rendering (links, emphasis, tags, references, a backslash escape);
 * plain text is shown as it is. Its own module so the value core (`math/value-text.ts`) can ask it without
 * importing the cell display.
 * → NOTE: an escape (`\$`, `\<`, `\[`) counts: a PDF quote's words are stored escaped (`quote-words.ts`), and
 *   drawn as Markdown they show as the PDF has them, where drawn as written their backslashes would show.
 */
export function hasMarkdown(text: string): boolean {
	return /\[\[|\]\(|[*_~=`]{1,2}\S|(^|\s)#[^\s#]|\{\{|https?:\/\/|<[a-z]|\\[!-/:-@[-`{-~]/i.test(text)
}

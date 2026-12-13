/**
 * Whether cell text holds Markdown worth rendering (links, emphasis, tags, references); plain text is shown as it is.
 * Its own module so the value core (`math/value-text.ts`) can ask it without importing the cell display.
 */
export function hasMarkdown(text: string): boolean {
	return /\[\[|\]\(|[*_~=`]{1,2}\S|(^|\s)#[^\s#]|\{\{|https?:\/\/|<[a-z]/i.test(text)
}

/** A line break, as Obsidian reads one: `\r\n`, `\r` or `\n`. */
const BREAK = /\r\n|\r|\n/g;
/** The opening line, after at most one BOM: `---` alone. */
const OPENING = /---(?:\r\n|\r|\n)/y;

/**
 * A note's frontmatter block exactly as written: from the opening `---` line (and a BOM before it) through the
 * closing line and its line break. Where Obsidian 1.15.1 finds one, as the facts reader does (frontmatter.ts): the
 * note starts `---` and a line break, and the first line after it that starts `---` closes it. Empty when the note
 * has none, or its frontmatter never closes. What an on-demand placeholder holds of a note, so its properties stay
 * on the device (see Docs/Selective sync (design).md).
 *
 * @example frontmatterBlock('---\ntags: a\n---\nbody') === '---\ntags: a\n---\n'
 */
export function frontmatterBlock(text: string): string {
	OPENING.lastIndex = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	if (!OPENING.exec(text)) return '';
	for (let at = OPENING.lastIndex; ; ) {
		BREAK.lastIndex = at;
		const lineBreak = BREAK.exec(text);
		if (text.startsWith('---', at)) return lineBreak ? text.slice(0, lineBreak.index + lineBreak[0].length) : text;
		if (!lineBreak) return '';
		at = lineBreak.index + lineBreak[0].length;
	}
}

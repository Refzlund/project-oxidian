import { FM_CLOSE } from './frontmatter';

/**
 * A note's frontmatter block exactly as written: from the opening `---` line through the closing `---` (or `...`)
 * line and its line break. Empty when the note has none, or its frontmatter never closes. What an on-demand
 * placeholder holds of a note, so its properties stay on the device (see Docs/Selective sync (design).md).
 *
 * @example frontmatterBlock('---\ntags: a\n---\nbody') === '---\ntags: a\n---\n'
 */
export function frontmatterBlock(text: string): string {
	const open = /^---[ \t]*\r?\n/.exec(text);
	if (!open) return '';
	let at = open[0].length;
	for (;;) {
		const nl = text.indexOf('\n', at);
		const end = nl < 0 ? text.length : nl;
		if (FM_CLOSE.test(text.slice(at, end).replace(/\r$/, ''))) return text.slice(0, nl < 0 ? text.length : nl + 1);
		if (nl < 0) return '';
		at = nl + 1;
	}
}

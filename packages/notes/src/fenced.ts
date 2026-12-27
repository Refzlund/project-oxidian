/** A fenced block found in a note. */
export interface FencedBlock {
	/** Start of the opening fence line. */
	from: number;
	/** End of the closing fence line (or of the note, when the block isn't closed). */
	to: number;
	/** The text between the fences. */
	source: string;
	/** Where `source` starts. */
	contentFrom: number;
	closed: boolean;
}

/**
 * The fenced blocks of one language in a note, skipping frontmatter and other code blocks (the same rules
 * as `findDrawingBlocks` in `@oxidian/drawing/format`, which only knows drawings).
 * @param language - the fence's info word in lower case; a note's own is compared without case
 */
export function findFencedBlocks(text: string, language: string): FencedBlock[] {
	const blocks: FencedBlock[] = [];
	let offset = 0;
	let index = 0;
	let inFrontmatter = false;
	let fence: { marker: string; language: string; from: number; contentFrom: number } | null = null;

	for (const line of text.split('\n')) {
		const lineStart = offset;
		offset += line.length + 1;
		const content = line.replace(/\r$/, '');
		if (index++ === 0 && content === '---') {
			inFrontmatter = true;
			continue;
		}
		if (inFrontmatter) {
			if (content === '---' || content === '...') inFrontmatter = false;
			continue;
		}
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence.marker[0] === '`' ? '`' : '~'}{${fence.marker.length},}\\s*$`);
			if (!close.test(content)) continue;
			if (fence.language === language) {
				blocks.push({
					from: fence.from,
					to: lineStart + content.length,
					source: text.slice(fence.contentFrom, Math.max(fence.contentFrom, lineStart - 1)),
					contentFrom: fence.contentFrom,
					closed: true
				});
			}
			fence = null;
			continue;
		}
		const open = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/.exec(content);
		if (open) fence = { marker: open[1], language: open[2].toLowerCase(), from: lineStart, contentFrom: Math.min(offset, text.length) };
	}
	if (fence?.language === language) blocks.push({ from: fence.from, to: text.length, source: text.slice(fence.contentFrom), contentFrom: fence.contentFrom, closed: false });
	return blocks;
}

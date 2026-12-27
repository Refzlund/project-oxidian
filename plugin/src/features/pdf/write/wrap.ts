import { letterSpans } from '../render/text-fit'

/*
	──────────────────────────────
	  Text in lines, for a copy
	──────────────────────────────
	→ NOTE: apart from `annotations.ts` because the pictures of text (`save/copy-deps.ts`) are wrapped by it too, and
	  that file loads with the plugin: nothing here may need pdf-lib.
*/

/** A word too long for a line, cut into pieces that fit, a letter at least in each: between letters as a reader sees them. */
function cutWord(word: string, width: number, measure: (text: string) => number): string[] {
	const pieces: string[] = []
	let from = 0
	for (const [start, end] of letterSpans(word)) {
		if (start === from || measure(word.slice(from, end)) <= width) continue
		pieces.push(word.slice(from, start))
		from = start
	}
	pieces.push(word.slice(from))
	return pieces
}

/**
 * Splits text into lines that fit `width`: words wrap, and a word too long for a line is cut.
 * @param measure - how wide a text is, in the unit of `width`
 * @param cutsFirst - cut a paragraph's first word too; when not given it stays whole, going past the width
 */
export function wrapLines(text: string, width: number, measure: (text: string) => number, cutsFirst = false): string[] {
	const lines: string[] = []
	for (const paragraph of text.split(/\r?\n/)) {
		let line = ''
		for (const word of paragraph.split(/(\s+)/)) {
			if ((!line && !cutsFirst) || measure((line + word).trimEnd()) <= width) {
				line += word
				continue
			}
			if (line) lines.push(line.trimEnd())
			const pieces = cutWord(word.trimStart(), width, measure)
			line = pieces.pop()!
			for (const piece of pieces) lines.push(piece)
		}
		lines.push(line.trimEnd())
	}
	return lines
}

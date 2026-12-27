/*
	──────────────────────────────
	   The line breaks a note has
	──────────────────────────────
	A program on Windows may end a note's lines with `\r\n`. What Oxidian writes into a note keeps the breaks that are there.

	→ KEY: a line with another break is another line to everything that merges a note. Were a block written with `\n` into
	  such a note, its first change would replace every line of it: two people's first changes at the same moment left two
	  whole blocks, of which only the first is read, and what the other one had typed was gone.
	→ KEY: a text with both kinds keeps both, for the same reason: made alike, every line of one kind would change at once.
*/

/** The break the first line of `text` ends with; `\n` where it has only one line. */
export const firstBreak = (text: string): string => /\r?\n/.exec(text)?.[0] ?? '\n'

/** `text` with every line ending with `\n`: what `withBreaksOf` takes, and what is compared where only a line's words count. */
export const plainBreaks = (text: string): string => text.replaceAll('\r\n', '\n')

/**
 * @description `written` with the line breaks of `there`: a line that is there already keeps its own, and any other gets
 *   that of the line before it (the first one: what the first line there has), so that what stands within a block goes with the
 *   block. Quick for a long text: only one with both kinds is gone through line by line.
 * @param there - the text it goes in the place of
 * @param written - what is written, each line ending with `\n`
 * @example withBreaksOf('a\r\nb\nc\r\n', 'a\nb\nnew\n') // 'a\r\nb\nnew\n'
 */
export function withBreaksOf(there: string, written: string): string {
	if (!there.includes('\r\n')) return written
	if (!/(?:^|[^\r])\n/.test(there)) return written.replaceAll('\n', '\r\n')

	// (By what the line says, in turn: a text can hold one line twice, once with each.)
	const breaks = new Map<string, string[]>()
	for (const line of there.split('\n').slice(0, -1)) {
		const [says, end] = line.endsWith('\r') ? [line.slice(0, -1), '\r\n'] : [line, '\n']
		const ends = breaks.get(says)
		if (ends) ends.push(end)
		else breaks.set(says, [end])
	}
	let before = firstBreak(there)
	const lines = written.split('\n')
	const last = lines.pop()!
	return lines.map((line) => line + (before = breaks.get(line)?.shift() ?? before)).join('') + last
}

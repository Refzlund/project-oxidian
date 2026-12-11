/*
	Ticking a task in a drawing's text: the Nth checkbox drawn is the Nth task line in the Markdown, as
	Obsidian renders them in order. Lines that draw no checkbox aren't counted: task-looking lines in
	fenced code, in `%%` or `<!-- -->` comments, or in `$$` maths blocks.
*/

/**
 * A task line: list marker (or number), any quote marks before it, then `[ ]` / `[x]` followed by a space
 * or the line's end; group 1 is all before the mark.
 */
const taskLine = /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+\[)(.)\](?=\s|$)/
const fence = /^(?:\s*>)*\s*(```|~~~)/

const count = (line: string, mark: string) => line.split(mark).length - 1

/** Whether a line leaves an HTML comment open: its last `<!--` comes after its last `-->`. */
function opensHtmlComment(line: string, open: boolean): boolean {
	const start = line.lastIndexOf('<!--')
	const end = line.lastIndexOf('-->')
	if (start < 0 && end < 0) return open
	return start > end
}

/**
 * `text` with its `index`th task (from 0) ticked, or unticked when it was ticked (any mark but a space
 * counts as ticked, as in Obsidian). Null when there's no such task.
 */
export function toggleTask(text: string, index: number): string | null {
	const lines = text.split('\n')
	let inFence: string | null = null
	let inComment = false
	let inHtml = false
	let inMath = false
	let seen = 0
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]
		if (!inComment && !inHtml && !inMath) {
			const opening = fence.exec(line)
			if (opening) {
				if (!inFence) inFence = opening[1]
				else if (opening[1] === inFence) inFence = null
				continue
			}
		}
		if (inFence) continue

		// (A task line counts by how it starts; what it opens counts from the next line.)
		const task = !inComment && !inHtml && !inMath ? taskLine.exec(line) : null
		if (task && seen++ === index) {
			const mark = task[2] === ' ' ? 'x' : ' '
			lines[i] = task[1] + mark + ']' + line.slice(task[0].length)
			return lines.join('\n')
		}
		if (count(line, '%%') % 2) inComment = !inComment
		if (!inComment) inHtml = opensHtmlComment(line, inHtml)
		if (!inComment && !inHtml && count(line, '$$') % 2) inMath = !inMath
	}
	return null
}

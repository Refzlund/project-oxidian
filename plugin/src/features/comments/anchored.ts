/*
	Which threads a file's text anchors, worked out from the text alone. A thread none of them names is
	detached (Docs/Comments (design).md → When the anchored thing disappears).

	→ KEY: pure on purpose. Hosts only know what they DRAW (Reading view renders part of a note, a sheet hides
	  rows, a PDF shows one page), so asking them would call drawn-elsewhere threads detached.
	→ NOTE: a `<oc-…>` tag inside an inline code span still counts; only fenced code is left out.
*/

/** The fenced blocks whose lines hold drawing elements: a `comment` element anchors its `thread`. */
const elementBlocks = new Set(['oxidian-drawing', 'oxidian-pdf'])
/** The fenced block whose cell lines carry `comments: [{thread, …}]`. */
const sheetBlock = 'oxidian-sheet'

const fenceOpen = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/
const anchorTag = /<oc-([a-z0-9]{8})>/g

/**
 * @description The ids of every thread the text anchors: the opening `<oc-xxxxxxxx>` tags in the note's own
 *   text (outside frontmatter and fenced code), the `thread` of each `comment` element in `oxidian-drawing` and
 *   `oxidian-pdf` blocks, and each `comments[].thread` on cell lines of `oxidian-sheet` blocks. An unclosed
 *   block runs to the end of the text, as the block readers treat it.
 * @param text - the whole file's text
 * @example anchoredThreads('Some <oc-k3a9x2m1>text</oc-k3a9x2m1>') // Set { 'k3a9x2m1' }
 */
export function anchoredThreads(text: string): Set<string> {
	const found = new Set<string>()
	const lines = text.split('\n')
	let fence: { marker: string; language: string } | null = null

	let start = 0
	if (lines[0]?.replace(/\r$/, '') === '---') {
		const close = lines.findIndex((line, n) => n > 0 && /^(---|\.\.\.)\s*$/.test(line))
		if (close > 0) start = close + 1
	}

	for (let n = start; n < lines.length; n++) {
		const line = lines[n].replace(/\r$/, '')
		if (fence) {
			if (closesFence(line, fence.marker)) fence = null
			else if (elementBlocks.has(fence.language)) addElementThread(line, found)
			else if (fence.language === sheetBlock) addCellThreads(line, found)
			continue
		}

		const open = fenceOpen.exec(line)
		if (open) {
			fence = { marker: open[1], language: open[2].toLowerCase() }
			continue
		}
		for (const match of line.matchAll(anchorTag)) found.add(match[1])
	}
	return found
}

/** Whether `line` closes a fence opened with `marker`: the same character, at least as many. */
function closesFence(line: string, marker: string): boolean {
	const char = marker[0] === '`' ? '`' : '~'
	return new RegExp(`^ {0,3}${char}{${marker.length},}\\s*$`).test(line)
}

/** One block line as a JSON object, or null for anything else (headers that aren't objects, broken lines). */
function jsonObject(line: string): Record<string, unknown> | null {
	const trimmed = line.trim()
	if (!trimmed.startsWith('{')) return null
	try {
		const value: unknown = JSON.parse(trimmed)
		return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
	} catch (error) {
		// RECOVER: a damaged line is kept by the block readers as it is, and anchors nothing.
		if (error instanceof SyntaxError) return null
		throw error
	}
}

/**
 * Adds the thread of a drawing or PDF `comment` element line. A PDF pin that couldn't be placed (its page was
 * deleted: `unplaced`) anchors nothing, so its thread is listed as detached, to be placed again.
 */
function addElementThread(line: string, found: Set<string>): void {
	if (!line.includes('"comment"')) return
	const element = jsonObject(line)
	if (element?.type === 'comment' && typeof element.thread === 'string' && element.thread && !element.unplaced) found.add(element.thread)
}

/** Adds every thread named in a sheet cell line's `comments` field. */
function addCellThreads(line: string, found: Set<string>): void {
	if (!line.includes('"comments"')) return
	const comments = jsonObject(line)?.comments
	if (!Array.isArray(comments)) return
	for (const comment of comments) {
		const thread = typeof comment === 'object' && comment !== null ? (comment as { thread?: unknown }).thread : undefined
		if (typeof thread === 'string' && thread) found.add(thread)
	}
}

/**
 * Word-processor style toggling of one kind of inline formatting (bold, italic, a colour, …) on one line.
 * Pure: works on the line's text and the spans of that kind already on it, and returns the edits.
 */

/** A formatted stretch: its opening marker is `from`–`openTo`, its closing marker `closeFrom`–`to`. */
export interface Span {
	from: number
	openTo: number
	closeFrom: number
	to: number
}

export interface Edit {
	from: number
	to: number
	insert: string
}

export interface ToggleResult {
	/** In the line's original offsets, not overlapping, sorted. */
	edits: Edit[]
	/**
	 * Where the cursor goes afterwards, in the new line's offsets. Missing: keep the selection on the same
	 * text (map it through the edits, start after insertions and end before them).
	 */
	cursor?: number
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\t'

/**
 * Toggles the formatting written `open`…`close` for the selection `a`–`b` (line offsets) on `text`, which
 * already holds `spans` of this formatting.
 *
 * - No selection in or at the edge of formatted text: removes the formatting from all of it. While
 *   `typing` at its end, the cursor steps out instead, so what's typed next isn't formatted.
 * - No selection elsewhere: adds an empty pair with the cursor inside, so what's typed is formatted.
 * - A selection that's all formatted: removes the formatting from just that part.
 * - Any other selection: formats it, joining formatted stretches it touches into one.
 */
export function toggleSpan(
	text: string,
	spans: readonly Span[],
	a: number,
	b: number,
	open: string,
	close: string,
	typing = false
): ToggleResult {
	const sorted = [...spans].sort((x, y) => x.from - y.from)
	if (a > b) [a, b] = [b, a]
	if (a === b) return toggleAtCursor(sorted, a, open, close, typing)
	const range = normalize(text, sorted, a, b)
	if (!range) return { edits: [] }
	return allFormatted(text, sorted, ...range) ? unformat(text, sorted, ...range) : format(text, sorted, ...range, open, close)
}

/** Whether all of the selection's text is already formatted (true when it holds only spaces and markers). */
export function isFormatted(text: string, spans: readonly Span[], a: number, b: number): boolean {
	const sorted = [...spans].sort((x, y) => x.from - y.from)
	if (a > b) [a, b] = [b, a]
	const range = normalize(text, sorted, a, b)
	return !range || allFormatted(text, sorted, ...range)
}

/** Formats the selection (joining formatted text it touches); no selection: an empty pair to type into. */
export function formatSpan(text: string, spans: readonly Span[], a: number, b: number, open: string, close: string): ToggleResult {
	const sorted = [...spans].sort((x, y) => x.from - y.from)
	if (a > b) [a, b] = [b, a]
	if (a === b) return { edits: [{ from: a, to: a, insert: open + close }], cursor: a + open.length }
	const range = normalize(text, sorted, a, b)
	return range ? format(text, sorted, ...range, open, close) : { edits: [] }
}

/** Removes the formatting from the selection; no selection: from all the formatted text around the cursor. */
export function clearSpans(text: string, spans: readonly Span[], a: number, b: number): ToggleResult {
	const sorted = [...spans].sort((x, y) => x.from - y.from)
	if (a > b) [a, b] = [b, a]
	if (a === b) {
		const inside = sorted.filter((s) => s.openTo <= a && a <= s.closeFrom)
		if (!inside.length) return { edits: [] }
		const edits = inside.flatMap((s) => [
			{ from: s.from, to: s.openTo, insert: '' },
			{ from: s.closeFrom, to: s.to, insert: '' }
		])
		return { edits: sortEdits(edits), cursor: mapPos(a, edits, 1) }
	}
	const range = normalize(text, sorted, a, b)
	return range ? unformat(text, sorted, ...range) : { edits: [] }
}

/** A selection edge inside a marker moves to the formatted text's edge; spaces at the edges are left out. */
function normalize(text: string, spans: Span[], a: number, b: number): [number, number] | null {
	for (const s of spans) {
		if (s.from <= a && a < s.openTo) a = s.openTo
		else if (s.closeFrom < a && a < s.to) a = s.to
		if (s.closeFrom < b && b <= s.to) b = s.closeFrom
		else if (s.from < b && b < s.openTo) b = s.from
	}
	// Markdown formatting can't start or end with a space.
	while (a < b && isSpace(text[a])) a++
	while (b > a && isSpace(text[b - 1])) b--
	return a < b ? [a, b] : null
}

function toggleAtCursor(spans: Span[], at: number, open: string, close: string, typing: boolean): ToggleResult {
	// In or at the edge of formatted text (the innermost, for nested formatting of the same kind). With
	// its marks hidden, positions just inside and just outside look the same, so they all count.
	const touched = spans.filter((s) => s.from <= at && at <= s.to).pop()
	if (touched) {
		// Typing at its end: what's typed next isn't formatted; pressed again, it is again.
		if (typing && at === touched.closeFrom && touched.openTo < touched.closeFrom) return { edits: [], cursor: touched.to }
		if (typing && at === touched.to && touched.openTo < touched.closeFrom) return { edits: [], cursor: touched.closeFrom }
		const edits = [
			{ from: touched.from, to: touched.openTo, insert: '' },
			{ from: touched.closeFrom, to: touched.to, insert: '' }
		]
		return { edits, cursor: mapPos(at, edits, -1) }
	}
	return { edits: [{ from: at, to: at, insert: open + close }], cursor: at + open.length }
}

/** Every character from `a` to `b` that isn't a space or one of this formatting's markers is formatted. */
function allFormatted(text: string, spans: Span[], a: number, b: number): boolean {
	for (let i = a; i < b; i++) {
		if (isSpace(text[i])) continue
		const span = spans.find((s) => s.from <= i && i < s.to)
		if (!span) return false
	}
	return true
}

/** Each stretch keeps its own markers for the parts left formatted (`_` stays `_`, a colour its colour). */
function unformat(text: string, spans: Span[], a: number, b: number): ToggleResult {
	const edits: Edit[] = []
	for (const s of spans) {
		if (!(s.openTo < b && s.closeFrom > a)) continue
		const open = text.slice(s.from, s.openTo)
		const close = text.slice(s.closeFrom, s.to)
		// Formatted text left before the selection keeps its formatting, closed before any spaces.
		let left = Math.min(a, s.closeFrom)
		while (left > s.openTo && isSpace(text[left - 1])) left--
		if (left > s.openTo) edits.push({ from: left, to: left, insert: close })
		else edits.push({ from: s.from, to: s.openTo, insert: '' })
		let right = Math.max(b, s.openTo)
		while (right < s.closeFrom && isSpace(text[right])) right++
		if (right < s.closeFrom) edits.push({ from: right, to: right, insert: open })
		else edits.push({ from: s.closeFrom, to: s.to, insert: '' })
	}
	return { edits: sortEdits(edits) }
}

/**
 * Formats `a`–`b`, joining the stretches it touches into one. A joined stretch's own markers are kept only
 * when they're the ones being written: the stretches can be written differently (`==x==` joined by a
 * `<o-1>` highlight, `~={underline}` by `<o-2>`), and a stretch opened one way can't be closed another.
 */
function format(text: string, spans: Span[], a: number, b: number, open: string, close: string): ToggleResult {
	const joined = spans.filter((s) => s.to >= a && s.from <= b)
	const from = Math.min(a, ...joined.map((s) => s.from))
	const to = Math.max(b, ...joined.map((s) => s.to))
	const edits: Edit[] = []
	const keepsOpen = joined.find((s) => s.from === from && text.slice(s.from, s.openTo) === open)
	const keepsClose = joined.find((s) => s.to === to && text.slice(s.closeFrom, s.to) === close)
	if (!keepsOpen) edits.push({ from, to: from, insert: open })
	if (!keepsClose) edits.push({ from: to, to, insert: close })
	for (const s of joined) {
		if (s !== keepsOpen) edits.push({ from: s.from, to: s.openTo, insert: '' })
		if (s !== keepsClose) edits.push({ from: s.closeFrom, to: s.to, insert: '' })
	}
	return { edits: sortEdits(edits) }
}

const sortEdits = (edits: Edit[]) => edits.sort((x, y) => x.from - y.from || x.to - y.to)

/** Applies sorted, non-overlapping edits. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
	let result = ''
	let at = 0
	for (const edit of edits) {
		result += text.slice(at, edit.from) + edit.insert
		at = edit.to
	}
	return result + text.slice(at)
}

/** Where `pos` ends up after the edits; `assoc` 1 stays after text inserted at `pos`, -1 before it. */
export function mapPos(pos: number, edits: readonly Edit[], assoc: 1 | -1): number {
	let shift = 0
	for (const edit of edits) {
		if (edit.from > pos || (edit.from === pos && edit.to === pos && assoc < 0)) break
		if (edit.to <= pos) shift += edit.insert.length - (edit.to - edit.from)
		else return edit.from + shift + (assoc > 0 ? edit.insert.length : 0)
	}
	return pos + shift
}

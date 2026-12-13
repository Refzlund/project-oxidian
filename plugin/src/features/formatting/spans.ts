import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { findStyledSpans, type StyledSpan } from './extended'
import { hasMarkTag } from './mark-tags'
import { findMarkSpans, type AnchorSpan } from './marks'
import { knownStyles } from './section-state'
import type { Span } from './toggle'

/** Formatting Obsidian's Markdown parser knows, by the class on its markers. */
export const nativeKinds = {
	bold: 'formatting-strong',
	italic: 'formatting-em',
	strikethrough: 'formatting-strikethrough',
	highlight: 'formatting-highlight',
	code: 'formatting-code'
} as const
export type NativeKind = keyof typeof nativeKinds

/** What each kind inserts (Obsidian's first form). */
export const nativeMarkers: Record<NativeKind, string> = {
	bold: '**',
	italic: '*',
	strikethrough: '~~',
	highlight: '==',
	code: '`'
}

/** A syntax-tree node's classes: Obsidian's token classes, joined with `_`. */
const classesOf = (name: string) => new Set(name.split('_'))

/** Where a line's text isn't Markdown (code, maths, comments): `~=` markers there don't count. */
const skipClass = /code|math|comment|frontmatter|templater/

interface Token {
	from: number
	to: number
	classes: Set<string>
}

function tokensOf(state: EditorState, from: number, to: number): Token[] {
	const tokens: Token[] = []
	syntaxTree(state).iterate({
		from,
		to,
		enter: (node) => {
			if (node.from >= from && node.to <= to && node.from < node.to) {
				tokens.push({ from: node.from, to: node.to, classes: classesOf(node.type.name) })
			}
		}
	})
	return tokens
}

/**
 * The stretches between `from` and `to` where marks are text, not marks (code, maths, comments, frontmatter,
 * Templater), as the parser read them: what `formattingOf` skips.
 */
export function skippedStretches(state: EditorState, from: number, to: number): { from: number; to: number }[] {
	return tokensOf(state, from, to)
		.filter((t) => [...t.classes].some((c) => skipClass.test(c)))
		.map((t) => ({ from: t.from, to: t.to }))
}

const closesKind = (token: Token, kind: NativeKind) => token.classes.has(`${nativeKinds[kind]}-end`)

/**
 * A marker token's part for `kind`. Obsidian makes one token of a run of `*` or `_` that is several
 * markers at once, each part an opener or a closer (`-end`):
 * - `***x***`: italic opens outside bold, and closes outside it;
 * - `*a***b**`: italic closes, then bold opens; `**a***b*`: bold closes, then italic opens.
 * In a run, closers come before openers. A run longer than its markers (`**bold***`) keeps its extra
 * characters as text: a closer is the run's start, an opener its end.
 */
function markerPart(token: Token, kind: NativeKind, closing: boolean): [number, number] {
	if (kind !== 'bold' && kind !== 'italic') return [token.from, token.to]
	const length = token.to - token.from
	const both = token.classes.has(nativeKinds.bold) && token.classes.has(nativeKinds.italic)
	if (!both) {
		const size = Math.min(length, kind === 'bold' ? 2 : 1)
		return closing ? [token.from, token.from + size] : [token.to - size, token.to]
	}
	const other: NativeKind = kind === 'bold' ? 'italic' : 'bold'
	const size = kind === 'bold' ? 2 : Math.max(1, length - 2)
	const otherCloses = closesKind(token, other)
	if (closing === otherCloses) {
		// Both close: bold (inner) first. Both open: italic (outer) first.
		const first = closing ? kind === 'bold' : kind === 'italic'
		return first ? [token.from, token.from + size] : [token.to - size, token.to]
	}
	// One closes and the other opens: the closer first.
	return closing ? [token.from, token.from + size] : [token.to - size, token.to]
}

export interface LineFormatting {
	/** Each native kind's stretches, in document positions. */
	native: Record<NativeKind, Span[]>
	/**
	 * Oxidian's styled stretches, in document positions, in the order they open: marks (`<o-1>…</o-1>`,
	 * styled by the note's formatting section) and the older `~={…}…=~`.
	 */
	styled: StyledSpan[]
	/**
	 * Comment anchors (`<oc-k3a9x2m1>…</oc-k3a9x2m1>`), in document positions, in the order they open. Kept
	 * apart from `styled`: they have no look, and what reads styles (the format bar, "Remove marks without a
	 * style") must never see them.
	 */
	anchors: AnchorSpan[]
	/** Heading marks (`## `), in document positions. */
	headings: [number, number][]
}

/** All the formatting on the line(s) from `from` to `to` (whole lines). */
export function formattingOf(state: EditorState, from: number, to: number): LineFormatting {
	const result: LineFormatting = {
		native: { bold: [], italic: [], strikethrough: [], highlight: [], code: [] },
		styled: [],
		anchors: [],
		headings: []
	}
	// Bold and italic can run over several lines of a paragraph, so the whole paragraphs are read.
	const [paraFrom, paraTo] = paragraphAround(state, from, to)
	const all = tokensOf(state, paraFrom, paraTo)
	const tokens = all.filter((t) => t.to >= from && t.from <= to)
	const open: Partial<Record<NativeKind, [number, number][]>> = {}
	let line = -1
	for (const token of all) {
		const n = state.doc.lineAt(token.from).number
		// A blank line ends a paragraph; markers left open there were never closed.
		if (n !== line) {
			for (let k = line + 1; line > 0 && k < n; k++) {
				if (!state.doc.line(k).text.trim()) {
					for (const key of Object.keys(open) as NativeKind[]) open[key] = []
					break
				}
			}
			line = n
		}
		if (token.classes.has('formatting-header') && token.from >= from && token.to <= to) result.headings.push([token.from, token.to])
		for (const kind of Object.keys(nativeKinds) as NativeKind[]) {
			const cls = nativeKinds[kind]
			if (!token.classes.has(cls)) continue
			if (kind === 'code' && !token.classes.has('inline-code')) continue
			const stack = (open[kind] ??= [])
			if (token.classes.has(`${cls}-end`) && stack.length) {
				const [openFrom, openTo] = stack.pop()!
				const [closeFrom, closeTo] = markerPart(token, kind, true)
				result.native[kind].push({ from: openFrom, openTo, closeFrom, to: closeTo })
			} else if (!token.classes.has(`${cls}-end`)) {
				stack.push(markerPart(token, kind, false))
			}
		}
	}

	for (let pos = from; pos <= to; ) {
		const line = state.doc.lineAt(pos)
		const legacy = line.text.includes('~={')
		const marks = hasMarkTag(line.text)
		if (legacy || marks) {
			const skipped = tokens
				.filter((t) => t.from >= line.from && t.to <= line.to && [...t.classes].some((c) => skipClass.test(c)))
				.map((t) => [t.from - line.from, t.to - line.from] as const)
			const skip = (i: number) => skipped.some(([a, b]) => a <= i && i < b)
			const known = marks ? knownStyles(state) : null
			// Both families in one pass (they pair and nest by the same rules), then split.
			const tags = known ? findMarkSpans(line.text, (id) => known.get(id), skip, 'all') : []
			const placed = <S extends StyledSpan>(s: S): S => ({
				...s,
				from: s.from + line.from,
				openTo: s.openTo + line.from,
				closeFrom: s.closeFrom + line.from,
				to: s.to + line.from
			})
			const found = [...(legacy ? findStyledSpans(line.text, skip) : []), ...tags.filter((s) => s.thread === null)].sort((a, b) => a.from - b.from)
			for (const s of found) result.styled.push(placed(s))
			for (const s of tags) if (s.thread !== null) result.anchors.push(placed(s))
		}
		pos = line.to + 1
	}
	for (const kind of Object.keys(result.native) as NativeKind[]) {
		result.native[kind] = result.native[kind].filter((s) => s.to >= from && s.from <= to).sort((a, b) => a.from - b.from)
	}
	return result
}

/** From the start of the paragraph at `from` to the end of the one at `to` (at most 100 lines further each way). */
function paragraphAround(state: EditorState, from: number, to: number): [number, number] {
	const { doc } = state
	let first = doc.lineAt(from).number
	let last = doc.lineAt(to).number
	for (let i = 0; i < 100 && first > 1 && doc.line(first - 1).text.trim(); i++) first--
	for (let i = 0; i < 100 && last < doc.lines && doc.line(last + 1).text.trim(); i++) last++
	return [doc.line(first).from, doc.line(last).to]
}

/** A span moved to line offsets. */
export const toLine = (s: Span, lineFrom: number): Span => ({
	from: s.from - lineFrom,
	openTo: s.openTo - lineFrom,
	closeFrom: s.closeFrom - lineFrom,
	to: s.to - lineFrom
})

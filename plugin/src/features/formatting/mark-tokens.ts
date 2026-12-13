/*
	──────────────────────────────
	   Marks in Obsidian's editor parser
	──────────────────────────────
	Obsidian's editor parses Markdown with CodeMirror 5's Markdown mode (wrapped by HyperMD). That mode
	reads any inline `<tag` as the start of HTML: the text after it, up to the element's end, is HTML text,
	not Markdown (`<o-1>**bold**</o-1>` would show its asterisks), and Live Preview draws the whole element
	as its own rendered HTML (`cm-html-embed`), which Oxidian can't style. Marks aren't HTML to the writer,
	so this wraps the parser's `token`: when an opening `<o-N>` has just switched it into HTML, it's switched
	back to Markdown and the tag becomes one `oxidian-mark` token. (Closing tags never start HTML there.)
	Comment anchors (`<oc-k3a9x2m1>`) are treated the same way.

	→ KEY: only the token that STARTED HTML at a mark tag is changed; HTML that was already open (a mark
	  inside a `<span>`) is left as Obsidian reads it.
	→ GOTCHA: this reaches into the mode's state (`htmlState`, `f`, `block`, `inline`, as CodeMirror 5's
	  Markdown mode names them). `wrapMarkTokens` checks they're there first and does nothing if not.
	→ GOTCHA: Obsidian's editor doesn't run the Markdown mode directly but under CodeMirror 5's
	  `overlayMode`, whose state keeps the Markdown mode's as `base` (found in Obsidian 1.15.1, in the app
	  itself; the tests' copy of the mode alone had passed). Both shapes are handled.
*/

/** A CodeMirror 5 mode (or a StreamLanguage's parser) as far as it's used here. */
export interface TokenParser {
	token(stream: TokenStream, state: Record<string, unknown>): string | null
	startState(...args: unknown[]): unknown
}

/** CodeMirror's StringStream, as far as it's used here. */
export interface TokenStream {
	string: string
	start: number
	pos: number
	match(pattern: RegExp, consume?: boolean): unknown
}

/** An opening tag of either family (a mark or a comment anchor, see `mark-tags.ts`): both are Oxidian's, not HTML. */
const markTag = /^<(?:o-\d{1,6}|oc-[a-z0-9]{8})>/

/** The classes HTML gave the tag, which it no longer is. */
const htmlClasses = new Set(['tag', 'bracket', 'hmd-html-begin', 'tagName'])

/** CodeMirror 5's Markdown mode state, as far as it's used here. */
type MarkdownState = Record<string, unknown>

const isMarkdownState = (state: unknown): state is MarkdownState =>
	!!state && typeof state === 'object' && typeof (state as MarkdownState).inline === 'function' && typeof (state as MarkdownState).block === 'function' && 'htmlState' in state

/** CodeMirror 5's `overlayMode(base, overlay)` state: Obsidian runs its Markdown mode under an overlay. */
const isOverlayState = (state: unknown): state is { base: MarkdownState; basePos: number } =>
	!!state && typeof state === 'object' && 'basePos' in state && 'overlayPos' in state && isMarkdownState((state as { base?: unknown }).base)

/** The tag's style: the classes HTML gave it dropped, as a mark. */
function markStyle(style: string | null): string {
	return [...(style ?? '').split(' ').filter((c) => c && !htmlClasses.has(c)), 'oxidian-mark'].join(' ')
}

/**
 * Wraps `parser.token` in place so mark tags don't start HTML. Returns the undo, or null when the parser
 * isn't the kind this knows, leaving it alone: CodeMirror 5's Markdown mode, or an overlay over it (as
 * Obsidian's editor runs it). Once undone the wrapper passes everything straight through, even if something
 * wrapped it again since.
 */
export function wrapMarkTokens(parser: TokenParser): (() => void) | null {
	const fresh = parser.startState(4)
	const overlay = isOverlayState(fresh)
	const markdown = overlay ? fresh.base : fresh
	if (!isMarkdownState(markdown)) return null
	const inline = markdown.inline
	const block = markdown.block
	/** Back to Markdown, as before the tag: inline text now, and the next line starts as a normal line. */
	const toMarkdown = (state: MarkdownState) => {
		state.htmlState = null
		state.f = inline
		state.inline = inline
		state.block = block
		state.md_inside = false
	}
	const tagEnd = (stream: TokenStream) => stream.start + markTag.exec(stream.string.slice(stream.start))![0].length
	const original = parser.token
	let active = true

	const plain = function (this: unknown, stream: TokenStream, state: Record<string, unknown>) {
		const wasHtml = state.htmlState != null
		const style = original.call(this, stream, state)
		if (!active || wasHtml || state.htmlState == null || !markTag.test(stream.string.slice(stream.start))) return style
		toMarkdown(state)
		stream.pos = tagEnd(stream)
		return markStyle(style)
	}

	// The overlay runs the Markdown mode only when the stream reaches where that mode stopped (`basePos`), and
	// returns its style for every piece of text up to there: so the tag's end goes into `basePos`, and its
	// style into `baseCur`, which the overlay hands out for the rest of the tag.
	const overlaid = function (this: unknown, stream: TokenStream, state: Record<string, unknown>) {
		const outer = state as { base: MarkdownState; basePos: number; overlayPos: number; baseCur: string | null; overlayCur: string | null; streamSeen: unknown }
		const restarts = stream !== outer.streamSeen || Math.min(outer.basePos, outer.overlayPos) < stream.start
		const baseRuns = restarts || stream.start === outer.basePos
		const wasHtml = outer.base.htmlState != null
		const style = original.call(this, stream, state)
		if (!active || !baseRuns || wasHtml || outer.base.htmlState == null || !markTag.test(stream.string.slice(stream.start))) return style
		toMarkdown(outer.base)
		outer.basePos = tagEnd(stream)
		outer.baseCur = markStyle(outer.baseCur)
		// (Not past the tag, should the Markdown mode's token have run on beyond it; untested: its HTML token
		// for `<o-1>` ends at the tag or before.)
		stream.pos = Math.min(outer.basePos, outer.overlayPos)
		return outer.overlayCur == null ? outer.baseCur : markStyle(style)
	}

	const wrapped = overlay ? overlaid : plain
	parser.token = wrapped
	return () => {
		active = false
		if (parser.token === wrapped) parser.token = original
	}
}

/** Parsers wrapped so far, and how to undo each. */
const wrappedParsers = new WeakMap<object, () => void>()
const undos: (() => void)[] = []

/**
 * Wraps a parser once (see `wrapMarkTokens`). 'wrapped' the first time, 'already' after that, null when the
 * parser isn't one this knows.
 */
export function wrapOnce(parser: TokenParser): 'wrapped' | 'already' | null {
	if (wrappedParsers.has(parser)) return 'already'
	const undo = wrapMarkTokens(parser)
	if (!undo) return null
	wrappedParsers.set(parser, undo)
	undos.push(undo)
	return 'wrapped'
}

/** Undoes every wrapper (when Oxidian unloads). */
export function unwrapAll() {
	for (const undo of undos.splice(0)) undo()
}

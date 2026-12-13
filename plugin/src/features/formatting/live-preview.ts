import { syntaxTree } from '@codemirror/language'
import {
	ChangeSet,
	EditorSelection,
	EditorState,
	findClusterBreak,
	Prec,
	StateEffect,
	StateField,
	Transaction,
	type Extension,
	type Line,
	type Range,
	type TransactionSpec
} from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { editorLivePreviewField, Menu, setIcon } from 'obsidian'
import { clickIntoCallout, editRenderedSelection } from './callout-click'
import { calloutLook, editedLayout, measureRenderedCallout } from './callout-look'
import type { TextStylesSettings, WysiwygSettings } from '../../settings/settings'
import { styleAttributes, type StyledSpan } from './extended'
import { dragSelectionWithImages } from './drag-selection'
import { formatSectionExtension, keepMarksWhole } from './format-section'
import { hasMarkTag } from './mark-tags'
import { calloutsIn, quoteLineAbove, quoteMarks, type Callout } from './callouts'
import { lazyQuoteIndent } from './lazy-quotes'
import { formattingOf, nativeKinds, type LineFormatting, type NativeKind } from './spans'
import type { Span } from './toggle'

export interface FormattingOptions {
	wysiwyg: () => WysiwygSettings
	textStyles: () => TextStylesSettings
}

/** Dispatched to every editor when the settings change. */
export const refreshFormatting = StateEffect.define<null>()

export interface MarkerPair {
	open: string
	close: string
}

/**
 * Formatting a shortcut turned on with nothing selected, for what's typed next at `pos` (like a word
 * processor). Writing an empty pair instead would be read as other Markdown: `****` is a horizontal rule,
 * `~~~~` starts a code block, `====` makes the line above a heading.
 */
export interface PendingFormat {
	pos: number
	/** Outermost first. */
	pairs: MarkerPair[]
	/**
	 * The closing marks a space typed at the end of formatted text stepped over (see `spacesOutside`). Typing
	 * on there moves them after the new text, so it stays one stretch: `**word x**`, not `**word** **x**`.
	 */
	rejoin?: [number, number]
}

export const setPending = StateEffect.define<PendingFormat | null>()
/** Marks Oxidian's own edits, which the marker protection leaves alone. */
const ownEdit = Transaction.userEvent.of('oxidian.format')

export const pendingFormat = StateField.define<PendingFormat | null>({
	create: () => null,
	update(pending, tr) {
		for (const effect of tr.effects) if (effect.is(setPending)) return effect.value
		// Typing elsewhere, or moving the cursor, forgets it.
		if (!pending || tr.docChanged) return null
		const { main } = tr.state.selection
		return tr.state.selection.ranges.length === 1 && main.empty && main.head === pending.pos ? pending : null
	}
})

/**
 * Where the cursor was left by typing (or deleting), while it stays there. A formatting shortcut at the
 * end of formatted text then means "stop formatting what I type", not "remove this formatting".
 */
/** Keeps `typingAt` at the cursor after a shortcut stepped out of (or back into) formatting while typing. */
export const setTypingAt = StateEffect.define<number>()

export const typingAt = StateField.define<number | null>({
	create: () => null,
	update(at, tr) {
		for (const effect of tr.effects) if (effect.is(setTypingAt)) return effect.value
		if (tr.docChanged && (tr.isUserEvent('input') || tr.isUserEvent('delete'))) {
			const { main } = tr.state.selection
			return main.empty ? main.head : null
		}
		if (tr.docChanged || tr.selection) return at !== null && tr.state.selection.main.empty && tr.state.selection.main.head === at ? at : null
		return at
	}
})

/** The one change a transaction makes, if it makes one, and inserts text. */
function singleChange(tr: Transaction): { fromA: number; toA: number; text: string } | null {
	const changes: { fromA: number; toA: number; text: string }[] = []
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ fromA, toA, text: inserted.toString() }))
	return changes.length === 1 && changes[0].text ? changes[0] : null
}

/** The single text insertion a transaction makes, if that's all it does. */
function singleInsertion(tr: Transaction): { at: number; text: string } | null {
	const changes: { fromA: number; toA: number; text: string }[] = []
	tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ fromA, toA, text: inserted.toString() }))
	if (changes.length !== 1 || changes[0].fromA !== changes[0].toA || !changes[0].text) return null
	return { at: changes[0].fromA, text: changes[0].text }
}

/**
 * Text typed where formatting is pending is written inside its markers. Spaces typed first stay outside
 * (Markdown formatting can't start with one), and the formatting keeps waiting after them.
 */
const typePending = EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
	const pending = tr.startState.field(pendingFormat, false)
	// An input method's composition is left alone: rewriting its text mid-composition breaks it.
	if (!pending || !tr.docChanged || !tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return tr
	const insertion = singleInsertion(tr)
	if (!insertion || insertion.at !== pending.pos || insertion.text.includes('\n')) return tr
	const { at, text } = insertion
	const spaces = /^\s*/.exec(text)![0]
	if (spaces === text) {
		return {
			changes: { from: at, insert: text },
			selection: EditorSelection.cursor(at + text.length),
			effects: setPending.of({ ...pending, pos: at + text.length }),
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: true
		}
	}
	const open = pending.pairs.map((p) => p.open).join('')
	const close = [...pending.pairs].reverse().map((p) => p.close).join('')
	const rest = text.slice(spaces.length)
	// Where the typing put the cursor within its text (an auto-paired bracket puts it between the two).
	const typedHead = tr.selection ? tr.newSelection.main.head - at : text.length
	const offset = Math.min(Math.max(typedHead - spaces.length, 0), rest.length)
	const doc = tr.startState.doc
	const rejoin = pending.rejoin
	if (rejoin && rejoin[1] <= at && doc.sliceString(rejoin[0], rejoin[1]) === close) {
		// Obsidian's auto-pairing types `*` as `**` (cursor between): here the second one would only be a
		// stray mark, since the formatting is being continued, so just the typed `*` is kept.
		const paired = text.slice(typedHead)
		const typed = paired && [...paired].every((c) => close.includes(c)) ? text.slice(0, typedHead) : text
		const head = Math.min(typedHead, typed.length)
		// The marks can only move to after a character that can end formatting: not a space, and not one of
		// their own characters (`150 *` + `**` would read as `***`), and not `\` (it would escape them). Until
		// then the text waits outside them.
		const last = typed.trimEnd().slice(-1)
		if (!last || typed !== typed.trimEnd() || close.includes(last) || last === '\\') {
			return {
				changes: { from: at, insert: typed },
				selection: EditorSelection.cursor(at + head),
				effects: head === typed.length ? setPending.of({ ...pending, pos: at + typed.length }) : setPending.of(null),
				userEvent: tr.annotation(Transaction.userEvent),
				scrollIntoView: true
			}
		}
		const typedSpaces = /^\s*/.exec(typed)![0]
		return {
			changes: [
				{ from: rejoin[0], to: rejoin[1] },
				{ from: at, insert: typed + close }
			],
			selection: EditorSelection.cursor(at - (rejoin[1] - rejoin[0]) + Math.max(head, typedSpaces.length)),
			effects: setPending.of(null),
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: true
		}
	}
	return {
		changes: { from: at, insert: spaces + open + rest + close },
		selection: EditorSelection.cursor(at + spaces.length + open.length + offset),
		effects: setPending.of(null),
		userEvent: tr.annotation(Transaction.userEvent),
		scrollIntoView: true
	}
})

/**
 * A line break in Oxidian's styled text (a mark, or `~={…}`), which can't run over a line break: inside it,
 * the style closes before the break and opens again after it, so both lines keep it (as in a word
 * processor); at its start or end, the break goes outside its markers (and outside Markdown emphasis ending
 * or starting there) rather than between them and the text. Image captions are left to the image bar, which
 * has its own Enter. `pasted`: the instance for pasted and dropped text, which must see it after
 * `renumberPaste` has given its marks this note's numbers; the other handles typing.
 */
function lineBreakInStyles(pasted: boolean) {
	return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		if (!tr.docChanged || tr.isUserEvent('input.type.compose')) return tr
		const change = singleChange(tr)
		if (!change || !change.text.includes('\n')) return tr
		const replaced = tr.startState.doc.sliceString(change.fromA, change.toA)
		if (!tr.isUserEvent('input') && !isUnlabelledLineBreak(tr, replaced, change)) return tr
		if ((tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop')) !== pasted) return tr
		const start = tr.startState
		// Obsidian's own Enter in a list, quote or callout replaces the character before the cursor with that
		// character, the break and the line's prefix: only what really changes counts.
		// (Typing only: pasted text is taken as given, even where it starts with what it replaces.)
		const { fromA, toA, text } = pasted ? change : trimmedChange(replaced, change)
		if (!text.includes('\n')) return tr
		const line = start.doc.lineAt(fromA)
		if (toA > line.to || (!hasMarkTag(line.text) && !line.text.includes('~={'))) return tr
		const isStyle = (s: StyledSpan) => !(s.style as { caption?: true }).caption
		// Comment anchors too: each piece of a line split inside one keeps the thread's name.
		const tagged = (f: LineFormatting) => [...f.styled, ...f.anchors]
		const before = tagged(formattingOf(start, line.from, line.to))
		if (!before.some(isStyle)) return tr

		// First what a selection takes away, keeping markers whose partner stays (and dropping the markers of a
		// style whose whole text goes); then the break, as if typed at a cursor where the selection started.
		const deleted = ChangeSet.of(textOfSelection(before, fromA, toA), start.doc.length)
		const mid = start.update({ changes: deleted, filter: false }).state
		const cursor = deleted.mapPos(fromA, -1)
		const midLine = mid.doc.lineAt(cursor)
		const found = formattingOf(mid, midLine.from, midLine.to)
		const styled = tagged(found).filter(isStyle)
		const edges: Span[] = [...styled, ...found.native.bold, ...found.native.italic, ...found.native.strikethrough, ...found.native.highlight]

		// Out past markers that end right here (the end of a styled word) or, failing that, that start right
		// here, so no empty pair of markers is left behind.
		let at = cursor
		for (let s = edges.find((m) => m.closeFrom === at); s; s = edges.find((m) => m.closeFrom === at)) at = s.to
		if (at === cursor) for (let s = edges.find((m) => m.openTo === at); s; s = edges.find((m) => m.openTo === at)) at = s.from
		// The styles still around it close before the break and open again after it, innermost first.
		const around = styled.filter((s) => s.openTo < at && at < s.closeFrom).sort((a, b) => a.from - b.from || b.to - a.to)
		if (at === cursor && !around.length && deleted.empty && fromA === change.fromA && toA === change.toA) return tr
		const doc = mid.doc
		const closers = [...around].reverse().map((s) => doc.sliceString(s.closeFrom, s.to)).join('')
		const openers = around.map((s) => doc.sliceString(s.from, s.openTo)).join('')
		const insert = closers + text + openers
		return {
			changes: deleted.compose(ChangeSet.of({ from: at, insert }, doc.length)),
			selection: EditorSelection.cursor(at + insert.length),
			effects: tr.effects,
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: true
		}
	})
}

/**
 * Obsidian's Shift+Enter (`newlineAndIndentOnly`) sends its line break with no event label: the character
 * before the cursor replaced with itself, a line break and the indentation (or quote marks), with the cursor
 * after it. Unlabelled changes of any other shape (another plugin's, say) are left alone.
 */
function isUnlabelledLineBreak(tr: Transaction, replaced: string, change: { fromA: number; toA: number; text: string }): boolean {
	if (tr.annotation(Transaction.userEvent) !== undefined) return false
	// (Over a selection, Obsidian's `newlineOnly` replaces it with the line break alone.)
	const lineBreak = /^\n[ \t>]*$/
	const shaped = (replaced.length <= 1 && change.text.startsWith(replaced) && lineBreak.test(change.text.slice(replaced.length))) || change.text === '\n'
	if (!shaped) return false
	const { main } = tr.newSelection
	return tr.newSelection.ranges.length === 1 && main.empty && main.head === change.fromA + change.text.length
}

/**
 * A change without the text its replaced and inserted text share at their start. Only the start: Obsidian's
 * list Enter also deletes a space after the cursor, merged into the same change, and the space ending the new
 * line's bullet (`\n- `) would otherwise be taken for that one.
 */
function trimmedChange(replaced: string, change: { fromA: number; toA: number; text: string }): { fromA: number; toA: number; text: string } {
	const { text } = change
	let head = 0
	while (head < replaced.length && head < text.length && replaced[head] === text[head]) head++
	return { fromA: change.fromA + head, toA: change.toA, text: text.slice(head) }
}

/**
 * The stretches to delete for a selection from `from` to `to` among `styled`: its text, without the markers
 * of styles that go on outside it, and with the markers of styles whose whole text it takes.
 */
function textOfSelection(styled: readonly StyledSpan[], from: number, to: number): { from: number; to: number }[] {
	if (from === to) return []
	const kept: [number, number][] = []
	const extra: { from: number; to: number }[] = []
	for (const s of styled) {
		if (s.from >= from && s.to <= to) continue
		if (s.openTo < s.closeFrom && s.openTo >= from && s.closeFrom <= to) {
			if (s.from < from) extra.push({ from: s.from, to: s.openTo })
			if (s.to > to) extra.push({ from: s.closeFrom, to: s.to })
			continue
		}
		if (s.from >= from && s.openTo <= to) kept.push([s.from, s.openTo])
		if (s.closeFrom >= from && s.to <= to) kept.push([s.closeFrom, s.to])
	}
	kept.sort((a, b) => a[0] - b[0])
	const out: { from: number; to: number }[] = []
	let at = from
	for (const [a, b] of kept) {
		if (a > at) out.push({ from: at, to: a })
		at = Math.max(at, b)
	}
	if (at < to) out.push({ from: at, to })
	return [...out, ...extra].sort((a, b) => a.from - b.from)
}

const isLivePreview = (state: EditorState) => state.field(editorLivePreviewField, false) ?? false

interface Hidden {
	/** Marker ranges kept hidden, sorted, not overlapping. */
	ranges: [number, number][]
	/** Quote marks: kept in place but invisible, as Live Preview draws them on other lines. */
	faded: [number, number][]
	/** Hidden or faded marks that start a line (`# `, `> `, `> [!note] `): the cursor doesn't stop before them. */
	prefixes: [number, number][]
	/** Spans whose markers are hidden (both markers). */
	spans: Span[]
	/** Callouts drawn as callouts while editing. */
	callouts: Callout[]
}

/**
 * The markers kept hidden on the lines from `from` to `to`: comment anchors' tags always (in Live Preview,
 * whatever the settings say), and the rest as the settings say.
 */
export function hiddenMarkers(state: EditorState, from: number, to: number, options: FormattingOptions): Hidden {
	const settings = options.wysiwyg()
	const hidden: Hidden = { ranges: [], faded: [], prefixes: [], spans: [], callouts: [] }
	if (!isLivePreview(state)) return hidden
	const start = state.doc.lineAt(from).from
	const end = state.doc.lineAt(to).to
	// (With the settings off only anchors are hidden: lines without one cost nothing more than before.)
	if (!settings.enabled && !state.doc.sliceString(start, end).includes('<oc-')) return hidden
	const formatting = formattingOf(state, start, end)
	// Comment anchors are hidden, protected and stepped over like any hidden marker, with any settings.
	const spans: Span[] = [...formatting.anchors]
	const ranges: [number, number][] = []
	if (settings.enabled) addSettingsMarkers(state, start, end, formatting, settings, options.textStyles(), spans, ranges, hidden)
	for (const s of spans) ranges.push([s.from, s.openTo], [s.closeFrom, s.to])
	ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
	// Overlaps joined; ranges that only touch stay apart, so the cursor can sit between them (`**|**`).
	for (const r of ranges) {
		const last = hidden.ranges[hidden.ranges.length - 1]
		if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1])
		else if (r[0] < r[1]) hidden.ranges.push([...r])
	}
	hidden.spans = spans
	return hidden
}

/**
 * The markers the WYSIWYG settings hide, added to `spans` (stretches whose two markers are hidden), `ranges`
 * (other hidden marks: headings, callout headers) and `hidden` (faded quote marks, line prefixes, callouts).
 */
function addSettingsMarkers(
	state: EditorState,
	start: number,
	end: number,
	formatting: LineFormatting,
	settings: WysiwygSettings,
	styles: TextStylesSettings,
	spans: Span[],
	ranges: [number, number][],
	hidden: Hidden
) {
	for (const kind of Object.keys(nativeKinds) as NativeKind[]) if (settings[kind]) spans.push(...formatting.native[kind])
	if (settings.textStyles && styles.enabled && styles.livePreview) spans.push(...formatting.styled)
	if (settings.headings) {
		ranges.push(...formatting.headings)
		hidden.prefixes.push(...formatting.headings)
	}
	const calloutLines = new Set<number>()
	if (settings.callouts) {
		hidden.callouts = calloutsIn(state, start, end)
		for (const c of hidden.callouts) {
			for (let n = c.firstLine; n <= c.lastLine; n++) calloutLines.add(n)
			// A selection inside the header (Insert callout selects the type to type over) shows it as text.
			const inHeader = state.selection.ranges.some((r) => [r.from, r.to].some((p) => p > c.header[0] && p < c.header[1]))
			for (const r of inHeader ? c.prefixes : [c.header, ...c.prefixes]) {
				if (r[1] < start || r[0] > end) continue
				ranges.push(r)
				hidden.prefixes.push(r)
			}
		}
	}
	if (settings.quotes) {
		for (const mark of quoteMarks(state, start, end)) {
			if (calloutLines.has(state.doc.lineAt(mark[0]).number)) continue
			hidden.faded.push(mark)
			hidden.prefixes.push(mark)
		}
	}
}

const hideMarker = Decoration.replace({})
const fadeMarker = Decoration.mark({ class: 'oxidian-faded-mark' })
/** Fades Obsidian's own `span.cm-formatting-quote` on the line, whichever way the spans nest. */
const quoteLine = Decoration.line({ class: 'oxidian-quote-line' })

/** A callout's `> [!type]` while editing: its icon, and its type as the title when it has none. */
class CalloutHeaderWidget extends WidgetType {
	constructor(
		readonly type: string,
		readonly untitled: boolean,
		readonly icon: string
	) {
		super()
	}

	eq(other: CalloutHeaderWidget) {
		return other.type === this.type && other.untitled === this.untitled && other.icon === this.icon
	}

	toDOM(view: EditorView) {
		const document = view.dom.ownerDocument
		const el = document.createElement('span')
		el.className = this.untitled ? 'oxidian-callout-header is-untitled' : 'oxidian-callout-header'
		const icon = el.appendChild(document.createElement('span'))
		icon.className = 'oxidian-callout-icon'
		icon.setAttribute('aria-label', 'Callout type')
		setIcon(icon, this.icon || 'lucide-pencil')
		icon.addEventListener('mousedown', (event) => event.preventDefault())
		icon.addEventListener('click', (event) => {
			event.preventDefault()
			typeMenu(view, el, this.type).showAtMouseEvent(event)
		})
		if (this.untitled) {
			const title = el.appendChild(document.createElement('span'))
			title.className = 'oxidian-callout-placeholder'
			title.textContent = this.type.charAt(0).toUpperCase() + this.type.slice(1)
		}
		return el
	}

	// Clicks put the cursor at the title, except on the icon, which picks the type.
	ignoreEvent(event: Event) {
		const target = event.target as Element | null
		return typeof target?.closest === 'function' && !!target.closest('.oxidian-callout-icon')
	}
}

/** Obsidian's callout types (aliases left out). */
const calloutTypes = ['note', 'abstract', 'info', 'todo', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote']

/** A menu of callout types for the callout whose header widget is `el`; picking one rewrites `[!type]`. */
function typeMenu(view: EditorView, el: HTMLElement, current: string): Menu {
	const menu = new Menu()
	const doc = view.dom.ownerDocument
	const types = calloutTypes.includes(current) ? calloutTypes : [current, ...calloutTypes]
	for (const type of types) {
		menu.addItem((item) =>
			item
				.setTitle(type.charAt(0).toUpperCase() + type.slice(1))
				.setIcon(calloutLook(type, doc).icon || 'lucide-pencil')
				.setChecked(type === current)
				.onClick(() => {
					if (!el.isConnected) return
					const line = view.state.doc.lineAt(view.posAtDOM(el))
					const m = /\[!([^\]]+)\]/.exec(line.text)
					if (!m) return
					const from = line.from + m.index + 2
					view.dispatch({ changes: { from, to: from + m[1].length, insert: type }, userEvent: 'input' })
				})
		)
	}
	return menu
}

class FormattingPlugin {
	decorations: DecorationSet
	/** Hidden markers, which the cursor steps over. */
	atomic: DecorationSet

	constructor(
		private readonly view: EditorView,
		private readonly options: FormattingOptions
	) {
		;({ decorations: this.decorations, atomic: this.atomic } = this.build(view))
		// Before Obsidian's own click handler on its rendered callouts, which selects the whole callout.
		view.contentDOM.addEventListener('click', this.onClick, true)
		view.contentDOM.addEventListener('keydown', this.onKeyDown, true)
		this.measureCallouts()
	}

	#probe: HTMLElement | null = null

	/**
	 * Hidden copies of an edited callout's title line and text line, in the editor (so the same CSS applies),
	 * to measure how edited lines lay out their text.
	 */
	probe(): HTMLElement {
		if (this.#probe?.isConnected) return this.#probe
		const doc = this.view.dom.ownerDocument
		const host = doc.createElement('div')
		// In the scroller, next to the content, so the same fonts and line height apply (not a .cm-content
		// itself, so nothing looking for the editor's content finds it).
		host.className = 'oxidian-callout-probe'
		host.setAttribute('aria-hidden', 'true')
		const line = (cls: string, text: string, header?: HTMLElement) => {
			const el = host.appendChild(doc.createElement('div'))
			el.className = `cm-line HyperMD-quote oxidian-callout ${cls}`
			if (header) el.append(header)
			const span = el.appendChild(doc.createElement('span'))
			span.className = 'cm-quote cm-quote-1'
			span.textContent = text
		}
		line('oxidian-callout-title HyperMD-callout', 'Title', new CalloutHeaderWidget('note', false, 'lucide-pencil').toDOM(this.view))
		line('oxidian-callout-last', 'Contents')
		this.view.scrollDOM.appendChild(host)
		return (this.#probe = host)
	}

	/**
	 * Takes the layout of a rendered callout on screen, for callouts being edited (see styles.css). New
	 * values change the hidden copy too (icon size, header width), so it measures again until nothing
	 * changes (at most a few rounds).
	 */
	measureCallouts(round = 0) {
		const probe = this.probe()
		this.view.requestMeasure({
			key: this,
			read: (view) => {
				const edited = editedLayout(probe)
				return edited && measureRenderedCallout(view.contentDOM, edited)
			},
			write: (spacing, view) => {
				if (!spacing) return
				let changed = false
				for (const [name, value] of Object.entries(spacing)) {
					if (view.dom.style.getPropertyValue(name) === value) continue
					view.dom.style.setProperty(name, value)
					changed = true
				}
				if (changed && round < 3) this.measureCallouts(round + 1)
			}
		})
	}

	readonly onClick = (event: MouseEvent) => {
		const settings = this.options.wysiwyg()
		if (!settings.enabled || !settings.callouts || !isLivePreview(this.view.state)) return
		clickIntoCallout(this.view, event)
	}

	readonly onKeyDown = (event: KeyboardEvent) => {
		const settings = this.options.wysiwyg()
		if (!settings.enabled || !settings.callouts || !isLivePreview(this.view.state)) return
		editRenderedSelection(this.view, event)
	}

	destroy() {
		this.view.contentDOM.removeEventListener('click', this.onClick, true)
		this.view.contentDOM.removeEventListener('keydown', this.onKeyDown, true)
		for (const name of [...this.view.dom.style]) if (name.startsWith('--oxidian-callout-')) this.view.dom.style.removeProperty(name)
		this.#probe?.remove()
	}

	update(update: ViewUpdate) {
		const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshFormatting)))
		if (
			refreshed ||
			update.docChanged ||
			update.viewportChanged ||
			update.selectionSet ||
			update.focusChanged ||
			syntaxTree(update.state) !== syntaxTree(update.startState) ||
			isLivePreview(update.state) !== isLivePreview(update.startState)
		) {
			;({ decorations: this.decorations, atomic: this.atomic } = this.build(update.view))
		}
		if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet) this.measureCallouts()
	}

	build(view: EditorView): { decorations: DecorationSet; atomic: DecorationSet } {
		const wysiwyg = this.options.wysiwyg()
		const styles = this.options.textStyles()
		const { state } = view
		const marks: Range<Decoration>[] = []
		const hiddenRanges: [number, number][] = []
		const faded = new Map<string, [number, number]>()
		const headers = new Map<string, Callout>()
		const lines = new Map<number, Range<Decoration>>()
		const live = isLivePreview(state)
		for (const { from, to } of view.visibleRanges) {
			const hidden = hiddenMarkers(state, from, to, this.options)
			hiddenRanges.push(...hidden.ranges)
			for (const r of hidden.faded) {
				faded.set(`${r[0]}:${r[1]}`, r)
				const line = state.doc.lineAt(r[0])
				if (!lines.has(line.from)) lines.set(line.from, quoteLine.range(line.from))
			}
			for (const c of hidden.callouts) {
				headers.set(`${c.header[0]}:${c.header[1]}`, c)
				const look = calloutLook(c.type, view.dom.ownerDocument)
				for (let n = Math.max(c.firstLine, state.doc.lineAt(from).number); n <= Math.min(c.lastLine, state.doc.lineAt(to).number); n++) {
					const line = state.doc.line(n)
					const cls = ['oxidian-callout']
					if (n === c.firstLine) cls.push('oxidian-callout-title')
					if (n === c.lastLine) cls.push('oxidian-callout-last')
					// List lines keep Live Preview's hanging indent (see styles.css).
					const isList = (text: string) => /^\s*>\s?\s*(?:[-*+]|\d+[.)])\s/.test(text)
					if (n !== c.firstLine && isList(line.text)) {
						cls.push('oxidian-callout-list')
						// A list right after a paragraph: rendered, the list's margin separates them.
						// (Lines without `>` above continue the line they follow, e.g. the item before.)
						const aboveLine = quoteLineAbove(state, n)
						const above = aboveLine?.text ?? ''
						if (aboveLine && aboveLine.number !== c.firstLine && !isList(above) && !/^\s*>\s*$/.test(above)) cls.push('oxidian-callout-list-start')
					}
					const isBlank = (k: number) => /^\s*>\s*$/.test(state.doc.line(k).text)
					if (n !== c.firstLine && isBlank(n)) {
						// Blank lines a rendered callout shows nothing for: right after the title, after another
						// blank line, at the end, and between list items (only the items' own spacing shows).
						let trailing = true
						for (let k = n + 1; k <= c.lastLine && trailing; k++) trailing = isBlank(k)
						const between = n < c.lastLine && isList(state.doc.line(n - 1).text) && isList(state.doc.line(n + 1).text)
						// (Not the line being typed on, e.g. after Enter at the callout's end.)
						const typingHere = state.selection.ranges.some((r) => r.head >= line.from && r.head <= line.to)
						if (typingHere) cls.push('oxidian-callout-blank-active')
						else if (n - 1 === c.firstLine || isBlank(n - 1) || trailing || between) cls.push('oxidian-callout-collapsed')
						// A paragraph break: as tall as the space between rendered paragraphs.
						else cls.push('oxidian-callout-blank')
					}
					lines.set(
						line.from,
						Decoration.line({
							class: cls.join(' '),
							attributes: { 'data-callout': c.type, style: look.color ? `--callout-color: ${look.color}` : '' }
						}).range(line.from)
					)
				}
			}
			if (!styles.enabled || !styles.livePreview) continue
			const { styled } = formattingOf(state, state.doc.lineAt(from).from, state.doc.lineAt(to).to)
			for (const s of styled) {
				if (s.openTo < s.closeFrom) {
					const { cls, css } = styleAttributes(s.style)
					const style = Object.entries(css)
						.map(([k, v]) => `${k}: ${v}`)
						.join('; ')
					marks.push(Decoration.mark({ class: cls.join(' '), attributes: style ? { style } : undefined }).range(s.openTo, s.closeFrom))
				}
				// Like Obsidian's own markers: hidden in Live Preview unless the cursor is in or next to them.
				if (live && !(wysiwyg.enabled && wysiwyg.textStyles)) {
					const touched = view.hasFocus && state.selection.ranges.some((r) => r.from <= s.to && r.to >= s.from)
					if (!touched) hiddenRanges.push([s.from, s.openTo], [s.closeFrom, s.to])
				}
			}
		}
		const unique = new Map(hiddenRanges.map((r) => [`${r[0]}:${r[1]}`, r]))
		const replaced = [...unique.entries()].map(([key, [from, to]]) => {
			const callout = headers.get(key)
			if (!callout) return hideMarker.range(from, to)
			const look = calloutLook(callout.type, view.dom.ownerDocument)
			return Decoration.replace({ widget: new CalloutHeaderWidget(callout.type, callout.untitled, look.icon) }).range(from, to)
		})
		const fadedMarks = [...faded.values()].map(([from, to]) => fadeMarker.range(from, to))
		return {
			decorations: Decoration.set([...lines.values(), ...marks, ...fadedMarks, ...replaced], true),
			atomic: Decoration.set([...replaced, ...fadedMarks], true)
		}
	}
}

/**
 * Backspace and Delete next to hidden markers delete the visible character beyond them, rather than a
 * marker (which would undo the formatting of everything up to the line's end). Emptying formatted text
 * removes its markers too, but what's typed next there gets that formatting again.
 */
type DeletePlan =
	/** No hidden marks involved: CodeMirror's own command does it. */
	| { kind: 'default'; from: number; to: number }
	/** Nothing to delete (the start of a callout's title). */
	| { kind: 'none' }
	/** Delete `from`–`to`; `pair`: that emptied a stretch, whose formatting waits for typing. */
	| { kind: 'delete'; from: number; to: number; pair?: MarkerPair }

const charCategory = (c: string) => (/\s/.test(c) ? 0 : /[\p{L}\p{N}_]/u.test(c) ? 1 : 2)

function planDelete(state: EditorState, head: number, forward: boolean, group: boolean, options: FormattingOptions): DeletePlan {
	const line = state.doc.lineAt(head)
	const hidden = hiddenMarkers(state, line.from, line.to, options)
	const marks = [...hidden.ranges, ...hidden.faded]
	const skip = (pos: number) => {
		for (let moved = true; moved; ) {
			moved = false
			for (const [a, b] of marks) {
				if (forward ? a === pos && b > pos : b === pos && a < pos) {
					pos = forward ? b : a
					moved = true
				}
			}
		}
		return pos
	}
	const pos = skip(head)
	const lineDefault = (): DeletePlan =>
		forward ? { kind: 'default', from: head, to: Math.min(head + 1, state.doc.length) } : { kind: 'default', from: Math.max(0, head - 1), to: head }
	if (!forward && (pos <= line.from || !line.text.slice(0, pos - line.from).trim()) && pos !== head) {
		const callout = hidden.callouts.find((c) => line.number >= c.firstLine && line.number <= c.lastLine)
		// The start of a callout's title: nothing to delete (deleting `[!note]` would undo the callout).
		if (callout?.firstLine === line.number) return { kind: 'none' }
		// The start of a line inside a callout or quote: joins it to the line above, like a paragraph.
		const quoted = hidden.faded.some(([a]) => state.doc.lineAt(a).number === line.number)
		const aboveQuoted = line.number > 1 && /^\s*>/.test(state.doc.line(line.number - 1).text)
		if (callout || (quoted && aboveQuoted)) return { kind: 'delete', from: line.from - 1, to: head }
		return lineDefault()
	}
	if (forward && pos >= line.to && line.number < state.doc.lines) {
		// The end of a line followed by one in the same callout or quote: joins it, taking the next line's
		// hidden `> ` along (rather than leaving it in the middle of this line).
		const next = state.doc.line(line.number + 1)
		const nextHidden = hiddenMarkers(state, next.from, next.to, options)
		const inSameBlock =
			nextHidden.callouts.some((c) => line.number >= c.firstLine && line.number + 1 <= c.lastLine) ||
			(/^\s*>/.test(line.text) && nextHidden.faded.some(([a]) => state.doc.lineAt(a).number === next.number))
		if (inSameBlock) {
			let end = next.from
			for (const [a, b] of [...nextHidden.prefixes].sort((x, y) => x[0] - y[0])) if (a <= end || !state.doc.sliceString(end, a).trim()) end = Math.max(end, b)
			return { kind: 'delete', from: line.to, to: end }
		}
	}
	if (forward ? pos >= line.to : pos <= line.from) return lineDefault()
	if (pos === head && !group) {
		const next = line.from + findClusterBreak(line.text, head - line.from, forward)
		return forward ? { kind: 'default', from: head, to: next } : { kind: 'default', from: next, to: head }
	}
	// The text to delete, read as if the hidden marks weren't there.
	let from = pos
	let to = pos
	if (!group) {
		if (forward) to = line.from + findClusterBreak(line.text, pos - line.from, true)
		else from = line.from + findClusterBreak(line.text, pos - line.from, false)
	} else {
		// A word processor's Ctrl+Backspace: spaces, then a run of letters (or of other characters).
		let end = pos
		const charAt = (p: number) => state.doc.sliceString(forward ? p : p - 1, forward ? p + 1 : p)
		let category = -1
		while (forward ? end < line.to : end > line.from) {
			end = skip(end)
			if (forward ? end >= line.to : end <= line.from) break
			const c = charCategory(charAt(end))
			if (category === -1 && c === 0) {
				end += forward ? 1 : -1
				continue
			}
			if (category === -1) category = c
			if (c !== category) break
			end += forward ? 1 : -1
		}
		if (forward) to = end
		else from = end
		if (from === to) return lineDefault()
	}
	const emptied = hidden.spans.find((s) => s.openTo >= from && s.closeFrom <= to && s.openTo < s.closeFrom)
	if (emptied && !group) {
		const pair = { open: state.doc.sliceString(emptied.from, emptied.openTo), close: state.doc.sliceString(emptied.closeFrom, emptied.to) }
		return { kind: 'delete', from: emptied.from, to: emptied.to, pair }
	}
	return { kind: 'delete', from, to }
}

/**
 * Backspace and Delete (`group`: Ctrl/Alt+Backspace and Delete) next to hidden marks delete the visible
 * text beyond them, rather than a mark (which would undo the formatting of everything up to the line's
 * end). Emptying formatted text removes its markers too, but what's typed next there gets that
 * formatting again. Works for every cursor.
 */
export function deleteBeyondMarkers(options: FormattingOptions, forward: boolean, group = false) {
	return (view: EditorView): boolean => {
		const { state } = view
		if (state.selection.ranges.some((r) => !r.empty)) return false
		const plans = state.selection.ranges.map((r) => planDelete(state, r.head, forward, group, options))
		if (plans.every((p) => p.kind === 'default')) return false
		if (group && plans.length > 1) return false
		const userEvent = `delete.${group ? 'group.' : ''}${forward ? 'forward' : 'backward'}`
		const single = plans.length === 1
		let pending: PendingFormat | null = null
		const result = state.changeByRange((range) => {
			const plan = plans[state.selection.ranges.indexOf(range)]
			if (plan.kind === 'none') return { range }
			if (plan.kind === 'default') {
				// The character beside the cursor, as CodeMirror would delete it.
				return { changes: { from: plan.from, to: plan.to }, range: EditorSelection.cursor(plan.from) }
			}
			if (single && plan.pair) pending = { pos: plan.from, pairs: [plan.pair] }
			return { changes: { from: plan.from, to: plan.to }, range: EditorSelection.cursor(plan.from) }
		})
		// A group deletion over marks is sorted out by the marker protection (one cursor only, see above).
		view.dispatch(state.update(result, { effects: pending ? setPending.of(pending) : [], scrollIntoView: true, userEvent }))
		return true
	}
}

/**
 * Typing over, cutting or deleting a selection that holds one marker of a hidden pair but not the other
 * keeps that marker, so the rest stays formatted (`**bo[ld** te]xt` → `**bo**xt`).
 */
function protectMarkers(options: FormattingOptions) {
	return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		if (!tr.docChanged || tr.annotation(Transaction.userEvent) === 'oxidian.format') return tr
		if (!tr.isUserEvent('input') && !tr.isUserEvent('delete')) return tr
		const changes: { fromA: number; toA: number; text: string }[] = []
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ fromA, toA, text: inserted.toString() }))
		if (changes.length !== 1 || changes[0].fromA === changes[0].toA) return tr
		const { fromA, toA, text } = changes[0]
		const doc = tr.startState.doc
		const hidden = hiddenMarkers(tr.startState, fromA, toA, options)
		const kept: [number, number][] = []
		const extra: [number, number][] = []
		/** Stretches whose whole text goes (but not both markers): outermost first. */
		const emptied: Span[] = []
		for (const s of hidden.spans) {
			if (s.from >= fromA && s.to <= toA) continue
			const opener = s.from >= fromA && s.openTo <= toA
			const closer = s.closeFrom >= fromA && s.to <= toA
			if (s.openTo < s.closeFrom && s.openTo >= fromA && s.closeFrom <= toA) {
				// All its text goes: its markers go too, rather than leaving an empty pair behind; what's
				// typed instead (or next) keeps the formatting, as in a word processor.
				if (!opener) extra.push([s.from, s.openTo])
				if (!closer) extra.push([s.closeFrom, s.to])
				emptied.push(s)
				continue
			}
			if (opener) kept.push([s.from, s.openTo])
			if (closer) kept.push([s.closeFrom, s.to])
		}
		if (!kept.length && !extra.length && !emptied.length) return tr
		kept.sort((a, b) => a[0] - b[0])
		const segments: [number, number][] = []
		let at = fromA
		for (const [a, b] of kept) {
			if (a > at) segments.push([at, a])
			at = Math.max(at, b)
		}
		if (at < toA) segments.push([at, toA])
		emptied.sort((a, b) => a.from - b.from)
		const pairs = emptied.map((s) => ({ open: doc.sliceString(s.from, s.openTo), close: doc.sliceString(s.closeFrom, s.to) }))
		const opens = pairs.map((p) => p.open).join('')
		const closes = [...pairs].reverse().map((p) => p.close).join('')
		const insert = text ? opens + text + closes : ''
		const [first, ...rest] = segments
		const spec = [
			first ? { from: first[0], to: first[1], insert } : { from: fromA, insert },
			...rest.map(([from, to]) => ({ from, to })),
			...extra.map(([from, to]) => ({ from, to }))
		]
		const changeSet = tr.startState.changes(spec)
		// After the typed text (inside its markers); for a deletion, where the deleted text was.
		const cursor = changeSet.mapPos(first ? first[1] : fromA, 1) - (text ? closes.length : 0)
		return {
			changes: changeSet,
			selection: EditorSelection.cursor(cursor),
			effects: !text && pairs.length ? setPending.of({ pos: cursor, pairs }) : [],
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: tr.scrollIntoView
		}
	})
}

/**
 * A space typed at the very end of formatted text (or its very start) would end up just inside its
 * marks, which Markdown doesn't allow: `**word **` isn't bold. It goes outside them instead, and the
 * formatting waits for the next letter, so typing on looks the same as in a word processor.
 */
function spacesOutside(options: FormattingOptions) {
	return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		if (!tr.docChanged || !tr.isUserEvent('input.type') || tr.isUserEvent('input.type.compose')) return tr
		if (tr.startState.selection.ranges.length > 1 || !tr.startState.selection.main.empty) return tr
		const insertion = singleInsertion(tr)
		if (!insertion || !/^[ \t]+$/.test(insertion.text)) return tr
		const { at, text } = insertion
		const spans = hiddenMarkers(tr.startState, at, at, options).spans.filter((s) => s.openTo < s.closeFrom)
		const doc = tr.startState.doc
		const pairOf = (s: Span) => ({ open: doc.sliceString(s.from, s.openTo), close: doc.sliceString(s.closeFrom, s.to) })
		// Just after hidden closers looks the same as just before them (End and clicks land after them), so
		// it counts as the end of the formatting too; unless the closers were just typed, by hand.
		let start = at
		if (!spans.some((x) => x.closeFrom === at) && tr.startState.field(typingAt, false) !== at) {
			for (let s = spans.find((x) => x.to === start); s; s = spans.find((x) => x.to === start)) start = s.closeFrom
		}
		// At the end of (possibly nested) formatting: after all the closers that end here.
		const ending: Span[] = []
		for (let pos = start, s = spans.find((x) => x.closeFrom === pos); s; s = spans.find((x) => x.closeFrom === pos)) {
			ending.push(s)
			pos = s.to
		}
		if (ending.length) {
			const after = ending[ending.length - 1].to
			const pairs = ending.map(pairOf).reverse()
			return {
				changes: { from: after, insert: text },
				selection: EditorSelection.cursor(after + text.length),
				effects: setPending.of({ pos: after + text.length, pairs, rejoin: [ending[0].closeFrom, after] }),
				userEvent: tr.annotation(Transaction.userEvent),
				scrollIntoView: true
			}
		}
		const starting = spans.filter((s) => s.openTo === at)
		if (starting.length) {
			const before = Math.min(...starting.map((s) => s.from))
			return {
				changes: { from: before, insert: text },
				selection: EditorSelection.cursor(at + text.length),
				userEvent: tr.annotation(Transaction.userEvent),
				scrollIntoView: true
			}
		}
		return tr
	})
}

/**
 * Typing a title right after a callout's hidden `> [!note]` (Insert callout writes it with nothing after)
 * puts a space first: without one, Obsidian no longer reads the line as a callout.
 */
function calloutTitleSpace(options: FormattingOptions) {
	return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		// Typed, pasted, dropped or completed (not mid-composition, which rewriting would break).
		if (!tr.docChanged || !tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return tr
		const insertion = singleInsertion(tr)
		if (!insertion || /^\s/.test(insertion.text)) return tr
		const { at, text } = insertion
		const line = tr.startState.doc.lineAt(at)
		if (!/^\s*>\s?\[![^\]]+\][+-]?$/.test(line.text.slice(0, at - line.from))) return tr
		const hidden = hiddenMarkers(tr.startState, line.from, line.to, options)
		if (!hidden.callouts.some((c) => c.firstLine === line.number && c.header[1] === at)) return tr
		const offset = tr.selection ? tr.newSelection.main.head - at : text.length
		return {
			changes: { from: at, insert: ' ' + text },
			selection: EditorSelection.cursor(at + 1 + offset),
			userEvent: tr.annotation(Transaction.userEvent),
			scrollIntoView: true
		}
	})
}

/** Where a line's text starts after its hidden marks (`> `, `# `, a callout's header); its start if none. */
function textStart(state: EditorState, line: Line, options: FormattingOptions): number {
	const hidden = hiddenMarkers(state, line.from, line.to, options)
	let end = line.from
	for (let moved = true; moved; ) {
		moved = false
		for (const [a, b] of hidden.prefixes) {
			if (b > end && (a <= end || !state.doc.sliceString(end, a).trim())) {
				end = b
				moved = true
			}
		}
	}
	return end
}

/**
 * The cursor never stops before hidden marks that start a line (`> `, `# `): typing there would end
 * up outside the quote or heading. It goes after them (see `leftOverPrefix` for the ← key).
 */
function skipLinePrefixes(options: FormattingOptions) {
	return EditorState.transactionFilter.of((tr): TransactionSpec | readonly TransactionSpec[] => {
		if (!tr.selection) return tr
		const { state } = tr
		let changed = false
		const ranges = state.selection.ranges.map((range) => {
			const line = state.doc.lineAt(range.head)
			if (state.doc.lineAt(range.anchor).number !== line.number) return range
			if (state.doc.sliceString(line.from, Math.max(range.from, line.from)).trim()) return range
			const end = textStart(state, line, options)
			const anchor = Math.max(range.anchor, end)
			const head = Math.max(range.head, end)
			if (anchor === range.anchor && head === range.head) return range
			changed = true
			return EditorSelection.range(anchor, head)
		})
		if (!changed) return tr
		return [tr, { selection: EditorSelection.create(ranges, state.selection.mainIndex), sequential: true }]
	})
}

/** ← at the start of a line's text, after hidden marks, goes on to the end of the line above. */
export function leftOverPrefix(options: FormattingOptions) {
	return (view: EditorView): boolean => {
		const { state } = view
		const range = state.selection.main
		if (!range.empty || state.selection.ranges.length > 1) return false
		const line = state.doc.lineAt(range.head)
		if (line.number === 1) return false
		const start = textStart(state, line, options)
		if (start === line.from || range.head !== start) return false
		view.dispatch({ selection: { anchor: line.from - 1 }, scrollIntoView: true, userEvent: 'select' })
		return true
	}
}
export function formattingExtension(options: FormattingOptions): Extension {
	const plugin = ViewPlugin.define((view) => new FormattingPlugin(view, options), { decorations: (p) => p.decorations })
	return [
		// (First, so it runs after the others: it checks what they leave.)
		keepMarksWhole,
		// (Before the section's filters, so it runs after them: pasted marks get this note's numbers first.)
		lineBreakInStyles(true),
		dragSelectionWithImages,
		formatSectionExtension(() => {
			const styles = options.textStyles()
			return styles.enabled && styles.livePreview
		}),
		pendingFormat,
		typingAt,
		typePending,
		spacesOutside(options),
		plugin,
		EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
		protectMarkers(options),
		// (After protectMarkers, so it runs before it: a line break over a selection is handled whole here.)
		lineBreakInStyles(false),
		skipLinePrefixes(options),
		calloutTitleSpace(options),
		lazyQuoteIndent(options),
		Prec.high(
			keymap.of([
				{ key: 'Backspace', run: deleteBeyondMarkers(options, false) },
				{ key: 'Delete', run: deleteBeyondMarkers(options, true) },
				{ key: 'ArrowLeft', run: leftOverPrefix(options) },
				{ key: 'Mod-Backspace', mac: 'Alt-Backspace', run: deleteBeyondMarkers(options, false, true) },
				{ key: 'Mod-Delete', mac: 'Alt-Delete', run: deleteBeyondMarkers(options, true, true) }
			])
		)
	]
}

export { ownEdit }

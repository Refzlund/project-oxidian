import { syntaxTree } from '@codemirror/language'
import { Facet, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { editorInfoField, editorLivePreviewField, Menu, setIcon, type Events } from 'obsidian'
import { openPalette } from '../maths-editor/palette/palette-opener'
import { calloutsIn, type Callout } from './callouts'
import { addSwatch, fillColorMenu } from './color-menu'
import { applyColor, applyHighlight, toggleFormat, writesMarks, type FormatKind } from './commands'
import { styleOfMarker } from './section-state'
import { ownEdit, pendingFormat, refreshFormatting, type FormattingOptions } from './live-preview'
import { isMouseHover } from '../../shared/mouse-hover'
import { formattingOf, nativeMarkers, type NativeKind } from './spans'
import { runTableOption, tableCellOf, tableOptions, tableOptionState, type TableOption } from './table-options'
import { TableStyleBar } from './table-style-bar'
import type { Span } from './toggle'

/** Obsidian's highlight colours, and the emoji its `==🔴text==` starts with for each. */
export const highlightColors = { red: '🔴', orange: '🟠', yellow: '🟡', green: '🟢', blue: '🔵', purple: '🟣' } as const
export type HighlightColor = keyof typeof highlightColors
const highlightNames: Record<HighlightColor, string> = { red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', purple: 'Purple' }
/** Obsidian reads the square emoji as the same colours. */
const highlightEmoji: Record<string, HighlightColor> = {
	'🔴': 'red', '🟥': 'red', '🟠': 'orange', '🟧': 'orange', '🟡': 'yellow', '🟨': 'yellow',
	'🟢': 'green', '🟩': 'green', '🔵': 'blue', '🟦': 'blue', '🟣': 'purple', '🟪': 'purple'
}

/** The formatting at the main selection (or the cursor): what the bar shows as on. */
export interface FormatState {
	bold: boolean
	italic: boolean
	strikethrough: boolean
	code: boolean
	underline: boolean
	doubleUnderline: boolean
	math: boolean
	comment: boolean
	/** Its text colour (a theme colour's name or `#rrggbb`), or null. */
	color: string | null
	highlight: boolean
	/** A coloured highlight's colour (null: the default colour). */
	highlightColor: HighlightColor | null
	/** 1–6, or 0 for none. */
	heading: number
	bulletList: boolean
	numberedList: boolean
	task: boolean
	quote: boolean
	/** The callout's type, if it's in one. */
	callout: string | null
}

const linePrefix = /^\s*(?:>\s?)*/

export function formatState(state: EditorState): FormatState {
	const range = state.selection.main
	const line = state.doc.lineAt(range.from)
	const to = Math.min(range.to, line.to)
	const formatting = formattingOf(state, line.from, line.to)
	// The selection (or cursor) inside a stretch's text.
	const covers = (s: Span) => (s.openTo <= range.from && to <= s.closeFrom) || (!range.empty && s.from <= range.from && to <= s.to)
	const pending = state.field(pendingFormat, false)
	const pendingPairs = pending && pending.pos === range.head && range.empty ? pending.pairs : []
	const pendingHas = (open: string) => pendingPairs.some((p) => p.open === open)
	// The looks of formatting waiting for typing (marks, `~={…}`, `==`), outermost first.
	const pendingStyles = pendingPairs.map((p) => styleOfMarker(state, p.open)).filter((s) => !!s)
	const native = (kind: NativeKind) => formatting.native[kind].some(covers) || pendingHas(nativeMarkers[kind])
	const styled = formatting.styled.filter(covers)
	const highlight = formatting.native.highlight.find(covers)
	// Its opening mark holds the colour's emoji (`==🔵`), which the parser names as a class.
	const emoji = highlight ? [...state.doc.sliceString(highlight.from, highlight.openTo)].find((c) => c in highlightEmoji) : undefined
	const pendingColor = [...pendingStyles].reverse().find((s) => s.color)?.color
	const markHighlight = [...pendingStyles, ...[...styled].reverse().map((s) => s.style)].find((s) => s.highlight)?.highlight
	const underlined = (kind: string) => styled.some((s) => s.style.underline === kind) || pendingStyles.some((s) => s.underline === kind)

	const tokens = new Set<string>()
	syntaxTree(state).iterate({
		from: range.from,
		to,
		enter: (node) => {
			if (node.from <= range.from && node.to >= to && node.from < node.to) for (const c of node.type.name.split('_')) tokens.add(c)
		}
	})

	const text = line.text
	const afterQuote = text.slice(linePrefix.exec(text)![0].length)
	const callout = calloutsIn(state, line.from, line.from).find((c) => c.firstLine <= line.number && line.number <= c.lastLine)
	const heading = /^(#{1,6})\s/.exec(afterQuote)
	return {
		bold: native('bold'),
		italic: native('italic'),
		strikethrough: native('strikethrough'),
		code: native('code'),
		underline: underlined('underline'),
		doubleUnderline: underlined('double-underline'),
		math: tokens.has('math') && !tokens.has('formatting-math'),
		comment: tokens.has('comment'),
		// A colour picked for what's typed next comes first (at the edge of coloured text, it's the one in use).
		color: pendingColor ?? [...styled].reverse().find((s) => s.style.color)?.style.color ?? null,
		highlight: !!highlight || !!markHighlight || pendingHas(nativeMarkers.highlight),
		highlightColor: emoji
			? (highlightEmoji[emoji] ?? null)
			: typeof markHighlight === 'string' && markHighlight in highlightColors
				? (markHighlight as HighlightColor)
				: null,
		heading: heading ? heading[1].length : 0,
		bulletList: /^\s*[-*+]\s(?!\[.\]\s)/.test(afterQuote),
		numberedList: /^\s*\d+[.)]\s/.test(afterQuote),
		task: /^\s*(?:[-*+]|\d+[.)])\s\[.\]\s/.test(afterQuote),
		quote: !callout && /^\s*>/.test(text),
		callout: callout?.type ?? null
	}
}

/** Obsidian's editor for a view (its methods aren't all in the typings). */
interface ObsidianEditor {
	toggleMarkdownFormatting?(kind: string): void
	toggleComment?(): void
	toggleHighlight?(color?: string): void
	setHeading?(level: number): void
	toggleBulletList?(): void
	toggleNumberList?(): void
	toggleCheckList?(cycle?: boolean): void
	toggleBlockquote?(): void
	insertCallout?(): void
	focus?(): void
}

const editorOf = (view: EditorView) => view.state.field(editorInfoField, false)?.editor as ObsidianEditor | undefined

/** A callout turned back into text: its marks go, its title stays as a line (a title-less header goes). */
export function removeCallout(view: EditorView, callout: Callout) {
	const { doc } = view.state
	const first = doc.line(callout.firstLine)
	const changes = callout.untitled
		? [{ from: first.from, to: Math.min(first.to + 1, doc.length) }]
		: [{ from: first.from, to: callout.header[1] }]
	for (const [from, to] of callout.prefixes) if (to > from) changes.push({ from: doc.lineAt(from).from, to })
	view.dispatch({ changes, annotations: ownEdit, userEvent: 'input', scrollIntoView: true })
	view.focus()
}

/** One option of the formatting bar; drawings show the same options for their text (`drawings/Drawing.svelte`). */
export interface FormatItem {
	id: string
	label: string
	icon?: string
	/** Text drawn instead of an icon (double underline has none). */
	glyph?: string
	group: 'inline' | 'line'
	textStyles?: boolean
	active: (s: FormatState) => boolean
	run?: (view: EditorView, s: FormatState) => void
	/** Options to choose from: shown above it (on hover too, if that's on), and clicking toggles it. */
	menu?: (view: EditorView, s: FormatState) => Menu
	/** Right-click or long-press: removes it. */
	clear?: (view: EditorView, s: FormatState) => void
}

type Item = FormatItem

const toggle = (kind: FormatKind) => (view: EditorView) => toggleFormat(view, kind)

const items: Item[] = [
	{ id: 'bold', label: 'Bold', icon: 'bold', group: 'inline', active: (s) => s.bold, run: toggle('bold') },
	{ id: 'italic', label: 'Italic', icon: 'italic', group: 'inline', active: (s) => s.italic, run: toggle('italic') },
	{ id: 'strikethrough', label: 'Strikethrough', icon: 'strikethrough', group: 'inline', active: (s) => s.strikethrough, run: toggle('strikethrough') },
	{ id: 'underline', label: 'Underline', icon: 'underline', group: 'inline', textStyles: true, active: (s) => s.underline, run: toggle('underline') },
	{
		id: 'double-underline',
		label: 'Double underline',
		glyph: 'U',
		group: 'inline',
		textStyles: true,
		active: (s) => s.doubleUnderline,
		run: toggle('double-underline')
	},
	{
		id: 'color',
		label: 'Text colour',
		icon: 'baseline',
		group: 'inline',
		textStyles: true,
		active: (s) => !!s.color,
		menu: (view) => {
			const menu = new Menu()
			fillColorMenu(menu, view)
			return menu
		},
		clear: (view) => applyColor(view, null)
	},
	{
		id: 'highlight',
		label: 'Highlight',
		icon: 'highlighter',
		group: 'inline',
		active: (s) => s.highlight,
		menu: (view, s) => {
			const editor = editorOf(view)
			// In a note, Oxidian's own marks (`highlight yellow`); elsewhere Obsidian's `==🟡`, as Obsidian writes it.
			const marks = writesMarks(view)
			const menu = new Menu()
			menu.addItem((item) => {
				item.setTitle('Default').setChecked(s.highlight && !s.highlightColor)
				addSwatch(item, 'oxidian-highlight-default')
				// Recolours a coloured highlight; otherwise toggles it (Oxidian's toggle while that's on).
				if (marks) item.onClick(() => (s.highlight && s.highlightColor ? applyHighlight(view, true) : toggleFormat(view, 'highlight')))
				else item.onClick(() => (s.highlight ? editor?.toggleHighlight?.(s.highlightColor ? '' : undefined) : editor?.toggleHighlight?.()))
			})
			for (const color of Object.keys(highlightColors) as HighlightColor[]) {
				menu.addItem((item) => {
					item.setTitle(highlightNames[color]).setChecked(s.highlightColor === color)
					addSwatch(item, `oxidian-color-${color}`)
					if (marks) item.onClick(() => applyHighlight(view, s.highlightColor === color ? null : color))
					else item.onClick(() => editor?.toggleHighlight?.(color))
				})
			}
			return menu
		},
		clear: (view, s) => {
			if (!s.highlight) return
			if (writesMarks(view)) applyHighlight(view, null)
			else toggleFormat(view, 'highlight')
		}
	},
	{ id: 'code', label: 'Inline code', icon: 'code', group: 'inline', active: (s) => s.code, run: toggle('code') },
	// The maths palette opens instead while it is on (`palette-opener.ts`).
	{ id: 'math', label: 'Maths', icon: 'sigma', group: 'inline', active: (s) => s.math, run: (view) => openPalette(view) || editorOf(view)?.toggleMarkdownFormatting?.('math') },
	{ id: 'comment', label: 'Comment', icon: 'percent', group: 'inline', active: (s) => s.comment, run: (view) => editorOf(view)?.toggleComment?.() },
	{
		id: 'heading',
		label: 'Heading',
		icon: 'heading',
		group: 'line',
		active: (s) => s.heading > 0,
		menu: (view, s) => {
			const menu = new Menu()
			for (const level of [0, 1, 2, 3, 4, 5, 6]) {
				menu.addItem((item) =>
					item
						.setTitle(level ? `Heading ${level}` : 'Normal text')
						.setIcon(level ? `heading-${level}` : 'pilcrow')
						.setChecked(s.heading === level)
						.onClick(() => editorOf(view)?.setHeading?.(level))
				)
			}
			return menu
		},
		clear: (view, s) => s.heading && editorOf(view)?.setHeading?.(0)
	},
	{
		id: 'bullet-list',
		label: 'Bulleted list',
		icon: 'list',
		group: 'line',
		active: (s) => s.bulletList,
		run: (view) => editorOf(view)?.toggleBulletList?.(),
		clear: (view, s) => s.bulletList && editorOf(view)?.toggleBulletList?.()
	},
	{
		id: 'numbered-list',
		label: 'Numbered list',
		icon: 'list-ordered',
		group: 'line',
		active: (s) => s.numberedList,
		run: (view) => editorOf(view)?.toggleNumberList?.(),
		clear: (view, s) => s.numberedList && editorOf(view)?.toggleNumberList?.()
	},
	{
		id: 'task',
		label: 'Task',
		icon: 'list-checks',
		group: 'line',
		active: (s) => s.task,
		run: (view) => editorOf(view)?.toggleCheckList?.(),
		clear: (view, s) => s.task && editorOf(view)?.toggleBulletList?.()
	},
	{
		id: 'quote',
		label: 'Quote',
		icon: 'quote',
		group: 'line',
		active: (s) => s.quote,
		run: (view) => editorOf(view)?.toggleBlockquote?.(),
		clear: (view, s) => s.quote && editorOf(view)?.toggleBlockquote?.()
	},
	{
		id: 'callout',
		label: 'Callout',
		icon: 'panel-top',
		group: 'line',
		active: (s) => !!s.callout,
		run: (view, s) => (s.callout ? removeCalloutAt(view) : editorOf(view)?.insertCallout?.()),
		clear: (view, s) => s.callout && removeCalloutAt(view)
	}
]

/** The bar's options, in order (`group` changes where a separator goes). */
export const formatItems: readonly FormatItem[] = items

/** The "Add comment" button as a note's format bar mounts it (`CommentButton.svelte`, through `comment-button.svelte.ts`). */
export interface NoteCommentButton {
	/** Changes how it shows: dimmed while nothing selected can be commented. */
	update(change: { dimmed: boolean }): void
	destroy(): void
}

/**
 * What the "Add comment" button beside the round formatting button runs: given by the comments' note host
 * (`comments/hosts/note-host.ts`) in the editors it hosts, absent elsewhere (the button then doesn't show).
 * Separate from `%%` Comment, which writes an Obsidian comment into the text. Not in `formatItems`: drawings'
 * text boxes host no threads.
 */
export interface CommentThreadAction {
	/** Whether the button shows at all: comments are turned on (Settings → Comments). */
	offered(view: EditorView): boolean
	/** Whether a thread can be started on the selection now (text selected, not code, maths or a heading). */
	available(view: EditorView): boolean
	/** Opens a new thread's card on the selection. */
	run(view: EditorView): void
	/** Opens the comments panel (the button's right-click, or a long-press). */
	panel(view: EditorView): void
	/**
	 * Mounts the button into `target`, its click and right-click given. Absent where Svelte can't mount
	 * (tests), and then no button shows.
	 */
	mountButton?(target: HTMLElement, on: { add(): void; panel(): void }): NoteCommentButton
}

/** The note host's `CommentThreadAction` for an editor, if it has one. */
export const commentThreadAction = Facet.define<CommentThreadAction, CommentThreadAction | null>({
	combine: (values) => values[0] ?? null
})

/**
 * @description How the "Add comment" button shows in an editor: hidden where no note host gives the action or
 *   comments are turned off, dimmed when nothing selected can be commented (it follows the selection).
 */
export function threadButtonState(view: EditorView): { hidden: boolean; disabled: boolean } {
	const action = view.state.facet(commentThreadAction)
	if (!action || !action.offered(view)) return { hidden: true, disabled: true }
	return { hidden: false, disabled: !action.available(view) }
}

/** The table cell being edited in this note, if any (see table-options.ts). */
function tableCellIn(view: EditorView) {
	return tableCellOf(view.state.field(editorInfoField, false)?.editor)
}

function removeCalloutAt(view: EditorView) {
	const { state } = view
	const line = state.doc.lineAt(state.selection.main.from)
	const callout = calloutsIn(state, line.from, line.from).find((c) => c.firstLine <= line.number && line.number <= c.lastLine)
	if (callout) removeCallout(view, callout)
}

/** Whether the bar is open; shared by every note, so it stays open when switching. */
let open = false
/** Whether the table bar is open (shared the same way). */
let tableOpen = false
const bars = new Set<FormatBar>()

class FormatBar {
	readonly dom: HTMLElement
	readonly buttons = new Map<string, HTMLElement>()
	readonly cancels: (() => void)[] = []
	/**
	 * The table bar: a second formatting bar one row up, shown only while a table cell is being edited.
	 * A sibling rather than a child of `dom`, so the formatting bar's open/closed styles don't reach it.
	 */
	readonly tableDom: HTMLElement
	readonly tableButtons = new Map<TableOption, HTMLElement>()
	/** The table style bar (fill, borders, numbers, merge, …): a third bar, one row above the table bar. */
	readonly styleBar: TableStyleBar
	/** Obsidian's workspace, which says when table cells are selected. */
	workspace: Events | undefined
	selectionRef: ReturnType<Events['on']> | undefined

	constructor(
		readonly view: EditorView,
		readonly options: FormattingOptions
	) {
		const doc = view.dom.ownerDocument
		this.dom = doc.createElement('div')
		this.dom.className = 'oxidian-format-bar'
		const list = this.dom.createDiv({ cls: 'oxidian-format-items' })
		let group = ''
		for (const item of items) {
			if (group && group !== item.group) list.createDiv({ cls: 'oxidian-format-separator' })
			group = item.group
			const button = list.createEl('button', { cls: ['oxidian-format-item', 'clickable-icon'], attr: { 'aria-label': item.label, 'data-tooltip-position': 'top', 'data-format': item.id } })
			if (item.icon) setIcon(button, item.icon)
			if (item.glyph) button.createSpan({ cls: 'oxidian-format-glyph', text: item.glyph })
			if (item.id === 'color' || item.id === 'highlight') button.createSpan({ cls: 'oxidian-format-color' })
			const run = item.menu ? () => this.toggleMenu(item, button) : () => item.run?.(view, formatState(view.state))
			this.press(button, run, item.clear && (() => item.clear!(view, formatState(view.state))))
			if (item.menu) this.hoverMenu(item, button)
			this.buttons.set(item.id, button)
		}
		this.tableDom = this.createTableBar(doc)
		this.styleBar = new TableStyleBar(doc, {
			view: () => (this.styleShown ? this.view : null),
			cell: () => tableCellIn(this.view),
			hover: () => this.options.wysiwyg().formatBarHover,
			showActive: () => this.options.wysiwyg().formatBarActive
		})
		const main = this.dom.createEl('button', { cls: ['oxidian-format-toggle', 'clickable-icon'], attr: { 'aria-label': 'Formatting', 'data-tooltip-position': 'top' } })
		setIcon(main, 'type')
		this.press(main, () => setOpen(!open))
		this.createCommentButton(main)
		view.dom.addEventListener('keydown', this.onKeyDown)
		view.dom.addEventListener('focusin', this.onFocusMoved)
		view.dom.addEventListener('focusout', this.onFocusMoved)
		// Selecting cells (dragging across them, Shift+arrows) moves no focus: Obsidian announces it instead.
		this.workspace = view.state.field(editorInfoField, false)?.app?.workspace as unknown as Events | undefined
		this.selectionRef = this.workspace?.on('editor-formatting-target-change', this.onFocusMoved)
		view.dom.appendChild(this.dom)
		view.dom.appendChild(this.tableDom)
		view.dom.appendChild(this.styleBar.dom)
		bars.add(this)
		this.refresh()
	}

	/** The "Add comment" button, just left of the round formatting button (see `CommentThreadAction`). */
	commentCorner: HTMLElement | null = null
	commentButton: NoteCommentButton | null = null

	createCommentButton(main: HTMLElement) {
		const action = this.view.state.facet(commentThreadAction)
		if (!action?.mountButton) return
		// (The editor's own document: a note in a pop-out window is in another.)
		const corner = this.dom.ownerDocument.createElement('span')
		corner.className = 'oxidian-comment-corner is-hidden'
		this.dom.insertBefore(corner, main)
		this.commentCorner = corner
		const view = this.view
		this.commentButton = action.mountButton(corner, { add: () => action.run(view), panel: () => action.panel(view) })
	}

	/** Shows the "Add comment" button as `threadButtonState` says: it follows the selection. */
	refreshCommentButton() {
		if (!this.commentCorner) return
		const { hidden, disabled } = threadButtonState(this.view)
		this.commentCorner.toggleClass('is-hidden', hidden)
		this.commentButton?.update({ dimmed: disabled })
	}

	/** The table bar: its options (a separator between groups) to the left of its button. */
	createTableBar(doc: Document): HTMLElement {
		const bar = doc.createElement('div')
		bar.className = 'oxidian-format-bar oxidian-table-bar is-hidden'
		const list = bar.createDiv({ cls: 'oxidian-format-items' })
		tableOptions.forEach((group, index) => {
			if (index > 0) list.createDiv({ cls: 'oxidian-format-separator' })
			for (const option of group) {
				const button = list.createEl('button', {
					cls: ['oxidian-format-item', 'clickable-icon'],
					attr: { 'aria-label': option.label, 'data-tooltip-position': 'top', 'data-table-option': option.id }
				})
				setIcon(button, option.icon)
				this.press(button, () => {
					const cell = tableCellIn(this.view)
					if (cell) runTableOption(cell, option)
				})
				this.tableButtons.set(option, button)
			}
		})
		const toggle = bar.createEl('button', { cls: ['oxidian-format-toggle', 'clickable-icon'], attr: { 'aria-label': 'Table', 'data-tooltip-position': 'top' } })
		setIcon(toggle, 'table')
		this.press(toggle, () => setTableOpen(!tableOpen))
		return bar
	}

	/** Whether the table style bar may show (the formatting bar does, and text styles are on). */
	styleShown = false

	/** Shows the table bars while a table cell is being edited, with each option's state for that cell. */
	refreshTable(shown: boolean, showActive: boolean) {
		this.styleShown = shown && this.options.textStyles().enabled
		this.styleBar.refresh()
		const cell = shown ? tableCellIn(this.view) : null
		this.tableDom.toggleClass('is-hidden', !cell)
		this.tableDom.toggleClass('is-open', tableOpen)
		if (!cell) return
		let anyActive = false
		for (const [option, button] of this.tableButtons) {
			const state = tableOptionState(cell, option)
			button.toggleClass('is-active', state.active)
			button.toggleClass('is-disabled', !state.available)
			button.setAttr('aria-disabled', state.available ? null : 'true')
			anyActive ||= state.active
		}
		// Closed, the column's alignment can still show beside the button, as formats do.
		this.tableDom.toggleClass('has-active', !tableOpen && showActive && anyActive)
	}

	/** The option whose menu is shown, and the last one closed (a click outside closes it first). */
	shownMenu: { id: string; menu: Menu; dom: HTMLElement | null } | null = null
	lastClosed = { id: '', at: 0 }
	closeTimer = 0
	/** After a click closed a hovered menu: not opened again until the pointer leaves the option. */
	hoverBlocked = ''

	/** Shows an option's menu centred above it. */
	openMenu(item: Item, button: HTMLElement, hovered = false) {
		this.closeMenu()
		const doc = this.view.dom.ownerDocument
		const win = doc.defaultView ?? window
		const menu = item.menu!(this.view, formatState(this.view.state))
		// The system's menus (macOS's default) can't be placed, hovered or shown with colour swatches.
		menu.setUseNativeMenu(false)
		const rect = button.getBoundingClientRect()
		const centre = rect.left + rect.width / 2
		menu.showAtPosition({ x: centre, y: rect.top }, doc)
		const dom = (menu as unknown as { dom?: HTMLElement }).dom ?? null
		// (On phones it's a sheet at the bottom, left where Obsidian puts it.)
		const sheet = !!dom?.hasClass('mod-sheet')
		if (dom && !sheet) {
			dom.addClass('oxidian-format-menu')
			const left = Math.min(Math.max(4, centre - dom.offsetWidth / 2), win.innerWidth - dom.offsetWidth - 4)
			dom.style.left = `${left}px`
			dom.style.top = `${Math.max(4, rect.top - dom.offsetHeight - 6)}px`
			dom.addEventListener('mouseenter', () => win.clearTimeout(this.closeTimer))
			dom.addEventListener('mouseleave', () => this.closeSoon())
		}
		// Picking an option keeps the menu open: moving away still closes it. Obsidian hides a menu after
		// every item's click (`callback(e); menu.hide()`, with no way to opt out), so a pick marks the
		// hide that follows, and that hide opens the menu again in a microtask, before anything is painted.
		// Opened afresh, its ticks show the new formatting and its next pick reads it (Highlight's Default
		// toggles by what's on). → Phones' sheets still close: they cover the note.
		let picked = false
		if (dom && !sheet) {
			dom.addEventListener(
				'click',
				(event) => {
					const option = (event.target as HTMLElement | null)?.closest('.menu-item')
					if (!option || option.hasClass('is-disabled') || option.hasClass('is-label')) return
					picked = true
					// (Cleared once the click is over, in case Obsidian didn't hide the menu after all.)
					win.setTimeout(() => (picked = false), 0)
				},
				true
			)
		}
		const shown = { id: item.id, menu, dom }
		this.shownMenu = shown
		// Opened by hovering, it closes when you type, and takes no keys itself (a menu takes Enter, the
		// arrows and Escape), so they all stay the editor's.
		const onKey = (event: KeyboardEvent) => {
			if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) this.closeMenu()
		}
		if (hovered) {
			const scope = (menu as unknown as { scope?: { keys?: unknown[] } }).scope
			if (scope?.keys) scope.keys = []
			win.addEventListener('keydown', onKey, true)
		}
		menu.onHide(() => {
			win.removeEventListener('keydown', onKey, true)
			if (this.shownMenu !== shown) return
			this.shownMenu = null
			if (picked) {
				picked = false
				queueMicrotask(() => button.isConnected && this.openMenu(item, button, hovered))
				return
			}
			this.lastClosed = { id: item.id, at: Date.now() }
		})
	}

	closeMenu() {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		win.clearTimeout(this.closeTimer)
		this.shownMenu?.menu.hide()
		this.shownMenu = null
	}

	/** Moving away closes it, unless the pointer goes on to the menu (or back) in a moment. */
	closeSoon() {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		win.clearTimeout(this.closeTimer)
		this.closeTimer = win.setTimeout(() => this.closeMenu(), 150)
	}

	/** Clicking the option opens its menu, or closes it if it's open (also when that click itself closed it). */
	toggleMenu(item: Item, button: HTMLElement) {
		const justClosed = this.lastClosed.id === item.id && Date.now() - this.lastClosed.at < 300
		if (this.shownMenu?.id === item.id || justClosed) {
			this.closeMenu()
			this.hoverBlocked = item.id
			return
		}
		this.openMenu(item, button)
	}

	/** With the mouse, hovering an option opens its menu at once; moving away closes it. */
	hoverMenu(item: Item, button: HTMLElement) {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		button.addEventListener('pointerenter', (event) => {
			if (!isMouseHover(event) || !this.options.wysiwyg().formatBarHover) return
			win.clearTimeout(this.closeTimer)
			if (this.hoverBlocked === item.id || this.shownMenu?.id === item.id) return
			this.openMenu(item, button, true)
		})
		button.addEventListener('pointerleave', (event) => {
			if (this.hoverBlocked === item.id) this.hoverBlocked = ''
			if (!isMouseHover(event) || !this.options.wysiwyg().formatBarHover) return
			if (this.shownMenu?.id === item.id) this.closeSoon()
		})
	}

	/** Clicks (keeping the editor's focus and selection), and right-click or long-press. */
	press(button: HTMLElement, run: (event: MouseEvent) => void, clear?: () => void) {
		let timer = 0
		let longPressed = false
		const win = this.view.dom.ownerDocument.defaultView ?? window
		button.addEventListener('pointerdown', (event) => {
			event.preventDefault()
			longPressed = false
			if (clear && event.pointerType === 'touch') {
				timer = win.setTimeout(() => {
					longPressed = true
					clear()
				}, 500)
			}
		})
		// (Obsidian's own toolbars keep focus this way too, for taps that still send a mousedown.)
		button.addEventListener('mousedown', (event) => event.preventDefault())
		const cancel = () => win.clearTimeout(timer)
		this.cancels.push(cancel)
		button.addEventListener('pointerup', cancel)
		button.addEventListener('pointerleave', cancel)
		button.addEventListener('pointercancel', cancel)
		button.addEventListener('click', (event) => {
			event.preventDefault()
			if (longPressed) return
			run(event)
		})
		button.addEventListener('contextmenu', (event) => {
			event.preventDefault()
			event.stopPropagation()
			// A long-press on Android sends this before the timer: one clear, not two.
			cancel()
			if (clear && !longPressed) clear()
			longPressed = (event as PointerEvent).pointerType === 'touch' || longPressed
		})
	}

	refresh() {
		const settings = this.options.wysiwyg()
		const styles = this.options.textStyles().enabled
		const shown = settings.enabled && settings.formatBar && !!this.view.state.field(editorLivePreviewField, false) && this.isNoteEditor()
		this.dom.toggleClass('is-hidden', !shown)
		this.dom.toggleClass('is-open', open)
		this.refreshTable(shown, settings.formatBarActive)
		// (Before the early return below: the button shows while the bar is closed too.)
		this.refreshCommentButton()
		// Closed, the formats that are on can still show beside the button.
		const showActive = !open && settings.formatBarActive
		if (!shown || (!open && !showActive)) {
			this.dom.toggleClass('has-active', false)
			return
		}
		const state = formatState(this.view.state)
		let anyActive = false
		for (const item of items) {
			const button = this.buttons.get(item.id)!
			const active = item.active(state) && !(item.textStyles && !styles)
			button.toggleClass('is-hidden', !!item.textStyles && !styles)
			button.toggleClass('is-active', active)
			// A menu opening on hover takes the tooltip's place above the option.
			button.setAttr('aria-label', item.menu && settings.formatBarHover ? null : item.label)
			anyActive ||= active
		}
		this.dom.toggleClass('has-active', showActive && anyActive)
		// The heading option shows the heading's level (H1–H6).
		const headingIcon = state.heading ? `heading-${state.heading}` : 'heading'
		const headingButton = this.buttons.get('heading')!
		if (headingButton.dataset.icon !== headingIcon) {
			headingButton.dataset.icon = headingIcon
			setIcon(headingButton, headingIcon)
		}
		const color = state.color ? (state.color.startsWith('#') ? state.color : `var(--color-${state.color})`) : ''
		this.buttons.get('color')!.style.setProperty('--oxidian-format-color', color || 'transparent')
		const highlight = state.highlight ? (state.highlightColor ? `var(--color-${state.highlightColor})` : 'var(--text-highlight-bg)') : 'transparent'
		this.buttons.get('highlight')!.style.setProperty('--oxidian-format-color', highlight)
	}

	/**
	 * Only a note's own editor: Obsidian also runs editor extensions in table cells being edited, Canvas
	 * cards and hover previews, which get no button of their own.
	 */
	isNoteEditor(): boolean {
		const info = this.view.state.field(editorInfoField, false) as { editor?: { cm?: EditorView }; getViewType?: () => string } | null
		if (!info || info.editor?.cm !== this.view || info.getViewType?.() !== 'markdown') return false
		return !this.view.dom.closest('.hover-popover, .table-cell-wrapper, .canvas-node')
	}

	/** Escape collapses the bars (left to others too: the editor and Vim use it). */
	readonly onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') return
		if (open && !this.dom.hasClass('is-hidden')) setOpen(false)
		if (tableOpen && !this.tableDom.hasClass('is-hidden')) setTableOpen(false)
	}

	/**
	 * A table cell is edited in an editor of its own, nested in this one, so entering or leaving a table
	 * (or moving between its cells) shows up as focus moving rather than as an update of this view.
	 * Checked once the focus has settled: leaving a cell blurs it before Obsidian lets go of it.
	 */
	focusTimer = 0
	readonly onFocusMoved = () => {
		const win = this.view.dom.ownerDocument.defaultView ?? window
		win.clearTimeout(this.focusTimer)
		this.focusTimer = win.setTimeout(() => this.refresh(), 0)
	}

	destroy() {
		bars.delete(this)
		this.closeMenu()
		for (const cancel of this.cancels) cancel()
		;(this.view.dom.ownerDocument.defaultView ?? window).clearTimeout(this.focusTimer)
		if (this.selectionRef) this.workspace?.offref(this.selectionRef)
		this.view.dom.removeEventListener('focusin', this.onFocusMoved)
		this.view.dom.removeEventListener('focusout', this.onFocusMoved)
		this.view.dom.removeEventListener('keydown', this.onKeyDown)
		this.commentButton?.destroy()
		this.dom.remove()
		this.tableDom.remove()
		this.styleBar.destroy()
	}
}

function setOpen(value: boolean) {
	open = value
	for (const bar of bars) {
		bar.closeMenu()
		bar.hoverBlocked = ''
		bar.refresh()
	}
}

function setTableOpen(value: boolean) {
	tableOpen = value
	for (const bar of bars) bar.refresh()
}

/** The formatting button at the bottom right of a note, opening a bar of formats. */
export function formatBar(options: FormattingOptions): Extension {
	return ViewPlugin.fromClass(
		class {
			bar: FormatBar
			constructor(view: EditorView) {
				this.bar = new FormatBar(view, options)
			}
			update(update: ViewUpdate) {
				const modeChanged = update.startState.field(editorLivePreviewField, false) !== update.state.field(editorLivePreviewField, false)
				const refreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshFormatting)))
				// (Formatting turned on to type with: a shortcut with nothing selected.)
				const pendingChanged = update.startState.field(pendingFormat, false) !== update.state.field(pendingFormat, false)
				// (And when a long note's parsing catches up.)
				const parsed = syntaxTree(update.startState) !== syntaxTree(update.state)
				if (update.selectionSet || update.docChanged || update.focusChanged || modeChanged || refreshed || pendingChanged || parsed) this.bar.refresh()
			}
			destroy() {
				this.bar.destroy()
			}
		}
	)
}

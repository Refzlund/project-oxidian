/*
	──────────────────────────────
	   Pointer, keys and clipboard
	──────────────────────────────
	How the grid answers the mouse, fingers, keys and the clipboard, as Google Sheets does: clicks and
	drags select, the corner handle fills, header edges resize, typing starts editing, arrows move,
	and while a formula is typed, clicks and arrows pick cells into it.

	→ KEY: Ctrl/Cmd shortcuts arrive through the view's Obsidian `Scope` (`registerShortcuts`), so
	  Obsidian's own hotkeys don't take them first; the other keys arrive as key events on the grid.
	→ KEY: copy, cut and paste use the browser's clipboard events, so Ctrl/Cmd+C/X/V let the event
	  through (the shortcut says "not handled") and the event carries the data both ways.
	→ GOTCHA: a mouse press while a formula is typed must not take the focus from the editor, or the
	  edit ends: `mousedown` is cancelled then.
	→ GOTCHA: fingers scroll the grid natively; a tap is only a tap when the pointer wasn't cancelled
	  (the browser cancels it when it starts scrolling).
	→ NOTE: a read-only grid (an embed in a note) answers only links: clicks, keys, the menu and the
	  clipboard are left to the note (a double-click there starts editing in place).
	→ NOTE: a link drawn in a cell opens on one click (`onClick`), and a double-click on a cell's drawn maths
	  edits it, only because the press that selects the cell leaves the drawing under the pointer
	  (`attachments.ts`, `cellText`): Chrome sends no `click` or `dblclick` once the element pressed has left
	  the page. Until 2026-12-16 every press drew each Markdown cell afresh, so neither came from the mouse.
	→ GOTCHA: that `click` is not sent to the link. A mouse press captures the pointer on the scroller
	  (`#begin`), and Chrome then sends the `click` to the scroller, so `e.target` is never inside the link.
	  `onClick` remembers the link pressed and looks under the pointer instead (`#clickedLink`).
	→ NOTE: where a link opens follows `Keymap.isModEvent`, as in a note: Ctrl/Cmd a new tab, Ctrl/Cmd+Alt a
	  split, Ctrl/Cmd+Alt+Shift a window, a middle click (`onAuxClick`) a new tab.
*/

import { Keymap, Platform } from 'obsidian'
import { inRange, rangeOf, type CellPosition, type CellRange } from './address'
import {
	clearSelection,
	copySelection,
	fillSelection,
	fillTyped,
	pasteData,
	resizeLines,
	toggleStyle,
	typeNow
} from './commands'
import type { PasteMode } from './copy'
import type { GridView } from './grid-view.svelte'
import { cellMenu, copySelectionEmbedLink, type ClipboardAccess } from './menus'
import {
	addCell,
	advance,
	end,
	extend,
	extendTo,
	home,
	move,
	page,
	selectAll,
	selectColumns,
	selectLines,
	selectRows,
	type Direction
} from './selection'
import { completeFunction } from './formula-editing'
import { shownStyle } from './emphasis'
import { EditorAssist, type AssistEntry } from './editor-assist.svelte'
import { autoSum } from './autosum'
import { completeLink as linkCompleted } from './link-suggest'
import type { BraceEdit } from '../variables/brace-pairing'
import { completeBrace as braceCompleted, type BraceSuggestion } from '../variables/brace-suggest'
import { textChange, type CellTextEditor } from './cell-text-editor'
import { startsTyping } from './typed-key'
import { heldInMathsField } from './math-cell'
import type { CommitKey } from './selection'
import { offerSplitAfterPaste, openFindReplace, paintSelection, stopFormatPainter } from './cleanup-commands'
import { dragFill } from './fill-options'
import { fillUiFor, type FillUi } from './fill-ui.svelte'
import { flashFillShortcut } from './flash-fill-command'

/** A drag in progress. */
type Drag =
	| { kind: 'select' }
	| { kind: 'pick'; anchor: CellPosition }
	| { kind: 'lines'; axis: 'row' | 'col'; from: number; add: boolean }
	| { kind: 'fill'; source: CellRange }
	| { kind: 'resize'; axis: 'row' | 'col'; index: number; size: number; origin: number; indexes: number[] }
	| { kind: 'handle'; corner: 'start' | 'end' }

/** The arrow keys' directions. */
const arrows: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }

/** Where a link drawn in a cell points: Obsidian's `data-href` (a note) or the plain `href` (an address). */
function linkHref(link: Element): string {
	return link.getAttribute('data-href') ?? link.getAttribute('href') ?? ''
}

/** Answers the grid's input events; owned by the grid component. */
export class GridInput {
	#drag: Drag | null = null
	#pointer: { x: number; y: number } | null = null
	/** Where the link the last mouse press began on points (`linkHref`); null when it began elsewhere. */
	#pressedLink: string | null = null
	#autoScroll = 0
	/** The next paste event pastes values only (Ctrl/Cmd+Shift+V). */
	#pasteMode: PasteMode = 'all'
	/** The timer putting `#pasteMode` back after Ctrl/Cmd+Shift+V. */
	#pasteModeReset = 0
	/** A finger on a cell, until it lifts (a tap) or the browser takes it for scrolling. */
	#touch: { id: number; x: number; y: number; at: CellPosition } | null = null
	/** The last tap, for double taps. */
	#lastTap: { at: CellPosition; time: number } | null = null
	readonly view: GridView
	readonly clipboard: ClipboardAccess
	/** The function list and argument hint while a formula is typed. */
	readonly assist: EditorAssist
	/** The Fill options button after a drag, and Flash Fill's preview while typing (`fill-ui.svelte.ts`). */
	readonly fillUi: FillUi
	/** The editor in each place a cell is typed in, while it is on the page (`useEditor`). */
	#editors: Partial<Record<'cell' | 'bar', CellTextEditor>> = {}

	constructor(view: GridView, clipboard: ClipboardAccess) {
		this.view = view
		this.clipboard = clipboard
		this.assist = new EditorAssist(view.session)
		this.fillUi = fillUiFor(view.session)
	}

	get session() {
		return this.view.session
	}

	/*
		──────────────────────────────
		           Pointer
		──────────────────────────────
	*/

	/** Where a pointer event is in the scroll area (relative to its top-left corner), or null over its scrollbars. */
	#local(e: { clientX: number; clientY: number }): { x: number; y: number } | null {
		const scroller = this.view.scroller
		if (!scroller) return null
		const rect = scroller.getBoundingClientRect()
		const x = e.clientX - rect.left
		const y = e.clientY - rect.top
		return { x, y }
	}

	/** A mouse press while typing keeps the editor's focus (picking cells into a formula, or finishing first). */
	onMouseDown(e: MouseEvent) {
		// A middle press on a link is a click to open it (`onAuxClick`), not the browser's scrolling by mouse.
		if (e.button === 1 && (e.target as Element | null)?.closest('a')) e.preventDefault()
		if (this.view.readonly) return
		if (this.session.editing && e.button === 0) e.preventDefault()
	}

	onPointerDown(e: PointerEvent) {
		if (this.view.readonly) return
		const point = this.#local(e)
		const scroller = this.view.scroller
		if (!point || !scroller || point.x > scroller.clientWidth || point.y > scroller.clientHeight) return
		this.view.touch = e.pointerType === 'touch'
		const target = e.target as Element | null
		const pressedLink = target?.closest('a')
		this.#pressedLink = pressedLink ? linkHref(pressedLink) : null

		// The Comment tool (or "Place again") is armed: this press places a comment where it lands.
		if (this.session.commentTool && (e.button === 0 || e.pointerType === 'touch')) {
			e.preventDefault()
			const hit = this.view.hit(point.x, point.y)
			if (hit.region === 'cell') this.#commentAt({ row: hit.row, col: hit.col }, point)
			else this.cancelComment()
			return
		}

		// A header cell's filter button opens the column's filter panel under it.
		const filterButton = target?.closest('[data-filter-col]')
		if (filterButton) {
			e.preventDefault()
			this.session.commitEdit(null)
			this.openFilter(Number(filterButton.getAttribute('data-filter-col')), filterButton.getBoundingClientRect())
			return
		}

		const handle = target?.closest('[data-handle]')?.getAttribute('data-handle')
		if (handle === 'start' || handle === 'end') {
			e.preventDefault()
			this.#begin(e, { kind: 'handle', corner: handle })
			return
		}
		if (e.pointerType === 'touch') {
			const hit = this.view.hit(point.x, point.y)
			if (hit.region === 'cell') this.#touch = { id: e.pointerId, x: e.clientX, y: e.clientY, at: { row: hit.row, col: hit.col } }
			return
		}
		if (e.button !== 0) return
		const session = this.session

		if (target?.closest('[data-fill-handle]')) {
			e.preventDefault()
			this.#begin(e, { kind: 'fill', source: session.range })
			return
		}

		const hit = this.view.hit(point.x, point.y)
		if (hit.region === 'corner') {
			session.commitEdit(null)
			session.selection = selectAll(session.selection, session.gridInfo())
			return
		}
		if (hit.region === 'col' || hit.region === 'row') {
			const axis = hit.region
			const edge = this.view.edgeAt(axis, point.x, point.y)
			if (edge !== null) {
				const lines = axis === 'col' ? this.view.layout.cols : this.view.layout.rows
				const whole = this.#wholeSelectedLines(axis)
				this.#begin(e, { kind: 'resize', axis, index: edge, size: lines.size(edge), origin: axis === 'col' ? e.clientX : e.clientY, indexes: whole.includes(edge) ? whole : [edge] })
				return
			}
			session.commitEdit(null)
			const index = axis === 'col' ? hit.col : hit.row
			const add = e.ctrlKey || e.metaKey
			const from = e.shiftKey ? (axis === 'col' ? session.selection.active.col : session.selection.active.row) : index
			session.selection = selectLines(session.selection, axis, from, index, session.gridInfo(), add && !e.shiftKey)
			this.#begin(e, { kind: 'lines', axis, from, add: add && !e.shiftKey })
			return
		}

		const at = { row: hit.row, col: hit.col }
		if (session.editing) {
			if (session.isPointing()) {
				session.pick(at)
				this.#begin(e, { kind: 'pick', anchor: at })
				return
			}
			session.commitEdit(null)
		}
		if (e.shiftKey) session.extendSelection(at)
		else if (e.ctrlKey || e.metaKey) session.selection = addCell(session.selection, at, session.gridInfo())
		else session.select(at)
		this.#begin(e, { kind: 'select' })
	}

	/*
		──────────────────────────────
		           Comments
		──────────────────────────────
	*/

	/**
	 * Places a comment on a cell (its merge's top-left), at a point of the scroll area, or on the whole cell
	 * when there is no point. The cell is selected, as a click would.
	 */
	#commentAt(at: CellPosition, point: { x: number; y: number } | null) {
		const comments = this.session.host.comments
		if (!comments) return
		this.session.commitEdit(null)
		this.session.select(at)
		const rect = this.view.screenRect(at.row, at.col)
		comments.commentAt(at, point && { x: point.x - rect.x, y: point.y - rect.y })
	}

	/** Shift+F2 and the menu's "Comment on cell": a comment on the active cell. */
	commentOnActive() {
		this.#commentAt(this.session.selection.active, null)
	}

	/** Disarms the Comment tool (Escape, a press outside the cells); "Place again" is cancelled. */
	cancelComment() {
		const comments = this.session.host.comments
		if (comments?.picking) comments.cancelPick()
		this.session.commentTool = false
	}

	/** The indexes of whole rows (columns) selected from their headers. */
	#wholeSelectedLines(axis: 'row' | 'col'): number[] {
		const info = this.session.gridInfo()
		const out: number[] = []
		for (const range of this.session.selection.ranges) {
			const whole = axis === 'col' ? range.start.row === 0 && range.end.row >= info.rows - 1 : range.start.col === 0 && range.end.col >= info.cols - 1
			if (!whole) continue
			for (let i = range.start[axis]; i <= range.end[axis]; i++) out.push(i)
		}
		return out
	}

	#begin(e: PointerEvent, drag: Drag) {
		this.#drag = drag
		this.#pointer = { x: e.clientX, y: e.clientY }
		try {
			this.view.scroller?.setPointerCapture(e.pointerId)
		} catch (error) {
			// A pointer that already lifted can't be captured; the drag simply ends at once.
			if (!(error instanceof DOMException)) throw error
		}
		if (drag.kind === 'fill') this.view.fillTarget = drag.source
	}

	onPointerMove(e: PointerEvent) {
		if (this.#touch && e.pointerId === this.#touch.id && Math.hypot(e.clientX - this.#touch.x, e.clientY - this.#touch.y) > 10) this.#touch = null
		if (!this.#drag) {
			this.#updateCursor(e)
			return
		}
		this.#pointer = { x: e.clientX, y: e.clientY }
		this.#dragTo(e.clientX, e.clientY)
		this.#startAutoScroll()
	}

	/** Header edges show a resize cursor; the fill handle a crosshair. */
	#updateCursor(e: PointerEvent) {
		const scroller = this.view.scroller
		const point = this.#local(e)
		if (!scroller || !point || e.pointerType !== 'mouse') return
		const hit = this.view.hit(point.x, point.y)
		let cursor = ''
		if (hit.region === 'col' && this.view.edgeAt('col', point.x, point.y) !== null) cursor = 'col-resize'
		else if (hit.region === 'row' && this.view.edgeAt('row', point.x, point.y) !== null) cursor = 'row-resize'
		if (scroller.style.cursor !== cursor) scroller.style.cursor = cursor
	}

	/** Follows a drag to the point under the pointer. */
	#dragTo(clientX: number, clientY: number) {
		const drag = this.#drag
		const point = this.#local({ clientX, clientY })
		const scroller = this.view.scroller
		if (!drag || !point || !scroller) return
		const session = this.session
		const x = Math.max(0, Math.min(scroller.clientWidth - 1, point.x))
		const y = Math.max(0, Math.min(scroller.clientHeight - 1, point.y))
		const hit = this.view.hit(Math.max(x, 47), Math.max(y, 25))
		const at = { row: hit.row, col: hit.col }

		switch (drag.kind) {
			case 'select':
				session.extendSelection(at)
				break
			case 'pick':
				session.pick(drag.anchor, at)
				break
			case 'lines': {
				const index = drag.axis === 'col' ? this.view.hit(x, 0).col : this.view.hit(0, y).row
				session.selection = selectLines(session.selection, drag.axis, drag.from, index, session.gridInfo(), drag.add)
				break
			}
			case 'fill':
				this.view.fillTarget = fillTargetFor(drag.source, at)
				break
			case 'resize': {
				const moved = (drag.axis === 'col' ? clientX : clientY) - drag.origin
				this.view.resizing = { axis: drag.axis, index: drag.index, size: Math.max(drag.axis === 'col' ? 20 : 12, drag.size + moved) }
				break
			}
			case 'handle': {
				const range = session.range
				if (drag.corner === 'end') session.selection = extendTo({ ...session.selection, active: range.start }, at, session.gridInfo())
				else {
					const next = rangeOf(at, range.end)
					session.selection = { ranges: [next], active: next.start, focus: next.end }
				}
				break
			}
		}
	}

	/** While dragging past the grid's edge, it scrolls that way. */
	#startAutoScroll() {
		if (this.#autoScroll) return
		const step = () => {
			this.#autoScroll = 0
			const scroller = this.view.scroller
			const pointer = this.#pointer
			if (!this.#drag || !scroller || !pointer || this.#drag.kind === 'resize') return
			const rect = scroller.getBoundingClientRect()
			// Past the edge means over the row numbers or column letters, or beyond the scroll area. (Hidden headings take
			// no room: a fixed 46 and 24 there scrolled on their own while the pointer rested on the first cells.)
			const { headerWidth, headerHeight } = this.view.layout
			const left = rect.left + headerWidth
			const top = rect.top + headerHeight
			const dx = pointer.x < left ? pointer.x - left : pointer.x > rect.right ? pointer.x - rect.right : 0
			const dy = pointer.y < top ? pointer.y - top : pointer.y > rect.bottom ? pointer.y - rect.bottom : 0
			if (!dx && !dy) return
			scroller.scrollBy(Math.sign(dx) * Math.min(40, Math.abs(dx)), Math.sign(dy) * Math.min(40, Math.abs(dy)))
			this.#dragTo(pointer.x, pointer.y)
			this.#autoScroll = requestAnimationFrame(step)
		}
		this.#autoScroll = requestAnimationFrame(step)
	}

	onPointerUp(e: PointerEvent) {
		const touch = this.#touch
		this.#touch = null
		if (touch && e.pointerId === touch.id) {
			this.#tap(touch.at)
			paintSelection(this.session)
		}
		const drag = this.#drag
		this.#drag = null
		cancelAnimationFrame(this.#autoScroll)
		this.#autoScroll = 0
		if (!drag) return
		const session = this.session
		if (drag.kind === 'fill') {
			const to = this.view.fillTarget
			this.view.fillTarget = null
			const source = drag.source
			const same = !to || (to.start.row === source.start.row && to.start.col === source.start.col && to.end.row === source.end.row && to.end.col === source.end.col)
			if (!same) this.fillUi.drag = dragFill(session, to!)
		} else if (drag.kind === 'resize') {
			const resized = this.view.resizing
			this.view.resizing = null
			if (resized && resized.size !== drag.size) resizeLines(session, drag.axis, drag.indexes, resized.size)
		} else if (drag.kind === 'select' || drag.kind === 'lines') {
			// A selection made while the format painter is on gets its look (`cleanup-commands.ts`).
			paintSelection(session)
		}
		this.view.reveal(session.selection.focus)
	}

	onPointerCancel(e: PointerEvent) {
		if (this.#touch?.id === e.pointerId) this.#touch = null
		if (this.#drag) this.onPointerUp(e)
	}

	/** A finger tapped a cell: selects it (or picks it into a formula); a second tap on it edits. */
	#tap(at: CellPosition) {
		const session = this.session
		const now = Date.now()
		const double = this.#lastTap && now - this.#lastTap.time < 400 && this.#lastTap.at.row === at.row && this.#lastTap.at.col === at.col
		this.#lastTap = { at, time: now }
		if (session.editing) {
			if (session.pick(at)) return
			session.commitEdit(null)
		}
		const active = session.selection.active
		const inSelection = session.selection.ranges.some((r) => inRange(r, at))
		if (!(inSelection && active.row === at.row && active.col === at.col)) session.select(at)
		if (double) session.startEdit()
	}

	/**
	 * A double-click: on the fill handle, fills down to the data beside it; on a header's edge, fits the column
	 * or row; on a cell, edits it in place (its drawn maths too: `cellText` keeps the drawing put for it).
	 */
	onDoubleClick(e: MouseEvent) {
		if (this.view.readonly) return
		const point = this.#local(e)
		if (!point) return
		const session = this.session
		const target = e.target as Element | null
		if (target?.closest('[data-fill-handle]')) {
			this.#fillDownToData()
			return
		}
		const hit = this.view.hit(point.x, point.y)
		if (hit.region === 'col' || hit.region === 'row') {
			const edge = this.view.edgeAt(hit.region, point.x, point.y)
			if (edge === null) return
			if (hit.region === 'col') resizeLines(session, 'col', [edge], this.#fitWidth(edge))
			else resizeLines(session, 'row', [edge], undefined)
			return
		}
		if (hit.region !== 'cell' || session.editing) return
		session.select({ row: hit.row, col: hit.col })
		// (Where it landed: a cell holding one formula opens with the caret in its field there, `FormulaInput.svelte`.)
		session.startEdit({ press: { x: e.clientX, y: e.clientY } })
	}

	/** The width that fits a column's widest text (auto-fit, as a double-click on its edge does). */
	#fitWidth(col: number): number {
		const metrics = this.view.metrics
		const session = this.session
		const used = session.usedSize()
		let widest = 0
		for (let row = 0; row < used.rows; row++) {
			// (What the cell draws: a named cell's written input, not its value.)
			const text = session.drawn(row, col)
			if (!text) continue
			const style = shownStyle(session.cellAt(row, col))
			widest = Math.max(widest, ...text.split('\n').map((line) => metrics?.width(line, !!style?.bold, !!style?.italic) ?? line.length * 7))
		}
		return Math.max(30, Math.ceil(widest + 14))
	}

	/** A double-click on the fill handle fills down as far as the data next to the selection reaches, as in Sheets. */
	#fillDownToData() {
		const session = this.session
		const range = session.range
		const info = session.gridInfo()
		const neighbour = range.start.col > 0 && !info.isEmpty(range.end.row + 1, range.start.col - 1) ? range.start.col - 1 : range.end.col + 1
		let last = range.end.row
		while (last + 1 < info.rows && !info.isEmpty(last + 1, neighbour)) last++
		if (last > range.end.row) this.fillUi.drag = dragFill(session, { start: range.start, end: { row: last, col: range.end.col } })
	}

	/** Right-click (or long-press, or the menu key): the cell menu, after selecting the cell when it wasn't selected. */
	onContextMenu(e: MouseEvent) {
		if (this.view.readonly) return
		e.preventDefault()
		const point = this.#local(e)
		const session = this.session
		if (point) {
			const hit = this.view.hit(point.x, point.y)
			const at = { row: hit.row, col: hit.col }
			const selected = session.selection.ranges.some((r) => (hit.region === 'col' ? hit.col >= r.start.col && hit.col <= r.end.col : hit.region === 'row' ? hit.row >= r.start.row && hit.row <= r.end.row : inRange(r, at)))
			if (!selected) {
				session.commitEdit(null)
				if (hit.region === 'col' || hit.region === 'row') session.selection = selectLines(session.selection, hit.region, hit.region === 'col' ? hit.col : hit.row, hit.region === 'col' ? hit.col : hit.row, session.gridInfo())
				else if (hit.region === 'cell') session.select(at)
			}
		}
		const hit = point && this.view.hit(point.x, point.y)
		const rect = hit?.region === 'cell' ? this.view.screenRect(hit.row, hit.col) : null
		const spot = hit && rect ? { at: { row: hit.row, col: hit.col }, inCell: { x: point!.x - rect.x, y: point!.y - rect.y } } : { at: session.selection.active, inCell: null }
		cellMenu(session, this.clipboard, spot).showAtMouseEvent(e)
	}

	/**
	 * Opens a filter column's panel under a point (its button's box, or the active cell's for the menu's
	 * "Filter column …").
	 */
	openFilter(col: number, below: { left: number; bottom: number }) {
		this.view.filterPanel = { col, x: below.left, y: below.bottom + 2 }
	}

	/** The filter panel for the active cell's column, under the active cell. */
	openFilterAtActive() {
		const scroller = this.view.scroller
		if (!scroller) return
		const { row, col } = this.session.selection.active
		const rect = this.view.screenRect(row, col)
		const box = scroller.getBoundingClientRect()
		this.openFilter(col, { left: box.left + rect.x, bottom: box.top + rect.y + rect.height })
	}

	/** Shift+F10 or the menu key: the cell menu at the active cell. */
	openMenuAtActive() {
		const scroller = this.view.scroller
		if (!scroller) return
		const { row, col } = this.session.selection.active
		const rect = this.view.screenRect(row, col)
		const box = scroller.getBoundingClientRect()
		cellMenu(this.session, this.clipboard, { at: { row, col }, inCell: null }).showAtPosition({ x: box.left + rect.x + rect.width / 2, y: box.top + rect.y + rect.height }, scroller.ownerDocument)
	}

	/** A click on a link drawn in a cell opens it, where `Keymap.isModEvent` says (a new tab with Ctrl/Cmd). */
	onClick(e: MouseEvent) {
		const link = this.#clickedLink(e)
		if (!link || this.#drag) return
		e.preventDefault()
		this.#follow(link, e)
	}

	/** A middle click on a link drawn in a cell opens it in a new tab, as in a note. */
	onAuxClick(e: MouseEvent) {
		if (e.button !== 1) return
		const link = (e.target as Element | null)?.closest('a')
		if (!link) return
		e.preventDefault()
		this.#follow(link, e)
	}

	/**
	 * The link a click opens: the one clicked on or, when the press captured the pointer and the `click`
	 * came to the scroller, the link under the pointer, if the press began on a link to the same place
	 * (a press dragged from one link to another opens neither). Forgets the press either way.
	 */
	#clickedLink(e: MouseEvent): HTMLAnchorElement | null {
		const pressed = this.#pressedLink
		this.#pressedLink = null
		const target = e.target as Element | null
		const onTarget = target?.closest('a')
		if (onTarget) return onTarget
		if (pressed === null || !target) return null
		const under = target.ownerDocument.elementFromPoint(e.clientX, e.clientY)?.closest('a')
		return under && linkHref(under) === pressed ? under : null
	}

	/** Opens a link from a cell: a tag searches for it, anything else opens where the click asks. */
	#follow(link: HTMLAnchorElement, e: MouseEvent) {
		const href = linkHref(link)
		if (link.classList.contains('tag')) this.session.host.openLink(link.textContent?.trim() ?? href, false)
		else if (href) this.session.host.openLink(href, Keymap.isModEvent(e))
	}

	/** Hovering an internal link shows Obsidian's page preview. */
	onMouseOver(e: MouseEvent) {
		const link = (e.target as Element | null)?.closest('a.internal-link') as HTMLElement | null
		if (!link) return
		this.session.host.hoverLink?.(e, link, link.getAttribute('data-href') ?? '')
	}

	/*
		──────────────────────────────
		            Keys
		──────────────────────────────
	*/

	/** Keys on the grid while nothing is being typed. */
	onKeyDown(e: KeyboardEvent) {
		const session = this.session
		if (this.view.readonly || e.defaultPrevented || session.editing || e.isComposing) return
		// Typed into a comment's card (when one is drawn inside the grid): the card's, never the cells'.
		if ((e.target as Element | null)?.closest?.('.oxidian-comments-card, .oxidian-comments-popover, .oxidian-comments-emoji')) return
		const info = () => session.gridInfo()
		const mod = e.ctrlKey || e.metaKey
		const direction = arrows[e.key]
		const done = (reveal: CellPosition = session.selection.focus) => {
			e.preventDefault()
			this.view.reveal(reveal)
		}

		if (direction && !e.altKey) {
			session.pageRows = this.view.pageRows()
			if (e.shiftKey) {
				session.selection = extend(session.selection, direction, info(), mod)
				return done(session.selection.focus)
			}
			session.selection = move(session.selection, direction, info(), mod)
			return done(session.selection.active)
		}
		// Alt+= is AutoSum, as in Excel (Option+= types `≠` on a Mac).
		if (e.altKey && !mod && (e.key === '=' || e.key === '≠')) {
			e.preventDefault()
			return autoSum(session)
		}
		switch (e.key) {
			case 'Tab':
				session.selection = advance(session.selection, e.shiftKey ? 'shift-tab' : 'tab', info())
				return done(session.selection.active)
			case 'Enter': {
				if (mod || e.altKey) return
				const range = session.range
				const several = session.selection.ranges.length > 1 || range.start.row !== range.end.row || range.start.col !== range.end.col
				if (e.shiftKey || several) {
					session.selection = advance(session.selection, e.shiftKey ? 'shift-enter' : 'enter', info())
					return done(session.selection.active)
				}
				e.preventDefault()
				session.startEdit()
				return
			}
			case 'Delete':
			case 'Backspace':
				e.preventDefault()
				clearSelection(session, 'contents')
				return
			case 'Escape':
				// (One thing at a time: the armed Comment tool first.)
				if (session.commentTool) {
					e.preventDefault()
					this.cancelComment()
					return
				}
				if (stopFormatPainter(session)) e.preventDefault()
				if (session.copied) {
					e.preventDefault()
					session.copied = null
				}
				return
			case 'Home':
				session.selection = home(session.selection, info(), mod, e.shiftKey)
				return done(session.selection.focus)
			case 'End':
				session.selection = end(session.selection, info(), mod, e.shiftKey)
				return done(session.selection.focus)
			case 'PageDown':
			case 'PageUp':
				session.pageRows = this.view.pageRows()
				session.selection = page(session.selection, e.key === 'PageDown', info(), e.shiftKey)
				return done(e.shiftKey ? session.selection.focus : session.selection.active)
			case 'ContextMenu':
				e.preventDefault()
				this.openMenuAtActive()
				return
			case 'F10':
				if (e.shiftKey) {
					e.preventDefault()
					this.openMenuAtActive()
				}
				return
			case ' ':
				if (e.shiftKey && !mod) {
					session.selection = selectRows(session.selection, info())
					return done(session.selection.active)
				}
				break
		}

		// → NOTE: no Shift+C toggle here, unlike drawings and PDFs: in a sheet a capital C typed into a selected
		//   cell must start the entry. Comments are hidden or shown with the toolbar button or the command.

		// A character typed starts editing the cell with it, replacing what it held (also one typed with AltGr or a Mac's Option).
		if (startsTyping(e, Platform.isMacOS)) {
			e.preventDefault()
			session.startEdit({ text: e.key })
			// (That first character is typed too: AutoComplete can finish it already.)
			this.assist.autoComplete('insertText')
		}
	}

	/**
	 * Keys in the cell editor or the formula bar. The event is left to the editor (typing, moving the
	 * caret) unless the key finishes, cancels, picks a cell or chooses a function.
	 */
	onEditorKeyDown(e: KeyboardEvent) {
		const session = this.session
		const editing = session.editing
		if (!editing || e.isComposing) return
		const assist = this.assist
		const mod = e.ctrlKey || e.metaKey

		if (assist.links.length || assist.braces.length || assist.entries.length || assist.suggestions.length) {
			if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && assist.takesArrows) {
				e.preventDefault()
				assist.move(e.key === 'ArrowDown' ? 1 : -1)
				return
			}
			if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !mod && !e.altKey)) {
				e.preventDefault()
				const link = assist.chosenLink
				const brace = assist.chosenBrace
				const chosen = assist.chosen
				if (link) this.completeLink(link.linktext)
				else if (brace) this.completeBrace(brace)
				else if (assist.chosenEntry) this.chooseEntry(assist.chosenEntry)
				else if (chosen) this.complete(chosen.name)
				return
			}
			if (e.key === 'Escape') {
				e.preventDefault()
				assist.dismiss()
				return
			}
		}

		const direction = arrows[e.key]
		switch (e.key) {
			case 'Enter':
				if (e.altKey || (mod && e.shiftKey)) {
					// A line break inside the cell.
					e.preventDefault()
					this.typeText('\n')
					return
				}
				if (mod) return
				e.preventDefault()
				this.commitTyping(e.shiftKey ? 'shift-enter' : 'enter')
				return
			case 'Tab':
				e.preventDefault()
				this.commitTyping(e.shiftKey ? 'shift-tab' : 'tab')
				return
			case 'Escape':
				e.preventDefault()
				session.cancelEdit()
				return
		}
		if (!direction || e.altKey || mod) return
		if (editing.mode !== 'enter') return
		e.preventDefault()
		if (session.isPointing()) {
			session.pickStep(direction, e.shiftKey)
			const point = session.editing?.point
			if (point && point.sheetId === session.sheetId) this.view.reveal(point.focus)
			return
		}
		session.commitEdit(direction)
		this.view.reveal(session.selection.active)
	}

	/**
	 * Ctrl/Cmd shortcuts from the view's Scope. True when handled here (Obsidian then cancels the key);
	 * false lets it through (to the editor, or to the browser for copy and paste).
	 */
	handleShortcut(key: string, shift: boolean, alt: boolean): boolean {
		const session = this.session
		// F2 on a tab renames the sheet, not the note.
		if (key === 'F2' && !shift && session.renameFocusedTab()) return true
		if (!session.hasFocus()) return false
		if (heldInMathsField(session.editing, key, alt)) return true
		const editing = !!session.editing
		const info = () => session.gridInfo()
		switch (key) {
			case 'z':
				if (editing) return false
				if (shift) session.redo()
				else session.undo()
				return true
			case 'y':
				if (editing) return false
				session.redo()
				return true
			case 'c':
				// Ctrl/Cmd+Shift+C: "Copy embed link" (Ctrl/Cmd+C alone is the browser's copy event).
				if (shift && !editing) return copySelectionEmbedLink(session)
				return false
			case 'x':
				return false
			case 'v':
				this.#pasteMode = shift ? 'values' : 'all'
				// (If no paste event follows, the next paste is a plain one again.)
				window.clearTimeout(this.#pasteModeReset)
				if (shift) this.#pasteModeReset = window.setTimeout(() => (this.#pasteMode = 'all'), 500)
				return false
			case 'a':
				if (editing) return false
				session.selection = selectAll(session.selection, info())
				return true
			case 'h':
			case 'f':
				// Find and replace, as in Sheets and Excel. Obsidian's own Ctrl/Cmd+H and Ctrl/Cmd+F (search and
				// replace in the current file) need a Markdown editor, so in a sheet they would do nothing.
				if (editing || shift || !session.host.app) return false
				openFindReplace(session)
				return true
			case 'b':
				toggleStyle(session, 'bold')
				return true
			case 'i':
				toggleStyle(session, 'italic')
				return true
			case 'u':
				toggleStyle(session, 'underline')
				return true
			case '5':
				if (!alt) return false
				toggleStyle(session, 'strike')
				return true
			case 'd':
				if (editing) return false
				fillSelection(session, 'down')
				return true
			case 'e':
				// Flash Fill, as in Excel (Obsidian's own Ctrl/Cmd+E, the editing mode, has nothing to switch here).
				return flashFillShortcut(session, shift)
			case 'r':
				if (editing) return false
				fillSelection(session, 'right')
				return true
			case '\\':
				if (editing) return false
				clearSelection(session, 'formats')
				return true
			case ';':
				if (editing) return false
				typeNow(session, shift)
				return true
			case 'F2':
				// Shift+F2 comments on the cell, as in Excel (the edit is finished first); with comments off or
				// none here, it is F2.
				if (shift && session.commenting) {
					this.commentOnActive()
					return true
				}
				// Editing: switches between moving through cells and moving through the text, as in Sheets.
				if (editing) session.toggleEditMode()
				else session.startEdit()
				return true
			case 'Enter':
				// (With Shift it's a line break, which the editor's own key handler types.)
				if (!editing || shift) return false
				session.commitToSelection(fillTyped)
				return true
			case ' ':
				if (editing) return false
				session.selection = shift ? selectAll(session.selection, info()) : selectColumns(session.selection, info())
				return true
			case 'Home':
			case 'End':
				if (editing) return false
				session.selection = key === 'Home' ? home(session.selection, info(), true, shift) : end(session.selection, info(), true, shift)
				this.view.reveal(session.selection.focus)
				return true
			case 'ArrowUp':
			case 'ArrowDown':
			case 'ArrowLeft':
			case 'ArrowRight': {
				const direction = arrows[key]
				if (editing) {
					if (session.editing?.mode !== 'enter' || !session.isPointing()) return false
					session.pickStep(direction, shift)
					return true
				}
				session.selection = shift ? extend(session.selection, direction, info(), true) : move(session.selection, direction, info(), true)
				this.view.reveal(shift ? session.selection.focus : session.selection.active)
				return true
			}
		}
		return false
	}

	/*
		──────────────────────────────
		         Clipboard
		──────────────────────────────
	*/

	onCopy(e: ClipboardEvent, cut = false) {
		if (this.view.readonly || this.session.editing || !e.clipboardData) return
		e.preventDefault()
		const { text, html } = copySelection(this.session, cut)
		e.clipboardData.setData('text/plain', text)
		e.clipboardData.setData('text/html', html)
	}

	onPaste(e: ClipboardEvent) {
		const mode = this.#pasteMode
		this.#pasteMode = 'all'
		if (this.view.readonly || this.session.editing || !e.clipboardData) return
		e.preventDefault()
		const html = e.clipboardData.getData('text/html')
		const data = { text: e.clipboardData.getData('text/plain'), html: html || null }
		// Comma-separated lines paste as one column; a notice offers to split them (`cleanup-commands.ts`).
		offerSplitAfterPaste(this.session, data, pasteData(this.session, data, mode))
	}

	/**
	 * Commits the edit as Enter or Tab in it does (an accepted Flash Fill preview with it), moving on as the key
	 * says, and shows the cell moved to: from the editor's text, or from a maths field in it (`editor-host.ts`).
	 */
	commitTyping(then: CommitKey) {
		const session = this.session
		session.commitEdit(then, this.fillUi.accepted(then === 'shift-enter' || then === 'shift-tab'))
		this.view.reveal(session.selection.active)
	}

	/** Puts a chosen function into the formula being typed (autocomplete). */
	complete(name: string) {
		const editing = this.session.editing
		if (!editing) return
		this.#replaceEdit(completeFunction(editing.text, editing.caret, name))
	}

	/** Puts a chosen note in place of the `[[link` being typed, closed with `]]` (`link-suggest.ts`). */
	completeLink(linktext: string) {
		const editing = this.session.editing
		if (!editing) return
		this.#replaceEdit(linkCompleted(editing.text, editing.caret, linktext))
	}

	/** Puts a picked entry of the `{{` list in place of what was typed after `{{` (`variables/brace-suggest.ts`). */
	completeBrace(entry: BraceSuggestion) {
		const editing = this.session.editing
		const edit = editing && braceCompleted(editing.text, editing.caret, entry)
		if (edit) this.#applyEdit(edit)
	}

	/** Puts a picked named range, named cell or offered formula of the function list into the text (`editor-assist.svelte.ts`). */
	chooseEntry(entry: AssistEntry) {
		this.#applyEdit(entry.edit)
	}

	/** Types `text` over the edit's selection, as typing would (a line break in a cell, a key of the phone's row). */
	typeText(text: string) {
		const editing = this.session.editing
		if (!editing) return
		const after = editing.caret + text.length
		this.#applyEdit({ from: editing.caret, to: editing.caretEnd, insert: text, caret: after, caretEnd: after })
	}

	/**
	 * The editor in `place` while it is on the page (`FormulaInput.svelte`), which the changes made to the text
	 * being typed go through (`#applyEdit`).
	 * @returns what forgets it again
	 */
	useEditor(place: 'cell' | 'bar', editor: CellTextEditor): () => void {
		this.#editors[place] = editor
		return () => {
			if (this.#editors[place] === editor) delete this.#editors[place]
		}
	}

	/** The editor's text becomes `next` (a whole new text with its caret), through `#applyEdit`. */
	#replaceEdit(next: { text: string; caret: number }) {
		const editing = this.session.editing
		if (!editing) return
		this.#applyEdit(textChange(editing.text, next.text, next.caret))
	}

	/**
	 * Makes one change to the text being typed, then puts the caret (or selection) where it says: through the
	 * editor the edit is typed in, as an undo step of its own there, which tells the session; straight into the
	 * session where no editor is on the page yet (an edit just begun, its editor not drawn).
	 */
	#applyEdit(edit: BraceEdit) {
		const session = this.session
		const editing = session.editing
		if (!editing) return
		const editor = this.#editors[editing.place]
		if (editor) return editor.apply(edit)
		session.updateEdit(editing.text.slice(0, edit.from) + edit.insert + editing.text.slice(edit.to), edit.caret, edit.caretEnd)
	}

	/** Whether a press on phones should show the keys row (Tab, arrows, `=`, Done). */
	get showKeysRow(): boolean {
		return Platform.isMobile && !!this.session.editing
	}
}

/** Where the fill handle's drag fills to: the current range grown along the axis the pointer moved further on (or shrunk inside it). */
export function fillTargetFor(source: CellRange, at: CellPosition): CellRange {
	const down = at.row - source.end.row
	const up = source.start.row - at.row
	const right = at.col - source.end.col
	const left = source.start.col - at.col
	const vertical = Math.max(down, up)
	const horizontal = Math.max(right, left)
	if (vertical <= 0 && horizontal <= 0) {
		// Inside: shrink towards the start, along the axis with more room to shrink.
		const rowsLeft = source.end.row - at.row
		const colsLeft = source.end.col - at.col
		if (rowsLeft <= 0 && colsLeft <= 0) return source
		return rowsLeft >= colsLeft ? { start: source.start, end: { row: at.row, col: source.end.col } } : { start: source.start, end: { row: source.end.row, col: at.col } }
	}
	if (vertical >= horizontal) {
		return down > 0 ? { start: source.start, end: { row: at.row, col: source.end.col } } : { start: { row: at.row, col: source.start.col }, end: source.end }
	}
	return right > 0 ? { start: source.start, end: { row: source.end.row, col: at.col } } : { start: { row: source.start.row, col: at.col }, end: source.end }
}


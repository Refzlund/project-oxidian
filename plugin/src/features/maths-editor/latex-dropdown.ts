/*
	──────────────────────────────
	   The LaTeX entry dropdown
	──────────────────────────────
	In a field, `\` starts MathLive's LaTeX entry. MathLive's own suggestion popover (grey, a blue row,
	an arrow tip) is turned off (`popoverPolicy`), and this dropdown, drawn as Obsidian's suggester draws
	its lists (its classes, so every theme styles it), offers the commands and functions instead
	(`latex-suggest.ts`, which decides everything). A pick leaves the entry and inserts the choice as maths.

	→ KEY: it opens by itself once a letter follows `\`, as MathLive's did and as Obsidian's own lists open
	  while their trigger is typed (`[[`); Ctrl+Space opens it on a bare `\`, again after Escape, and
	  outside LaTeX entry too: there it starts the entry itself (after a selection, never over it), so one
	  key lists the commands and then the functions (the first `suggestionLimit`; typing narrows them), and
	  Escape takes that entry away again, its `\` and whatever was typed after it.
	→ KEY: its keys are taken before MathLive's and before every other listener of the field (`latexSuggest`
	  runs first among the fields' steps, `index.ts`): with MathLive's popover off, MathLive's own Enter
	  would insert the typed letters as they are, and its Tab and arrows would do nothing.
	→ GOTCHA: a key it takes is stopped with `stopImmediatePropagation`, not `stopPropagation`: the field's
	  other listeners are on the field itself (Escape leaving a drawing's text field, `field-widget.ts`; the
	  word conversions), and `stopPropagation` stops none on the same element. A sheet cell's Enter that commits
	  and Escape that drops the edit are heard before any of them, on the cell's editor (`sheets/cell-text-editor.ts`),
	  and leave every key of LaTeX entry alone, which is where the list is open.
	→ GOTCHA: a press on a row must keep the focus in the field: MathLive ends the entry, accepting what
	  was typed, as soon as its caret or focus leaves it.
	→ NOTE: every caret move draws the rows again, so each picture is drawn once and copied after that
	  (`pictureOf`): drawing 55 rows took about 35 ms a keystroke in the tests.
*/

import type { MathfieldElement } from 'mathlive'
import type { FunctionHint } from '../sheets/engine/functions/registry'
import { popoverPlace } from './floating-field'
import { insertIntoField } from './insert-maths'
import { dropdownKey, latexQuery, latexSuggestions, suggestionLimit, type LatexSuggestion } from './latex-suggest'
import type { MathRuntime } from './mathlive-runtime'
import { RecentCache } from './recent-cache'

/** The dropdown's own class, beside Obsidian's `suggestion-container`. */
export const latexSuggestClass = 'oxidian-latex-suggest'

/**
 * How many drawn pictures a document keeps. One drawing of the rows reads at most `suggestionLimit`, so any
 * size above that never forgets one the same drawing needs again (`RecentCache`'s note); this keeps the
 * commands and the functions most typed, across entries.
 */
const pictureCacheSize = suggestionLimit * 4

/** What the dropdown needs besides its field. */
export interface LatexSuggestSource {
	/** Draws a row's picture. */
	runtime: Pick<MathRuntime, 'renderStatic'>
	/** The spreadsheet functions whose name starts with a prefix, alphabetically (`functionsStartingWith`). */
	functions: (prefix: string) => FunctionHint[]
}

/** The dropdown of one field, while it is shown. */
interface Shown {
	element: HTMLElement
	rows: LatexSuggestion[]
	selected: number
}

/**
 * @description Gives a field the LaTeX entry dropdown in place of MathLive's popover (see the file note).
 * For `runtime.configureField`, before every other step, so its keys come first. Side effects: the
 * field's popover policy, listeners on the field, and the dropdown on the page while it is shown.
 * @param source - what the rows are drawn and found with
 * @returns the step, given each new field
 */
export function latexSuggest(source: LatexSuggestSource): (field: MathfieldElement) => void {
	/** Each document's drawn pictures, by their LaTeX (a pop-out window's elements are its own). */
	const pictures = new WeakMap<Document, RecentCache<string, HTMLElement>>()
	/**
	 * A row's picture: drawn the first time, copied after that (see the file note).
	 * @param doc - the document the dropdown is in
	 * @param preview - the row's picture, as LaTeX
	 */
	const pictureOf = (doc: Document, preview: string): HTMLElement => {
		let drawn = pictures.get(doc)
		if (!drawn) pictures.set(doc, (drawn = new RecentCache(pictureCacheSize)))
		let picture = drawn.get(preview)
		if (!picture) drawn.set(preview, (picture = source.runtime.renderStatic(doc, preview, false)))
		return picture.cloneNode(true) as HTMLElement
	}

	return (field) => {
		field.popoverPolicy = 'off'
		let shown: Shown | null = null
		/** Escape closed it: it opens by itself again only in the next entry. */
		let dismissed = false
		/** Ctrl+Space started the entry, outside one: Escape takes its `\` away again. */
		let startedHere = false

		const close = () => {
			shown?.element.remove()
			shown = null
		}
		const reset = () => {
			close()
			dismissed = false
			startedHere = false
		}

		/** The rows for what is typed now, shown (or the dropdown closed when there are none). */
		const show = (asked: boolean) => {
			const query = field.mode === 'latex' ? latexQuery(field.getValue(0, field.position, 'latex')) : null
			if (query === null) return reset()
			if (!shown && !asked && (dismissed || query === '')) return
			const rows = latexSuggestions(query, source.functions(query))
			if (rows.length === 0) return close()
			const element = shown?.element ?? dropdownElement(field, pick, (index) => select(index))
			shown = { element, rows, selected: 0 }
			drawRows(element, rows, pictureOf)
			select(0)
			place(field, element)
		}

		const select = (index: number) => {
			if (!shown) return
			shown.selected = (index + shown.rows.length) % shown.rows.length
			shown.element.querySelectorAll('.suggestion-item').forEach((row, i) => {
				row.classList.toggle('is-selected', i === shown!.selected)
				row.setAttribute('aria-selected', String(i === shown!.selected))
			})
			shown.element.querySelectorAll('.suggestion-item')[shown.selected]?.scrollIntoView?.({ block: 'nearest' })
		}

		/**
		 * Leaves the entry, its letters gone, and inserts the row's maths, its first box selected; or, for a
		 * letter style, types the style's start into the entry in their place (its letters come next).
		 */
		function pick(index: number) {
			const row = shown?.rows[index]
			if (!row) return
			reset()
			field.executeCommand(['complete', 'reject'])
			if (!row.continues) insertIntoField(field, row.template)
			else {
				field.executeCommand(['switchMode', 'latex'])
				field.insert(row.template, { mode: 'latex' })
			}
		}

		field.addEventListener(
			'keydown',
			(event) => {
				const action = dropdownKey(event, shown !== null)
				if (action === null) return
				event.preventDefault()
				// (The field's own other listeners too: see the file note.)
				event.stopImmediatePropagation()
				if (action === 'open') {
					if (field.mode !== 'latex') {
						// After a selection, not over it: the entry would replace it, and Escape, which takes the
						// entry away, would leave nothing of it.
						if (!field.selectionIsCollapsed) field.position = Math.max(...field.selection.ranges.flat())
						field.executeCommand(['switchMode', 'latex'])
						field.insert('\\', { mode: 'latex' })
						startedHere = true
					}
					dismissed = false
					show(true)
				} else if (action === 'next' || action === 'previous') select((shown?.selected ?? 0) + (action === 'next' ? 1 : -1))
				else if (action === 'pick') pick(shown?.selected ?? 0)
				else {
					close()
					dismissed = true
					if (startedHere) {
						startedHere = false
						field.executeCommand(['complete', 'reject'])
					}
				}
			},
			{ capture: true }
		)
		// The caret moved: a letter typed, Backspace, an arrow key in the entry. The rows follow what is before it;
		// the entry's end (Space, a press elsewhere in the field) closes them. (Every change of what is typed moves
		// the caret, so MathLive's `input` would tell nothing more.)
		field.addEventListener('selection-change', () => show(false))
		field.addEventListener('focusout', reset)
		// Taken off the page: MathLive sends no `focusout` for a field it is still focusing (the 60 ms after
		// `focus()`, 0.111.4's `onBlur`), and not every browser blurs an element as it is removed.
		field.addEventListener('unmount', reset)
	}
}

/**
 * @description The dropdown's element, on the page, as Obsidian's suggester's: a container, its list, and
 * the rows in it, drawn by `drawRows`. A press on a row keeps the focus in the field and picks it.
 * @param field - the field it serves
 * @param pick - picks the row at an index
 * @param select - chooses the row at an index (the pointer over it)
 */
function dropdownElement(field: MathfieldElement, pick: (index: number) => void, select: (index: number) => void): HTMLElement {
	const doc = field.ownerDocument
	const element = doc.createElement('div')
	element.className = `suggestion-container ${latexSuggestClass}`
	const list = doc.createElement('div')
	list.className = 'suggestion'
	list.setAttribute('role', 'listbox')
	list.setAttribute('aria-label', 'LaTeX commands')
	element.append(list)
	/** The row an event is on, by its index. */
	const rowOf = (event: Event): number => {
		const row = (event.target as Element | null)?.closest('.suggestion-item')
		return row ? [...list.children].indexOf(row) : -1
	}
	// (See the file note: the focus must stay in the field.)
	element.addEventListener('mousedown', (event) => event.preventDefault())
	element.addEventListener('mousemove', (event) => {
		const index = rowOf(event)
		if (index >= 0) select(index)
	})
	element.addEventListener('click', (event) => {
		const index = rowOf(event)
		if (index >= 0) pick(index)
	})
	doc.body.append(element)
	return element
}

/**
 * @description Draws the rows into the dropdown's list, as Obsidian's suggester draws a row with more
 * than a title (`mod-complex`): the picture, the title and its note, and the kind on the right.
 * @param element - the dropdown
 * @param rows - the rows
 * @param pictureOf - a row's picture, from its LaTeX
 */
function drawRows(element: HTMLElement, rows: readonly LatexSuggestion[], pictureOf: (doc: Document, preview: string) => HTMLElement) {
	const doc = element.ownerDocument
	const list = element.querySelector('.suggestion')!
	const part = (parent: HTMLElement, tag: string, className: string, text?: string) => {
		const child = doc.createElement(tag)
		child.className = className
		if (text !== undefined) child.textContent = text
		parent.append(child)
		return child
	}
	list.replaceChildren(
		...rows.map((row) => {
			const item = doc.createElement('div')
			item.className = 'suggestion-item mod-complex'
			item.setAttribute('role', 'option')
			part(item, 'div', 'suggestion-icon').append(pictureOf(doc, row.preview))
			const content = part(item, 'div', 'suggestion-content')
			part(content, 'div', 'suggestion-title', row.title)
			part(content, 'div', 'suggestion-note', row.note)
			part(part(item, 'div', 'suggestion-aux'), 'small', 'suggestion-flair', row.aux)
			return item
		})
	)
}

/**
 * @description Puts the dropdown under the field's caret, inside the window (above it without room under).
 * @param field - the field
 * @param element - the dropdown
 */
function place(field: MathfieldElement, element: HTMLElement) {
	const caret = field.shadowRoot?.querySelector('.ML__caret, .ML__text-caret, .ML__latex-caret')
	const anchor = (caret ?? field).getBoundingClientRect()
	const win = field.ownerDocument.defaultView
	const viewport = { width: win?.innerWidth ?? Infinity, height: win?.innerHeight ?? Infinity }
	const { left, top } = popoverPlace(anchor, { width: element.offsetWidth, height: element.offsetHeight }, viewport)
	element.style.left = `${left}px`
	element.style.top = `${top}px`
}

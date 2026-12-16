/*
	──────────────────────────────
	  Rows dragged in a sidebar list
	──────────────────────────────
	Rows dragged to reorder them (pages in the Pages tab, bookmarks in the Bookmarks tab) carry their data under
	a private type and nothing else, so a row dropped on a note inserts nothing and a list takes only a drag that
	started in it, never a file or text dragged over it.

	→ KEY: no `text/plain`. A page's label and a bookmark's name are the PDF's own text, and a note's editor inserts
	  a drop's text as Markdown: a label of `![](https://…)` would fetch that image at once, `[[…]]` and `#tag` would
	  be live, and the note syncs everywhere.
	→ KEY: what a drop moves is read from the drop's own data, never from the list's state. A row dragged out of a
	  virtual list's range is removed, and its `dragend` may never come, so that state can be left from a drag
	  that ended long ago.
	→ NOTE: while a drag is over a list, only its types can be read; its data only at the drop.
*/

/** The private type (lower case: a browser lower-cases a drag's types). */
export const listDragType = 'application/x-oxidian-pdf-rows'

/** What a list drag carries. */
interface ListDrag {
	/** The list it started in: its tab's `$props.id()`, unique to that tab in that sidebar. */
	list: string
	/** What it moves: page numbers, or bookmark ids. */
	rows: unknown[]
}

/**
 * Starts a list drag: its data under the private type alone.
 * @param list - the list's own id (`$props.id()`)
 * @param rows - what it moves: page numbers, or bookmark ids
 */
export function startListDrag(transfer: DataTransfer, list: string, rows: readonly (number | string)[]): void {
	// (A browser sets no data of its own for a dragged element that is no link, image or selection; anything set
	// before is dropped all the same.)
	transfer.clearData()
	const drag: ListDrag = { list, rows: [...rows] }
	transfer.setData(listDragType, JSON.stringify(drag))
	transfer.effectAllowed = 'move'
}

/** Whether a drag over a list may be a list drag: it carries the private type (its data waits for the drop). */
export function isListDrag(transfer: DataTransfer | null | undefined): boolean {
	return !!transfer && Array.from(transfer.types).includes(listDragType)
}

/**
 * What a drop moves, when it is a list drag that started in `list`.
 * @returns undefined for any other drop: another list's, text, a file, or data that isn't a list drag's
 */
export function droppedRows(transfer: DataTransfer | null | undefined, list: string): unknown[] | undefined {
	const data = transfer?.getData(listDragType)
	if (!data) return undefined
	let drag: unknown
	try {
		drag = JSON.parse(data)
	} catch (error) {
		// RECOVER: only something else that took the private type could write it, and its drop moves nothing.
		if (error instanceof SyntaxError) return undefined
		throw error
	}
	if (typeof drag !== 'object' || drag === null) return undefined
	const { list: from, rows } = drag as Partial<ListDrag>
	return from === list && Array.isArray(rows) ? rows : undefined
}

/**
 * Calls `end` whenever a drag in `doc` starts, ends or is dropped anywhere: a list's own drag is over then (or
 * another has begun), even when its row is gone and sends no `dragend`. Heard before the element the event is
 * for, so a row's `dragstart` sets the new drag after the old one ends.
 * @param doc - the list's own document (a pop-out window has its own)
 * @returns what stops listening
 */
export function whenDragsEnd(doc: Document, end: () => void): () => void {
	const types = ['dragstart', 'dragend', 'drop'] as const
	for (const type of types) doc.addEventListener(type, end, true)
	return () => {
		for (const type of types) doc.removeEventListener(type, end, true)
	}
}

/*
	Where the PDF view's page field and zoom go (design → The controls): a column in the editor's top left, under
	the sidebar toggle and undo/redo, holding the page field (with find, *Back* and *Show originals*), then the
	zoom, then find's bar and the status lines. Top centre, as drawings have it, they sat over the paper and the
	page's text showed behind them; a drawing keeps its zoom there, and so does an embed edited in place. On a
	phone, styles.css takes the column out to the middle of the top row and hides the zoom (pinch zooms there).

	→ GOTCHA: the editor has no slot for a host's controls, so its own zoom group (`.oxidian-drawing-zoom`: zoom
	  out, the label `PdfZoomLabel.svelte` stands in for, zoom in) is MOVED into the column, found by class. It
	  is static markup in the editor's top centre (never re-created), so its buttons keep working where it lands,
	  and it goes when the editor's top left does.
*/

/**
 * Makes the column of the view's own controls at the end of the editor's top-left corner (after undo and redo)
 * and moves the editor's zoom group into it.
 * @param editor - the element the drawing editor was mounted in
 * @returns the column, and the zoom group in it (mount the page field before it); null when the editor has no
 *   top-left corner, and nothing is moved
 */
export function placeNavColumn(editor: HTMLElement): { column: HTMLElement; zoom: HTMLElement | null } | null {
	const corner = editor.querySelector<HTMLElement>('.oxidian-drawing-corner.is-top-left')
	if (!corner) return null
	const column = corner.ownerDocument.createElement('div')
	column.className = 'oxidian-pdf-nav'
	corner.append(column)
	const zoom = editor.querySelector<HTMLElement>('.oxidian-drawing-zoom')
	if (zoom) column.append(zoom)
	return { column, zoom }
}

/** Where a component mounts, as Svelte's `mount` takes it: in `target`, before `anchor` (at its end when none). */
export interface MountPlace {
	target: HTMLElement
	anchor?: Node
}

/**
 * Where the view's page field (`PdfControls.svelte`) mounts: in the nav column, before the zoom moved into it
 * (`placeNavColumn`, which this calls: the column is made and the zoom moved); in the top centre, first, when
 * the editor has no top-left corner; nowhere in an embed edited in place, which has none.
 * @param centre - the editor's top centre (or the view's stand-in for it)
 * @param embed - the editor is an embed's, edited in place
 */
export function controlsPlace(editor: HTMLElement, centre: HTMLElement, embed: boolean): MountPlace | null {
	if (embed) return null
	const nav = placeNavColumn(editor)
	if (nav) return { target: nav.column, anchor: nav.zoom ?? undefined }
	return { target: centre, anchor: centre.firstChild ?? undefined }
}

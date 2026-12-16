import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { controlsPlace, placeNavColumn, type MountPlace } from './controls-place'

/*
	Where the view's page field and zoom go (`controls-place.ts`): a column under the top left's undo and redo,
	the editor's zoom moved into it; the top centre keeps the sync notice. Read on the editor's own corners, as
	`Drawing.svelte` writes them (their markup copied here, and checked against its source below).
*/

/** The editor's top corners, as `Drawing.svelte` renders them. */
const editorMarkup = `
	<div class="oxidian-drawing-corner is-top-left">
		<div class="oxidian-drawing-bar" role="toolbar"><button aria-label="Undo"></button><button aria-label="Redo"></button></div>
	</div>
	<div class="oxidian-drawing-corner is-top-right"></div>
	<div class="oxidian-drawing-corner is-top-center">
		<div class="oxidian-drawing-zoom" role="group"><button aria-label="Zoom out"></button><button class="oxidian-drawing-zoom-level">100%</button><button aria-label="Zoom in"></button></div>
		<p class="sync-notice"></p>
	</div>`

/** An editor element holding `markup`. */
function editorWith(markup: string): HTMLElement {
	const doc = new Window().document
	const editor = doc.createElement('div')
	editor.innerHTML = markup
	return editor as unknown as HTMLElement
}

test('the zoom moves into a column under undo and redo; the top centre keeps the sync notice', () => {
	const editor = editorWith(editorMarkup)
	const placed = placeNavColumn(editor)
	const left = editor.querySelector<HTMLElement>('.is-top-left')!
	expect(placed?.column.parentElement).toBe(left)
	// After the undo/redo bar, so it stacks under it.
	expect([...left.children].map((el) => el.className)).toEqual(['oxidian-drawing-bar', 'oxidian-pdf-nav'])
	expect(placed?.zoom?.parentElement).toBe(placed!.column)
	expect(placed?.zoom?.querySelector('.oxidian-drawing-zoom-level')?.textContent).toBe('100%')
	expect([...editor.querySelector('.is-top-center')!.children].map((el) => el.className)).toEqual(['sync-notice'])
})

test('without a top-left corner nothing moves', () => {
	const editor = editorWith('<div class="oxidian-drawing-corner is-top-center"><div class="oxidian-drawing-zoom"></div></div>')
	expect(placeNavColumn(editor)).toBeNull()
	expect(editor.querySelector('.is-top-center .oxidian-drawing-zoom')).not.toBeNull()
})

/** A stand-in page field mounted where `place` says, as Svelte's `mount` puts a component (before `anchor`). */
function mountField(place: MountPlace): HTMLElement {
	const field = place.target.ownerDocument.createElement('div')
	field.className = 'page-field'
	place.target.insertBefore(field, place.anchor ?? null)
	return field
}

test('the page field mounts in the column, above the zoom; never in the top centre', () => {
	const editor = editorWith(editorMarkup)
	const centre = editor.querySelector<HTMLElement>('.is-top-center')!
	const place = controlsPlace(editor, centre, false)
	expect(place).not.toBeNull()
	const field = mountField(place!)
	const column = editor.querySelector('.is-top-left .oxidian-pdf-nav')!
	expect(field.parentElement).toBe(column as HTMLElement)
	expect([...column.children].map((el) => el.className)).toEqual(['page-field', 'oxidian-drawing-zoom'])
	expect(centre.querySelector('.page-field')).toBeNull()
})

test('without a top-left corner the page field goes first in the top centre; an embed has none', () => {
	const editor = editorWith('<div class="oxidian-drawing-corner is-top-center"><div class="oxidian-drawing-zoom"></div></div>')
	const centre = editor.querySelector<HTMLElement>('.is-top-center')!
	const field = mountField(controlsPlace(editor, centre, false)!)
	expect([...centre.children].map((el) => el.className)).toEqual(['page-field', 'oxidian-drawing-zoom'])
	expect(field.parentElement).toBe(centre)

	const embedded = editorWith(editorMarkup)
	expect(controlsPlace(embedded, embedded.querySelector<HTMLElement>('.is-top-center')!, true)).toBeNull()
	// (An embed keeps its zoom in the top centre, as a drawing does: nothing is moved.)
	expect(embedded.querySelector('.oxidian-pdf-nav')).toBeNull()
	expect(embedded.querySelector('.is-top-center .oxidian-drawing-zoom')).not.toBeNull()
})

test('the classes it finds are the ones the editor writes', async () => {
	const drawing = await Bun.file(join(import.meta.dir, '../../drawings/Drawing.svelte')).text()
	expect(drawing).toContain('<div class="oxidian-drawing-corner is-top-left">')
	expect(drawing).toMatch(/<div class="oxidian-drawing-corner is-top-center">\s*<div class="oxidian-drawing-zoom"/)
})

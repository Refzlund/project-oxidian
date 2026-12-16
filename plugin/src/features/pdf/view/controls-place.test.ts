import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { Window } from 'happy-dom'
import { placeNavColumn } from './controls-place'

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

test('the classes it finds are the ones the editor writes, and the view (not an embed) uses it', async () => {
	const drawing = await Bun.file(join(import.meta.dir, '../../drawings/Drawing.svelte')).text()
	expect(drawing).toContain('<div class="oxidian-drawing-corner is-top-left">')
	expect(drawing).toMatch(/<div class="oxidian-drawing-corner is-top-center">\s*<div class="oxidian-drawing-zoom"/)
	const view = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
	expect(view).toContain('const nav = embed ? null : placeNavColumn(this.#editor)')
})

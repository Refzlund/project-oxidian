import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import type { PdfViewContext } from './extensions'
import { mountToolsButton } from './tools-button'

/** A view's editor element: its top right holding the display button (or not), and an embed's or the view's. */
function editor(options: { display?: boolean; embed?: boolean } = {}) {
	const el = doc.createElement('div')
	const right = el.createDiv({ cls: 'oxidian-drawing-corner is-top-right' })
	if (options.display ?? true) right.createEl('button', { cls: 'clickable-icon oxidian-pdf-display' })
	right.createEl('button', { cls: 'clickable-icon is-last' })
	return { ctx: { el, embed: options.embed ?? false } as unknown as PdfViewContext, right }
}

const errors = spyOn(console, 'error').mockImplementation(() => {})
afterEach(() => errors.mockClear())
// (A spy on a global outlives this file unless put back.)
afterAll(() => errors.mockRestore())

describe('the PDF tools button', () => {
	test('goes right after the display menu’s button, opens its menu, and goes when removed', () => {
		const { ctx, right } = editor()
		let opened = 0
		const remove = mountToolsButton(ctx, () => opened++)
		const classes = [...right.children].map((child) => child.className)
		expect(classes).toEqual(['clickable-icon oxidian-pdf-display', 'clickable-icon oxidian-pdf-tools-button', 'clickable-icon is-last'])
		;(right.querySelector('.oxidian-pdf-tools-button') as HTMLElement).click()
		expect(opened).toBe(1)
		remove()
		expect(right.querySelector('.oxidian-pdf-tools-button')).toBeNull()
		expect(errors).not.toHaveBeenCalled()
	})

	test('an embed’s editor gets none, and that is no fault', () => {
		const { ctx, right } = editor({ display: false, embed: true })
		mountToolsButton(ctx, () => {})
		expect(right.querySelector('.oxidian-pdf-tools-button')).toBeNull()
		expect(errors).not.toHaveBeenCalled()
	})

	test('a view without its display button is reported, and gets no button', () => {
		const { ctx, right } = editor({ display: false })
		mountToolsButton(ctx, () => {})
		expect(right.querySelector('.oxidian-pdf-tools-button')).toBeNull()
		expect(errors).toHaveBeenCalledTimes(1)
	})
})

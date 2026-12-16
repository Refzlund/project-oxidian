import { describe, expect, mock, test } from 'bun:test'
import { settle, useTestDom, window } from '../test-dom'

/*
	The formatting bar's "maths" item and the maths palette (`palette-opener.ts`): the item opens the palette
	while it is shown, and does what it did before (Obsidian's maths formatting) while it isn't. Both in one
	editor, the bar real, Obsidian's editor a stand-in recording what it is asked to do.
*/

useTestDom()
// Obsidian's DOM helpers (`createDiv`, `createEl`), which the formatting bar is built with.
await import('../../../testing/obsidian-dom')
const { StateField } = await import('@codemirror/state')
/** What Obsidian's editor was asked to toggle (`toggleMarkdownFormatting`). */
const toggled: string[] = []
// Obsidian's editor for the note, as the formatting bar reaches it (`editorInfoField`).
const editorInfo = StateField.define({ create: () => ({ editor: { toggleMarkdownFormatting: (kind: string) => toggled.push(kind) } }), update: (info) => info })
const obsidian = await import('obsidian')
mock.module('obsidian', () => ({ ...obsidian, editorInfoField: editorInfo }))

const { defaultSettings } = await import('../../../settings/settings')
const { formatBar } = await import('../../formatting/format-bar')
const { mathsPalette } = await import('./palette-button')
const { palettePopoverClass } = await import('./palette-css')
const { openPalette } = await import('./palette-opener')
const { editor, keyInNote, runtime } = await import('../test-editor')
type View = import('../test-editor').View

/** The palette's setting, as the stand-in host reports it. */
const host = { enabled: true }

/** An editor with the formatting bar, the palette (its popover a stand-in), and Obsidian's editor. */
function note(marked: string): View {
	const palette = mathsPalette({
		runtime,
		enabled: () => host.enabled,
		fractionSize: () => 'dfrac',
		onSettingsChange: () => () => {},
		isLivePreview: () => true,
		openPopover: () => () => {}
	})
	const bar = formatBar({ wysiwyg: () => defaultSettings.wysiwyg, textStyles: () => defaultSettings.textStyles })
	return editor(marked, { before: [editorInfo, palette, bar] })
}

/** Clicks the formatting bar's maths item. */
const clickMaths = (view: View) =>
	view.dom.querySelector('[data-format="math"]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)

/** Whether the palette's popover is open in an editor. */
const paletteOpen = (view: View) => !!view.dom.querySelector(`.${palettePopoverClass}`)

describe('the formatting bar’s maths item', () => {
	test('opens the maths palette while it is on and a formula is edited, and toggles no maths', async () => {
		toggled.length = 0
		const view = note('Area $x$|now')
		keyInNote(view, 'ArrowLeft')
		await settle()
		clickMaths(view)
		await settle()
		expect([paletteOpen(view), toggled]).toEqual([true, []])
		// Clicked again: the palette stays open, one popover.
		clickMaths(view)
		expect(view.dom.querySelectorAll(`.${palettePopoverClass}`).length).toBe(1)
		view.destroy()
	})

	test('with the cursor in the note’s text, the palette hidden, starts a formula as before: Obsidian’s maths formatting', async () => {
		toggled.length = 0
		const view = note('Area |now')
		view.focus()
		view.dispatch({})
		clickMaths(view)
		await settle()
		expect([paletteOpen(view), toggled]).toEqual([false, ['math']])
		view.destroy()
	})

	test('while the palette is off, does what it did before: Obsidian’s maths formatting', async () => {
		toggled.length = 0
		host.enabled = false
		const view = note('Area |now')
		view.dispatch({})
		clickMaths(view)
		await settle()
		expect([paletteOpen(view), toggled]).toEqual([false, ['math']])
		host.enabled = true
		view.destroy()
	})

	test('an editor gone, or one with no palette, opens none', () => {
		const view = note('Area |now')
		view.destroy()
		expect(openPalette(view)).toBe(false)
		const plain = editor('Area |now')
		expect(openPalette(plain)).toBe(false)
		plain.destroy()
	})
})

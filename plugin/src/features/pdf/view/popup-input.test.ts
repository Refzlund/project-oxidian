import { expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { keyedColours } from './highlight-colours'
import { popupKey, pressEndsSelection } from './popup-input'

/** A key as the pop-up hears it, typed on `target` (the page, unless given). */
const key = (k: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}, target: Element = doc.body) => ({
	key: k,
	ctrlKey: !!mods.ctrl,
	metaKey: !!mods.meta,
	shiftKey: !!mods.shift,
	altKey: !!mods.alt,
	target
})

const text = { colours: true, deletes: false }
const highlight = { colours: true, deletes: true }

test('1–6 pick the six keyed colours; 7 and 0 are not the pop-up’s', () => {
	expect(['1', '2', '3', '4', '5', '6'].map((k) => popupKey(key(k), text))).toEqual(keyedColours.map((colour) => ({ kind: 'colour', colour })))
	expect(popupKey(key('7'), text)).toBeNull()
	expect(popupKey(key('0'), text)).toBeNull()
})

test('Delete and Backspace delete only what was clicked; over selected text they are the editor’s', () => {
	expect(popupKey(key('Delete'), highlight)).toEqual({ kind: 'delete' })
	expect(popupKey(key('Backspace'), highlight)).toEqual({ kind: 'delete' })
	expect(popupKey(key('Delete'), text)).toBeNull()
	expect(popupKey(key('Escape'), text)).toEqual({ kind: 'close' })
})

test('Ctrl or Cmd+Shift+C copies an embed; other modified keys are not the pop-up’s', () => {
	expect(popupKey(key('C', { ctrl: true, shift: true }), text)).toEqual({ kind: 'copy-embed' })
	expect(popupKey(key('c', { meta: true, shift: true }), text)).toEqual({ kind: 'copy-embed' })
	expect(popupKey(key('c', { ctrl: true }), text)).toBeNull()
	expect(popupKey(key('1', { ctrl: true }), text)).toBeNull()
	expect(popupKey(key('1', { alt: true }), text)).toBeNull()
	expect(popupKey(key('c', { ctrl: true, shift: true, alt: true }), text)).toBeNull()
})

test('a key typed into a field is the field’s; an area without colours takes no colour key', () => {
	const input = doc.body.createEl('input')
	expect(popupKey(key('2', {}, input), text)).toBeNull()
	expect(popupKey(key('Delete', {}, input), highlight)).toBeNull()
	expect(popupKey(key('2'), { colours: false, deletes: true })).toBeNull()
	input.remove()
})

test('a press that ends on the pop-up (one of its buttons) does not end a text selection', () => {
	const popup = doc.body.createDiv({ cls: 'oxidian-pdf-popup' })
	const button = popup.createEl('button')
	const page = doc.body.createDiv({ cls: 'oxidian-pdf-page' })
	expect(pressEndsSelection(button)).toBe(false)
	expect(pressEndsSelection(popup)).toBe(false)
	expect(pressEndsSelection(page)).toBe(true)
	expect(pressEndsSelection(null)).toBe(true)
	popup.remove()
	page.remove()
})

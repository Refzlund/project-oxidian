import { describe, expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { bareKey } from './keys'
import { KeyCapture } from './keys-capture'

const view = doc.defaultView as unknown as typeof globalThis
const owner = { registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options), register: () => {} } as unknown as Component

test('keys are heard before the editor, in order; the first handler to take one stops it there', () => {
	const el = doc.body.createDiv()
	const editor = el.createDiv()
	const editorHeard: string[] = []
	editor.addEventListener('keydown', (e) => editorHeard.push((e as KeyboardEvent).key))
	const capture = new KeyCapture(el)
	capture.listen(owner)
	const asked: string[] = []
	capture.add((e, down) => {
		asked.push(`first ${e.key} ${down ? 'down' : 'up'}`)
		return e.key === 'z'
	})
	const remove = capture.add((e) => {
		asked.push(`second ${e.key}`)
		return e.key === 'u'
	})

	const press = (key: string, type = 'keydown') => {
		const event = new view.KeyboardEvent(type, { key, bubbles: true, cancelable: true })
		editor.dispatchEvent(event)
		return event
	}
	expect(press('z').defaultPrevented).toBe(true)
	expect(press('u').defaultPrevented).toBe(true)
	expect(press('a').defaultPrevented).toBe(false)
	press('u', 'keyup')
	expect(asked).toEqual(['first z down', 'first u down', 'second u', 'first a down', 'second a', 'first u up', 'second u'])
	// Taken keys never reach the editor; others do.
	expect(editorHeard).toEqual(['a'])

	// A removed handler is asked no more.
	remove()
	expect(press('u').defaultPrevented).toBe(false)
	expect(editorHeard).toEqual(['a', 'u'])
	el.remove()
})

describe('a held key is always heard let go, once, by the handler that took it', () => {
	/** The view's element with the editor and a field in it, the page sidebar beside it, and U held as the view hears it. */
	function setup() {
		const around = doc.body.createDiv()
		const el = around.createDiv()
		const editor = el.createDiv()
		const field = el.createEl('input')
		const sidebar = around.createEl('button')
		const capture = new KeyCapture(el)
		capture.listen(owner)
		const heard: string[] = []
		capture.add((e, down) => {
			if (!bareKey(e, 'u')) return false
			heard.push(down ? 'down' : 'up')
			return true
		})
		const key = (on: EventTarget, type: string, init: KeyboardEventInit = {}) => on.dispatchEvent(new view.KeyboardEvent(type, { key: 'u', code: 'KeyU', bubbles: true, cancelable: true, ...init }))
		return { around, el, editor, field, sidebar, heard, key }
	}

	test('let go where it was pressed, or with the focus in the page sidebar, its keydown handed on from there', () => {
		const { around, editor, sidebar, heard, key } = setup()
		key(editor, 'keydown')
		key(editor, 'keyup')
		expect(heard).toEqual(['down', 'up'])
		key(editor, 'keydown')
		key(sidebar, 'keyup')
		key(sidebar, 'keyup')
		expect(heard).toEqual(['down', 'up', 'down', 'up'])
		around.remove()
	})

	test('let go in a field, with a modifier pressed since, or in another window', () => {
		const { around, editor, field, heard, key } = setup()
		const releases = [() => key(field, 'keyup'), () => key(editor, 'keyup', { ctrlKey: true }), () => key(editor, 'keyup', { key: 'U', shiftKey: true, altKey: true }), () => doc.defaultView!.dispatchEvent(new view.Event('blur'))]
		for (const release of releases) {
			heard.length = 0
			key(editor, 'keydown')
			release()
			expect(heard).toEqual(['down', 'up'])
		}
		around.remove()
	})

	test('another key let go, or one no handler took, tells nobody', () => {
		const { around, editor, sidebar, heard, key } = setup()
		key(editor, 'keydown')
		key(sidebar, 'keyup', { key: 'i', code: 'KeyI' })
		expect(heard).toEqual(['down'])
		key(sidebar, 'keyup')
		key(sidebar, 'keydown')
		key(sidebar, 'keyup')
		expect(heard).toEqual(['down', 'up'])
		around.remove()
	})
})

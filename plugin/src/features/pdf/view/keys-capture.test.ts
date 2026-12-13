import { expect, test } from 'bun:test'
import type { Component } from 'obsidian'
import { doc } from '../../../testing/obsidian-dom'
import { KeyCapture } from './keys-capture'

const view = doc.defaultView as unknown as typeof globalThis
const owner = { registerDomEvent: (target: EventTarget, type: string, fn: EventListener, options?: AddEventListenerOptions) => target.addEventListener(type, fn, options) } as unknown as Component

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

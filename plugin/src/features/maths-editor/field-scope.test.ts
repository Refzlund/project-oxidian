import { describe, expect, test } from 'bun:test'
import { settle, useTestDom, window } from './test-dom'

/*
	Obsidian's hotkeys while a field has the focus: the fields' Scope, with a stand-in for Obsidian's keymap
	that records what is pushed and registered (Obsidian's `Scope` isn't loaded in the tests).
*/

useTestDom()
const { fieldScope, takenKeys } = await import('./field-scope')
const { editor, fieldsOf, focusLeaves, keyInNote } = await import('./test-editor')
type Scope = import('obsidian').Scope

/** A stand-in for Obsidian's keymap: its stack of scopes, and each scope's keys. */
function keymap() {
	const stack: Scope[] = []
	const keys: { modifiers: string[]; key: string; run: () => unknown }[] = []
	const host = {
		newScope: () => ({ register: (modifiers: string[], key: string, run: () => unknown) => keys.push({ modifiers, key, run }) }) as unknown as Scope,
		pushScope: (scope: Scope) => stack.push(scope),
		popScope: (scope: Scope) => stack.splice(stack.indexOf(scope), 1)
	}
	return { host, stack, keys }
}

describe('the fields’ scope', () => {
	test('takes the keys of Obsidian’s editor commands that change the note, and Escape, and hands them to the field', () => {
		const { host, keys } = keymap()
		fieldScope(host)
		expect(keys.map(({ modifiers, key }) => `${modifiers.join('+')}+${key}`)).toEqual(
			takenKeys.map(([modifiers, key]) => `${modifiers.join('+')}+${key}`)
		)
		expect(keys.map(({ key }) => key)).toEqual(['b', 'i', 'k', 'l', '/', 'd', 'Escape'])
		// Not `false`, which would stop the key reaching the field too.
		for (const { run } of keys) expect(run()).toBeUndefined()
	})

	test('is pushed once while a field has the focus, and popped once when none has', () => {
		const { host, stack } = keymap()
		// Another feature's scope, under it: a second leave must not take that one.
		const other = host.newScope()
		host.pushScope(other)
		const scope = fieldScope(host)
		scope.enter()
		scope.enter()
		expect(stack.length).toBe(2)
		scope.leave()
		scope.leave()
		expect(stack).toEqual([other])
	})
})

describe('in a note', () => {
	test('a field taking the focus enters it; leaving the field leaves it', async () => {
		const { host, stack } = keymap()
		const view = editor('Area $x$| now', { scope: fieldScope(host) })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true, composed: true }) as unknown as Event)
		expect(stack.length).toBe(1)
		await focusLeaves(view, field)
		expect(stack.length).toBe(0)
		await settle()
		view.destroy()
	})

	test('the formula removed while its field has the focus (undo, a deletion) leaves it too', async () => {
		const { host, stack } = keymap()
		const view = editor('Area $x$| now', { scope: fieldScope(host) })
		keyInNote(view, 'ArrowLeft')
		const [field] = fieldsOf(view)
		field.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true, composed: true }) as unknown as Event)
		expect(stack.length).toBe(1)
		// The field has the page's focus (happy-dom moves none into a shadow root), and no `focusout` comes.
		const doc = window.document as unknown as Document
		Object.defineProperty(doc, 'activeElement', { get: () => field, configurable: true })
		try {
			view.dispatch({ changes: { from: 5, to: 8 } })
		} finally {
			delete (doc as unknown as Record<string, unknown>).activeElement
		}
		expect(stack.length).toBe(0)
		await settle()
		view.destroy()
	})
})

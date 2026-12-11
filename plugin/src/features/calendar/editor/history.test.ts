import { describe, expect, mock, test } from 'bun:test'

/** Notices shown, by text; `hidden` counts the ones hidden. */
const shown: string[] = []
let hidden = 0
/** The Undo buttons the notices carried, latest last. */
const buttons: Array<() => void> = []

mock.module('obsidian', () => ({
	Platform: { isMacOS: false },
	Notice: class {
		constructor(message: unknown) {
			shown.push(typeof message === 'string' ? message : String((message as { text?: string }).text ?? ''))
		}
		hide() {
			hidden++
		}
	}
}))
// A notice fragment: enough of Obsidian's DOM helpers for `record`.
;(globalThis as Record<string, unknown>).createFragment = () => {
	const fragment = { text: '', createSpan: ({ text }: { text: string }) => (fragment.text += text), createEl: () => ({ addEventListener: (_: string, fn: (e: { stopPropagation(): void }) => void) => buttons.push(() => fn({ stopPropagation() {} })) }) }
	return fragment
}

const { CalendarHistory, historyKey, historyKeys } = await import('./history')
import type { Undo } from './apply'

/** A value written and taken back: each undo hands back its redo, which hands back the undo. */
function toggle(state: { value: string }, before: string, after: string): Undo {
	const set = (to: string, back: string): Undo => async () => {
		state.value = to
		return set(back, to)
	}
	state.value = after
	return set(before, after)
}

describe('the calendar history', () => {
	test('undo takes back the latest write, redo does it again, in order', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const b = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		history.record('Moved B.', toggle(b, 'b0', 'b1'))
		await history.undo()
		expect([a.value, b.value]).toEqual(['a1', 'b0'])
		await history.undo()
		expect([a.value, b.value]).toEqual(['a0', 'b0'])
		expect(history.canUndo).toBe(false)
		await history.redo()
		expect([a.value, b.value]).toEqual(['a1', 'b0'])
		await history.redo()
		expect([a.value, b.value]).toEqual(['a1', 'b1'])
		expect(history.canRedo).toBe(false)
		// Redone writes can be undone again.
		await history.undo()
		expect(b.value).toBe('b0')
		expect(shown).toContain('Undone: Moved B')
		expect(shown).toContain('Redone: Moved B')
	})

	test('a new write clears what could be redone', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		await history.undo()
		history.record('Added C.', toggle({ value: '' }, 'gone', 'there'))
		expect(history.canRedo).toBe(false)
		await history.redo()
		expect(a.value).toBe('a0')
	})

	test("the notice's Undo takes back its own write, even when it is not the latest, and hides the notice", async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		const b = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const aButton = buttons.at(-1)!
		history.record('Moved B.', toggle(b, 'b0', 'b1'))
		const before = hidden
		aButton()
		await history.undo()
		expect([a.value, b.value]).toEqual(['a0', 'b0'])
		expect(hidden).toBe(before + 2)
		// Pressing it again after Ctrl+Z took it back does nothing.
		aButton()
		await history.redo()
		expect(a.value).toBe('a0')
	})

	test('rapid presses run one after another, never interleaved', async () => {
		const history = new CalendarHistory()
		const log: string[] = []
		const slow = (name: string): Undo => async () => {
			log.push(`${name} start`)
			await new Promise((r) => setTimeout(r, 5))
			log.push(`${name} end`)
		}
		history.record('One.', slow('one'))
		history.record('Two.', slow('two'))
		void history.undo()
		await history.undo()
		expect(log).toEqual(['two start', 'two end', 'one start', 'one end'])
	})

	test('a failed undo says so and leaves nothing to redo', async () => {
		const history = new CalendarHistory()
		const errors = console.error
		console.error = () => {}
		history.record('Broke.', async () => {
			throw new Error('disk full')
		})
		await history.undo()
		console.error = errors
		expect(shown).toContain('Could not undo: disk full')
		expect(history.canRedo).toBe(false)
	})
})

describe('the keys', () => {
	const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods })

	test('Ctrl+Z undoes; Ctrl+Y and Ctrl+Shift+Z redo; Cmd on a Mac', () => {
		expect(historyKey(key('z', { ctrlKey: true }), false)).toBe('undo')
		expect(historyKey(key('Z', { ctrlKey: true, shiftKey: true }), false)).toBe('redo')
		expect(historyKey(key('y', { ctrlKey: true }), false)).toBe('redo')
		expect(historyKey(key('z', { metaKey: true }), true)).toBe('undo')
		expect(historyKey(key('z', { metaKey: true, shiftKey: true }), true)).toBe('redo')
		expect(historyKey(key('z', { ctrlKey: true }), true)).toBeNull()
		expect(historyKey(key('z'), false)).toBeNull()
		expect(historyKey(key('z', { ctrlKey: true, altKey: true }), false)).toBeNull()
		expect(historyKey(key('x', { ctrlKey: true }), false)).toBeNull()
	})

	/** A keydown as the handler sees it, from an element matching `selector` (or none). */
	const press = (matches: string | null, doc: { modal: boolean }) => {
		let prevented = false
		const target = { closest: (sel: string) => (matches && sel.includes(matches) ? {} : null), ownerDocument: { querySelector: (sel: string) => (sel === '.modal-container' && doc.modal ? {} : null) } }
		const event = { ...key('z', { ctrlKey: true }), target, defaultPrevented: false, preventDefault: () => (prevented = true), stopPropagation() {} }
		return { event: event as unknown as KeyboardEvent, prevented: () => prevented }
	}

	test('the keys act on a calendar view, but not in a text field, under a modal, or on another tab', async () => {
		const history = new CalendarHistory()
		const a = { value: '' }
		history.record('Moved A.', toggle(a, 'a0', 'a1'))
		const typing = press('input', { modal: false })
		historyKeys(history, () => true, false)(typing.event)
		expect(typing.prevented()).toBe(false)
		const modal = press(null, { modal: true })
		historyKeys(history, () => true, false)(modal.event)
		expect(modal.prevented()).toBe(false)
		const elsewhere = press(null, { modal: false })
		historyKeys(history, () => false, false)(elsewhere.event)
		expect(elsewhere.prevented()).toBe(false)
		expect(a.value).toBe('a1')
		const onCalendar = press(null, { modal: false })
		historyKeys(history, () => true, false)(onCalendar.event)
		expect(onCalendar.prevented()).toBe(true)
		await history.undo()
		expect(a.value).toBe('a0')
	})
})

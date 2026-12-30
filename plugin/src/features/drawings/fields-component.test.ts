import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { workHeld } from '../../shared/held-work'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	The selection's number fields (`DrawingFields.svelte`): the real component, compiled for bun and mounted on
	happy-dom inside a parent counting the keys that reach it (the editor). The values handed in never change, as
	a parent that ignored every `set` would leave them, so what a field shows after a commit is its own doing.
*/

useTestDom()

type Key = 'x' | 'y' | 'w' | 'h' | 'angle'

/** What the component takes. */
type Props = { values: Record<Key, number | null>; set: (key: Key, value: number) => void; disabled?: Partial<Record<Key, boolean>> }

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'DrawingFields')
}, 30_000)
afterAll(() => component.remove())

/** The fields mounted over x 10, y 20.456, w 100, h 50 and a mixed angle; what they set, and keys that got past. */
function mounted(disabled?: Partial<Record<Key, boolean>>) {
	const doc = window.document as unknown as Document
	const editor = doc.createElement('div')
	const target = doc.createElement('div')
	editor.appendChild(target)
	doc.body.appendChild(editor)
	const calls = { set: [] as [Key, number][], escaped: [] as string[] }
	editor.addEventListener('keydown', (e) => calls.escaped.push(e.key))
	const unmount = component.mount(target, { values: { x: 10, y: 20.456, w: 100, h: 50, angle: null }, set: (key, value) => calls.set.push([key, value]), disabled })
	const field = (key: Key) => target.querySelector<HTMLInputElement>(`.oxidian-drawing-field-input.is-${key}`)!
	return {
		field,
		calls,
		done: () => {
			unmount()
			editor.remove()
		}
	}
}

/** A key pressed in `on`, and Svelte's updates let run. */
async function press(on: Element, name: string, options: KeyboardEventInit = {}) {
	on.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }))
	await settle()
}

/** `text` typed into a field (replacing what it held). */
async function type(input: HTMLInputElement, text: string) {
	input.value = text
	input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
	await settle()
}

/** The field losing the focus. */
async function blur(input: HTMLInputElement) {
	input.dispatchEvent(new (window as unknown as { FocusEvent: typeof FocusEvent }).FocusEvent('blur'))
	await settle()
}

describe('the number fields', () => {
	test('show values to two decimals, and a mixed one empty, reading "Mixed"', () => {
		const { field, done } = mounted()
		expect(field('x').value).toBe('10')
		expect(field('y').value).toBe('20.46')
		expect(field('angle').value).toBe('')
		expect(field('angle').placeholder).toBe('Mixed')
		expect(field('x').placeholder).toBe('')
		expect(field('w').getAttribute('aria-label')).toBe('Width')
		done()
	})

	test('a number typed and not set yet is held', async () => {
		const { field, done } = mounted()
		const held = () => workHeld().includes('a size being typed')
		expect(held()).toBe(false)
		await type(field('x'), '15')
		expect(held()).toBe(true)
		await blur(field('x'))
		expect(held()).toBe(false)
		done()
	})

	test('Enter commits a typed number; no key gets past', async () => {
		const { field, calls, done } = mounted()
		await type(field('x'), '15')
		await press(field('x'), 'Enter')
		await type(field('angle'), '45,5')
		await press(field('angle'), 'Enter')
		expect(calls.set).toEqual([
			['x', 15],
			['angle', 45.5]
		])
		expect(calls.escaped).toEqual([])
		done()
	})

	test('leaving a field commits only a number that differs from what it showed', async () => {
		const { field, calls, done } = mounted()
		// Untouched, retyped as shown (the rounded 20.46 of 20.456), or not a number: nothing set.
		await blur(field('y'))
		await type(field('y'), '20.46')
		await blur(field('y'))
		await type(field('w'), 'wide')
		await blur(field('w'))
		expect(calls.set).toEqual([])
		// A non-number put back what the field showed.
		expect(field('w').value).toBe('100')

		await type(field('y'), '21')
		await blur(field('y'))
		expect(calls.set).toEqual([['y', 21]])
		done()
	})

	test('Escape puts back what the field showed, and a blur after it sets nothing', async () => {
		const { field, calls, done } = mounted()
		await type(field('h'), '99')
		await press(field('h'), 'Escape')
		expect(field('h').value).toBe('50')
		await blur(field('h'))
		expect(calls.set).toEqual([])
		done()
	})

	test('the arrows step by 1, Shift by 10, from what is typed, and set at once; a mixed field does not step', async () => {
		const { field, calls, done } = mounted()
		await press(field('x'), 'ArrowUp')
		await press(field('x'), 'ArrowDown', { shiftKey: true })
		await type(field('y'), '7.5')
		await press(field('y'), 'ArrowUp')
		await press(field('angle'), 'ArrowUp')
		expect(calls.set).toEqual([
			['x', 11],
			['x', 0],
			['y', 8.5]
		])
		done()
	})

	test('a disabled field can’t be typed into', () => {
		const { field, done } = mounted({ angle: true })
		expect(field('angle').disabled).toBe(true)
		expect(field('x').disabled).toBe(false)
		done()
	})
})

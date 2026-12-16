import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'

/*
	The find bar (`DrawingFind.svelte`): the real component, compiled for bun and mounted on happy-dom, its
	callbacks counted. Each bar is mounted inside a parent that counts the keys reaching it, standing in for the
	editor, which would read a bare letter as a tool's shortcut.
*/

useTestDom()

/** What the component takes. */
type Props = { count: number; index: number; query?: string; onquery?: (query: string) => void; next: () => void; previous: () => void; close: () => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'DrawingFind')
}, 30_000)
afterAll(() => component.remove())

/** The bar mounted for `count` matches, `index` current; what it called, and the keys that got past it. */
function mounted(count: number, index: number, query = '') {
	const doc = window.document as unknown as Document
	const editor = doc.createElement('div')
	const target = doc.createElement('div')
	editor.appendChild(target)
	doc.body.appendChild(editor)
	const calls = { next: 0, previous: 0, close: 0, queries: [] as string[], escaped: [] as string[] }
	editor.addEventListener('keydown', (e) => calls.escaped.push(e.key))
	const unmount = component.mount(target, {
		count,
		index,
		query,
		onquery: (q) => calls.queries.push(q),
		next: () => calls.next++,
		previous: () => calls.previous++,
		close: () => calls.close++
	})
	const input = target.querySelector<HTMLInputElement>('.oxidian-drawing-find-input')!
	return {
		target,
		input,
		calls,
		done: () => {
			unmount()
			editor.remove()
		}
	}
}

/** A key pressed in `on`. */
const press = (on: Element, name: string, options: KeyboardEventInit = {}) =>
	on.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...options }))

describe('the find bar', () => {
	test('takes the focus as it opens and shows which match is current', () => {
		const { target, input, done } = mounted(12, 2, 'plan')
		expect((window.document as unknown as Document).activeElement).toBe(input)
		expect(input.value).toBe('plan')
		expect(target.querySelector('.oxidian-drawing-find-count')!.textContent).toBe('3 of 12')
		done()
	})

	test('says when a query finds nothing, and shows no count with nothing typed', () => {
		const none = mounted(0, -1, 'zzz')
		expect(none.target.querySelector('.oxidian-drawing-find-count')!.textContent).toBe('No matches')
		none.done()
		const empty = mounted(0, -1)
		expect(empty.target.querySelector('.oxidian-drawing-find-count')!.textContent).toBe('')
		empty.done()
	})

	test('Enter goes to the next match, Shift+Enter to the previous, Escape closes; no key gets past it', () => {
		const { input, calls, done } = mounted(12, 2, 'plan')
		press(input, 'Enter')
		press(input, 'Enter')
		press(input, 'Enter', { shiftKey: true })
		press(input, 'r')
		press(input, 'Escape')
		expect(calls).toMatchObject({ next: 2, previous: 1, close: 1, escaped: [] })
		done()
	})

	test('Enter with no matches goes nowhere', () => {
		const { input, calls, done } = mounted(0, -1, 'zzz')
		press(input, 'Enter')
		expect(calls.next).toBe(0)
		done()
	})

	test('typing hands the query on', async () => {
		const { input, calls, done } = mounted(0, -1)
		input.value = 'bud'
		input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
		await settle()
		expect(calls.queries).toEqual(['bud'])
		done()
	})

	test('the buttons step and close', () => {
		const { target, calls, done } = mounted(3, 0, 'x')
		target.querySelector<HTMLButtonElement>('.oxidian-drawing-find-next')!.click()
		target.querySelector<HTMLButtonElement>('.oxidian-drawing-find-previous')!.click()
		target.querySelector<HTMLButtonElement>('.oxidian-drawing-find-close')!.click()
		expect(calls).toMatchObject({ next: 1, previous: 1, close: 1 })
		done()
	})
})

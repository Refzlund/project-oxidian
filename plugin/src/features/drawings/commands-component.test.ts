import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { settle, useTestDom, window } from '../maths-editor/test-dom'
import type { DrawingCommand } from './command-palette'

/*
	The command palette (`DrawingCommands.svelte`): the real component, compiled for bun and mounted on happy-dom
	inside a parent counting the keys that reach it (the editor, which would read a letter as a tool's shortcut).

	With nothing typed the four commands below list as Group (relevant), Bring to front (used lately), Align left,
	Delete (disabled).
*/

useTestDom()

/** What the component takes. */
type Props = { commands: readonly DrawingCommand[]; recent: readonly string[]; run: (id: string) => void; close: () => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'DrawingCommands')
}, 30_000)
afterAll(() => component.remove())

const commands: DrawingCommand[] = [
	{ id: 'align-left', title: 'Align left', icon: 'lucide-align-left' },
	{ id: 'delete', title: 'Delete', disabled: true },
	{ id: 'group', title: 'Group', relevant: true, shortcut: 'Ctrl+G' },
	{ id: 'bring', title: 'Bring to front', shortcut: 'Ctrl+]' }
]

/** The palette mounted: what it ran, how often it closed, the keys that got past it. */
function mounted() {
	const doc = window.document as unknown as Document
	const editor = doc.createElement('div')
	const target = doc.createElement('div')
	editor.appendChild(target)
	doc.body.appendChild(editor)
	const calls = { ran: [] as string[], closed: 0, escaped: [] as string[] }
	editor.addEventListener('keydown', (e) => calls.escaped.push(e.key))
	const unmount = component.mount(target, { commands, recent: ['bring'], run: (id) => calls.ran.push(id), close: () => calls.closed++ })
	const input = target.querySelector<HTMLInputElement>('.oxidian-drawing-commands-input')!
	/** The rows' titles, in order. */
	const rows = () => [...target.querySelectorAll('.oxidian-drawing-command-title')].map((el) => el.textContent)
	/** The highlighted row's title, read as a screen reader finds it: through the field's active descendant. */
	const active = () => {
		const id = input.getAttribute('aria-activedescendant')
		return id ? target.querySelector(`[id="${id}"] .oxidian-drawing-command-title`)?.textContent : null
	}
	return {
		target,
		input,
		calls,
		rows,
		active,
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

/** `text` typed into the field. */
async function type(input: HTMLInputElement, text: string) {
	input.value = text
	input.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
	await settle()
}

describe('the command palette', () => {
	test('opens focused, listing relevant, recent, then the rest, the first highlighted', () => {
		const { input, rows, active, target, done } = mounted()
		expect((window.document as unknown as Document).activeElement).toBe(input)
		expect(rows()).toEqual(['Group', 'Bring to front', 'Align left', 'Delete'])
		expect(active()).toBe('Group')
		expect(input.getAttribute('role')).toBe('combobox')
		expect(target.querySelector('[role="listbox"]')!.id).toBe(input.getAttribute('aria-controls')!)
		expect([...target.querySelectorAll('.oxidian-drawing-command-shortcut')].map((el) => el.textContent)).toEqual(['Ctrl+G', 'Ctrl+]'])
		done()
	})

	test('the arrow keys move the highlight, over the disabled command, and Enter runs the highlighted one', async () => {
		const { input, active, calls, done } = mounted()
		await press(input, 'ArrowDown')
		await press(input, 'ArrowDown')
		expect(active()).toBe('Align left')
		// Down again passes over Delete (disabled) and wraps to the top; up wraps back to the bottom one that runs.
		await press(input, 'ArrowDown')
		expect(active()).toBe('Group')
		await press(input, 'ArrowUp')
		expect(active()).toBe('Align left')
		await press(input, 'Enter')
		expect(calls.ran).toEqual(['align-left'])
		expect(calls.escaped).toEqual([])
		done()
	})

	test('an Enter still held from opening it runs nothing, while held arrow keys go on', async () => {
		const { input, active, calls, done } = mounted()
		await press(input, 'Enter', { repeat: true })
		await press(input, 'ArrowDown', { repeat: true })
		expect([calls.ran, active()]).toEqual([[], 'Bring to front'])
		await press(input, 'Enter')
		expect(calls.ran).toEqual(['bring'])
		done()
	})

	test('typing filters, best match first and highlighted', async () => {
		const { input, rows, active, calls, done } = mounted()
		await type(input, 'bf')
		expect(rows()).toEqual(['Bring to front'])
		expect(active()).toBe('Bring to front')
		await press(input, 'Enter')
		expect(calls.ran).toEqual(['bring'])

		await type(input, 'zzz')
		expect(rows()).toEqual([])
		await press(input, 'Enter')
		expect(calls.ran).toEqual(['bring'])
		done()
	})

	test('a click runs a command, but not a disabled one', () => {
		const { target, calls, done } = mounted()
		const row = (title: string) => [...target.querySelectorAll<HTMLElement>('.oxidian-drawing-command')].find((el) => el.textContent?.includes(title))!
		row('Delete').click()
		row('Bring to front').click()
		expect(calls.ran).toEqual(['bring'])
		done()
	})

	test('Escape and a press outside close it; no key gets past it', async () => {
		const { input, target, calls, done } = mounted()
		await press(input, 'g')
		await press(input, 'Escape')
		target
			.querySelector('.oxidian-drawing-commands-backdrop')!
			.dispatchEvent(new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent('pointerdown', { bubbles: true }))
		expect(calls.closed).toBe(2)
		expect(calls.escaped).toEqual([])
		done()
	})
})

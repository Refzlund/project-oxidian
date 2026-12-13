import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'
import { openCommentsPanel, openPanelCommand } from './open-panel'

/*
	The "Add comment" button every place shows (`CommentButton.svelte`): the real component, compiled for bun
	and mounted on happy-dom. A click adds a comment unless it's dimmed; a right-click, or a finger held on it,
	opens the comments panel, dimmed or not; and the panel is opened through its own command.
*/

useTestDom()

/** What the component takes. */
type Props = { look: 'round' | 'bar'; dimmed?: boolean; active?: boolean; does?: string; onadd: () => void; onpanel: () => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads, and the button's events are made with them.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'CommentButton')
	// (Compiling takes seconds while the whole suite loads: past bun's 5 s for a hook.)
}, 30_000)
afterAll(() => component.remove())

/** The button mounted with `props` (dimmed or not), and what it asked for. */
function mounted(props: Partial<Props> = {}) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const asked: string[] = []
	const unmount = component.mount(target, { look: 'round', onadd: () => asked.push('add'), onpanel: () => asked.push('panel'), ...props })
	const button = target.querySelector('button')!
	return { button, asked, unmount }
}

/** A pointer event of `type` from a `pointerType` device. */
const pointer = (type: string, pointerType: string) => new (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent(type, { pointerType, pointerId: 1, button: 0, bubbles: true, cancelable: true })
const mouse = (type: string) => new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(type, { bubbles: true, cancelable: true })

describe('the "Add comment" button', () => {
	test('a click adds a comment; a right-click opens the comments panel and adds nothing (mutant: right-click adds)', () => {
		const { button, asked, unmount } = mounted()
		button.dispatchEvent(mouse('click'))
		expect(asked).toEqual(['add'])
		const menu = mouse('contextmenu')
		button.dispatchEvent(menu)
		expect(asked).toEqual(['add', 'panel'])
		// (Obsidian's own menu doesn't open over it.)
		expect(menu.defaultPrevented).toBe(true)
		unmount()
	})

	test('dimmed (no text selected), a click adds nothing, yet the right-click still opens the panel (mutant: `disabled`)', () => {
		const { button, asked, unmount } = mounted({ dimmed: true })
		expect(button.getAttribute('aria-disabled')).toBe('true')
		expect(button.classList.contains('is-disabled')).toBe(true)
		// (Not the `disabled` attribute: a disabled button gets no right-click.)
		expect(button.hasAttribute('disabled')).toBe(false)
		button.dispatchEvent(mouse('click'))
		expect(asked).toEqual([])
		button.dispatchEvent(mouse('contextmenu'))
		expect(asked).toEqual(['panel'])
		unmount()
	})

	test('a finger held on it opens the panel, and the tap that ends it adds nothing (mutant: long-press adds too)', async () => {
		const { button, asked, unmount } = mounted()
		button.dispatchEvent(pointer('pointerdown', 'touch'))
		await Bun.sleep(550)
		expect(asked).toEqual(['panel'])
		button.dispatchEvent(pointer('pointerup', 'touch'))
		button.dispatchEvent(mouse('click'))
		expect(asked).toEqual(['panel'])
		unmount()
	})

	test('a short tap adds a comment, and a mouse is never a long-press', async () => {
		const { button, asked, unmount } = mounted()
		button.dispatchEvent(pointer('pointerdown', 'touch'))
		button.dispatchEvent(pointer('pointerup', 'touch'))
		button.dispatchEvent(mouse('click'))
		button.dispatchEvent(pointer('pointerdown', 'mouse'))
		await Bun.sleep(550)
		button.dispatchEvent(mouse('click'))
		expect(asked).toEqual(['add', 'add'])
		unmount()
	})

	test('a press keeps the focus where it was (a note keeps its selection)', () => {
		const { button, unmount } = mounted()
		const down = pointer('pointerdown', 'mouse')
		button.dispatchEvent(down)
		expect(down.defaultPrevented).toBe(true)
		const press = mouse('mousedown')
		button.dispatchEvent(press)
		expect(press.defaultPrevented).toBe(true)
		unmount()
	})

	test('in a tool bar it shows whether the Comment tool is picked', () => {
		const { button, unmount } = mounted({ look: 'bar', active: true, does: 'Add comment (C)' })
		expect(button.getAttribute('aria-pressed')).toBe('true')
		expect(button.classList.contains('is-active')).toBe(true)
		expect(button.getAttribute('aria-label')).toBe('Add comment (C) (right-click: comments panel)')
		unmount()
	})
})

describe('opening the comments panel', () => {
	test('runs the "Open comments panel" command under the plugin\'s id, as registered (mutant: another id)', async () => {
		const ran: string[] = []
		openCommentsPanel({ commands: { executeCommandById: (id: string) => ran.push(id) > 0 } }, 'project-oxidian')
		expect(ran).toEqual(['project-oxidian:open-comments-panel'])
		// The command is registered under that id (`comments/index.ts`); read from the source, not copied.
		const index = await Bun.file(new URL('../index.ts', import.meta.url)).text()
		expect(index).toContain(`id: '${openPanelCommand}'`)
	})
})

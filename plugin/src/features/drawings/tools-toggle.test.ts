import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../testing/rune-modules'
import { useTestDom, window } from '../maths-editor/test-dom'

/*
	The collapsed toolbar's toggle (`ToolsToggle.svelte`, a PDF's *Collapse the tools*): the real component,
	compiled for bun and mounted on happy-dom. Its buttons say whether every tool is shown (`aria-expanded`), and
	`Drawing.svelte` hands it whether they are, at both places it shows it.
*/

useTestDom()

/** What the component takes. */
type Props = { open: boolean; tool: { title: string; icon: string }; ontoggle: (viaKeyboard: boolean) => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	// Svelte's client runtime reads these of the page as it loads.
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'ToolsToggle')
}, 30_000)
afterAll(() => component.remove())

/** The toggle mounted open or collapsed, and its toggles asked for. */
function mounted(open: boolean) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const toggled: boolean[] = []
	const unmount = component.mount(target, { open, tool: { title: 'Pen (P)', icon: 'lucide-pen-tool' }, ontoggle: (viaKeyboard) => toggled.push(viaKeyboard) })
	return { buttons: [...target.querySelectorAll('button')], target, toggled, unmount }
}

const click = (detail: number) => new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent('click', { bubbles: true, cancelable: true, detail })

describe('the collapsed toolbar’s toggle', () => {
	test('collapsed: the tool in use and an arrow, both saying the tools are not shown; either opens them', () => {
		const { buttons, toggled, unmount } = mounted(false)
		expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Pen (P): show every tool', 'Show every tool'])
		expect(buttons.map((b) => b.getAttribute('aria-expanded'))).toEqual(['false', 'false'])
		buttons[0].dispatchEvent(click(1))
		buttons[1].dispatchEvent(click(0))
		expect(toggled).toEqual([false, true])
		unmount()
	})

	test('collapsed, the pair is marked as whole buttons (their corners follow the bar’s), not a tool and its group’s arrow', async () => {
		const { target, unmount } = mounted(false)
		expect(target.querySelector('.oxidian-drawing-tool-group.is-collapsed-tools')?.querySelectorAll('button').length).toBe(2)
		unmount()
		expect(mounted(true).target.querySelector('.is-collapsed-tools')).toBeNull()
		// (The rule the mark is for: every corner of both, so the highlighted tool isn't square on its arrow's side.)
		const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
		expect(css).toMatch(/\.oxidian-drawing-toolbar \.oxidian-drawing-tool-group\.is-collapsed-tools > \.clickable-icon \{\s*border-radius: var\(--oxidian-tool-radius\);/)
	})

	test('opened: one arrow, saying the tools are shown, which collapses them', () => {
		const { buttons, toggled, unmount } = mounted(true)
		expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Show only the tool in use'])
		expect(buttons[0].getAttribute('aria-expanded')).toBe('true')
		buttons[0].dispatchEvent(click(1))
		expect(toggled).toEqual([false])
		unmount()
	})

	test('the editor hands it whether the tools are open, collapsed and opened alike', async () => {
		// (Read from the source, as the editor isn't mounted in tests: this sees the wiring, not that it works.)
		const source = await Bun.file(new URL('./Drawing.svelte', import.meta.url)).text()
		const uses = source.match(/<ToolsToggle [^>]*\/>/g) ?? []
		expect(uses).toHaveLength(2)
		for (const use of uses) expect(use).toContain('open={toolsOpen}')
	})
})

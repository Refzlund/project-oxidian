import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'

/*
	The question of the copy dialogs (`CopyDialog.svelte`), before a copy is written that shows marked words elsewhere:
	the real component, mounted on happy-dom over a model that only tells what was pressed.
*/

useTestDom()

type Props = { model: object; cancel: () => void }

let component: CompiledComponent<Props>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<Props>(import.meta.dir, 'CopyDialog')
}, 30_000)
afterAll(() => component.remove())

/** The dialog asking about pages 3 and 7, its buttons by their words, and what was pressed. */
function asking(unmarkable: string | null = null) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const pressed: string[] = []
	const model = { phase: 'elsewhere', kind: 'redacted', elsewhere: [3, 7], unmarkable, choices: {}, protection: {}, load() {}, dispose: () => pressed.push('closed'), saveAsItIs: () => pressed.push('as it is'), markElsewhere: () => pressed.push('mark') }
	const unmount = component.mount(target, { model, cancel: () => pressed.push('cancel') })
	return { doc, target, pressed, unmount, buttons: [...target.querySelectorAll('button')] }
}

test('the pages are named, and the first answer marks the words there', () => {
	const { doc, target, pressed, buttons, unmount } = asking()
	expect(target.textContent).toContain('The words you marked also stand unmarked on pages 3, 7.')
	expect(buttons.map((button) => button.textContent)).toEqual(['Save as it is', 'Cancel', 'Mark them too'])
	expect(doc.activeElement?.textContent).toBe('Mark them too')
	for (const button of buttons) button.click()
	expect(pressed).toEqual(['as it is', 'cancel', 'mark'])
	unmount()
	// (The model is told, as it may come to a question later.)
	expect(pressed.at(-1)).toBe('closed')
})

test('where they can’t be marked, the first answer is Cancel', () => {
	const { doc, target, buttons, unmount } = asking('They couldn’t be found there.')
	expect(target.textContent).toContain('They couldn’t be found there.')
	expect(buttons.map((button) => button.textContent)).toEqual(['Save as it is', 'Cancel'])
	expect(doc.activeElement?.textContent).toBe('Cancel')
	unmount()
})

test('an Enter that is held presses nothing', () => {
	const { doc, unmount } = asking()
	const enter = (repeat: boolean) => {
		const event = new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true })
		doc.activeElement!.dispatchEvent(event)
		return event.defaultPrevented
	}
	expect([enter(true), enter(false)]).toEqual([true, false])
	unmount()
})

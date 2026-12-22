import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'
import type { PiecePopupState } from './piece-popup.svelte'

/*
	The pop-up by the moved parts selected (`PiecePopup.svelte`): the real component, compiled for bun and mounted on
	happy-dom.
*/

useTestDom()

let component: CompiledComponent<{ popup: PiecePopupState }>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	component = await compileComponent<{ popup: PiecePopupState }>(import.meta.dir, 'PiecePopup')
}, 30_000)
afterAll(() => component.remove())

/** The pop-up mounted as it is for `state`, and what it asked for. */
function mounted(state: Partial<PiecePopupState>) {
	const doc = window.document as unknown as Document
	const target = doc.createElement('div')
	doc.body.appendChild(target)
	const asked: string[] = []
	const popup = { anchor: { left: 10, top: 10, right: 50, bottom: 30 }, bounds: { w: 400, h: 400 }, count: 1, original: false, actions: { showOriginal: (on: boolean) => asked.push(`original ${on}`), remove: () => asked.push('remove') }, ...state } as unknown as PiecePopupState
	const unmount = component.mount(target, { popup })
	return { target, asked, unmount, press: () => target.querySelectorAll('button').forEach((button) => button.click()) }
}

test('by a part selected: its original shown too, or covered again, and delete; with none selected, nothing', () => {
	const one = mounted({})
	expect(one.target.querySelector('button')!.getAttribute('aria-pressed')).toBe('false')
	one.press()
	expect(one.asked).toEqual(['original true', 'remove'])
	one.unmount()

	const several = mounted({ count: 3, original: true })
	expect(several.target.querySelector('.oxidian-pdf-popup-label')!.textContent).toBe('3 moved parts')
	several.press()
	expect(several.asked).toEqual(['original false', 'remove'])
	several.unmount()

	const none = mounted({ anchor: null })
	expect(none.target.querySelector('.oxidian-pdf-popup')).toBeNull()
	none.unmount()
})

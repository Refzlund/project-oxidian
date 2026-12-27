import { afterAll, beforeAll, expect, test } from 'bun:test'
import { compileComponent, type CompiledComponent } from '../../../testing/rune-modules'
import { useTestDom, window } from '../../maths-editor/test-dom'
import type { CalendarModel } from './model.svelte'

/*
	A finger's quick sideways stroke over the hours turns the page. On a phone Obsidian listens for the same stroke on
	the workspace around the view, and slides a sidebar out: the real WeekView, mounted on happy-dom, inside a stand-in
	of that listener.
*/

useTestDom()

let week: CompiledComponent<Record<string, unknown>>
beforeAll(async () => {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement })
	week = await compileComponent(import.meta.dir, 'WeekView')
}, 60_000)
afterAll(() => week.remove())

/**
 * @description Obsidian 1.15.1's check of a touch for its swipe (`function Eb` in its app.js), as `own-touches.test.ts`
 *   has it: whether an element from the touch up keeps it from being one.
 */
function skipsSwipe(from: Node | null): boolean {
	for (let r = from; r; r = r.parentNode) {
		const el = r as HTMLElement
		if ((r instanceof HTMLElement && el.dataset.ignoreSwipe) || (r instanceof Element && el.style?.touchAction === 'none')) return true
	}
	return false
}

/** The week of Monday 7 December 2026 on a phone, inside a workspace that listens as Obsidian's does. */
function onPhone() {
	const doc = window.document as unknown as Document
	const workspace = doc.createElement('div')
	doc.body.appendChild(workspace)
	const swipes: boolean[] = []
	workspace.addEventListener('touchstart', (e) => void swipes.push(!skipsSwipe(e.target as Node)))
	const model = {
		mode: 'week',
		options: { days: 7, weekStart: 1, weekNumbers: false, hour12: false, firstHour: 7 },
		width: 400,
		narrow: true,
		zone: 'Europe/Copenhagen',
		today: '2026-12-09',
		nowMinutes: 600,
		title: '',
		badge: '',
		ghost: null,
		startDay: () => '2026-12-09',
		between: () => []
	} as unknown as CalendarModel
	const unmount = week.mount(workspace, { model, origin: () => workspace })

	/** The first day on screen, as its hours column says. */
	const firstDay = () => workspace.querySelector('[data-oxc-day]')!.getAttribute('data-oxc-day')
	/** A finger down on `selector`, 120 px to the left, and up: whether Obsidian took it as its swipe. */
	const strokeLeft = async (selector: string) => {
		const at = workspace.querySelector(selector)!
		const pointer = (type: string, clientX: number) =>
			at.dispatchEvent(new window.PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 1, clientX, clientY: 300 }) as unknown as Event)
		pointer('pointerdown', 250)
		at.dispatchEvent(new window.Event('touchstart', { bubbles: true }) as unknown as Event)
		pointer('pointermove', 180)
		pointer('pointerup', 130)
		await new Promise((done) => setTimeout(done))
		return swipes.pop()
	}
	return { firstDay, strokeLeft, close: () => (unmount(), workspace.remove()) }
}

test('a sideways stroke over the hours turns the page, and is not also Obsidian’s swipe', async () => {
	const { firstDay, strokeLeft, close } = onPhone()
	expect(firstDay()).toBe('2026-12-07')
	expect(await strokeLeft('.oxc-week-col')).toBe(false)
	expect(firstDay()).toBe('2026-12-14')
	// The hours' names down the side are part of what turns the page.
	expect(await strokeLeft('.oxc-week-hours')).toBe(false)
	expect(firstDay()).toBe('2026-12-21')
	close()
})

test('over the days’ names, where a stroke turns nothing, it is still Obsidian’s: the sidebar can be pulled out', async () => {
	const { firstDay, strokeLeft, close } = onPhone()
	expect(await strokeLeft('.oxc-week-headday')).toBe(true)
	expect(await strokeLeft('.oxc-week-allday-cell')).toBe(true)
	expect(firstDay()).toBe('2026-12-07')
	close()
})

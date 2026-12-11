import { describe, expect, test } from 'bun:test'
import { dayMenu } from './press'

/**
 * A `contextmenu` whose target sits inside elements matching `inside` (CSS selectors it is within).
 * @param inside - the selectors its target is within
 * @param handled - already prevented (a long press `followPress` answered)
 * @param from - what the event says about its pointer: a `pointerType`, or Chromium's `sourceCapabilities`
 */
function rightClick(inside: string[], handled = false, from: { pointerType?: string; sourceCapabilities?: { firesTouchEvents: boolean } } = { pointerType: 'mouse' }) {
	let prevented = handled
	const target = { closest: (selectors: string) => (selectors.split(',').some((s) => inside.includes(s.trim())) ? {} : null) }
	const event = { ...from, target, get defaultPrevented() { return prevented }, preventDefault: () => (prevented = true) }
	return { event: event as unknown as MouseEvent, prevented: () => prevented }
}

describe('right-click on a day', () => {
	test("on the day's own space: acts, and stops the browser's menu", () => {
		const click = rightClick(['.oxc-day-head'])
		expect(dayMenu(click.event)).toBe(true)
		expect(click.prevented()).toBe(true)
	})

	test('on an event or a button in the day: left to them', () => {
		for (const inside of ['.oxc-seg', '.oxc-week-bar', '.oxc-bar', '.oxc-item', 'button']) {
			const click = rightClick([inside])
			expect(dayMenu(click.event)).toBe(false)
			expect(click.prevented()).toBe(false)
		}
	})

	test('a touch long press already answered (its menu handled) does not also open the writer', () => {
		expect(dayMenu(rightClick([], true).event)).toBe(false)
	})

	test("a finger's long press on the day's own space never opens the writer, however early its menu comes", () => {
		// Android sends `contextmenu` while the finger is held, before `followPress` has marked anything.
		const touch = rightClick(['.oxc-day-head'], false, { pointerType: 'touch' })
		expect(dayMenu(touch.event)).toBe(false)
		// The browser's own menu is still stopped there.
		expect(touch.prevented()).toBe(true)
		// A WebView whose event has no pointerType still says it came from touch.
		expect(dayMenu(rightClick([], false, { sourceCapabilities: { firesTouchEvents: true } }).event)).toBe(false)
		// Nor one whose WebView calls the finger a mouse: the touch flag is believed first.
		expect(dayMenu(rightClick([], false, { pointerType: 'mouse', sourceCapabilities: { firesTouchEvents: true } }).event)).toBe(false)
	})

	test("a mouse's or a pen's right-click opens it; so does one that doesn't say its pointer", () => {
		expect(dayMenu(rightClick([], false, { pointerType: 'mouse' }).event)).toBe(true)
		expect(dayMenu(rightClick([], false, { pointerType: 'pen' }).event)).toBe(true)
		expect(dayMenu(rightClick([], false, { pointerType: '', sourceCapabilities: { firesTouchEvents: false } }).event)).toBe(true)
		expect(dayMenu(rightClick([], false, {}).event)).toBe(true)
	})
})

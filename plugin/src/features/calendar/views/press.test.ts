import { describe, expect, test } from 'bun:test'
import { dayMenu } from './press'

/** A right-click whose target sits inside elements matching `inside` (CSS selectors it is within). */
function rightClick(inside: string[], handled = false) {
	let prevented = handled
	const target = { closest: (selectors: string) => (selectors.split(',').some((s) => inside.includes(s.trim())) ? {} : null) }
	const event = { target, get defaultPrevented() { return prevented }, preventDefault: () => (prevented = true) }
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
})

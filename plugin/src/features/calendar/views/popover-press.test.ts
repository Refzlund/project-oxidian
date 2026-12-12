import { describe, expect, test } from 'bun:test'
import { DOUBLE_CLICK_MS, followClick } from './draft-view'
import { enterOpens, isSecondPress, SECOND_PRESS_SLOP } from './popover-press'

describe('a press on the open pop-up', () => {
	const opened = { at: 1000, x: 300, y: 200 }

	test('soon after it opened, where it opened, is the second click of a double click', () => {
		expect(isSecondPress(opened, { at: 1000 + DOUBLE_CLICK_MS, x: 300 + SECOND_PRESS_SLOP, y: 200 })).toBe(true)
	})

	test('too late, too far, or before it opened is an ordinary press', () => {
		expect(isSecondPress(opened, { at: 1001 + DOUBLE_CLICK_MS, x: 300, y: 200 })).toBe(false)
		expect(isSecondPress(opened, { at: 1100, x: 300 + SECOND_PRESS_SLOP + 1, y: 200 })).toBe(false)
		expect(isSecondPress(opened, { at: 900, x: 300, y: 200 })).toBe(false)
	})
})

describe('Enter on the open pop-up', () => {
	const base = { key: 'Enter', isComposing: false, repeat: false, inside: true, onControl: false }

	test('on the pop-up itself opens the note', () => {
		expect(enterOpens(base)).toBe(true)
	})

	test('on a button, outside it, held down, while composing, or another key does not', () => {
		expect(enterOpens({ ...base, onControl: true })).toBe(false)
		expect(enterOpens({ ...base, inside: false })).toBe(false)
		expect(enterOpens({ ...base, repeat: true })).toBe(false)
		expect(enterOpens({ ...base, isComposing: true })).toBe(false)
		expect(enterOpens({ ...base, key: ' ' })).toBe(false)
	})
})

describe('following clicks on events', () => {
	const first = { key: 'a.md|2026-12-12', at: 1000 }
	const second = { key: first.key, at: 1200 }

	test('two real clicks make a double click, which is used up', () => {
		const one = followClick(null, first, true)
		expect(one).toEqual({ again: false, last: first })
		const two = followClick(one.last, second, true)
		expect(two).toEqual({ again: true, last: null })
		// A third click starts over rather than making a second double click.
		expect(followClick(two.last, { key: first.key, at: 1300 }, true).again).toBe(false)
	})

	test('a made-up click (Enter on an event) neither counts nor is remembered', () => {
		expect(followClick(first, second, false)).toEqual({ again: false, last: null })
		const afterEnter = followClick(null, first, false)
		expect(followClick(afterEnter.last, second, true).again).toBe(false)
	})
})

import { describe, expect, test } from 'bun:test'
import { startsTyping, type KeyPress } from './typed-key'

/** A key press: `key` with the keys `held`. */
const press = (key: string, held: Partial<KeyPress> = {}): KeyPress => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...held })

describe('a key typed on the grid starts editing with its character', () => {
	test('a plain character, with or without Shift', () => {
		expect(startsTyping(press('a'), false)).toBe(true)
		expect(startsTyping(press('{'), false)).toBe(true)
	})

	test('AltGr, as Windows reports it (Ctrl+Alt), on a Danish keyboard: `{` `}` `$` `@` `€`', () => {
		for (const key of ['{', '}', '$', '@', '€']) expect(startsTyping(press(key, { ctrlKey: true, altKey: true }), false)).toBe(true)
	})

	test('AltGr making a letter or digit of its own (AltGr+A is `ą` in Polish), but not the key’s own', () => {
		const altGraph = { ctrlKey: true, altKey: true, getModifierState: (k: string) => k === 'AltGraph' }
		expect(startsTyping(press('ą', { ...altGraph, code: 'KeyA' }), false)).toBe(true)
		expect(startsTyping(press('ą', { ctrlKey: true, altKey: true, code: 'KeyA' }), false)).toBe(true)
		expect(startsTyping(press('{', { ...altGraph, code: 'Digit7' }), false)).toBe(true)
		// (AltGr+7 where it makes nothing of its own gives the key's own `7`: no character typed with AltGr.)
		expect(startsTyping(press('7', { ...altGraph, code: 'Digit7' }), false)).toBe(false)
		expect(startsTyping(press('A', { ctrlKey: true, altKey: true, code: 'KeyA' }), false)).toBe(false)
	})

	test('Option on a Mac (Option+Shift+8 is `{` on a Danish Mac)', () => {
		expect(startsTyping(press('{', { altKey: true }), true)).toBe(true)
	})

	test('not a shortcut: Ctrl, Cmd, Ctrl+Alt on a letter or digit, or Alt off a Mac', () => {
		expect(startsTyping(press('a', { ctrlKey: true }), false)).toBe(false)
		expect(startsTyping(press('{', { metaKey: true }), true)).toBe(false)
		expect(startsTyping(press('a', { ctrlKey: true, altKey: true }), false)).toBe(false)
		expect(startsTyping(press('7', { ctrlKey: true, altKey: true }), false)).toBe(false)
		expect(startsTyping(press('a', { altKey: true }), false)).toBe(false)
	})

	test('not a key that types nothing', () => {
		expect(startsTyping(press('Enter'), false)).toBe(false)
		expect(startsTyping(press('F2'), false)).toBe(false)
	})
})

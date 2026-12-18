import { describe, expect, test } from 'bun:test'
import { baseCandidates, resolveBase } from './includes'

describe('the base a brought-in calendar names', () => {
	test('is tried as a path, then with .base added, and as a link without its brackets or alias', () => {
		expect(baseCandidates('People/Family.base')).toEqual({ link: 'People/Family.base', paths: ['People/Family.base', 'People/Family.base.base'] })
		expect(baseCandidates('![[People/Family|Family]]')).toEqual({ link: 'People/Family', paths: ['People/Family', 'People/Family.base'] })
		expect(baseCandidates('  Holidays ')).toEqual({ link: 'Holidays', paths: ['Holidays', 'Holidays.base'] })
	})

	const bases = ['Calendar/Calendar.base', 'Info/People/Individuals/Family/Family.base', 'Work/Family.base', 'Holidays.base']

	test('resolves a path, a path without .base, and a link by name', () => {
		expect(resolveBase('Info/People/Individuals/Family/Family.base', bases)).toBe('Info/People/Individuals/Family/Family.base')
		expect(resolveBase('Holidays', bases)).toBe('Holidays.base')
		expect(resolveBase('[[Calendar]]', bases)).toBe('Calendar/Calendar.base')
		expect(resolveBase('[[individuals/family/family]]', bases)).toBe('Info/People/Individuals/Family/Family.base')
		expect(resolveBase('[[Nowhere]]', bases)).toBeNull()
		expect(resolveBase('', bases)).toBeNull()
	})

	test("a name two bases share: the one beside the bringing base, else the shortest path, whatever the list's order", () => {
		expect(resolveBase('[[Family]]', bases)).toBe('Work/Family.base')
		expect(resolveBase('[[Family]]', [...bases].reverse())).toBe('Work/Family.base')
		expect(resolveBase('[[Family]]', bases, 'Info/People/Individuals/Family/Overview.base')).toBe('Info/People/Individuals/Family/Family.base')
	})
})

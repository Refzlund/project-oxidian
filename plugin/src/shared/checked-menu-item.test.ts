import { describe, expect, test } from 'bun:test'
import { checkedMenuItem } from './checked-menu-item'

/** A menu item as Obsidian's: its tick, and the attributes set on its element (none without one). */
function itemStandIn(withDom = true) {
	const attributes = new Map<string, string>()
	const item = {
		checked: null as boolean | null,
		setChecked(checked: boolean | null) {
			item.checked = checked
			return item
		},
		dom: withDom ? { setAttribute: (name: string, value: string) => void attributes.set(name, value) } : undefined
	}
	return { item, attributes }
}

describe('a checked menu item', () => {
	test('is ticked, and reads as a checkbox that is on (mutant: only ticked)', () => {
		const { item, attributes } = itemStandIn()
		checkedMenuItem(item as never, true)
		expect(item.checked).toBe(true)
		expect(Object.fromEntries(attributes)).toEqual({ role: 'menuitemcheckbox', 'aria-checked': 'true' })
	})

	test('unticked, it reads as off (mutant: aria-checked always true)', () => {
		const { item, attributes } = itemStandIn()
		checkedMenuItem(item as never, false)
		expect(item.checked).toBe(false)
		expect(attributes.get('aria-checked')).toBe('false')
	})

	test('an item without an element is still ticked, and hands itself back for chaining', () => {
		const { item } = itemStandIn(false)
		expect(checkedMenuItem(item as never, true) === (item as never)).toBe(true)
		expect(item.checked).toBe(true)
	})
})

import type { MenuItem } from 'obsidian'

/**
 * @description Ticks (or unticks) a menu item and tells screen readers which it is. Obsidian's `setChecked`
 * only draws the tick (a class and an icon): the item keeps no role or state, so an on-or-off item reads
 * the same either way. This adds `role="menuitemcheckbox"` and `aria-checked` to the item's element.
 * @param item - the item, as `Menu.addItem` hands it over
 * @param checked - whether what it switches is on
 * @returns the item, for chaining
 * @sideeffect sets two attributes on the item's element (`MenuItem.dom`, not in Obsidian's typings: an item
 *   without one is only ticked)
 * @example menu.addItem((item) => checkedMenuItem(item.setTitle('Show gridlines'), shown))
 */
export function checkedMenuItem(item: MenuItem, checked: boolean): MenuItem {
	item.setChecked(checked)
	const dom = (item as MenuItem & { dom?: HTMLElement }).dom
	dom?.setAttribute('role', 'menuitemcheckbox')
	dom?.setAttribute('aria-checked', String(checked))
	return item
}

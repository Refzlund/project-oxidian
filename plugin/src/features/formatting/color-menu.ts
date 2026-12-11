import type { EditorView } from '@codemirror/view'
import type { Menu } from 'obsidian'
import { applyColor } from './commands'
import { themeColors, type ThemeColor } from './extended'

export const colorNames: Record<ThemeColor, string> = {
	red: 'Red',
	orange: 'Orange',
	yellow: 'Yellow',
	green: 'Green',
	cyan: 'Cyan',
	blue: 'Blue',
	purple: 'Purple',
	pink: 'Pink'
}

/** A colour swatch in a menu item's icon place. */
export function addSwatch(item: unknown, colorClass: string) {
	const icon = (item as { iconEl?: HTMLElement }).iconEl
	icon?.createSpan({ cls: ['oxidian-color-swatch', colorClass] })
}

/** The text colours (and Default, which removes the colour). */
export function fillColorMenu(menu: Menu, view: EditorView) {
	menu.addItem((item) => item.setTitle('Default').setIcon('eraser').onClick(() => applyColor(view, null)))
	for (const color of themeColors) {
		menu.addItem((item) => {
			item.setTitle(colorNames[color]).onClick(() => applyColor(view, color))
			addSwatch(item, `oxidian-color-${color}`)
		})
	}
}

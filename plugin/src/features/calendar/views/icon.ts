import { setIcon } from 'obsidian'

/**
 * @description A Svelte attachment that draws one of Obsidian's (Lucide) icons into an element, so
 * the calendar's buttons use the same icons, sizes and colours as the rest of Obsidian.
 * @param name - the icon id, e.g. `lucide-chevron-left`
 * @example <span {@attach icon('lucide-map-pin')}></span>
 */
export function icon(name: string) {
	return (el: HTMLElement) => {
		setIcon(el, name)
	}
}

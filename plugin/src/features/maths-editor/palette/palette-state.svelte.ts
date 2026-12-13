/*
	The palette popover's state: its search, what the search shows, and the keys that move between its
	items. The popover (`Palette.svelte`) only draws it.
*/

import { arrowTarget } from './palette-keys'
import { searchPalette, type PaletteGroup, type PaletteItem } from './palette-items'

/** The attribute every item's button carries (`Palette.svelte` writes it as is), for the keys to find them in order. */
export const itemAttribute = 'data-palette-item'

/** The keys that move between items (`arrowTarget`). */
const movingKeys = new Set(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])

/** An open palette's state. */
export class PaletteState {
	/** What is typed in the search. */
	query = $state('')
	/** The groups and items the search shows. */
	readonly groups: PaletteGroup[] = $derived(searchPalette(this.query))

	/**
	 * @param pick - inserts an item where the palette was opened for (`palette-button.ts`)
	 * @param preview - an item's maths drawn statically, each box showing its example
	 */
	constructor(
		readonly pick: (item: PaletteItem) => void,
		readonly preview: (item: PaletteItem) => HTMLElement
	) {}

	/** The first item the search shows, which Enter in the search inserts. */
	get first(): PaletteItem | undefined {
		return this.groups[0]?.items[0]
	}

	/**
	 * @description A key in the search: Enter inserts the first item found, ↓ goes to it. Side effects: the
	 * pick, or the focus.
	 * @param event - the key, in the search
	 * @param items - the element holding the items (the groups' element)
	 */
	searchKey(event: KeyboardEvent, items: HTMLElement | undefined) {
		if (event.key === 'Enter' && this.first) {
			event.preventDefault()
			this.pick(this.first)
		} else if (event.key === 'ArrowDown') {
			const first = items?.querySelector<HTMLElement>(`[${itemAttribute}]`)
			if (!first) return
			event.preventDefault()
			first.focus()
		}
	}

	/**
	 * @description An arrow key, Home or End on an item: the focus moves to the item it names, by where the
	 * items stand (`arrowTarget`); ↑ from the top row goes back to the search. Enter and Space are the
	 * button's own (a pick). Side effect: the focus.
	 * @param event - the key, on an item's button
	 * @param search - the search field
	 */
	itemKey(event: KeyboardEvent, search: HTMLElement | undefined) {
		if (!movingKeys.has(event.key)) return
		const holder = event.currentTarget as HTMLElement
		const buttons = [...holder.querySelectorAll<HTMLElement>(`[${itemAttribute}]`)]
		const from = buttons.indexOf((event.target as Element).closest<HTMLElement>(`[${itemAttribute}]`)!)
		if (from < 0) return
		const places = buttons.map((button) => {
			const box = button.getBoundingClientRect()
			return { left: box.left, top: box.top }
		})
		const to = arrowTarget(places, from, event.key)
		if (to === null) return
		event.preventDefault()
		const next = to < 0 ? search : buttons[to]
		next?.focus()
		next?.scrollIntoView?.({ block: 'nearest' })
	}
}

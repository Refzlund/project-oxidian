/*
	The palette popover's state: its search, and what the search shows. The popover (`Palette.svelte`)
	only draws it.
*/

import { searchPalette, type PaletteGroup, type PaletteItem } from './palette-items'

/** An open palette's state. */
export class PaletteState {
	/** What is typed in the search. */
	query = $state('')
	/** The groups and items the search shows. */
	readonly groups: PaletteGroup[] = $derived(searchPalette(this.query))

	/**
	 * @param pick - inserts an item where the palette was opened for (`palette-button.ts`)
	 * @param preview - an item's maths drawn statically, boxes and all
	 */
	constructor(
		readonly pick: (item: PaletteItem) => void,
		readonly preview: (item: PaletteItem) => HTMLElement
	) {}

	/** The first item the search shows, which Enter in the search inserts. */
	get first(): PaletteItem | undefined {
		return this.groups[0]?.items[0]
	}
}

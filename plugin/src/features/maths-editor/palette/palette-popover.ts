/*
	The palette's popover as Svelte draws it: the one place that mounts `Palette.svelte`, kept apart from
	the button (`palette-button.ts`) so the button can be tested without compiling Svelte.
*/

import { mount, unmount } from 'svelte'
import Palette from './Palette.svelte'
import { PaletteState } from './palette-state.svelte'
import type { PaletteItem } from './palette-items'

/**
 * @description Draws the palette into `target`. Side effect: a mounted component.
 * @param target - the popover's element
 * @param pick - inserts an item
 * @param preview - an item's maths drawn statically
 * @returns what takes the component down again
 */
export function openPalettePopover(target: HTMLElement, pick: (item: PaletteItem) => void, preview: (item: PaletteItem) => HTMLElement): () => void {
	const component = mount(Palette, { target, props: { palette: new PaletteState(pick, preview) } })
	return () => void unmount(component)
}

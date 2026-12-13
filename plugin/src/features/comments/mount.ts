import { mount, unmount } from 'svelte'
import Gutter from './components/Gutter.svelte'
import PinLayer from './components/PinLayer.svelte'
import Popover from './components/Popover.svelte'
import type { PaneComments } from './pane.svelte'

/**
 * @description Mounts a pane's comments into its host's layers: the gutter (notes, Reading view, PDFs) or the pins
 *   (drawings, sheets) into the content layer, which moves with the content, and the pop-overs into the pane layer,
 *   fixed over the pane. A host whose two layers are one element (a drawing) gets both in it.
 * @returns what unmounts them
 */
export function mountComments(pane: PaneComments): () => void {
	const { layers, presentation } = pane.host
	const content = mount(presentation === 'gutter' ? Gutter : PinLayer, { target: layers.content, props: { pane } })
	const overlay = mount(Popover, { target: layers.pane, props: { pane } })
	return () => {
		void unmount(overlay)
		void unmount(content)
	}
}

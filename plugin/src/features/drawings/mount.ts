import { flushSync, mount, unmount } from 'svelte'
import Drawing from './Drawing.svelte'
import type { DrawingSession } from './session.svelte'

/** Shows a drawing in `target`; returns a function that removes it. */
export function mountDrawing(target: HTMLElement, session: DrawingSession, mode: 'edit' | 'picture', options: { frame?: string; height?: number } = {}): () => void {
	const component = mount(Drawing, { target, props: { session, mode, frame: options.frame, height: options.height } })
	flushSync()
	return () => void unmount(component)
}

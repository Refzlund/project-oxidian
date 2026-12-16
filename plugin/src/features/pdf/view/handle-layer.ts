/*
	──────────────────────────────
	   A layer of handles over the pages
	──────────────────────────────
	Where a selected mark's handles go (`mark-handles.ts`, `rect-handles.ts`): a layer in the element around the
	editor, laid exactly over the editor's canvas, whose top-left is the camera's origin, so a world point is at
	`world · zoom + (camera.x, camera.y)` in it. The layer takes no presses; only the handles in it do.

	→ GOTCHA: the editor pans and zooms on its own canvas, and the layer is outside it: the wheel over a handle
	  would stop there, so it's passed on to the canvas (as `forms/overlay.ts` does for fields).
*/

/**
 * Makes a layer of handles in the element around the editor (see the file's notes).
 * @param cls - the layer's classes, after `oxidian-pdf-handles`
 * @returns the layer, and what takes it away
 */
export function handleLayer(el: HTMLElement, cls: readonly string[] = []): { layer: HTMLDivElement; remove: () => void } {
	const layer = el.createDiv({ cls: ['oxidian-pdf-handles', ...cls], attr: { 'aria-hidden': 'true' } })
	const wheel = (e: WheelEvent) => {
		const canvas = el.querySelector('.oxidian-drawing-canvas')
		if (!canvas) return
		e.preventDefault()
		canvas.dispatchEvent(new WheelEvent('wheel', e))
	}
	layer.addEventListener('wheel', wheel, { passive: false })
	return {
		layer,
		remove: () => {
			layer.removeEventListener('wheel', wheel)
			layer.remove()
		}
	}
}

/**
 * Lays a layer of handles over the editor's canvas again (it may have moved or resized).
 * @returns false when the editor shows no canvas (nothing can be placed)
 */
export function fitOverCanvas(layer: HTMLElement, el: HTMLElement): boolean {
	const canvas = el.querySelector<HTMLElement>('.oxidian-drawing-background')
	if (!canvas) return false
	const around = el.getBoundingClientRect()
	const box = canvas.getBoundingClientRect()
	Object.assign(layer.style, { left: `${box.left - around.left}px`, top: `${box.top - around.top}px`, width: `${box.width}px`, height: `${box.height}px` })
	return true
}

/** The editor's canvas box on screen (client pixels), for scrolling near its edges; null when it isn't shown. */
export const canvasBox = (el: HTMLElement): DOMRect | null => el.querySelector('.oxidian-drawing-background')?.getBoundingClientRect() ?? null

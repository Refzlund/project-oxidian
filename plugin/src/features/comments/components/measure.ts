import type { Attachment } from 'svelte/attachments'

/**
 * @description An attachment reporting an element's border-box size whenever it changes (a card growing with a
 *   new message, or wrapping differently), so stacking and pop-overs use real sizes.
 * @param report - receives the width and height, in CSS px
 */
export function measure(report: (size: { w: number; h: number }) => void): Attachment<HTMLElement> {
	return (element) => {
		const observer = new ResizeObserver(() => report({ w: element.offsetWidth, h: element.offsetHeight }))
		observer.observe(element)
		return () => observer.disconnect()
	}
}

/**
 * A pointer event's position in its SVG's own pixels, wherever the SVG sits: scaled inside a drawing's
 * SVG, or plain in a note. Shared by charts and function plots, whose layouts are in those pixels.
 * @param e - an event on an element inside the SVG (its `currentTarget` must be an SVG element)
 * @returns the point; the event's offset when the SVG has no screen transform (not laid out)
 */
export function svgPoint(e: MouseEvent): { x: number; y: number } {
	const svg = (e.currentTarget as SVGElement).ownerSVGElement
	const matrix = svg?.getScreenCTM()
	if (!svg || !matrix) return { x: e.offsetX, y: e.offsetY }
	const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
	return { x: p.x, y: p.y }
}

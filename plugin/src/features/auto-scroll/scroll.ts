/** Distance (px) from where the middle button went down within which nothing scrolls. Releasing inside it keeps auto-scroll on. */
export const deadZone = 12

/**
 * On a surface (`surfaces.ts`): how far (px) a middle press moves before it's a pan, and how long (ms) it's
 * held still before it's a hold that auto-scrolls. Moving less than this and letting go is a click.
 */
export const panSlop = 4
export const holdDelay = 350

const maxSpeed = 8000

/** Scroll speed (px per second) along one axis, for a pointer `offset` px from the origin on that axis. */
export function speed(offset: number): number {
	const excess = Math.abs(offset) - deadZone
	if (excess <= 0) return 0
	return Math.sign(offset) * Math.min(maxSpeed, 2 * excess + 0.6 * excess ** 1.5)
}

/** What auto-scroll moves along each axis: the nearest element there that has something to scroll to. */
export interface ScrollTarget {
	x: Element | null
	y: Element | null
}

const scrollingOverflow = /^(auto|scroll|overlay)$/

/**
 * The nearest elements at or above `start` that can scroll sideways and up and down, or null if there are
 * none. A wide table or code block in a note then scrolls sideways while the note scrolls up and down.
 */
export function scrollTargetFrom(start: Element | null): ScrollTarget | null {
	const doc = start?.ownerDocument
	const view = doc?.defaultView
	if (!doc || !view) return null
	const root = doc.scrollingElement
	const target: ScrollTarget = { x: null, y: null }
	for (let el: Element | null = start; el && !(target.x && target.y); el = el.parentElement) {
		const style = view.getComputedStyle(el)
		const scrolls = (overflow: string) => (el === root ? overflow !== 'hidden' : scrollingOverflow.test(overflow))
		if (!target.x && el.scrollWidth > el.clientWidth + 1 && scrolls(style.overflowX)) target.x = el
		if (!target.y && el.scrollHeight > el.clientHeight + 1 && scrolls(style.overflowY)) target.y = el
	}
	return target.x || target.y ? target : null
}

/**
 * Things a middle click acts on itself (links, tabs, files in lists, buttons, fields). A middle press on them is
 * left alone, as browsers do on links; surfaces leave them alone too (`surfaces.ts`, a PDF's view).
 */
const actsOnMiddleClick = [
	'a',
	'button',
	'input',
	'textarea',
	'select',
	'summary',
	'label',
	'iframe',
	'video',
	'audio',
	'[role="button"]',
	'[role="link"]',
	'[role="tab"]',
	'[role="menuitem"]',
	'[role="option"]',
	'[role="treeitem"]',
	'[draggable="true"]',
	'.internal-link',
	'.external-link',
	'.cm-hmd-internal-link',
	'.cm-link',
	'.cm-url',
	'.cm-hashtag',
	'.tag',
	'.clickable-icon',
	'.tree-item-self',
	'.workspace-tab-header',
	'.suggestion-item',
	'.oxidian-picture',
	'.menu'
].join(',')

/** Things that pan with the middle button themselves (drawings, canvases): a middle press on them is left alone. */
const pansWithMiddleButton = ['.canvas-wrapper', '.excalidraw', '.oxidian-drawing-canvas'].join(',')

/** Whether a middle click acts on `target` itself (a link, a tab, a button, a field: `actsOnMiddleClick`). */
export function actsOnMiddleClickItself(target: Element): boolean {
	return target.closest(actsOnMiddleClick) !== null
}

/** Whether a middle press on `target` is left alone: a middle click acts on it, or it pans with the middle button. */
export function handlesMiddleClickItself(target: Element): boolean {
	return actsOnMiddleClickItself(target) || target.closest(pansWithMiddleButton) !== null
}

/** The cursor for a pointer `dx`, `dy` px from the origin, scrolling along the given axes. */
export function cursorFor(dx: number, dy: number, axes: { x: boolean; y: boolean }): string {
	const v = axes.y ? (dy <= -deadZone ? 'n' : dy >= deadZone ? 's' : '') : ''
	const h = axes.x ? (dx <= -deadZone ? 'w' : dx >= deadZone ? 'e' : '') : ''
	if (v || h) return `${v}${h}-resize`
	if (axes.x && axes.y) return 'all-scroll'
	return axes.y ? 'ns-resize' : 'ew-resize'
}

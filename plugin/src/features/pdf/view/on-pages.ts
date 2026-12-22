/*
	──────────────────────────────
	   The pages or a control over them
	──────────────────────────────
	The element around the editor holds the pages (the editor's canvas, and its background, where the pages are
	drawn) and the controls over them: the editor's toolbar, corners and style bar, the page pill and find, the
	selection pop-up, the handles' layers, the comments' layer, the scrollbars, a text box being typed in. Every
	listener there that acts on the pages (their clicks and hovers, `page-pointer.ts`; the pointer over text,
	`text-hover.ts`; a finger's text selection, `touch-text.ts`; a finger's view gestures, `touch-input.ts`) asks
	`onPages` first, so a control keeps its own presses: Undo pressed twice is never a double-tap on the pages.

	→ KEY: one definition for all of them. Four hand-kept copies of the controls' list had drifted apart (one had
	  none at all), each missing some other's members.
	→ NOTE: the pages are named, not only the controls: a layer added over the canvas later (a new overlay) is a
	  control without anyone adding it to a list.
	→ NOTE: the middle button's surface (`reader-input.ts`) asks something else (what a middle press pans over,
	  drawn text included) and keeps its own list.
*/

/** Where the pages are: the editor's canvas (the elements drawn), and its background (the pages, their text and marks). */
const pages = '.oxidian-drawing-canvas, .oxidian-drawing-background'

/**
 * The controls that can sit inside the pages' own elements and keep their presses: fields and buttons (a form's,
 * in the pages), a text box being typed, and the view's own layers, in case one is ever put in a page.
 */
const controls = [
	'button',
	'input',
	'textarea',
	'select',
	'[contenteditable]',
	'[role="toolbar"]',
	'.menu',
	'.oxidian-drawing-corner',
	'.oxidian-drawing-toolbar',
	'.oxidian-drawing-textbox',
	'.oxidian-format-bar',
	'.oxidian-pdf-find',
	'.oxidian-pdf-popup',
	'.oxidian-pdf-handles',
	'.oxidian-pdf-handle'
].join(', ')

/**
 * @description Whether a pointer event's target is on the pages (the canvas, or the pages drawn under it), not a
 *   control over them (see the file's notes): what the pages' listeners act on.
 * @example onPages(e.target) // false on the toolbar's Undo, the page pill, the pop-up or a handle
 */
export function onPages(target: EventTarget | null): boolean {
	const el = target as Element | null
	if (typeof el?.closest !== 'function') return false
	return !!el.closest(pages) && !el.closest(controls)
}

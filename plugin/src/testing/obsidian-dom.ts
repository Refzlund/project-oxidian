/*
	──────────────────────────────
	  Obsidian's DOM helpers, in tests
	──────────────────────────────
	Obsidian adds DOM helpers to the page (`createSpan`, `el.createEl`, `el.setAttr`, `el.doc`, …).
	Importing this gives a happy-dom page the ones the rendering code uses, as globals, and returns
	its document.

	→ GOTCHA: happy-dom's prototypes are shared by every page in the process, including a `new Window()`
	  a test file makes for itself. Never put a stand-in on them in a test file, by assignment or by
	  `defineProperty`: this module runs once per process, so a file that replaces `createDiv` after it
	  has run replaces it for every later file (bun runs shallower folders first, then each folder's
	  files by name), and theirs then build the wrong elements. A non-configurable one also stops every
	  later file setting it. Import this module instead, and add a missing helper here.
*/

import { Window } from 'happy-dom'

type ElementOptions = { cls?: string | string[]; text?: string; attr?: Record<string, string | number | boolean | null> }

const window = new Window()
/** The page the stand-ins create elements in. */
export const doc = window.document as unknown as Document

const element = (tag: string, options: ElementOptions = {}) => {
	const el = doc.createElement(tag)
	if (options.cls) el.classList.add(...[options.cls].flat())
	if (options.text !== undefined) el.textContent = options.text
	// (As Obsidian's: a null leaves the attribute out.)
	for (const [name, value] of Object.entries(options.attr ?? {})) if (value !== null) el.setAttribute(name, String(value))
	return el
}

Object.assign(window.HTMLElement.prototype as unknown as Record<string, unknown>, {
	createEl(this: HTMLElement, tag: string, options?: ElementOptions) {
		return this.appendChild(element(tag, options))
	},
	createDiv(this: HTMLElement, options?: ElementOptions) {
		return this.appendChild(element('div', options))
	},
	createSpan(this: HTMLElement, options?: ElementOptions) {
		return this.appendChild(element('span', options))
	},
	setAttr(this: HTMLElement, name: string, value: string) {
		this.setAttribute(name, value)
	},
	addClass(this: HTMLElement, ...classes: string[]) {
		this.classList.add(...classes)
	},
	removeClass(this: HTMLElement, ...classes: string[]) {
		this.classList.remove(...classes)
	},
	hasClass(this: HTMLElement, name: string) {
		return this.classList.contains(name)
	},
	toggleClass(this: HTMLElement, classes: string | string[], value: boolean) {
		for (const name of [classes].flat()) this.classList.toggle(name, value)
	},
	empty(this: HTMLElement) {
		this.replaceChildren()
	},
	setText(this: HTMLElement, text: string) {
		this.textContent = text
	},
	empty(this: HTMLElement) {
		this.replaceChildren()
	},
	// (As Obsidian's: the properties go onto the inline style, camel-cased, and others are kept.)
	setCssStyles(this: HTMLElement, styles: Partial<CSSStyleDeclaration>) {
		Object.assign(this.style, styles)
	},
	// (As Obsidian's: hidden by an inline `display: none`, shown by removing it.)
	toggle(this: HTMLElement, show: boolean) {
		this.style.display = show ? '' : 'none'
	}
})
// happy-dom's classes are shared by every page in the process, so this runs once whoever imports it;
// configurable, so a test file defining it its own way can't break every other one.
Object.defineProperty(window.Node.prototype, 'doc', {
	configurable: true,
	get(this: Node) {
		return this.ownerDocument
	}
})
/**
 * Sets the globals Obsidian adds (`createSpan`, `createDiv`, `createEl`, `createFragment`, and `NodeFilter`) to this
 * page's stand-ins. Importing this module does it once, but every test file shares one process, and a file that sets
 * one its own way wins over it for every file after (the calendar tests set `createFragment` to a notice stub). So
 * a test whose code calls them calls this again first, in its `beforeAll`.
 */
export function installDomGlobals(): void {
	Object.assign(globalThis, {
		NodeFilter: window.NodeFilter,
		createSpan: (options?: ElementOptions) => element('span', options),
		createDiv: (options?: ElementOptions) => element('div', options),
		createEl: (tag: string, options?: ElementOptions) => element(tag, options),
		createFragment: () => doc.createDocumentFragment()
	})
}

installDomGlobals()

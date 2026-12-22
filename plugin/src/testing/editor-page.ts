import { window } from '../features/maths-editor/test-dom'

/*
	──────────────────────────────
	   A page the drawing editor mounts on
	──────────────────────────────
	What `Drawing.svelte`, compiled for bun and mounted on happy-dom, finds on Obsidian's page and not on happy-dom's.
	Call `useTestDom()` in the test file, then `editorPage()` before compiling it.
*/

/** An element with Obsidian's `createEl` (added below). */
type Loose = { createEl: (tag: string, options?: unknown) => Element }

/**
 * Obsidian's helpers on every element (`setAttr`, `addClass`, …), which its app adds to the DOM's prototypes and the
 * editor's menus and buttons call as they mount: the few it reaches here, as Obsidian defines them.
 */
function obsidianDomHelpers() {
	const proto = (window as unknown as { Element: typeof Element }).Element.prototype as unknown as Record<string, unknown>
	const helpers: Record<string, (this: Element, ...args: never[]) => unknown> = {
		setAttr(this: Element, name: string, value: string | number | boolean | null) {
			if (value === null) this.removeAttribute(name)
			else this.setAttribute(name, String(value))
		},
		addClass(this: Element, ...names: string[]) {
			this.classList.add(...names)
		},
		removeClass(this: Element, ...names: string[]) {
			this.classList.remove(...names)
		},
		toggleClass(this: Element, names: string | string[], on: boolean) {
			for (const name of [names].flat()) this.classList.toggle(name, on)
		},
		setText(this: Element, text: string) {
			this.textContent = text
		},
		empty(this: Element) {
			this.replaceChildren()
		},
		createEl(this: Element, tag: string, options?: { cls?: string | string[]; text?: string; attr?: Record<string, string> }) {
			const el = this.ownerDocument.createElement(tag)
			if (options?.cls) el.classList.add(...[options.cls].flat())
			if (options?.text) el.textContent = options.text
			for (const [name, value] of Object.entries(options?.attr ?? {})) el.setAttribute(name, value)
			this.appendChild(el)
			return el
		},
		createDiv(this: Element, options?: unknown) {
			return (this as unknown as Loose).createEl('div', options)
		},
		createSpan(this: Element, options?: unknown) {
			return (this as unknown as Loose).createEl('span', options)
		}
	}
	for (const [name, fn] of Object.entries(helpers)) if (!(name in proto)) proto[name] = fn
	// (And its globals making a loose element: `createSpan({ cls, text })`.)
	const loose = (tag: string) => (options?: unknown) => {
		const holder = (window.document as unknown as Document).createElement('div') as unknown as Loose
		const el = holder.createEl(tag, options)
		el.remove()
		return el
	}
	const globals = globalThis as Record<string, unknown>
	globals.createEl ??= (tag: string, options?: unknown) => loose(tag)(options)
	globals.createDiv ??= loose('div')
	globals.createSpan ??= loose('span')
}

/** Readies the page: the DOM classes Svelte asks for as globals, and Obsidian's helpers. */
export function editorPage() {
	const page = window as unknown as Record<string, unknown>
	Object.assign(globalThis, { Text: page.Text, Comment: page.Comment, HTMLTemplateElement: page.HTMLTemplateElement, HTMLMediaElement: page.HTMLMediaElement, PointerEvent: page.PointerEvent })
	obsidianDomHelpers()
}

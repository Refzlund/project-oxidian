/*
	──────────────────────────────
	   A menu that shows, for tests
	──────────────────────────────
	Obsidian's `Menu` as far as the pickers (`shared/visual-picker.ts`) and the style bar use one: its items on the page,
	its keys asked as Obsidian asks them, and what runs as it hides. Put in a test file's `mock.module('obsidian', …)`.
*/

type KeyHandler = (e: KeyboardEvent) => boolean | void

/** Obsidian's `Scope`, for keys without modifiers. */
class ScopeStandIn {
	keys: { key: string; func: KeyHandler }[] = []

	register(_modifiers: string[], key: string, func: KeyHandler) {
		const handler = { key, func }
		this.keys.push(handler)
		return handler
	}

	/** As Obsidian 1.15.1's `Scope.handleKey`: the first handler of the key answers, whatever it says; no other is asked. */
	handleKey(e: KeyboardEvent): boolean | void {
		return this.keys.find((handler) => handler.key === e.key)?.func(e)
	}
}

/** One item: only the element a picker draws in. */
class ItemStandIn {
	dom = globalThis.document.createElement('div')
	setTitle() {
		return this
	}
	setIcon() {
		return this
	}
	setChecked() {
		return this
	}
	onClick() {
		return this
	}
}

/** Obsidian's `Menu`, shown at the end of the page. */
export class MenuStandIn {
	/** The menus showing, the last opened last. */
	static shown: MenuStandIn[] = []

	scope = new ScopeStandIn()
	items: ItemStandIn[] = []
	#unload: (() => void)[] = []
	#onHide: (() => void) | null = null

	constructor() {
		// (Registered as the menu is made, so ahead of any a test's subject adds, as in Obsidian.)
		this.scope.register([], 'Escape', () => this.hide())
	}
	addItem(build: (item: ItemStandIn) => void) {
		const item = new ItemStandIn()
		build(item)
		this.items.push(item)
		return this
	}
	setUseNativeMenu() {
		return this
	}
	register(fn: () => void) {
		this.#unload.push(fn)
	}
	onHide(fn: () => void) {
		this.#onHide = fn
	}
	showAtPosition() {
		globalThis.document.body.append(...this.items.map((item) => item.dom))
		MenuStandIn.shown.push(this)
		return this
	}
	hide() {
		if (!MenuStandIn.shown.includes(this)) return
		MenuStandIn.shown = MenuStandIn.shown.filter((menu) => menu !== this)
		for (const item of this.items) item.dom.remove()
		for (const fn of this.#unload.splice(0)) fn()
		this.#onHide?.()
	}

	/**
	 * A key pressed while it shows: its scope hears it first, then (unless that stopped it) what has the focus.
	 * @returns whether the scope stopped it
	 */
	press(key: string): boolean {
		const { document } = globalThis
		const e = new document.defaultView!.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
		if (this.scope.handleKey(e) === false) return true
		document.activeElement?.dispatchEvent(e)
		return false
	}
}

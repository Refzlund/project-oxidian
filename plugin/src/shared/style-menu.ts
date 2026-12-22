import { Platform, type Menu } from 'obsidian'

/**
 * @description Whether this pointer coming onto or leaving a button opens or closes the button's menu: a mouse,
 *   where menus open on hover, and never on a phone.
 *
 * → GOTCHA: on a phone Obsidian shows a menu as a sheet, and the sheet's backdrop covers the button. So the menu
 *   opening made the pointer leave the button (closing it), and the backdrop going made the pointer enter again
 *   (opening it), over and over. A finger is enough on a phone that says it has a mouse:
 *   Android's web view then sends a `mouse` enter and leave of its own, at the last tap, when what's under it changes.
 * @param e - the `pointerenter` or `pointerleave`
 * @param enabled - the setting (Settings → WYSIWYG, menus open on hover)
 */
export function hoverMovesMenu(e: Pick<PointerEvent, 'pointerType'>, enabled: boolean): boolean {
	return enabled && e.pointerType === 'mouse' && !Platform.isPhone
}

/**
 * The style bar's buttons behave like the formatting bar's (`formatting/format-bar.ts`): a menu of
 * options opens centred above a button (on hover too, with the mouse, if that's on), clicking the button
 * again closes it, and right-click or long-press resets the setting. An on/off button (`toggle`) switches
 * on a click and opens its menu on hover, right-click or long-press instead.
 */
export interface StyleButton {
	/** The options; the button toggles this menu. */
	menu?: () => Menu
	/** Without a menu: what a click does. */
	run?: () => void
	/** With a menu: a click does this instead (an on/off), and the menu opens on hover, right-click or long-press. */
	toggle?: () => void
	/** Right-click or long-press: back to the default. */
	clear?: () => void
}

export class StyleMenus {
	#shown: { button: HTMLElement; menu: Menu; dom: HTMLElement | null } | null = null
	#lastClosed: { button: HTMLElement | null; at: number } = { button: null, at: 0 }
	#closeTimer = 0
	/** After a click closed a hovered menu: not opened again until the pointer leaves the button. */
	#hoverBlocked: HTMLElement | null = null

	constructor(private hover: () => boolean) {}

	/** Wires a button; returns a cleanup (a Svelte attachment can return it directly). */
	attach(button: HTMLElement, spec: StyleButton): () => void {
		const win = button.ownerDocument.defaultView ?? window
		const off: (() => void)[] = []
		const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
			button.addEventListener(type, fn)
			off.push(() => button.removeEventListener(type, fn))
		}
		button.setAttr('data-tooltip-position', 'top')
		let timer = 0
		let longPressed = false
		const cancel = () => win.clearTimeout(timer)
		on('pointerdown', (e) => {
			// Keeps the editor's focus (and its shortcuts).
			e.preventDefault()
			longPressed = false
			const held = spec.toggle && spec.menu ? () => this.#open(button, spec.menu!) : spec.clear
			if (held && e.pointerType === 'touch') {
				timer = win.setTimeout(() => {
					longPressed = true
					held()
				}, 500)
			}
		})
		on('mousedown', (e) => e.preventDefault())
		on('pointerup', cancel)
		on('pointercancel', cancel)
		on('pointerleave', cancel)
		on('click', (e) => {
			e.preventDefault()
			if (longPressed) return
			if (spec.toggle) {
				// (A menu it opened by hovering would show the old state; it closes, until the pointer leaves.)
				if (this.#shown?.button === button) {
					this.close()
					this.#hoverBlocked = button
				}
				spec.toggle()
			} else if (spec.menu) this.#toggle(button, spec.menu)
			else spec.run?.()
		})
		on('contextmenu', (e) => {
			e.preventDefault()
			e.stopPropagation()
			cancel()
			if (spec.toggle && spec.menu) {
				if (!longPressed) this.#toggle(button, spec.menu)
			} else if (spec.clear && !longPressed) spec.clear()
			longPressed = (e as PointerEvent).pointerType === 'touch' || longPressed
		})
		if (spec.menu) {
			on('pointerenter', (e) => {
				if (!hoverMovesMenu(e, this.hover())) return
				win.clearTimeout(this.#closeTimer)
				if (this.#hoverBlocked === button || this.#shown?.button === button) return
				this.#open(button, spec.menu!, true)
			})
			on('pointerleave', (e) => {
				if (this.#hoverBlocked === button) this.#hoverBlocked = null
				if (!hoverMovesMenu(e, this.hover())) return
				if (this.#shown?.button === button) this.#closeSoon(win)
			})
		}
		return () => {
			cancel()
			if (this.#shown?.button === button) this.close()
			for (const fn of off) fn()
		}
	}

	close() {
		const win = this.#shown?.button.ownerDocument.defaultView ?? window
		win.clearTimeout(this.#closeTimer)
		this.#shown?.menu.hide()
		this.#shown = null
	}

	#toggle(button: HTMLElement, make: () => Menu) {
		const justClosed = this.#lastClosed.button === button && Date.now() - this.#lastClosed.at < 300
		if (this.#shown?.button === button || justClosed) {
			this.close()
			this.#hoverBlocked = button
			return
		}
		this.#open(button, make)
	}

	#closeSoon(win: Window) {
		win.clearTimeout(this.#closeTimer)
		// (Not while a number is typed in it: the pointer is only out of the way then.)
		this.#closeTimer = win.setTimeout(() => void (this.#typing() || this.close()), 150)
	}

	/** Whether the open menu's number field has the focus (`number-field.ts`). */
	#typing(): boolean {
		const dom = this.#shown?.dom
		return !!dom && dom.ownerDocument.activeElement?.tagName === 'INPUT' && dom.contains(dom.ownerDocument.activeElement)
	}

	#open(button: HTMLElement, make: () => Menu, hovered = false) {
		this.close()
		const doc = button.ownerDocument
		const win = doc.defaultView ?? window
		const menu = make()
		menu.setUseNativeMenu(false)
		const rect = button.getBoundingClientRect()
		const centre = rect.left + rect.width / 2
		menu.showAtPosition({ x: centre, y: rect.top }, doc)
		const dom = (menu as unknown as { dom?: HTMLElement }).dom ?? null
		// (On phones it's a sheet at the bottom, left where Obsidian puts it.)
		if (dom && !dom.hasClass('mod-sheet')) {
			dom.addClass('oxidian-format-menu')
			const left = Math.min(Math.max(4, centre - dom.offsetWidth / 2), win.innerWidth - dom.offsetWidth - 4)
			dom.style.left = `${left}px`
			dom.style.top = `${Math.max(4, rect.top - dom.offsetHeight - 6)}px`
			dom.addEventListener('mouseenter', () => win.clearTimeout(this.#closeTimer))
			dom.addEventListener('mouseleave', () => this.#closeSoon(win))
			const bottom = rect.top - 6
			const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => (dom.style.top = `${Math.max(4, bottom - dom.offsetHeight)}px`))
			observer?.observe(dom)
			menu.register(() => observer?.disconnect())
		}
		const shown = { button, menu, dom }
		this.#shown = shown
		// Opened by hovering, it takes no keys (they stay the drawing's) but those typed in its number field, and
		// closes on any other key press.
		const onKey = (e: KeyboardEvent) => {
			if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && !this.#typing()) this.close()
		}
		if (hovered) {
			const scope = (menu as unknown as { scope?: { keys?: unknown[] } }).scope
			if (scope?.keys) scope.keys = []
			win.addEventListener('keydown', onKey, true)
		}
		menu.onHide(() => {
			win.removeEventListener('keydown', onKey, true)
			if (this.#shown !== shown) return
			this.#shown = null
			this.#lastClosed = { button, at: Date.now() }
		})
	}
}

/** A menu item with a colour swatch in its icon place. */
export function swatchItem(menu: Menu, title: string, css: string, checked: boolean, onClick: () => void, none = false) {
	menu.addItem((item) => {
		item.setTitle(title).setChecked(checked).onClick(onClick)
		const icon = (item as unknown as { iconEl?: HTMLElement }).iconEl
		const swatch = icon?.createSpan({ cls: ['oxidian-color-swatch', 'oxidian-drawing-menu-swatch'] })
		if (!swatch) return
		if (none) swatch.addClass('is-none')
		else swatch.style.color = css
	})
}

/** A menu item with an icon. */
export function iconItem(menu: Menu, title: string, icon: string | null, checked: boolean, onClick: () => void) {
	menu.addItem((item) => {
		item.setTitle(title).setChecked(checked).onClick(onClick)
		if (icon) item.setIcon(icon)
	})
}

import { isMouseHover } from '../../shared/mouse-hover'
import { toolsHoverGrace, type GraceTimer } from './tools-hover'

/*
	──────────────────────────────
	   A group's tools on hover
	──────────────────────────────
	Pointing a mouse at a group of tools in the toolbar (the tool or its arrow) opens the group's menu above it, as
	pointing at the toolbar opens the toolbar (`tools-hover.ts`; 2026-12-21, Arthur), where the menus open on hover
	(Settings → WYSIWYG, `DrawingOptions.menusOnHover`, the style bar's setting).

	→ KEY: after a moment, not at once: a pointer crossing the toolbar on its way somewhere opens nothing, and one
	  cutting the corner from a group up to its menu doesn't open the neighbour's.
	→ KEY: only what hover opened, hover closes or changes. A click on the arrow keeps the menu (`click`) until a tool
	  is picked, the arrow again, Escape, or a press elsewhere.
	→ NOTE: a mouse only, as `tools-hover.ts`: a tap's `pointerenter` comes just before its click.
*/

/** How long the pointer rests on a group before its menu opens (or changes to it), in milliseconds. */
export const toolMenuDelay = 150

/** How long after the pointer leaves the group and its menu the menu closes: before the toolbar it hangs from collapses. */
export const toolMenuGrace = toolsHoverGrace - 100

/** What the hover reads of the menu and does to it. */
export interface ToolMenuHost {
	/** Whether menus open on hover (the setting). */
	enabled(): boolean
	/** The group whose menu is open, and whether it was opened (or kept) on purpose; null while none is. */
	shown(): { group: string; kept: boolean } | null
	/** Opens a group's menu, in place of any other. */
	open(group: string): void
	close(): void
}

export class ToolMenuHover {
	#timer: number | null = null

	constructor(
		private host: ToolMenuHost,
		private timer: GraceTimer
	) {}

	/** The pointer came onto a group (its tool or its arrow). */
	enter(e: Pick<PointerEvent, 'pointerType'>, group: string): void {
		if (!isMouseHover(e) || !this.host.enabled()) return
		this.#cancel()
		const shown = this.host.shown()
		if (shown?.kept || shown?.group === group) return
		this.#after(toolMenuDelay, () => {
			if (!this.host.shown()?.kept) this.host.open(group)
		})
	}

	/** The pointer came onto the open menu: it stays. */
	enterMenu(e: Pick<PointerEvent, 'pointerType'>): void {
		if (isMouseHover(e)) this.#cancel()
	}

	/** The pointer left a group or the menu: a menu hover opened closes after the grace. */
	leave(e: Pick<PointerEvent, 'pointerType'>): void {
		if (!isMouseHover(e)) return
		this.#cancel()
		const shown = this.host.shown()
		if (!shown || shown.kept) return
		this.#after(toolMenuGrace, () => {
			if (this.host.shown()?.kept === false) this.host.close()
		})
	}

	/** Something was clicked, picked or closed: what the pointer had started waiting for is dropped. */
	settled(): void {
		this.#cancel()
	}

	#after(ms: number, fn: () => void): void {
		this.#timer = this.timer.set(() => {
			this.#timer = null
			fn()
		}, ms)
	}

	#cancel(): void {
		if (this.#timer === null) return
		this.timer.clear(this.#timer)
		this.#timer = null
	}
}

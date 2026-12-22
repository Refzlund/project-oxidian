import { Menu } from 'obsidian'
import { numberField, type NumberField, type NumberFieldSpec } from './number-field'
import { pickerTooltips } from './picker-tooltip'

const ns = 'http://www.w3.org/2000/svg'

/** Makes an SVG element with attributes. */
export function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
	const el = document.createElementNS(ns, tag)
	for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
	parent?.append(el)
	return el
}

export interface PickerOption<T> {
	value: T
	/** What a screen reader says, such as "Top left" or "Thick". */
	label: string
	/** Draws the option into its cell, `w` × `h` from (0, 0). Strokes and fills should use `currentColor`. */
	draw: (g: SVGGElement, w: number, h: number) => void
	/**
	 * Takes the option itself away (a colour of one's own): a small × on it (shown on hover and focus), or
	 * Delete or Backspace while it has the focus. The picture is drawn again after.
	 *
	 * → GOTCHA: not on a right-click: Android fires `contextmenu` for a long press, which would take a colour
	 *   away from a finger that only rested on it.
	 */
	remove?: () => void
	/** Picking it does something (opens a dialog) rather than choosing a value: read out as a button, never on. */
	action?: boolean
}

/** One part of a picker: a set of choices (or, with `toggle`, switches that are each on or off). */
export interface PickerSection<T> {
	/** Shown small above the choices, and read out: "Motion", "Direction". */
	title?: string
	options: readonly PickerOption<T>[]
	columns: number
	cell: { w: number; h: number }
	isOn: (value: T) => boolean
	pick: (value: T) => void
	/** Each option switches on and off (a checkbox), instead of one being chosen (a radio). */
	toggle?: boolean
	/**
	 * The options are tabs (`tablist`): the one on says which choices the section right after shows. That
	 * section is their tab panel (`aria-controls`).
	 */
	tabs?: boolean
	/** Shown dimmed, and picking does nothing (the options can still be reached, and are read out as unavailable). */
	disabled?: boolean
	/** At least this many rows tall, so sections whose options come and go (tabs of colours) keep the picture's size. */
	rows?: number
	/** Drawn behind the section's options (such as a baseline). */
	backdrop?: (g: SVGGElement, w: number, h: number) => void
}

/** (Keeps a section's own value type while a picker mixes sections of different types.) */
export const section = <T>(s: PickerSection<T>) => s as unknown as PickerSection<unknown>

const titleHeight = 18
const gap = 6
const pad = 4

/** Pictures drawn so far, for ids unique in the page (a tab names the panel it controls). */
let pictures = 0

/**
 * A menu holding one picture of the choices, instead of a list: each part of it is a choice, the chosen one
 * in the accent colour, and a click on any part picks it. The menu stays open after a pick (it's drawn
 * again, so the new choice shows, and sections that depend on it appear); it closes as menus do (Escape, a
 * click elsewhere, or the pointer leaving one opened by hovering). Arrow keys move between the parts,
 * Enter or Space picks. `sections` is asked again for each drawing. (An Obsidian menu only shows with an
 * item, so the picture takes the place of its one item.)
 *
 * @param field - A number typed under the choices, for one they don't have (`number-field.ts`): Tab, or the down
 *   arrow on the last row, goes to it.
 */
export function pickerMenu(label: string, sections: () => PickerSection<unknown>[], field?: NumberFieldSpec): Menu {
	const menu = new Menu()
	let holder: HTMLElement | undefined
	menu.addItem((item) => {
		holder = (item as unknown as { dom?: HTMLElement }).dom
		item.setTitle(label)
	})
	if (!holder) {
		// (Not the menu this was written for: a plain list.)
		const fallback = new Menu()
		for (const s of sections()) {
			if (s.disabled) continue
			for (const o of s.options) fallback.addItem((i) => i.setTitle(s.title ? `${s.title}: ${o.label}` : o.label).setChecked(s.isOn(o.value)).onClick(() => void s.pick(o.value)))
		}
		return fallback
	}
	const host = holder
	host.className = 'oxidian-picker-holder'
	// A click on the picture between its parts isn't a click on the menu's item (which would close it).
	host.addEventListener('click', (e) => e.stopPropagation())
	host.addEventListener('mousedown', (e) => e.preventDefault())

	// → GOTCHA: the menu is built in the main window and moved into a pop-out one when it shows there
	//   (`showAtPosition`), so `host`'s document is the main window's here: the opener is in the window that
	//   has the focus (`activeDocument`), and the closing reads `host`'s document again. (Not `instanceof
	//   HTMLElement`: a pop-out's elements are made by its own window's classes.)
	const focused = activeDocument.activeElement
	const opener = focused?.namespaceURI === 'http://www.w3.org/1999/xhtml' ? (focused as HTMLElement) : null
	const number = field && numberField(host.ownerDocument, field, () => menu.hide())
	const inNumber = () => !!number && host.ownerDocument.activeElement === number.input
	const picture = drawPicture(host, label, sections, host.ownerDocument.body.classList.contains('is-mobile') ? 1.5 : 1, number)
	// Obsidian's keymap sees keys first, and a menu's own scope takes arrows and Enter: the picture's go there,
	// ahead of the menu's own handlers (which would move through its items instead).
	// (Typing in the number field, they are the field's: `true` keeps the menu's handlers from them and lets them go on.)
	const scope = (menu as unknown as { scope?: { keys?: unknown[]; register?(mods: string[], key: string, fn: (e: KeyboardEvent) => boolean | void): unknown } }).scope
	for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Delete', 'Backspace', 'Escape']) {
		const handler = scope?.register?.([], key, (e) => {
			if (inNumber()) return true
			// → GOTCHA: a scope asks only the first handler of a key, whatever it answers, and this one is ahead of the
			//   menu's own Escape: the menu closes here or not at all.
			if (key === 'Escape') {
				menu.hide()
				return false
			}
			return picture.onKey(e) ? false : undefined
		})
		const keys = scope?.keys
		if (handler && keys && keys[keys.length - 1] === handler) keys.unshift(keys.pop())
	}
	// Opened from the keyboard: the current choice takes the focus (not when opened by hovering, which
	// leaves the menu no keys).
	if (opener?.matches('.oxidian-format-item:focus-visible')) {
		requestAnimationFrame(() => {
			if (scope?.keys?.length === 0) return
			picture.focusCurrent()
		})
	}
	// Closed: the focus goes back where it was (a drawing in a note loses its keys when focus leaves it).
	// (A menu is unloaded when it hides; its \`onHide\` holds one callback, which the style bar uses.)
	menu.register(() => {
		number?.commit()
		const doc = host.ownerDocument
		const active = doc.activeElement
		if (opener?.isConnected && (!active || active === doc.body || host.contains(active))) opener.focus({ preventScroll: true })
		// (Obsidian has no public call to hide a tooltip, and doesn't hide one itself when a menu closes.)
		picture.hideTooltip()
	})
	return menu
}

/** A picker's picture as drawn into its holder (`drawPicture`): what the menu's keys go to. */
export interface PickerPicture {
	/** Handles a key for the picture; true when it did. */
	onKey(e: KeyboardEvent): boolean
	/** Puts the focus on the current choice (a menu opened from the keyboard). */
	focusCurrent(): void
	/** Takes away the tooltip naming a part (and one waiting to show): the menu is closing. */
	hideTooltip(): void
}

/** One drawn part of the picture, where it is (its centre, for the arrow keys) and what it does. */
interface DrawnCell {
	el: SVGGElement
	/** Its section and value, which stay the same from one drawing to the next (see `draw`). */
	key: string
	x: number
	y: number
	choose: () => void
	/** Takes the option away (`PickerOption.remove`), for Delete and Backspace. */
	remove?: () => void
}

/**
 * Draws a picker's picture into `host` (`pickerMenu`'s holder), and again after each pick, and handles its
 * keys when they reach it (`keydown` on the host; a menu also passes them on from its scope, `onKey`).
 *
 * @param label - The picture's name for screen readers (and an untitled section's).
 * @param sections - Asked again for each drawing.
 * @param scale - How much bigger than its picker units the picture is drawn (1.5 on phones).
 * @param below - A number field under the picture; it stays there, showing the number now, as the picture is drawn again.
 */
export function drawPicture(host: HTMLElement, label: string, sections: () => PickerSection<unknown>[], scale = 1, below?: NumberField): PickerPicture {
	// (`host`'s document is read each time: `pickerMenu` draws it in the main window, then it may move.)
	const uid = `oxidian-picker-${++pictures}`
	let cells: DrawnCell[] = []
	const tooltips = pickerTooltips(host)

	const draw = (focusKey: string | null) => {
		// (Kept in the picture only if it was there: a mouse pick leaves keys with the drawing.)
		const hadFocus = host.contains(host.ownerDocument.activeElement)
		// (The part it named may be gone or another; the focus, put back below, shows its own.)
		tooltips.hide()
		// (The field keeps its place in the page, and so the focus.)
		host.querySelector(':scope > .oxidian-picker')?.remove()
		const parts = sections()
		const rowsOf = (s: PickerSection<unknown>) => Math.max(s.rows ?? 0, Math.ceil(s.options.length / s.columns))
		const widths = parts.map((s) => s.columns * s.cell.w)
		const width = Math.max(...widths) + pad * 2
		let height = pad
		const tops = parts.map((s) => {
			const top = height + (s.title ? titleHeight : 0)
			height = top + rowsOf(s) * s.cell.h + gap
			return top
		})
		height += pad - gap
		const svg = svgEl('svg', { class: 'oxidian-picker', width: width * scale, height: height * scale, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label })
		host.prepend(svg)
		below?.refresh()
		// → GOTCHA: Obsidian's automatic tooltip throws on an SVG element with an `aria-label` (every part here has
		//   one, for screen readers): it's turned off for the picture and all in it, and `pickerTooltips` shows
		//   the names instead (see there).
		svg.style.setProperty('--no-tooltip', 'true')
		cells = []
		/** The ids of a tab and of the panel a tabs section's tabs control (the section after it). */
		const tabId = (si: number, i: number) => `${uid}-tab-${si}-${i}`
		const panelId = (si: number) => `${uid}-panel-${si}`
		parts.forEach((s, si) => {
			const left = pad + (width - pad * 2 - widths[si]) / 2
			const role = s.tabs ? { group: 'tablist', cell: 'tab', state: 'aria-selected' } : s.toggle ? { group: 'group', cell: 'checkbox', state: 'aria-checked' } : { group: 'radiogroup', cell: 'radio', state: 'aria-checked' }
			const tabs = parts[si - 1]?.tabs ? parts[si - 1] : null
			const selected = tabs?.options.findIndex((o) => tabs.isOn(o.value)) ?? -1
			const parent = tabs ? svgEl('g', { role: 'tabpanel', id: panelId(si), 'aria-labelledby': tabId(si - 1, Math.max(0, selected)) }, svg) : svg
			const group = svgEl('g', { class: s.disabled ? 'oxidian-picker-part is-disabled' : 'oxidian-picker-part', transform: `translate(${left} ${tops[si]})`, role: role.group, 'aria-label': s.title ?? label }, parent)
			if (s.title) {
				const t = svgEl('text', { class: 'oxidian-picker-title', x: 2, y: -6, 'aria-hidden': 'true' }, group)
				t.textContent = s.title
			}
			s.backdrop?.(svgEl('g', { class: 'oxidian-picker-backdrop' }, group), widths[si], rowsOf(s) * s.cell.h)
			// (Untitled sections by their place among the untitled ones: titled sections added in front don't move them.)
			const keyOf = (value: unknown) => `${s.title ?? `#${parts.slice(0, si).filter((x) => !x.title).length}`}:${String(value)}`
			s.options.forEach((option, i) => {
				const cx = (i % s.columns) * s.cell.w
				const cy = Math.floor(i / s.columns) * s.cell.h
				const on = s.isOn(option.value)
				const key = keyOf(option.value)
				const attrs: Record<string, string | number> = { class: on ? 'oxidian-picker-cell is-on' : 'oxidian-picker-cell', transform: `translate(${cx} ${cy})`, role: role.cell, [role.state]: String(on), 'aria-label': option.label, tabindex: -1 }
				if (option.action) {
					attrs.role = 'button'
					delete attrs[role.state]
				}
				if (s.tabs) attrs.id = tabId(si, i)
				if (s.tabs && parts[si + 1]) attrs['aria-controls'] = panelId(si + 1)
				if (s.disabled) attrs['aria-disabled'] = 'true'
				if (option.remove) attrs['aria-keyshortcuts'] = 'Delete'
				const cell = svgEl('g', attrs, group)
				// The whole cell is the target, so the picture has no gaps.
				svgEl('rect', { class: 'oxidian-picker-hit', width: s.cell.w, height: s.cell.h, rx: 4 }, cell)
				option.draw(svgEl('g', { class: 'oxidian-picker-glyph' }, cell), s.cell.w, s.cell.h)
				const choose = () => {
					if (s.disabled) return
					s.pick(option.value)
					draw(key)
				}
				cell.addEventListener('click', (e) => {
					e.preventDefault()
					e.stopPropagation()
					choose()
				})
				const remove = option.remove && removing(cell, option.remove, s.cell.w, () => draw(keyOf((s.options[i + 1] ?? s.options[i - 1])?.value)))
				cells.push({ el: cell, key, x: left + cx + s.cell.w / 2, y: tops[si] + cy + s.cell.h / 2, choose, remove })
			})
		})
		const target = cells.find((c) => c.key === focusKey) ?? cells.find((c) => c.el.classList.contains('is-on')) ?? cells[0]
		target?.el.setAttribute('tabindex', '0')
		if (focusKey !== null && hadFocus) target?.el.focus()
	}
	// (A menu item's own title and icon, in whose place the picture goes.)
	host.replaceChildren()
	draw(null)
	if (below) host.append(below.el)

	const focusedCell = () => cells.find((c) => c.el === host.ownerDocument.activeElement)
	/** The nearest part in a direction (the picture's parts aren't all in one grid). */
	const nearest = (from: DrawnCell, dx: number, dy: number) => {
		let best: DrawnCell | null = null
		let bestScore = Infinity
		for (const c of cells) {
			const ox = c.x - from.x
			const oy = c.y - from.y
			const along = ox * dx + oy * dy
			if (along <= 1) continue
			const score = along + Math.abs(dx ? oy : ox) * 3
			if (score < bestScore) {
				bestScore = score
				best = c
			}
		}
		return best
	}
	const onKey = (e: KeyboardEvent): boolean => {
		const at = focusedCell()
		if (e.key === 'Enter' || e.key === ' ') {
			at?.choose()
			// Taken even with no part focused: the key mustn't go on to the drawing (Enter edits text there).
			return true
		}
		if (e.key === 'Delete' || e.key === 'Backspace') {
			// (Only on a part that can go: anywhere else the key is left alone.)
			at?.remove?.()
			return !!at?.remove
		}
		const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
		if (!dir) return false
		// The first arrow puts the focus on the current choice.
		const start = at ?? cells.find((c) => c.el.getAttribute('tabindex') === '0') ?? cells[0]
		const next = at ? nearest(at, dir[0], dir[1]) : start
		if (!next) {
			if (e.key === 'ArrowDown') below?.input.focus()
			return true
		}
		for (const c of cells) c.el.setAttribute('tabindex', c === next ? '0' : '-1')
		next.el.focus()
		return true
	}
	host.addEventListener('keydown', (e) => {
		if (e.target === below?.input) return
		if (onKey(e)) {
			e.preventDefault()
			e.stopPropagation()
		}
	})
	return { onKey, focusCurrent: () => cells.find((c) => c.el.getAttribute('tabindex') === '0')?.el.focus(), hideTooltip: tooltips.hide }
}

/**
 * Makes a drawn cell removable (`PickerOption.remove`): a small × in its top right corner (CSS shows it on
 * hover and focus, and always on phones) takes it away.
 *
 * @param w - The cell's width, in picker units (the × sits in its corner).
 * @param redraw - Draws the picture again, the focus on the part beside the one taken away.
 * @returns What Delete and Backspace run on the cell: the same.
 */
function removing(cell: SVGGElement, remove: () => void, w: number, redraw: () => void): () => void {
	const run = () => {
		remove()
		redraw()
	}
	const badge = svgEl('g', { class: 'oxidian-picker-remove', 'aria-hidden': 'true' }, cell)
	svgEl('circle', { cx: w - 6, cy: 6, r: 5.5 }, badge)
	svgEl('path', { d: `M${w - 8.25},3.75 L${w - 3.75},8.25 M${w - 3.75},3.75 L${w - 8.25},8.25` }, badge)
	badge.addEventListener('click', (e) => {
		e.preventDefault()
		// (Before the cell's own click, which would pick it.)
		e.stopPropagation()
		run()
	})
	return run
}

/** Three lines of "text", as an alignment places them in a `w` × `h` box with `inset` room around. */
export function textLines(g: SVGGElement, w: number, h: number, align: 'left' | 'center' | 'right', valign: 'top' | 'middle' | 'bottom' | null, inset = 8) {
	const widths = [Math.min(16, w - 2 * inset), Math.min(10, w - 2 * inset), Math.min(13, w - 2 * inset)]
	const lineGap = 4.5
	const block = lineGap * 2
	const top = valign === 'top' ? inset : valign === 'bottom' ? h - inset - block : (h - block) / 2
	widths.forEach((lw, i) => {
		const x = align === 'left' ? inset : align === 'right' ? w - inset - lw : (w - lw) / 2
		svgEl('line', { x1: x, x2: x + lw, y1: top + i * lineGap, y2: top + i * lineGap }, g)
	})
}

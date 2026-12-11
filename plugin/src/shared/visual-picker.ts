import { Menu } from 'obsidian'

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
	/** Drawn behind the section's options (such as a baseline). */
	backdrop?: (g: SVGGElement, w: number, h: number) => void
}

/** (Keeps a section's own value type while a picker mixes sections of different types.) */
export const section = <T>(s: PickerSection<T>) => s as unknown as PickerSection<unknown>

const titleHeight = 18
const gap = 6
const pad = 4

/**
 * A menu holding one picture of the choices, instead of a list: each part of it is a choice, the chosen one
 * in the accent colour, and a click on any part picks it. The menu stays open after a pick (it's drawn
 * again, so the new choice shows, and sections that depend on it appear); it closes as menus do (Escape, a
 * click elsewhere, or the pointer leaving one opened by hovering). Arrow keys move between the parts,
 * Enter or Space picks. `sections` is asked again for each drawing. (An Obsidian menu only shows with an
 * item, so the picture takes the place of its one item.)
 */
export function pickerMenu(label: string, sections: () => PickerSection<unknown>[]): Menu {
	const menu = new Menu()
	let holder: HTMLElement | undefined
	menu.addItem((item) => {
		holder = (item as unknown as { dom?: HTMLElement }).dom
		item.setTitle(label)
	})
	if (!holder) {
		// (Not the menu this was written for: a plain list.)
		const fallback = new Menu()
		for (const s of sections()) for (const o of s.options) fallback.addItem((i) => i.setTitle(s.title ? `${s.title}: ${o.label}` : o.label).setChecked(s.isOn(o.value)).onClick(() => s.pick(o.value)))
		return fallback
	}
	const host = holder
	host.empty()
	host.className = 'oxidian-picker-holder'
	// A click on the picture between its parts isn't a click on the menu's item (which would close it).
	host.addEventListener('click', (e) => e.stopPropagation())
	host.addEventListener('mousedown', (e) => e.preventDefault())

	const doc = host.ownerDocument
	const opener = doc.activeElement instanceof HTMLElement ? doc.activeElement : null
	const scale = doc.body.hasClass('is-mobile') ? 1.5 : 1
	let cells: { el: SVGGElement; key: string; x: number; y: number; choose: () => void }[] = []

	const draw = (focusKey: string | null) => {
		// (Kept in the picture only if it was there: a mouse pick leaves keys with the drawing.)
		const hadFocus = host.contains(doc.activeElement)
		host.empty()
		const parts = sections()
		const widths = parts.map((s) => s.columns * s.cell.w)
		const width = Math.max(...widths) + pad * 2
		let height = pad
		const tops = parts.map((s) => {
			const top = height + (s.title ? titleHeight : 0)
			height = top + Math.ceil(s.options.length / s.columns) * s.cell.h + gap
			return top
		})
		height += pad - gap
		const svg = svgEl('svg', { class: 'oxidian-picker', width: width * scale, height: height * scale, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label }, host)
		cells = []
		parts.forEach((s, si) => {
			const left = pad + (width - pad * 2 - widths[si]) / 2
			const rows = Math.ceil(s.options.length / s.columns)
			const group = svgEl('g', { transform: `translate(${left} ${tops[si]})`, role: s.toggle ? 'group' : 'radiogroup', 'aria-label': s.title ?? label }, svg)
			if (s.title) {
				const t = svgEl('text', { class: 'oxidian-picker-title', x: 2, y: -6, 'aria-hidden': 'true' }, group)
				t.textContent = s.title
			}
			s.backdrop?.(svgEl('g', { class: 'oxidian-picker-backdrop' }, group), widths[si], rows * s.cell.h)
			s.options.forEach((option, i) => {
				const cx = (i % s.columns) * s.cell.w
				const cy = Math.floor(i / s.columns) * s.cell.h
				const on = s.isOn(option.value)
				// (Untitled sections by their place among the untitled ones: titled sections added in front don't move them.)
				const key = `${s.title ?? `#${parts.slice(0, si).filter((x) => !x.title).length}`}:${String(option.value)}`
				const cell = svgEl('g', { class: on ? 'oxidian-picker-cell is-on' : 'oxidian-picker-cell', transform: `translate(${cx} ${cy})`, role: s.toggle ? 'checkbox' : 'radio', 'aria-checked': String(on), 'aria-label': option.label, tabindex: -1 }, group)
				// The whole cell is the target, so the picture has no gaps.
				svgEl('rect', { class: 'oxidian-picker-hit', width: s.cell.w, height: s.cell.h, rx: 4 }, cell)
				option.draw(svgEl('g', { class: 'oxidian-picker-glyph' }, cell), s.cell.w, s.cell.h)
				const choose = () => {
					s.pick(option.value)
					draw(key)
				}
				cell.addEventListener('click', (e) => {
					e.preventDefault()
					e.stopPropagation()
					choose()
				})
				cells.push({ el: cell, key, x: left + cx + s.cell.w / 2, y: tops[si] + cy + s.cell.h / 2, choose })
			})
		})
		const target = cells.find((c) => c.key === focusKey) ?? cells.find((c) => c.el.classList.contains('is-on')) ?? cells[0]
		target?.el.setAttribute('tabindex', '0')
		if (focusKey !== null && hadFocus) target?.el.focus()
	}
	draw(null)

	const focusedCell = () => cells.find((c) => c.el === doc.activeElement)
	/** The nearest part in a direction (the picture's parts aren't all in one grid). */
	const nearest = (from: (typeof cells)[number], dx: number, dy: number) => {
		let best: (typeof cells)[number] | null = null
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
	/** Handles a key for the picture; true when it did. */
	const onKey = (e: KeyboardEvent): boolean => {
		const at = focusedCell()
		if (e.key === 'Enter' || e.key === ' ') {
			at?.choose()
			// Taken even with no part focused: the key mustn't go on to the drawing (Enter edits text there).
			return true
		}
		const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
		if (!dir) return false
		// The first arrow puts the focus on the current choice.
		const start = at ?? cells.find((c) => c.el.getAttribute('tabindex') === '0') ?? cells[0]
		const next = at ? nearest(at, dir[0], dir[1]) : start
		if (!next) return true
		for (const c of cells) c.el.setAttribute('tabindex', c === next ? '0' : '-1')
		next.el.focus()
		return true
	}
	host.addEventListener('keydown', (e) => {
		if (onKey(e)) {
			e.preventDefault()
			e.stopPropagation()
		}
	})
	// Obsidian's keymap sees keys first, and a menu's own scope takes arrows and Enter: the picture's go there,
	// ahead of the menu's own handlers (which would move through its items instead).
	const scope = (menu as unknown as { scope?: { keys?: unknown[]; register?(mods: string[], key: string, fn: (e: KeyboardEvent) => boolean | void): unknown } }).scope
	for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', ' ']) {
		const handler = scope?.register?.([], key, (e) => (onKey(e) ? false : undefined))
		const keys = scope?.keys
		if (handler && keys && keys[keys.length - 1] === handler) keys.unshift(keys.pop())
	}
	// Opened from the keyboard: the current choice takes the focus (not when opened by hovering, which
	// leaves the menu no keys).
	if (opener?.matches('.oxidian-format-item:focus-visible')) {
		requestAnimationFrame(() => {
			if (scope?.keys?.length === 0) return
			cells.find((c) => c.el.getAttribute('tabindex') === '0')?.el.focus()
		})
	}
	// Closed: the focus goes back where it was (a drawing in a note loses its keys when focus leaves it).
	// (A menu is unloaded when it hides; its \`onHide\` holds one callback, which the style bar uses.)
	menu.register(() => {
		const active = doc.activeElement
		if (opener?.isConnected && (!active || active === doc.body || host.contains(active))) opener.focus({ preventScroll: true })
	})
	return menu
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

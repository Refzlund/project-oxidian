/*
	──────────────────────────────
	   A number typed in a menu
	──────────────────────────────
	The field under a picker's ready-made choices (`visual-picker.ts` `pickerMenu`) for any other number: a text's
	size, a line's width. Enter sets it and closes the menu, leaving the field sets it, Escape puts it back, and the
	up and down arrows go a step at a time.

	→ KEY: a number typed is set on what was selected as it was typed. So a press anywhere else sets it at once, on
	  the way down (`pointerdown`, capturing): the canvas would select something else first, and the field's own
	  `blur` comes after that.
	→ NOTE: a text field, not `type="number"`: that takes no decimal comma in some languages, and its value reads as
	  empty while it doesn't parse.
*/

/** What numbers a field takes, and how it goes from one to the next. */
export interface NumberRange {
	min: number
	max: number
	/** What the up and down arrows add or take away. */
	step: number
}

/** A number field, as a picker shows it. */
export interface NumberFieldSpec extends NumberRange {
	/** Shown before the field, and read out: "Size". */
	label: string
	/** The number now; undefined while what's selected doesn't agree on one ("Mixed" shows instead). */
	value: () => number | undefined
	/** Whether the number now is one the choices above don't have: the field is then what's chosen, and drawn so. */
	isOn: () => boolean
	/**
	 * Sets it: called only with a number in the range, and only when it was changed.
	 * @param again - the field already set one since it got the focus: all of a visit is one change to undo, however
	 *   often an arrow was pressed
	 */
	set: (value: number, again: boolean) => void
}

/** The field in its menu. */
export interface NumberField {
	el: HTMLElement
	input: HTMLInputElement
	/** Shows the number now again (a choice was picked), unless one is being typed. */
	refresh: () => void
	/** Sets what's typed, if it changed: the menu is closing. */
	commit: () => void
}

/**
 * The number typed: with a decimal point or comma, spaces and a unit after it ignored, held to the range and rounded
 * to two decimals.
 * @returns null for what isn't a size (the field then shows the old one again): no number, none above 0, or one that
 *   reads as thousands (`1,000`, `1.000`), which is 1000 to some and 1 to others
 * @example readNumber('10,5 pt', { min: 1, max: 400, step: 1 }) // 10.5
 */
export function readNumber(text: string, { min, max }: NumberRange): number | null {
	const match = /^\s*([+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+))\s*(?:pt|px)?\s*$/i.exec(text)
	if (!match || /^\+?[1-9]\d{0,2}[.,]\d{3}$/.test(match[1])) return null
	const value = Number(match[1].replace(',', '.'))
	if (value <= 0) return null
	return Math.min(max, Math.max(min, Math.round(value * 100) / 100))
}

/** A step up or down from a number: to the next whole step, so 10.3 goes to 11 and not 11.3. */
export function stepped(value: number, direction: 1 | -1, { min, max, step }: NumberRange): number {
	const steps = value / step
	// (A hair's room, so a decimal step's own rounding error isn't taken for being between two steps.)
	const next = direction > 0 ? Math.floor(steps + 1e-6) + 1 : Math.ceil(steps - 1e-6) - 1
	return Math.min(max, Math.max(min, Math.round(next * step * 100) / 100))
}

/** A number as the field shows it: no more decimals than it has. */
const shown = (value: number | undefined) => (value === undefined ? '' : String(Math.round(value * 100) / 100))

/**
 * Makes the field.
 * @param close - closes the menu it's in (after Enter or Escape)
 */
export function numberField(doc: Document, spec: NumberFieldSpec, close: () => void): NumberField {
	const el = doc.createElement('label')
	el.className = 'oxidian-picker-field'
	const name = doc.createElement('span')
	name.textContent = spec.label
	const input = doc.createElement('input')
	input.type = 'text'
	input.inputMode = 'decimal'
	input.autocomplete = 'off'
	input.setAttribute('role', 'spinbutton')
	input.setAttribute('aria-label', spec.label)
	input.setAttribute('aria-valuemin', String(spec.min))
	input.setAttribute('aria-valuemax', String(spec.max))
	el.append(name, input)

	let dirty = false
	/** Whether it set a number since it got the focus (`set`'s `again`). */
	let set = false
	const show = () => {
		const value = spec.value()
		dirty = false
		input.value = shown(value)
		input.placeholder = value === undefined ? 'Mixed' : ''
		if (value === undefined) input.removeAttribute('aria-valuenow')
		else input.setAttribute('aria-valuenow', shown(value))
		el.classList.toggle('is-on', spec.isOn())
	}
	const commit = () => {
		if (!dirty) return
		const value = readNumber(input.value, spec)
		if (value !== null && value !== spec.value()) {
			spec.set(value, set)
			set = true
		}
		show()
	}
	const step = (direction: 1 | -1) => {
		// (From the number now, unless one is being typed: someone else may have changed it since the field showed it.)
		const from = (dirty ? readNumber(input.value, spec) : null) ?? spec.value()
		if (from === undefined) return
		input.value = shown(stepped(from, direction, spec))
		dirty = true
		commit()
		input.select()
	}

	// (A menu keeps the focus where it was, preventing what a press does, and closes on a click: not here, where the
	// press is to type.)
	for (const type of ['mousedown', 'click'] as const) el.addEventListener(type, (e) => e.stopPropagation())
	input.addEventListener('input', () => (dirty = true))
	input.addEventListener('blur', commit)
	input.addEventListener('keydown', (e) => {
		// (Its keys are its own: not the picture's arrows, nor the drawing's shortcuts.)
		e.stopPropagation()
		// (An Enter or an arrow that ends composing a character isn't the field's.)
		if (e.isComposing) return
		if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
			e.preventDefault()
			step(e.key === 'ArrowUp' ? 1 : -1)
		} else if (e.key === 'Enter' || e.key === 'Escape') {
			e.preventDefault()
			if (e.key === 'Enter') commit()
			else show()
			close()
		}
	})
	input.addEventListener('focus', () => {
		set = false
		input.select()
		const win = input.ownerDocument.defaultView
		const onPress = (e: Event) => {
			if (e.target !== input) commit()
		}
		win?.addEventListener('pointerdown', onPress, true)
		input.addEventListener('blur', () => win?.removeEventListener('pointerdown', onPress, true), { once: true })
	})
	show()
	return { el, input, refresh: () => void (dirty || show()), commit }
}

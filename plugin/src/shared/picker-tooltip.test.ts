import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import type { Menu, TooltipOptions } from 'obsidian'

/*
	A picker's part names (`pickerTooltips`), as a picture drawn by `drawPicture` shows them, against a
	model of Obsidian's own tooltip (`obsidianTooltip`), in a page of its own.
*/

/** A tooltip Obsidian shows: the element it points at, what it says, and its own element in the page. */
interface Shown {
	target: HTMLElement
	text: string
	el: HTMLElement
}

/**
 * Obsidian's tooltip as the picker meets it, after its code in app.js (1.15.1). `displayTooltip` shows at
 * once, or after its delay when no tooltip is showing; it shows nothing for an element no longer in the
 * page. On the body, for a mouse only: the pointer arriving at any `[aria-label]` cancels a tooltip waiting
 * to show and then shows that element's own (throwing on an SVG element, unless `--no-tooltip` is set);
 * leaving one hides the tooltip after 100 ms. A pointer-up hides it at once. Time passes with `elapse`.
 *
 * → NOTE: Obsidian still counts a tooltip as shown when its element was taken away by someone else (as
 *   the picker's `hide` does), until it hides it itself; so does this.
 */
const obsidianTooltip = {
	shown: null as Shown | null,
	/** The tooltip waiting for its delay. */
	waiting: null as (() => void) | null,
	/** The hiding waiting 100 ms after the pointer left a labelled element. */
	hiding: null as (() => void) | null,
	/** Every `displayTooltip` call. */
	calls: [] as { target: HTMLElement; text: string; options: TooltipOptions }[],
	/** What Obsidian's automatic tooltip threw. */
	errors: [] as string[],

	display(target: HTMLElement, text: string, options: TooltipOptions = {}) {
		obsidianTooltip.calls.push({ target, text, options })
		const show = () => {
			if (!target.isConnected) return
			obsidianTooltip.hiding = null
			let shown = obsidianTooltip.shown
			if (shown?.target !== target) {
				obsidianTooltip.hide()
				const el = target.ownerDocument.createElement('div')
				el.className = 'tooltip'
				shown = obsidianTooltip.shown = { target, text, el }
			}
			shown.text = text
			shown.el.textContent = text
			shown.el.classList.add(...(options.classes ?? []))
			if (!shown.el.isConnected) target.ownerDocument.body.append(shown.el)
		}
		if ((options.delay ?? 0) > 0 && !obsidianTooltip.shown) obsidianTooltip.waiting = show
		else show()
	},
	hide() {
		obsidianTooltip.waiting = null
		obsidianTooltip.hiding = null
		obsidianTooltip.shown?.el.remove()
		obsidianTooltip.shown = null
	},
	/** Lets Obsidian's timers run: the hiding (100 ms), then the waiting tooltip (1000 ms). */
	elapse() {
		const { hiding, waiting } = obsidianTooltip
		obsidianTooltip.hiding = obsidianTooltip.waiting = null
		hiding?.()
		waiting?.()
	},
	/** Puts the body's own pointer handlers on `doc`. */
	listen(doc: Document) {
		/** The labelled element an event is for, unless the pointer only moved inside it. */
		const labelled = (e: PointerEvent) => {
			const el = (e.target as Element).closest('[aria-label]')
			const related = e.relatedTarget as Node | null
			return e.pointerType === 'mouse' && el && !(related && el.contains(related)) ? el : null
		}
		doc.body.addEventListener('pointerover', (e) => {
			const el = labelled(e)
			if (!el) return
			obsidianTooltip.waiting = null
			let off = false
			for (let at: Element | null = el; at && !off; at = at.parentElement) off = (at as HTMLElement).style?.getPropertyValue('--no-tooltip') === 'true'
			if (!off && el.namespaceURI !== 'http://www.w3.org/1999/xhtml') obsidianTooltip.errors.push('isShown is not a function')
		})
		doc.body.addEventListener('pointerout', (e) => {
			if (!labelled(e)) return
			obsidianTooltip.waiting = null
			obsidianTooltip.hiding = () => obsidianTooltip.hide()
		})
		doc.body.addEventListener('pointerup', () => obsidianTooltip.hide())
	}
}

/** Obsidian's `Menu`, as far as `pickerMenu` uses it: one item with an element, and callbacks run on hiding. */
class MenuStandIn {
	dom: HTMLElement | null = null
	#unload: (() => void)[] = []
	addItem(make: (item: unknown) => void) {
		const dom = document.createElement('div')
		this.dom = dom
		make({ dom, setTitle: () => {} })
		return this
	}
	register(fn: () => void) {
		this.#unload.push(fn)
	}
	hide() {
		for (const fn of this.#unload) fn()
		this.dom?.remove()
	}
}

// (Bun shares module stand-ins between test files: every other name keeps the value it had.)
const standIns = { ...(await import('obsidian')) }
mock.module('obsidian', () => ({ ...standIns, displayTooltip: obsidianTooltip.display, Menu: MenuStandIn }))
afterAll(() => {
	mock.module('obsidian', () => standIns)
})
const { drawPicture, pickerMenu, section } = await import('./visual-picker')

let window: Window
const realDocument = globalThis.document
/** Obsidian's `activeDocument` global (declared with `let`, so not a property of `globalThis` to the types). */
const page = globalThis as unknown as { activeDocument?: Document }
const realActiveDocument = page.activeDocument
beforeEach(() => {
	window = new Window()
	// (`svgEl` makes its elements with the global document.)
	globalThis.document = window.document as unknown as Document
	// (Obsidian's: the document of the window with the focus.)
	page.activeDocument = document
	obsidianTooltip.listen(document)
	obsidianTooltip.hide()
	obsidianTooltip.calls = []
	obsidianTooltip.errors = []
})
afterEach(() => {
	globalThis.document = realDocument
	page.activeDocument = realActiveDocument
})

/** A holder in the page, as the menu item is. */
function holder(): HTMLElement {
	const host = document.createElement('div')
	document.body.append(host)
	return host
}

/** A picture of letters, each named by its capital ("A"), drawn into a new holder. */
function picture(values: string[], extra: { disabled?: boolean; removable?: boolean } = {}) {
	const host = holder()
	const drawn = drawPicture(host, 'Fill', () => [
		section<string>({
			columns: 6,
			cell: { w: 30, h: 30 },
			options: values.map((value) => ({ value, label: value.toUpperCase(), draw: (g) => void g.append(document.createElementNS('http://www.w3.org/2000/svg', 'path')), remove: extra.removable ? () => {} : undefined })),
			isOn: () => false,
			pick: () => {},
			disabled: extra.disabled
		})
	])
	return { host, drawn }
}

/** A picker menu of one choice, "A", as `pickerMenu` builds it (its holder not yet in a page). */
const fillMenu = () =>
	pickerMenu('Fill', () => [section<string>({ columns: 6, cell: { w: 30, h: 30 }, options: [{ value: 'a', label: 'A', draw: () => {} }], isOn: () => false, pick: () => {} })]) as unknown as Menu & MenuStandIn

/** A drawn part by its label. */
const cellOf = (host: HTMLElement, label: string) => host.querySelector(`[aria-label="${label}"]`) as unknown as SVGGElement & HTMLElement
/** The box filling a part, where the pointer is when it's on the part. */
const hitOf = (host: HTMLElement, label: string) => cellOf(host, label).querySelector('.oxidian-picker-hit')!
/** The pointer moving from `from` onto `to` (`pointerout` on the one, `pointerover` on the other), as a mouse unless said. */
function move(from: Element | null, to: Element | null, pointerType = 'mouse') {
	const init = { bubbles: true, cancelable: true, pointerId: 1, pointerType }
	from?.dispatchEvent(new window.PointerEvent('pointerout', { ...init, relatedTarget: to as never }) as unknown as Event)
	to?.dispatchEvent(new window.PointerEvent('pointerover', { ...init, relatedTarget: from as never }) as unknown as Event)
}
/** Lets the page's own timers run (after one event), then Obsidian's. */
async function settle() {
	await new Promise((resolve) => setTimeout(resolve, 1))
	obsidianTooltip.elapse()
}
/** What the tooltip in the page (or in `doc`) says, if one shows. */
const tooltip = (doc: Document = document) => doc.body.querySelector('.tooltip')?.textContent ?? null
/** Another window (a pop-out), its tooltip handled as the main one's: Obsidian listens on each window's body. */
function popout(): Document {
	const doc = new Window().document as unknown as Document
	obsidianTooltip.listen(doc)
	return doc
}
/** A key pressed where `doc`'s focus is. */
const press = (key: string, doc: Document = document) => doc.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event)
const click = (el: Element) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)

describe('a picker’s part names', () => {
	// Mutant killed: `--no-tooltip` not set (Obsidian's own tooltip throws "isShown is not a function" on the
	// SVG part, the reported bug).
	test('the picture turns off Obsidian’s own tooltip, which throws on its SVG parts', async () => {
		const { host } = picture(['a'])
		expect(window.getComputedStyle(host.querySelector('svg') as never).getPropertyValue('--no-tooltip')).toBe('true')
		move(null, hitOf(host, 'A'))
		await settle()
		expect(obsidianTooltip.errors).toEqual([])
	})

	// Mutants killed: no tooltip; asked for at once in the `pointerover` (Obsidian's own handler, run after,
	// cancels it); without Obsidian's delay; not marked as the picker's; pointed at an element that isn't an
	// HTML one, or that screen readers or the pointer meet; asked for again on moving inside the part, or
	// hidden by it.
	test('resting on a part shows its name in Obsidian’s tooltip, after its delay', async () => {
		const { host } = picture(['a', 'b'])
		const a = hitOf(host, 'A')
		move(null, a)
		expect(tooltip()).toBeNull()
		await settle()
		expect(tooltip()).toBe('A')
		const [call] = obsidianTooltip.calls
		expect(call.options).toEqual({ delay: 1000, classes: ['oxidian-picker-tooltip'] })
		expect([call.target.tagName, host.contains(call.target), call.target.getAttribute('aria-hidden'), call.target.style.pointerEvents, call.target.style.position]).toEqual(['DIV', true, 'true', 'none', 'absolute'])

		move(a, cellOf(host, 'A').querySelector('.oxidian-picker-glyph path'))
		await settle()
		expect([tooltip(), obsidianTooltip.calls.length]).toEqual(['A', 1])
	})

	// Mutant killed: the stand-in not laid over the part (the tooltip would point at the picture's corner).
	test('the tooltip points at an element laid over the part', async () => {
		const { host } = picture(['a'])
		const box = (left: number, top: number, width: number, height: number) => () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect
		host.getBoundingClientRect = box(100, 50, 200, 80)
		Object.defineProperties(host, { clientLeft: { value: 2 }, clientTop: { value: 3 }, scrollTop: { value: 10 } })
		cellOf(host, 'A').getBoundingClientRect = box(130, 80, 30, 30)
		move(null, hitOf(host, 'A'))
		await settle()
		const { style } = obsidianTooltip.calls[0].target
		// The part's box from the host's padding box (inside its border), as far down as it's scrolled.
		expect([style.left, style.top, style.width, style.height]).toEqual(['28px', '37px', '30px', '30px'])
	})

	// Mutant killed: hiding taking away every tooltip in the page, not just the picker's.
	test('hiding the name leaves other tooltips alone', async () => {
		const { host } = picture(['a'])
		const theirs = document.createElement('div')
		theirs.className = 'tooltip'
		theirs.textContent = 'Theirs'
		document.body.append(theirs)
		move(null, hitOf(host, 'A'))
		await settle()
		move(hitOf(host, 'A'), host.querySelector('svg'))
		// (By text: a failing \`toEqual\` over elements has bun diff whole happy-dom pages, which never ends.)
		expect([...document.body.querySelectorAll('.tooltip')].map((el) => el.textContent)).toEqual(['Theirs'])
	})

	// Mutant killed: the name left showing when the pointer leaves the part (Obsidian's own hiding comes
	// 100 ms later, and for a mouse only).
	test('leaving a part hides its name', async () => {
		const { host } = picture(['a'])
		move(null, hitOf(host, 'A'))
		await settle()
		move(hitOf(host, 'A'), host.querySelector('svg'))
		expect(tooltip()).toBeNull()
	})

	// Mutants killed: drawing again leaving the name showing (a pick from the keyboard, or one with no
	// pointer-up); a hover just begun still showing its name after the part was drawn again.
	test('drawing the picture again hides the name, and one about to show', async () => {
		const { host } = picture(['a', 'b'])
		move(null, hitOf(host, 'A'))
		await settle()
		click(cellOf(host, 'A'))
		expect(tooltip()).toBeNull()

		move(null, hitOf(host, 'B'))
		click(cellOf(host, 'B'))
		await settle()
		expect(tooltip()).toBeNull()
	})

	// Mutant killed: the menu closing (by Escape: no pointer event) leaving the name floating.
	test('the menu closing hides the name', async () => {
		const menu = fillMenu()
		const host = menu.dom!
		document.body.append(host)
		move(null, hitOf(host, 'A'))
		await settle()
		expect(tooltip()).toBe('A')
		menu.hide()
		expect(tooltip()).toBeNull()
	})

	// Mutant killed: hiding looking for the tooltip in the main window's page, where the picture was drawn,
	// after its menu moved into a pop-out window (where Obsidian shows the tooltip).
	test('in a pop-out window, hiding finds the name there', async () => {
		const { host, drawn } = picture(['a'])
		const doc = popout()
		doc.body.append(host)
		move(null, hitOf(host, 'A'))
		await settle()
		expect(tooltip(doc)).toBe('A')
		drawn.hideTooltip()
		expect(tooltip(doc)).toBeNull()
	})

	// Mutants killed: the arrow keys and a pick reading the main window's focus once the picture is in a
	// pop-out window (an arrow would start again from the current choice; a pick would drop the focus).
	test('in a pop-out window, the keys follow the focus there', () => {
		const { host } = picture(['a', 'b'])
		const doc = popout()
		doc.body.append(host)
		cellOf(host, 'A').focus()
		press('ArrowRight', doc)
		expect(doc.activeElement?.getAttribute('aria-label')).toBe('B')
		press('Enter', doc)
		expect(doc.activeElement?.getAttribute('aria-label')).toBe('B')
	})

	// Mutant killed: the menu's opener looked for in the main window when the menu was opened from a pop-out
	// one, so closing it leaves the focus nowhere.
	test('a menu opened from a pop-out window gives the focus back to its opener there', () => {
		const doc = popout()
		const opener = doc.createElement('button')
		doc.body.append(opener)
		opener.focus()
		page.activeDocument = doc
		const menu = fillMenu()
		doc.body.append(menu.dom!)
		cellOf(menu.dom!, 'A').focus()
		menu.hide()
		expect(doc.activeElement === opener).toBe(true)
	})

	// Mutant killed: the closing menu reading the main window's focus (always nowhere there), and so taking
	// the focus back from where it went in the pop-out window.
	test('a menu closing in a pop-out window leaves the focus where it went', () => {
		const doc = popout()
		const opener = doc.createElement('button')
		const elsewhere = doc.createElement('input')
		doc.body.append(opener, elsewhere)
		opener.focus()
		page.activeDocument = doc
		const menu = fillMenu()
		doc.body.append(menu.dom!)
		elsewhere.focus()
		menu.hide()
		expect(doc.activeElement === elsewhere).toBe(true)
	})

	// Mutants killed: a tap showing a name, which no hover would take away on a phone; a pen's, which Obsidian
	// doesn't name either (and doesn't hide when it leaves).
	test('a finger or a pen shows no name', async () => {
		const { host } = picture(['a'])
		for (const pointerType of ['touch', 'pen']) {
			move(null, hitOf(host, 'A'), pointerType)
			await settle()
			expect([pointerType, tooltip(), obsidianTooltip.calls.length]).toEqual([pointerType, null, 0])
		}
	})

	// Mutant killed: the × not a part of its own (it would go on saying the colour's name).
	test('a removable colour’s × is named “Remove”', async () => {
		const { host } = picture(['a'], { removable: true })
		const remove = cellOf(host, 'A').querySelector('.oxidian-picker-remove circle')!
		move(hitOf(host, 'A'), remove)
		await settle()
		expect(tooltip()).toBe('Remove')
		move(remove, hitOf(host, 'A'))
		await settle()
		expect(tooltip()).toBe('A')
	})

	// Mutant killed: a disabled part's options left unnamed (the part's title says why it's disabled).
	test('a disabled part’s options are named too', async () => {
		const { host } = picture(['a'], { disabled: true })
		move(null, hitOf(host, 'A'))
		await settle()
		expect(tooltip()).toBe('A')
	})

	// Mutants killed: the keyboard focus showing no name (or only after a delay); a new stand-in each time,
	// leaving the last one behind; the name left showing when the focus leaves the picture.
	test('the keyboard focus shows its part’s name at once, until it leaves the picture', () => {
		const { host } = picture(['a', 'b', 'c'])
		cellOf(host, 'A').focus()
		expect(tooltip()).toBe('A')
		press('ArrowRight')
		expect(tooltip()).toBe('B')
		press('ArrowRight')
		expect(tooltip()).toBe('C')
		expect(host.querySelectorAll('.oxidian-picker-tooltip-anchor')).toHaveLength(1)
		const outside = holder()
		outside.tabIndex = 0
		outside.focus()
		expect(tooltip()).toBeNull()
	})

	// Mutant killed: any focus naming its part, so a tap that focuses one (where nothing prevents it) leaves the
	// name standing on a phone. (happy-dom counts every focus as `:focus-visible`: the browser's answer for a
	// pointer's focus stands in here.)
	test('a focus the browser doesn’t mark as the keyboard’s (a tap, a click) shows no name', () => {
		const { host } = picture(['a'])
		const a = cellOf(host, 'A')
		const matches = a.matches.bind(a)
		;(a as { matches: (selector: string) => boolean }).matches = (selector) => selector !== ':focus-visible' && matches(selector)
		a.focus()
		expect(tooltip()).toBeNull()
	})
})

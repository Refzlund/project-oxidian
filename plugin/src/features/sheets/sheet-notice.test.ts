import { afterAll, describe, expect, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { obsidianStandIns } from '../../testing/obsidian-stand-ins'

/*
	A spreadsheet's notices (`sheet-notice.ts`) on a stand-in for Obsidian 1.15.1's own Notice, copied from its
	bundle (desktop): one container per window in its body, a `.notice` with a `.notice-message`, hidden after
	`duration` (4 s unless given; none for 0) unless hovered, and on ANY click in it. Nothing in it takes the focus.
	The DOM is happy-dom's, kept to this file: no globals are set.
*/

const window = new Window()
const document = window.document as unknown as Document

/** Obsidian 1.15.1's Notice, as its bundle has it, on this file's window. */
class NoticeStandIn {
	/** Every notice made, in order. */
	static made: NoticeStandIn[] = []
	timerId = -1
	autoHide = false
	hovered = false
	hidden = false
	/** What `setAutoHide` was given first: the notice's duration. */
	duration: number
	containerEl: HTMLElement
	messageEl: HTMLElement
	noticeEl: HTMLElement
	constructor(message: string, duration = 4000) {
		let container = document.querySelector('.notice-container') as HTMLElement | null
		if (!container) {
			container = document.createElement('div')
			container.className = 'notice-container'
			document.body.appendChild(container)
		}
		const notice = document.createElement('div')
		notice.className = 'notice'
		container.appendChild(notice)
		this.containerEl = notice
		const text = document.createElement('div')
		text.className = 'notice-message'
		text.textContent = message
		notice.appendChild(text)
		this.messageEl = this.noticeEl = text
		this.duration = duration
		this.setAutoHide(duration)
		notice.addEventListener('click', () => this.hide())
		notice.addEventListener('mouseenter', () => (this.hovered = true))
		notice.addEventListener('mouseleave', () => {
			this.hovered = false
			if (this.autoHide) this.setAutoHide(1000)
		})
		NoticeStandIn.made.push(this)
	}
	setAutoHide(ms: number) {
		if (this.timerId !== -1) {
			window.clearTimeout(this.timerId as never)
			this.timerId = -1
		}
		this.autoHide = ms > 0
		if (this.autoHide) this.timerId = window.setTimeout(() => this.tryHide(), ms) as unknown as number
		return this
	}
	tryHide() {
		if (!this.hovered) this.hide()
	}
	hide() {
		this.hidden = true
		if (this.timerId !== -1) window.clearTimeout(this.timerId as never)
		this.containerEl.remove()
	}
}

mock.module('obsidian', () => ({ ...obsidianStandIns, Notice: NoticeStandIn }))
const { sheetNotice } = await import('./sheet-notice')

// (Their timers ended, and Obsidian's module put back as the preload has it: Bun shares module stand-ins between
// files, and a file run after this one must not show its notices on this window.)
afterAll(() => {
	for (const notice of NoticeStandIn.made) if (!notice.hidden) notice.hide()
	mock.module('obsidian', () => ({ ...obsidianStandIns }))
})

/** About 500 characters over two lines, as a long note typed into a cell. */
const long = `${'a long first line, '.repeat(13)}\n${'and a second one after the break, '.repeat(8)}`
const sentence = `The sheet you were typing in was deleted, so your text wasn't saved: ${long}`

/**
 * @description The clipboard of this file's window, replaced by one that keeps what is written.
 * @returns what was written, in order
 */
function stubClipboard(): string[] {
	const written: string[] = []
	Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void written.push(text) } })
	return written
}

/** A notice offering `long` to copy, shown as the session's host shows it, and its stand-in. */
function offering() {
	sheetNotice(sentence, { copy: long })
	const notice = NoticeStandIn.made.at(-1)!
	const button = notice.containerEl.querySelector('button.oxidian-notice-copy') as HTMLButtonElement
	return { notice, button }
}

/** A click as a mouse makes one: it bubbles, so Obsidian's own click-to-hide on the notice hears it. */
const click = (element: Element) => element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event)

describe('a notice offering text that was not saved', () => {
	test('Copy puts the exact text, whole (about 500 characters, a line break in it), on the clipboard', async () => {
		const written = stubClipboard()
		const { notice, button } = offering()
		// (The premise: long, and over a line break.)
		expect([long.length > 490, long.includes('\n')]).toEqual([true, true])
		click(button)
		await Bun.sleep(0)
		expect([written, button.textContent, notice.hidden]).toEqual([[long], 'Copied', false])
	})

	test('a click on its sentence (selecting it ends in one) does not dismiss it; a click elsewhere in it does', () => {
		const { notice } = offering()
		click(notice.messageEl)
		const afterText = notice.hidden
		click(notice.containerEl)
		expect([afterText, notice.hidden]).toEqual([false, true])
	})

	test('it stays until dismissed: no timer to hide it', () => {
		const { notice } = offering()
		expect([notice.duration, notice.autoHide, notice.timerId]).toEqual([0, false, -1])
	})

	test('its sentence can be selected: the notice carries the class styles.css selects text by', async () => {
		const { notice } = offering()
		const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
		expect([notice.containerEl.classList.contains('oxidian-notice-copyable'), css.includes('.notice.oxidian-notice-copyable .notice-message {\r\n\tuser-select: text;') || css.includes('.notice.oxidian-notice-copyable .notice-message {\n\tuser-select: text;')]).toEqual([true, true])
	})

	test('shown while the grid has the focus, the focus stays there; pressing Copy keeps it there too', () => {
		stubClipboard()
		const grid = document.createElement('div')
		grid.tabIndex = 0
		document.body.appendChild(grid)
		grid.focus()
		const { button } = offering()
		const shown = document.activeElement === grid
		const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }) as unknown as Event
		button.dispatchEvent(press)
		click(button)
		expect([shown, press.defaultPrevented, document.activeElement === grid]).toEqual([true, true, true])
		grid.remove()
	})

	test('it is named Oxidian, as every notice of a spreadsheet is', () => {
		const { notice } = offering()
		expect(notice.messageEl.textContent).toBe(`Oxidian: ${sentence}`)
	})

	test('the clipboard refusing: the button says to select the text below, and the cause goes to the console as an error', async () => {
		const cause = new Error('not allowed')
		Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async () => Promise.reject(cause) } })
		const logged: unknown[][] = []
		const error = console.error
		console.error = (...args: unknown[]) => void logged.push(args)
		try {
			const { notice, button } = offering()
			click(button)
			await Bun.sleep(0)
			expect([button.textContent, notice.hidden, logged]).toEqual(['Couldn\u2019t copy: select the text below', false, [['[Oxidian] Could not copy the text that wasn\u2019t saved:', cause]]])
		} finally {
			console.error = error
		}
	})

	/*
		Obsidian's notices sit fixed at the top, at most 300px wide, and can't scroll (1.15.1's app.css): a text of a few
		thousand characters below the button ran off the window, button and all. The button comes first, and the
		sentence scrolls in its own box. happy-dom lays nothing out, so reach is graded by the button's place and the
		rule that caps the sentence.
	*/
	test('a very long text (about 5,000 characters): Copy comes before it, the sentence scrolls in its own box, Copy copies it whole', async () => {
		const written = stubClipboard()
		const huge = `${'a cell holding a long note, '.repeat(90)}\n${'and more after the break, '.repeat(95)}`
		sheetNotice(`The sheet you were typing in was deleted, so your text wasn't saved: ${huge}`, { copy: huge })
		const notice = NoticeStandIn.made.at(-1)!
		const button = notice.containerEl.querySelector('button.oxidian-notice-copy') as HTMLButtonElement
		const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
		const rule = css.slice(css.indexOf('.notice.oxidian-notice-copyable .notice-message {')).split('}')[0]
		click(button)
		await Bun.sleep(0)
		expect([huge.length > 4900, notice.containerEl.firstElementChild === button, rule.includes('max-height: 40vh;'), rule.includes('overflow-y: auto;'), written]).toEqual([true, true, true, true, [huge]])
	})
})

describe('a notice with no text to offer', () => {
	test('as before: named Oxidian, hidden after the usual 4 s, nothing added', () => {
		sheetNotice('a newer version of Oxidian saved this spreadsheet, so it opens read only here. Update Oxidian to change it.')
		const notice = NoticeStandIn.made.at(-1)!
		expect([notice.messageEl.textContent, notice.duration, notice.autoHide, notice.containerEl.classList.contains('oxidian-notice-copyable'), notice.containerEl.querySelector('button')]).toEqual([
			'Oxidian: a newer version of Oxidian saved this spreadsheet, so it opens read only here. Update Oxidian to change it.',
			4000,
			true,
			false,
			null
		])
	})

	test("one already named Oxidian isn't named twice", () => {
		sheetNotice("Oxidian: your undo wasn't made")
		expect(NoticeStandIn.made.at(-1)!.messageEl.textContent).toBe("Oxidian: your undo wasn't made")
	})

	test('one refreshed takes the place of the last refreshed one, whatever either says; every other notice stays', () => {
		const from = NoticeStandIn.made.length
		const shown = () => NoticeStandIn.made.slice(from).map((notice) => [notice.messageEl.textContent, notice.hidden])
		sheetNotice('something else')
		sheetNotice("your undo wasn't made: rows", { refreshed: true })
		sheetNotice("your undo wasn't made: rows", { refreshed: true })
		expect(shown()).toEqual([['Oxidian: something else', false], ["Oxidian: your undo wasn't made: rows", true], ["Oxidian: your undo wasn't made: rows", false]])
		sheetNotice("your redo wasn't made: columns", { refreshed: true })
		expect(shown().map(([, hidden]) => hidden)).toEqual([false, true, true, false])
		expect(NoticeStandIn.made.at(-1)!.duration).toBe(4000)
	})
})

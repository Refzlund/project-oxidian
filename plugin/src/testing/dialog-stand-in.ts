/*
	──────────────────────────────
	   Obsidian's dialog, in a test
	──────────────────────────────
	Stands in for Obsidian's `Modal`, as far as a question with buttons or a field needs it, for its `Setting`, and for its two quick pickers.
	They need a DOM (`useTestDom`).
*/

/** The dialogs that are open, the newest last. */
export const dialogs: DialogStandIn[] = []

/** Give it to `mock.module('obsidian', …)` as `Modal`. */
export class DialogStandIn {
	title = ''
	readonly modalEl = withCreators(document.createElement('div'))
	readonly contentEl = withCreators(document.createElement('div'))
	readonly scope = { register: () => {} }
	constructor(readonly app?: unknown) {}
	onOpen(): void {}
	onClose(): void {}
	setTitle(title: string): void {
		this.title = title
	}
	open(): void {
		document.body.append(this.contentEl)
		dialogs.push(this)
		this.onOpen()
	}
	close(): void {
		this.contentEl.remove()
		dialogs.splice(dialogs.indexOf(this), 1)
		this.onClose()
	}
	/** Presses one of its buttons. */
	press(label: string): void {
		const button = [...this.contentEl.querySelectorAll('button')].find((b) => b.textContent === label)
		if (!button) throw new Error(`the dialog has no button "${label}"`)
		button.click()
	}
}

/**
 * Obsidian's `SuggestModal`: a field, and Enter in it selects the first suggestion for what is typed.
 * → KEY: as its types say, whatever selects one goes through `selectSuggestion` with its event. That it closes before it says what was chosen
 *   is what the plugin's own pickers go by.
 */
export abstract class SuggestStandIn<T> extends DialogStandIn {
	readonly inputEl = this.contentEl.appendChild(document.createElement('input'))
	placeholder = ''
	constructor(app?: unknown) {
		super(app)
		this.inputEl.addEventListener('keydown', (e) => {
			if (e.key !== 'Enter') return
			e.preventDefault()
			const [first] = this.getSuggestions(this.inputEl.value)
			if (first !== undefined) this.selectSuggestion(first, e)
		})
	}
	open(): void {
		super.open()
		this.inputEl.focus()
	}
	setPlaceholder(placeholder: string): void {
		this.placeholder = placeholder
	}
	selectSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void {
		this.close()
		this.onChooseSuggestion(value, evt)
	}
	abstract getSuggestions(query: string): T[]
	abstract onChooseSuggestion(value: T, evt: MouseEvent | KeyboardEvent): void
}

/** Obsidian's `FuzzySuggestModal`, which here finds whatever holds the words typed. */
export abstract class FuzzyStandIn<T> extends SuggestStandIn<{ item: T }> {
	abstract getItems(): T[]
	abstract getItemText(item: T): string
	abstract onChooseItem(item: T, evt: MouseEvent | KeyboardEvent): void
	getSuggestions(query: string): { item: T }[] {
		return this.getItems()
			.filter((item) => this.getItemText(item).includes(query))
			.map((item) => ({ item }))
	}
	onChooseSuggestion({ item }: { item: T }, evt: MouseEvent | KeyboardEvent): void {
		this.onChooseItem(item, evt)
	}
}

/** A row of a dialog with a field and buttons, as `Setting`: only what is read of them. */
export class SettingStandIn {
	constructor(private readonly el: HTMLElement) {}
	setName(): this {
		return this
	}
	setDesc(): this {
		return this
	}
	addText(use: (text: unknown) => void): this {
		const inputEl = this.el.appendChild(document.createElement('input'))
		const text = {
			inputEl,
			setPlaceholder: () => text,
			setValue: (value: string) => ((inputEl.value = value), text),
			onChange: (changed: (value: string) => void) => (inputEl.addEventListener('input', () => changed(inputEl.value)), text)
		}
		use(text)
		return this
	}
	addButton(use: (button: unknown) => void): this {
		const buttonEl = this.el.appendChild(document.createElement('button'))
		const button = {
			buttonEl,
			setButtonText: (label: string) => ((buttonEl.textContent = label), button),
			setCta: () => button,
			onClick: (run: () => void) => (buttonEl.addEventListener('click', run), button)
		}
		use(button)
		return this
	}
}

/** What Obsidian's `createEl` takes. */
interface Made {
	text?: string
	cls?: string | string[]
	type?: string
	attr?: Record<string, string>
}

/** Obsidian's own ways to make an element in another, and to change it. */
function withCreators(el: HTMLElement): HTMLElement {
	const createEl = (tag: string, { text = '', cls = [], type, attr = {} }: Made = {}) => {
		const made = withCreators(document.createElement(tag))
		made.textContent = text
		made.className = [cls].flat().join(' ')
		for (const [name, value] of Object.entries(type ? { type, ...attr } : attr)) made.setAttribute(name, value)
		el.append(made)
		return made
	}
	return Object.assign(el, {
		createEl,
		createDiv: (options?: Made) => createEl('div', options),
		createSpan: (options?: Made) => createEl('span', options),
		empty: () => el.replaceChildren(),
		setText: (text: string) => void (el.textContent = text),
		addClass: (cls: string) => el.classList.add(cls),
		toggleClass: (cls: string, on: boolean) => void el.classList.toggle(cls, on),
		toggle: (shown: boolean) => void (el.style.display = shown ? '' : 'none')
	})
}

/**
 * Presses Enter on what has the focus, as a browser does: a button is clicked unless something prevents it.
 * @param repeat - the key is held
 * @param more - what else the press is, such as part of a word being composed
 */
export function pressEnter(repeat = false, more: KeyboardEventInit = {}): void {
	const at = document.activeElement as HTMLElement
	if (at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true, ...more })) && at.tagName === 'BUTTON') at.click()
}

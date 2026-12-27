/*
	──────────────────────────────
	   Obsidian's dialog, in a test
	──────────────────────────────
	Stands in for Obsidian's `Modal`, as far as a question with buttons needs it (`confirmChoice`). It needs a DOM (`useTestDom`).
*/

/** The dialogs that are open, the newest last. */
export const dialogs: DialogStandIn[] = []

/** Give it to `mock.module('obsidian', …)` as `Modal`. */
export class DialogStandIn {
	title = ''
	readonly contentEl = withCreators(document.createElement('div'))
	onClose = () => {}
	setTitle(title: string): void {
		this.title = title
	}
	open(): void {
		document.body.append(this.contentEl)
		dialogs.push(this)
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

/** Obsidian's own ways to make an element in another. */
function withCreators(el: HTMLElement): HTMLElement {
	const createEl = (tag: string, { text = '', cls = '' }: { text?: string; cls?: string } = {}) => {
		const made = withCreators(document.createElement(tag))
		made.textContent = text
		made.className = cls
		el.append(made)
		return made
	}
	return Object.assign(el, { createEl, createDiv: (options?: { cls?: string }) => createEl('div', options) })
}

/** Presses Enter on what has the focus, as a browser does: a button is clicked unless something prevents it. `repeat`: the key is held. */
export function pressEnter(repeat = false): void {
	const at = document.activeElement as HTMLElement
	if (at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true })) && at.tagName === 'BUTTON') at.click()
}

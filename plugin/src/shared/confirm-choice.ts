import { Modal, type App } from 'obsidian'

/** What a confirmation asks. */
export interface ConfirmChoice {
	title: string
	/** What will happen, in a sentence or two. */
	message: string
	/** The button that goes ahead. */
	confirm: string
}

/**
 * Asks before something that loses work (an Obsidian modal with Cancel and a warning button).
 * @returns true when the person went ahead; false on Cancel, Escape or closing it
 */
export function confirmChoice(app: App, choice: ConfirmChoice): Promise<boolean> {
	return new Promise((resolve) => {
		let answered = false
		const modal = new Modal(app)
		modal.setTitle(choice.title)
		modal.contentEl.createEl('p', { text: choice.message })
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		const cancel = buttons.createEl('button', { text: 'Cancel' })
		const ok = buttons.createEl('button', { text: choice.confirm, cls: 'mod-warning' })
		cancel.addEventListener('click', () => modal.close())
		ok.addEventListener('click', () => {
			answered = true
			modal.close()
		})
		modal.onClose = () => resolve(answered)
		modal.open()
		ok.focus()
	})
}

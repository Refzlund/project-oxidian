import { Modal, type App } from 'obsidian'
import { ignoreHeldEnter } from './held-enter'
import { holdsWhileOpen } from './held-work'

/** What a confirmation asks. */
export interface ConfirmChoice {
	title: string
	/** What will happen, in a sentence or two. */
	message: string
	/** The button that goes ahead. */
	confirm: string
	/** The button that changes nothing; "Cancel" when missing. For a question about cancelling something, where that could be either. */
	keep?: string
	/** It comes some time after what was pressed: the focus goes to Cancel, as the next Enter may be meant for whatever the person does by now. */
	isLate?: boolean
}

/**
 * Asks before something that loses work (an Obsidian modal with Cancel and a warning button).
 * A held Enter answers nothing.
 * @returns true when the person went ahead; false on Cancel, Escape or closing it
 */
export function confirmChoice(app: App, choice: ConfirmChoice): Promise<boolean> {
	return new Promise((resolve) => {
		let answered = false
		const modal = new Modal(app)
		modal.setTitle(choice.title)
		modal.contentEl.createEl('p', { text: choice.message })
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		const cancel = buttons.createEl('button', { text: choice.keep ?? 'Cancel' })
		const ok = buttons.createEl('button', { text: choice.confirm, cls: 'mod-warning' })
		cancel.addEventListener('click', () => modal.close())
		ok.addEventListener('click', () => {
			answered = true
			modal.close()
		})
		// (The Enter that opened this may still be held down.)
		modal.contentEl.addEventListener('keydown', ignoreHeldEnter)
		modal.onClose = () => resolve(answered)
		holdsWhileOpen(modal, 'a question')
		modal.open()
		;(choice.isLate ? cancel : ok).focus()
	})
}

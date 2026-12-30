/*
	──────────────────────────────
	  "Only this one / … / All"
	──────────────────────────────
	The question every calendar asks before changing a repeating event. Asked
	only here, so a drag in a view and a save in the editor ask it the same way.
*/

import { Modal, type App } from 'obsidian'
import type { EditScope } from '@oxidian/calendar'
import { ignoreHeldEnter } from '../../../shared/held-enter'
import { holdsWhileOpen } from '../../../shared/held-work'

/** The three answers, in the order every calendar lists them. */
const CHOICES: { scope: EditScope; label: string }[] = [
	{ scope: 'one', label: 'Only this one' },
	{ scope: 'following', label: 'This and the following' },
	{ scope: 'all', label: 'All of them' }
]

/** The question as a modal; resolves once with the answer, or null when closed without one. */
class ScopeModal extends Modal {
	#answer: EditScope | null = null

	constructor(
		app: App,
		private readonly eventTitle: string,
		private readonly verb: string,
		private readonly resolve: (scope: EditScope | null) => void
	) {
		super(app)
	}

	onOpen() {
		holdsWhileOpen(this, 'a question about an event')
		this.setTitle(`${this.verb} a repeating event`)
		this.contentEl.createEl('p', { text: `${this.eventTitle || '(No title)'} repeats. Which repetitions should change?` })
		// (The Enter that saved the event may still be held down.)
		this.contentEl.addEventListener('keydown', ignoreHeldEnter)
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
		// Stacked, so all three fit a phone screen.
		buttons.style.flexDirection = 'column'
		buttons.style.alignItems = 'stretch'
		for (const choice of CHOICES) {
			const button = buttons.createEl('button', { text: choice.label, cls: choice.scope === 'one' ? 'mod-cta' : '' })
			button.addEventListener('click', () => {
				this.#answer = choice.scope
				this.close()
			})
		}
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close())
		buttons.querySelector('button')?.focus()
	}

	onClose() {
		this.contentEl.empty()
		this.resolve(this.#answer)
	}
}

/**
 * @description Asks which repetitions a change applies to. A held Enter answers nothing.
 * @param eventTitle - the event's title, shown in the question
 * @param verb - "Change", "Move" or "Delete", for the modal's title
 * @returns the answer, or null when the person cancelled
 */
export function askScope(app: App, eventTitle: string, verb = 'Change'): Promise<EditScope | null> {
	return new Promise((resolve) => new ScopeModal(app, eventTitle, verb, resolve).open())
}

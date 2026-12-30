/*
	──────────────────────────────
	      Picking files for tools
	──────────────────────────────
	Obsidian's quick picker over the vault's PDFs (or pictures), for tools started without a file and for
	*Add file* in merge, and the system's file dialog for pictures from outside the vault.
*/

import { FuzzySuggestModal, Modal, type App, type FuzzyMatch, type TFile } from 'obsidian'
import { isHeldEnter } from '../../../shared/held-enter'
import { holdsWhileOpen } from '../../../shared/held-work'

/** Picture types a PDF can hold (watermark) or a scan can start from. */
export const pictureExtensions = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'heic', 'avif']

/**
 * Asks for one vault file that passes `accept`; resolves with it, or null when dismissed.
 *
 * @param placeholder - the picker's prompt
 */
export function pickVaultFile(app: App, accept: (file: TFile) => boolean, placeholder: string): Promise<TFile | null> {
	return new Promise((resolve) => {
		let picked: TFile | null = null
		class Picker extends FuzzySuggestModal<TFile> {
			getItems() {
				return app.vault.getFiles().filter(accept)
			}
			getItemText(file: TFile) {
				return file.path
			}
			// (A held Enter chooses nothing: it may still be the one that opened this.)
			selectSuggestion(value: FuzzyMatch<TFile>, evt: MouseEvent | KeyboardEvent) {
				if (!isHeldEnter(evt)) super.selectSuggestion(value, evt)
			}
			onChooseItem(file: TFile) {
				picked = file
			}
			onClose() {
				super.onClose()
				// Obsidian closes the picker before it says what was chosen.
				window.setTimeout(() => resolve(picked))
			}
		}
		const picker = new Picker(app)
		picker.setPlaceholder(placeholder)
		picker.open()
	})
}

/** Asks for a PDF in the vault. */
export const pickPdf = (app: App, placeholder = 'Pick a PDF') => pickVaultFile(app, (file) => file.extension.toLowerCase() === 'pdf', placeholder)

/** Asks for a picture in the vault. */
export const pickPicture = (app: App, placeholder = 'Pick a picture') => pickVaultFile(app, (file) => pictureExtensions.includes(file.extension.toLowerCase()), placeholder)

/**
 * The system's file dialog for files from outside the vault.
 *
 * @param accept - the input's `accept` (`image/*`)
 * @param capture - ask phones to open the camera (`environment`: the back camera)
 * @returns the files chosen; empty when cancelled
 */
export function pickSystemFiles(accept: string, multiple: boolean, capture?: 'environment'): Promise<File[]> {
	return new Promise((resolve) => {
		const input = createEl('input', { type: 'file', attr: { accept } })
		input.multiple = multiple
		if (capture) input.setAttribute('capture', capture)
		input.addEventListener('change', () => resolve(Array.from(input.files ?? [])))
		input.addEventListener('cancel', () => resolve([]))
		input.click()
	})
}

/**
 * Asks for a protected PDF's password in a small dialog of its own (for a PDF picked to insert or merge).
 *
 * @param prompt - what to ask, after what the last password did (`InputPdf.prompt`)
 * @returns the password, or null when dismissed
 */
export function askPassword(app: App, name: string, prompt: string): Promise<string | null> {
	return new Promise((resolve) => {
		let answer: string | null = null
		const modal = new Modal(app)
		modal.setTitle(`${name} is protected`)
		const form = modal.contentEl.createEl('form', { cls: 'oxidian-pdf-tool-unlock' })
		form.createEl('p', { text: prompt })
		const input = form.createEl('input', { type: 'password', attr: { 'aria-label': 'Password', autocomplete: 'off' } })
		form.createEl('button', { text: 'Open', cls: 'mod-cta', attr: { type: 'submit' } })
		form.addEventListener('submit', (event) => {
			event.preventDefault()
			if (!input.value) return
			answer = input.value
			modal.close()
		})
		modal.onClose = () => resolve(answer)
		holdsWhileOpen(modal, 'a password being typed')
		modal.open()
		input.focus()
	})
}

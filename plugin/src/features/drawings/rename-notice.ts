import { Notice } from 'obsidian'

/** A notice, with an "Undo link changes" button when `undo` is given (it hides the notice and runs). */
export function renameNotice(text: string, undo?: () => void): void {
	if (!undo) {
		new Notice(text)
		return
	}
	const fragment = createFragment()
	fragment.createSpan({ text: text + ' ' })
	const button = fragment.createEl('button', { text: 'Undo link changes', cls: 'mod-cta oxidian-notice-undo' })
	const notice = new Notice(fragment, 10000)
	button.addEventListener('click', (event) => {
		event.stopPropagation()
		notice.hide()
		undo()
	})
}

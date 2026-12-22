/*
	──────────────────────────────
	  Notices of a spreadsheet
	──────────────────────────────
	Every notice a spreadsheet tells its person (`SheetHost.notify`) is an Obsidian Notice, named "Oxidian: ". One that
	carries text the person typed and lost (`copy`: the edit ended unsaved) stays until dismissed, lets its sentence be
	selected, and offers that text whole on a Copy button, so it can be typed again without retyping it.

	→ KEY: nothing here takes the focus. Obsidian's Notice (1.15.1) focuses nothing, and the Copy button keeps its
	  mousedown from moving the focus, as the toolbar's buttons do: the grid the person was in keeps it.
	→ GOTCHA: Obsidian hides a notice on any click in it, and its page selects no text (`body{user-select:none}`). The
	  sentence and the Copy button keep their clicks to themselves, and `oxidian-notice-copyable` lets the sentence be
	  selected (styles.css). A click anywhere else in the notice still dismisses it.
*/

import { Notice } from 'obsidian'

/** What a notice may carry beside its sentence. */
export interface NoticeOptions {
	/**
	 * Text the person typed and lost, whole: the notice stays until dismissed and offers it on a Copy button. Absent,
	 * the notice is an ordinary one, hiding by itself.
	 */
	copy?: string
	/** It takes the place of the last notice shown with this, so asked for again and again only one stands. */
	refreshed?: true
}

/** The notice shown last that the next one takes the place of (`NoticeOptions.refreshed`). */
let standing: Notice | null = null

/**
 * @description Tells the person `message` in an Obsidian Notice, named "Oxidian: " unless it already is. With
 * `options.copy`, the notice stays until dismissed, its sentence can be selected, and a Copy button puts that text,
 * exactly as given, on the clipboard. With `options.refreshed`, the last such notice still shown goes.
 * @param message - the sentence
 * @param options - the lost text to offer, if any (`NoticeOptions`)
 * @returns the notice shown
 * @sideeffect shows a notice; the Copy button, pressed, writes to the clipboard
 * @example sheetNotice("The sheet you were typing in was deleted, so your text wasn't saved: mine", { copy: 'mine' })
 */
export function sheetNotice(message: string, options: NoticeOptions = {}): Notice {
	const text = message.startsWith('Oxidian') ? message : `Oxidian: ${message}`
	const { copy, refreshed } = options
	if (refreshed) {
		standing?.hide()
		return (standing = new Notice(text))
	}
	if (copy === undefined) return new Notice(text)
	// (0: shown until dismissed, as text to copy can't be read and copied in the seconds a notice usually lasts.)
	const notice = new Notice(text, 0)
	offerCopy(notice, copy)
	return notice
}

/**
 * @description Makes `notice` one whose sentence can be selected and whose Copy button writes `copy` to the
 * clipboard, leaving the focus where it was.
 * @param notice - the Notice just shown
 * @param copy - the text to offer, whole
 * @sideeffect adds a class, listeners and a button to the notice's element
 */
function offerCopy(notice: Notice, copy: string) {
	const { containerEl, messageEl } = notice
	containerEl.classList.add('oxidian-notice-copyable')
	// (Selecting the sentence ends in a click on it: kept from Obsidian's click-to-hide.)
	messageEl.addEventListener('click', (event) => event.stopPropagation())

	const button = containerEl.ownerDocument.createElement('button')
	button.type = 'button'
	button.className = 'oxidian-notice-copy'
	button.textContent = 'Copy'
	// (The focus stays in the grid the person was typing in, as with the toolbar's buttons.)
	button.addEventListener('mousedown', (event) => event.preventDefault())
	button.addEventListener('click', (event) => {
		event.stopPropagation()
		void copyText(button, copy)
	})
	// (Before the sentence: a long one scrolls in its own box, `styles.css`, and the button stays in reach above it.)
	containerEl.insertBefore(button, messageEl)
}

/**
 * @description Writes `copy` to the clipboard of the window `button` is in, and says on the button how that went.
 * @param button - the Copy button, relabelled "Copied", or "Couldn't copy" when the clipboard refuses
 * @param copy - the text, whole
 * @sideeffect writes to the clipboard; logs a refusal as an error
 */
async function copyText(button: HTMLButtonElement, copy: string) {
	const clipboard = button.ownerDocument.defaultView?.navigator.clipboard
	try {
		if (!clipboard) throw new Error('no clipboard in this window')
		await clipboard.writeText(copy)
		button.textContent = 'Copied'
	} catch (error) {
		// (The sentence can still be selected and copied by hand: said on the button, the cause in the console.)
		console.error('[Oxidian] Could not copy the text that wasn\u2019t saved:', error)
		// (Below the button since the sentence follows it: f136c2c3.)
		button.textContent = 'Couldn\u2019t copy: select the text below'
	}
}

import { Modal, Notice, type App } from 'obsidian'
import { ToolCancelled } from './cancelled'
import { downloadKept, findKeptOnDemand, keptOnDemandCap, type KeptNotesReady } from './links'
import { formatSize } from './options'
import { holdsWhileOpen } from '../../../shared/held-work'

/*
	──────────────────────────────
	  Notes kept on demand, up front
	──────────────────────────────
	A page tool whose links move (it renumbers pages, or a crop renumbers text runs: `linksMove`) deals with the
	notes sync keeps on demand on this device BEFORE it writes anything (Docs/PDFs (design).md → When pages
	change, links follow): their links can only follow once they are downloaded, and the change is applied to
	them once, in the same run (`links.ts`).

	- None: nothing to ask.
	- Up to `keptOnDemandCap`: downloaded, with progress and *Cancel*.
	- More: the person chooses, before anything is written: *Download and update* (progress and *Cancel*),
	  *Skip them* (their links may point at the wrong pages), or *Cancel*.

	Every *Cancel* stops the tool before it writes anything (`ToolCancelled`): during a download, once the note
	being downloaded has arrived. Notes downloaded by then stay downloaded, as they are on the server. Whatever
	else isn't downloaded (skipped, offline) is named in the tool's links notice.
*/

/** What the person chose for many notes kept on demand. */
export type KeptChoice = 'download' | 'skip' | 'cancel'

/** How `prepareKeptNotes` asks. */
export interface PrepareKept {
	/** Asks the person what to do with `count` notes of about `bytes` (a dialog, unless a test stands in). */
	choose?: (app: App, count: number, bytes: number, pdfName: string) => Promise<KeptChoice>
}

/**
 * Deals with the notes kept on demand before a page tool writes: downloads them (asking first when there are
 * more than `keptOnDemandCap`), showing progress and offering *Cancel*.
 *
 * @param pdfName - the PDF whose links they may hold, for the question
 * @returns what the page change then follows (`followPageChanges`'s `kept`)
 * @throws ToolCancelled when the person cancels, in the question or during the download: nothing has been written
 */
export async function prepareKeptNotes(app: App, pdfName: string, options: PrepareKept = {}): Promise<KeptNotesReady> {
	const kept = await findKeptOnDemand(app)
	if (!kept.paths.length) return { here: new Set(), unchecked: [] }
	if (kept.paths.length > keptOnDemandCap) {
		const choice = await (options.choose ?? chooseForKept)(app, kept.paths.length, kept.bytes, pdfName)
		if (choice === 'cancel') throw new ToolCancelled()
		if (choice === 'skip') return { here: new Set(), unchecked: kept.paths }
	}
	let cancelled = false
	const progress = progressNotice(kept.paths.length, () => (cancelled = true))
	try {
		const ready = await downloadKept(kept.paths, { progress: progress.update, stopped: () => cancelled })
		if (cancelled) throw new ToolCancelled()
		return ready
	} finally {
		progress.hide()
	}
}

/** The notice a download shows while it runs: how many of how many, and *Cancel*. */
function progressNotice(total: number, cancel: () => void): { update(done: number, total: number): void; hide(): void } {
	const el = createEl('div')
	const line = el.createDiv({ text: `Downloading notes kept on demand: 0 of ${total}…` })
	const button = el.createEl('button', { text: 'Cancel' })
	button.addEventListener('click', (event) => {
		event.stopPropagation()
		cancel()
		button.disabled = true
		line.textContent = 'Cancelling after this note: nothing will be changed…'
	})
	const message = el.ownerDocument.createDocumentFragment()
	message.append(el)
	const notice = new Notice(message, 0)
	return {
		update: (done, of) => {
			if (!button.disabled) line.textContent = `Downloading notes kept on demand: ${done} of ${of}…`
		},
		hide: () => notice.hide()
	}
}

/** Asks what to do with many notes kept on demand: download, skip, or cancel the tool. Closing the dialog cancels. */
function chooseForKept(app: App, count: number, bytes: number, pdfName: string): Promise<KeptChoice> {
	return new Promise((resolve) => {
		const modal = new Modal(app)
		let choice: KeptChoice = 'cancel'
		modal.setTitle('Notes kept on demand')
		modal.contentEl.createEl('p', {
			text: `${count} notes on this device are kept on demand. Their links to ${pdfName} can only be updated after downloading them (about ${formatSize(bytes)}).`
		})
		modal.contentEl.createEl('p', { text: 'If you skip them, their links to it may point at the wrong pages afterwards.' })
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		const answer = (value: KeptChoice) => () => {
			choice = value
			modal.close()
		}
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', answer('cancel'))
		buttons.createEl('button', { text: 'Skip them', cls: 'mod-warning' }).addEventListener('click', answer('skip'))
		buttons.createEl('button', { text: 'Download and update', cls: 'mod-cta' }).addEventListener('click', answer('download'))
		modal.onClose = () => resolve(choice)
		holdsWhileOpen(modal, 'a question about notes kept on demand')
		modal.open()
	})
}

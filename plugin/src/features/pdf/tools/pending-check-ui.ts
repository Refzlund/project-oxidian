import { Modal, Notice, type App } from 'obsidian'
import { checkPendingNotes, keptOnDemandCap, type FollowResult } from './links'
import { loadPending, pendingPaths } from './pending-checks'

/*
	──────────────────────────────
	   Download and check them
	──────────────────────────────
	The person's side of following page changes in notes kept on demand (`links.ts`, `pending-checks.ts`):
	the notice's button, the command *Check notes kept on demand*, and the offer at start-up all run
	`startPendingCheck`. More than `keptOnDemandCap` notes are asked about first, since each is a whole note
	downloaded (data, on a phone); the download shows its progress and can be stopped, and the notes not yet
	downloaded then stay owed.
*/

/** What `startPendingCheck` is asked to do. */
export interface StartPendingCheck {
	/** The notes to check; every note owed something when left out. */
	paths?: readonly string[]
	/** Whether the result's notice offers *Undo link changes*. */
	undo?: boolean
	/** Asks before downloading more than `keptOnDemandCap` notes; true goes ahead (a dialog, unless a test stands in). */
	confirm?: (app: App, count: number) => Promise<boolean>
}

/**
 * Checks notes kept on demand that are owed page changes: asks first when there are many, then downloads
 * them under a notice that shows how far it got and offers *Stop*, and shows what changed.
 *
 * @returns what the check did; null when there was nothing to check or the person said no
 */
export async function startPendingCheck(app: App, options: StartPendingCheck = {}): Promise<FollowResult | null> {
	const owed = new Set(pendingPaths(loadPending(app)))
	const paths = (options.paths ?? [...owed]).filter((path) => owed.has(path))
	if (!paths.length) {
		new Notice('No notes kept on demand are waiting to follow a page change.')
		return null
	}
	if (paths.length > keptOnDemandCap && !(await (options.confirm ?? confirmDownload)(app, paths.length))) return null
	let stopped = false
	const progress = progressNotice(paths.length, () => (stopped = true))
	try {
		return await checkPendingNotes(app, { paths, notify: { undo: options.undo ?? true }, progress: progress.update, cancelled: () => stopped })
	} finally {
		progress.hide()
	}
}

/** The notice a download shows while it runs: how many of how many, and *Stop*. */
function progressNotice(total: number, stop: () => void): { update(done: number, total: number): void; hide(): void } {
	const el = createEl('div')
	const line = el.createDiv({ text: `Downloading notes kept on demand: 0 of ${total}…` })
	const button = el.createEl('button', { text: 'Stop' })
	button.addEventListener('click', (event) => {
		event.stopPropagation()
		stop()
		button.disabled = true
		line.textContent = 'Stopping after this note…'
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

/** Asks before downloading many notes kept on demand. */
function confirmDownload(app: App, count: number): Promise<boolean> {
	return new Promise((resolve) => {
		const modal = new Modal(app)
		let answer = false
		modal.setTitle(`Download ${count} notes?`)
		modal.contentEl.createEl('p', {
			text: `${count} notes kept on demand on this device haven’t followed page changes of PDFs they may link. Checking them downloads each one whole, which uses data and can take a while. You can stop part way, and check the rest later with “Check notes kept on demand”.`
		})
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => modal.close())
		buttons.createEl('button', { text: `Download ${count} notes`, cls: 'mod-cta' }).addEventListener('click', () => {
			answer = true
			modal.close()
		})
		modal.onClose = () => resolve(answer)
		modal.open()
	})
}

/** The offer at start-up when notes are still owed page changes: one notice, until it's clicked. */
export function offerPendingCheck(app: App, count: number): void {
	let notice: Notice | undefined
	const el = createEl('div')
	el.createDiv({ text: `${count} ${count === 1 ? 'note' : 'notes'} kept on demand on this device ${count === 1 ? 'hasn’t' : 'haven’t'} followed page changes of PDFs yet: ${count === 1 ? 'its' : 'their'} links may point at the wrong pages.` })
	el.createEl('button', { text: 'Download and check' }).addEventListener('click', (event) => {
		event.stopPropagation()
		notice?.hide()
		void startPendingCheck(app).catch((error: unknown) => {
			console.error('[Oxidian] PDF tools: checking links in notes kept on demand failed', error)
			new Notice('Links in the notes kept on demand couldn’t be checked; see the developer console.')
		})
	})
	const message = el.ownerDocument.createDocumentFragment()
	message.append(el)
	notice = new Notice(message, 0)
}

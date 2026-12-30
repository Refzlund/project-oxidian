import { claimEdits, localLinesBy } from '@oxidian/comments/claim'
import type { Edit } from '@oxidian/comments/section'
import { Modal, Notice, type App } from 'obsidian'
import { ignoreHeldEnter } from '../../shared/held-enter'
import type OxidianPlugin from '../../main'
import { NotOnDevice, writeNoteComments, type NoteCommentsPlugin } from './hosts/note-comments'
import { holdsWhileOpen, whileWorking } from '../../shared/held-work'

/*
	──────────────────────────────
	   Claiming comments written before sync
	──────────────────────────────
	(Docs/Comments (design).md → Who wrote it, and trust.) Comments written without sync are signed `local` and the
	device's name for the person. Once this device has joined a sync server (it has a person id), the person is
	offered, once, to claim the `local` comments carrying their display name: the files are listed first, and only
	their answer writes anything. Anyone could have typed that name, so it is never automatic.

	→ "Once": once the person has answered (claimed, or declined) for that person id, on this device. A notice
	  dismissed without an answer is shown again the next time Oxidian starts, never twice in one session; and
	  when nothing is found, the files aren't read again that session.
*/

/** A file with comments the person may claim, and how many of its lines. */
export interface ClaimableFile {
	path: string
	lines: number
}

/** What offering a claim needs from Obsidian, sync and the comment index. */
export interface ClaimDeps {
	/** This device's sync person and display name, or null before joining a server. */
	identity(): { personId: string; name: string } | null
	/** The paths that hold comments (the comment index), or null before the index has read the vault. */
	paths(): readonly string[] | null
	read(path: string): Promise<string>
	/**
	 * Writes section edits into a file, worked out against its text when applied: through its open editor
	 * outside undo, else on disk (`writeNoteComments`). Rejects with `NotOnDevice` for sync's placeholder.
	 */
	write(path: string, edits: (text: string) => readonly Edit[]): Promise<void>
	/** Whether the person already answered for `personId` on this device. */
	answered(personId: string): boolean
	/** Remembers that they answered. */
	remember(personId: string): void
	/** Shows the files and asks: true to claim, false to decline, null when dismissed without an answer. */
	ask(files: readonly ClaimableFile[], name: string): Promise<boolean | null>
	tell(message: string): void
}

/**
 * @description The files among `paths` holding comment lines written without sync under `name`, with how many.
 *   A file that can't be read is left out (it's offered again next time).
 */
export async function claimableFiles(read: ClaimDeps['read'], paths: readonly string[], name: string): Promise<ClaimableFile[]> {
	const files: ClaimableFile[] = []
	for (const path of paths) {
		let text: string
		try {
			text = await read(path)
		} catch (error) {
			// RECOVER: that file isn't offered now; the next offer reads it again.
			console.warn(`Oxidian comments: could not read ${path} to offer claiming its comments`, error)
			continue
		}
		const lines = localLinesBy(text, name).length
		if (lines) files.push({ path, lines })
	}
	return files
}

/** What one offer did. */
export type ClaimOutcome = 'not-yet' | 'nothing' | 'dismissed' | 'declined' | 'claimed'

/**
 * @description Offers to claim the person's `local` comments, when this device has a person id, the index has read
 *   the vault and the person hasn't answered before. Writes only when they choose to claim.
 */
export async function offerClaim(deps: ClaimDeps): Promise<ClaimOutcome> {
	const me = deps.identity()
	const paths = deps.paths()
	if (!me || !paths || deps.answered(me.personId)) return 'not-yet'

	const files = await claimableFiles(deps.read, paths, me.name)
	if (!files.length) return 'nothing'
	const answer = await deps.ask(files, me.name)
	if (answer === null) return 'dismissed'
	if (!answer) {
		deps.remember(me.personId)
		return 'declined'
	}

	let claimed = 0
	const notHere: string[] = []
	for (const { path } of files) {
		try {
			await whileWorking('comments being signed', () => deps.write(path, (text) => claimEdits(text, me.name, me.personId)))
			claimed++
		} catch (error) {
			// RECOVER: it turned into sync's placeholder after the offer listed it. This person isn't remembered, so
			// it is offered again at a later start once it is downloaded (the index holds it again). A file already a
			// placeholder when the offer was made isn't listed at all (the index holds nothing for it): once every
			// listed file is claimed, this person is remembered and it is never offered.
			if (!(error instanceof NotOnDevice)) throw error
			notHere.push(path)
		}
	}
	// (Remembered only once every file is claimed: a file left out is offered again, alone, next time.)
	if (!notHere.length) deps.remember(me.personId)
	const told = [`Your comments in ${claimed} ${claimed === 1 ? 'file are' : 'files are'} now signed with your sync account.`]
	if (notHere.length) told.push(`${notHere.join(', ')} ${notHere.length === 1 ? "isn't" : "aren't"} downloaded on this device yet; you'll be asked again once ${notHere.length === 1 ? 'it is' : 'they are'}.`)
	deps.tell(told.join(' '))
	return 'claimed'
}

/** Where this device remembers who has answered (Obsidian's per-vault local storage). */
const ANSWERED_KEY = 'oxidian-comments-claim-answered'

/**
 * @description How a claim writes into a file: the shared note writer (`writeNoteComments`), so a note open in an
 *   editor gets the lines outside its undo (Ctrl+Z there can't put them back to `local` once the offer is gone),
 *   as whole-line edits; on disk otherwise, never into sync's placeholder.
 */
export function claimWrite(plugin: NoteCommentsPlugin): ClaimDeps['write'] {
	return async (path, edits) => {
		await writeNoteComments(plugin, path, edits)
	}
}

/**
 * @description Offers the claim whenever sync changes or the comment index updates, until the person answers; at most
 *   one notice per session.
 * @returns a function that looks again (call it on sync and index changes)
 */
export function claimOffers(
	plugin: NoteCommentsPlugin & Pick<OxidianPlugin, 'register'>,
	deps: Omit<ClaimDeps, 'answered' | 'remember' | 'ask' | 'tell' | 'write'>
): () => void {
	const { app } = plugin
	let running = false
	const shown = new Set<string>()
	const answeredIds = () => {
		const saved = app.loadLocalStorage(ANSWERED_KEY) as unknown
		return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
	}
	const full: ClaimDeps = {
		...deps,
		write: claimWrite(plugin),
		answered: (personId) => shown.has(personId) || answeredIds().includes(personId),
		remember: (personId) => app.saveLocalStorage(ANSWERED_KEY, [...answeredIds(), personId]),
		ask: (files, name) => {
			const me = deps.identity()
			if (me) shown.add(me.personId)
			return askToClaim(plugin, files, name)
		},
		tell: (message) => new Notice(message)
	}
	return () => {
		if (running) return
		running = true
		const me = deps.identity()
		offerClaim(full)
			// Nothing to claim now: not looked for again this session (lines written from now on carry the person id).
			.then((outcome) => outcome === 'nothing' && me && shown.add(me.personId))
			.catch((error: unknown) => {
				// REPORT: the comments keep their `local` signature; the person can be offered again next start.
				console.error('Oxidian comments: could not claim comments written before sync', error)
				new Notice("Couldn't sign your earlier comments with your sync account. See the console for details.")
			})
			.finally(() => (running = false))
	}
}

/**
 * @description A notice offering the claim; its button opens a modal listing the files, with Claim and Don't claim.
 * @returns true to claim, false to decline, null when the notice or the modal was dismissed
 */
function askToClaim(plugin: Pick<OxidianPlugin, 'app' | 'register'>, files: readonly ClaimableFile[], name: string): Promise<boolean | null> {
	return new Promise((resolve) => {
		const total = files.reduce((sum, file) => sum + file.lines, 0)
		const text = createFragment((el) => {
			el.appendText(`${total} comment ${total === 1 ? 'line' : 'lines'} written before sync ${total === 1 ? 'is' : 'are'} signed "${name}". Sign them with your sync account? `)
			el.createEl('button', { text: 'Review' }, (button) =>
				button.addEventListener('click', () => {
					notice.hide()
					reviewClaim(plugin.app, files, name).then(resolve, () => resolve(null))
				})
			)
		})
		const notice = new Notice(text, 0)
		// (As Oxidian stops: its button needs this code, and the next start offers it again.)
		plugin.register(() => notice.hide())
		notice.containerEl.addEventListener('click', (event) => {
			if ((event.target as Element | null)?.closest?.('button')) return
			resolve(null)
		})
	})
}

/** The modal: the files and their counts, then Claim or Don't claim. Closing it otherwise answers nothing. */
function reviewClaim(app: App, files: readonly ClaimableFile[], name: string): Promise<boolean | null> {
	return new Promise((resolve) => {
		let answer: boolean | null = null
		const modal = new Modal(app)
		modal.setTitle('Sign your earlier comments?')
		modal.contentEl.createEl('p', {
			text: `These files have comments written on this vault before it synced, signed "${name}". Claiming signs them with your sync account, so others see they're yours. Only claim them if you wrote them.`
		})
		const list = modal.contentEl.createEl('ul')
		for (const file of files) list.createEl('li', { text: `${file.path} (${file.lines} ${file.lines === 1 ? 'line' : 'lines'})` })
		// (The Enter on "Review" may still be held down.)
		modal.contentEl.addEventListener('keydown', ignoreHeldEnter)
		const buttons = modal.contentEl.createDiv({ cls: 'modal-button-container' })
		const decline = buttons.createEl('button', { text: "Don't claim" })
		const claim = buttons.createEl('button', { text: 'Claim', cls: 'mod-cta' })
		decline.addEventListener('click', () => {
			answer = false
			modal.close()
		})
		claim.addEventListener('click', () => {
			answer = true
			modal.close()
		})
		modal.onClose = () => resolve(answer)
		holdsWhileOpen(modal, 'a question about earlier comments')
		modal.open()
	})
}

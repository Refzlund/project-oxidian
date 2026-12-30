import { Modal, Notice, TFile, type App, type TAbstractFile } from 'obsidian'
import type OxidianPlugin from '../../../main'
import { ignoreHeldEnter } from '../../../shared/held-enter'
import { registerNoteKind } from '../../../shared/view-switch'
import { companionPathFor, isCompanionPath, pdfPathForCompanion } from '../core/companion'
import { mainPart, partPath } from '../core/companion-parts'
import { companionFiles } from './companion-files'
import { registerNavigatorPairs } from './navigator'
import { holdsWhileOpen } from '../../../shared/held-work'

/*
	──────────────────────────────
	   A PDF and its note, together
	──────────────────────────────
	A PDF and its companion note (`Paper.pdf` and `Paper.pdf.annotations.md`) stay a pair (design → Keeping the
	pair together): renaming or moving either one moves the other, deleting the PDF asks about its note, the
	notes are hidden in the file explorer, and opening a note opens its PDF.

	→ KEY: following a rename is its own fixed point: moving the PDF moves the note to the note's name for the
	  new PDF path, and that move's own event finds the PDF already where the note says, so it stops there.
	  A note split by pages (`core/companion-parts.ts`) moves and is deleted with all its parts.
	→ GOTCHA: hidden by CSS on the explorer's `data-path`, an internal detail a theme or an Obsidian update can
	  change. In Notebook Navigator they are hidden through its own "Hide files" list, and the PDF is marked
	  (`navigator.ts`).
*/

/** Companion notes the person asked to read as Markdown, by path: shown so while a Markdown pane shows them. */
const asMarkdown = new Set<string>()

/** The class on `body` that hides companion notes in the file explorer (`styles.css`). */
const hiddenClass = 'oxidian-hide-pdf-companions'

/** Where a pair's other half goes when one half moved: the note for a moved PDF, the PDF for a moved note. */
export function partnerMove(file: { path: string; extension: string }, oldPath: string): { from: string; to: string } | null {
	if (file.extension.toLowerCase() === 'pdf') return { from: companionPathFor(oldPath), to: companionPathFor(file.path) }
	const oldPdf = pdfPathForCompanion(oldPath)
	const newPdf = pdfPathForCompanion(file.path)
	// A note renamed to something that isn't a companion note's name has left its PDF.
	return oldPdf && newPdf ? { from: oldPdf, to: newPdf } : null
}

/**
 * Keeps PDFs and their companion notes together, hides the notes in the file explorer, and opens a note as its
 * PDF. Registered after the PDF view type.
 * @param enabled - whether the PDF feature is on
 */
export function registerCompanionNotes(plugin: OxidianPlugin, viewType: string, enabled: () => boolean): void {
	const { app } = plugin

	plugin.registerEvent(
		app.vault.on('rename', (file, oldPath) => {
			if (enabled() && file instanceof TFile) void followRename(app, file, oldPath, (message) => new Notice(message))
		})
	)

	plugin.registerEvent(
		app.vault.on('delete', (file: TAbstractFile) => {
			const notes = enabled() && file instanceof TFile ? notesOfDeletedPdf(app, file) : []
			if (notes.length) new DeleteCompanionModal(app, file.name, notes).open()
		})
	)

	const hide = () => document.body.toggleClass(hiddenClass, enabled() && plugin.settings.data.pdf.hideCompanions)
	hide()
	plugin.register(plugin.settings.onChange(hide))
	plugin.register(() => document.body.removeClass(hiddenClass))
	registerNavigatorPairs(plugin, enabled)

	// A companion note opened in a Markdown pane opens its PDF instead (the view shows the PDF it names).
	registerNoteKind(plugin, {
		viewType,
		label: 'PDF',
		icon: 'lucide-file-text',
		openLabel: 'Open the PDF',
		matches: (file) => {
			const pdf = pdfPathForCompanion(file.path)
			return !!pdf && !asMarkdown.has(file.path) && !!app.vault.getFileByPath(pdf)
		},
		enabled
	})
	// Read as Markdown only while a Markdown pane shows the note.
	plugin.registerEvent(
		app.workspace.on('layout-change', () => {
			const shown = new Set(app.workspace.getLeavesOfType('markdown').map((leaf) => (leaf.view as { file?: TFile | null }).file?.path))
			for (const path of asMarkdown) if (!shown.has(path)) asMarkdown.delete(path)
		})
	)
}

/** What following a rename needs of Obsidian. */
type PairApp = Pick<App, 'vault' | 'fileManager'>

/** A partner couldn't be moved: where it was, its name, and why. */
type OnFail = (from: string, name: string, error: unknown) => void

/**
 * Moves a renamed file's partner after it (see the file's notes), or says why it stayed.
 * → GOTCHA: moving a file takes a while (Obsidian updates the links to it, and may ask first). The other half can be renamed again
 *   meanwhile, and that rename finds no partner at the name in between yet. So once the partner is there, it follows from there.
 * @param file - Obsidian's own, whose path changes as it is renamed again
 * @param say - tells the person (a notice)
 * @returns what happened: `moved`, `taken` (the partner's new name is another file's), `failed`, or `none`
 *   (no partner, or nothing to move)
 */
export async function followRename(app: PairApp, file: { path: string; extension: string; name: string }, oldPath: string, say: (message: string) => void): Promise<'moved' | 'taken' | 'failed' | 'none'> {
	// (It was moved here for its other half: that is where it is, or on its way on by now, and follows by itself.)
	if (underWay.get(file) === file.path) return 'none'
	const there = { path: file.path, extension: file.extension, name: file.name }
	const hasMovedOn = () => file.path !== there.path
	let failed = false
	const onFail = (from: string, name: string, error: unknown) => {
		failed = true
		// (Its new folder may be gone again by now: it is tried once more below.)
		if (hasMovedOn()) return
		console.error(`[Oxidian] PDFs: ${from} could not follow ${there.path}`, error)
		say(`“${name}” couldn’t be moved with “${there.name}”.`)
	}
	if (there.extension.toLowerCase() === 'pdf') await followParts(app, there, oldPath, say, onFail)
	const result = await movePartner(app, there, oldPath, say, onFail)
	if (!hasMovedOn()) return result
	const left = failed ? await followRename(app, file, oldPath, say) : 'none'
	const next = await followRename(app, file, there.path, say)
	return [next, left, result].find((one) => one !== 'none') ?? 'none'
}

/**
 * Partners on their way because of a rename, and where to.
 * → KEY: such a move takes nothing along itself, and is made once. With the first half renamed back meanwhile, each would else move the
 *   other after it for ever.
 */
const underWay = new WeakMap<object, string>()

/** Moves a partner to its name beside the file it follows. */
async function moved(app: PairApp, partner: TFile, to: string) {
	underWay.set(partner, to)
	try {
		await app.fileManager.renameFile(partner, to)
	} finally {
		underWay.delete(partner)
	}
}

/** Moves the one partner whose name goes with the file's (`partnerMove`). */
async function movePartner(app: PairApp, file: { path: string; extension: string }, oldPath: string, say: (message: string) => void, onFail: OnFail): Promise<'moved' | 'taken' | 'failed' | 'none'> {
	const move = partnerMove(file, oldPath)
	const partner = move ? app.vault.getFileByPath(move.from) : null
	if (!move || !partner || move.from === move.to || underWay.has(partner)) return 'none'
	if (app.vault.getAbstractFileByPath(move.to)) {
		say(`“${partner.name}” stayed where it was: “${move.to}” is taken.`)
		return 'taken'
	}
	try {
		await moved(app, partner, move.to)
		return 'moved'
	} catch (error) {
		onFail(move.from, partner.name, error)
		return 'failed'
	}
}

/**
 * Moves a moved PDF's parts after it (a note split by pages): each to its name for the PDF's new path. A part
 * whose new name is taken stays, and the person is told; the parts' own move events find the PDF moved already.
 */
async function followParts(app: PairApp, file: { path: string }, oldPath: string, say: (message: string) => void, onFail: OnFail): Promise<void> {
	for (const [key, part] of companionFiles(app.vault, oldPath)) {
		if (key === mainPart || underWay.has(part)) continue
		const to = partPath(file.path, key)
		if (app.vault.getAbstractFileByPath(to)) {
			say(`“${part.name}” stayed where it was: “${to}” is taken.`)
			continue
		}
		try {
			await moved(app, part, to)
		} catch (error) {
			onFail(part.path, part.name, error)
		}
	}
}

/** A deleted PDF's companion notes (the note, then its parts when it is split by pages), to ask about; none for other files. */
export function notesOfDeletedPdf(app: Pick<App, 'vault'>, file: { path: string; extension: string }): TFile[] {
	return file.extension.toLowerCase() === 'pdf' ? [...companionFiles(app.vault, file.path).values()] : []
}

/** *Open companion note as Markdown*: the PDF's note in a new tab, as text. */
export function openCompanionAsMarkdown(app: App, pdf: TFile): void {
	const path = companionPathFor(pdf.path)
	const note = app.vault.getFileByPath(path)
	if (!note || !isCompanionPath(path)) {
		new Notice('This PDF has no companion note yet: one is made with its first annotation.')
		return
	}
	asMarkdown.add(path)
	void app.workspace.getLeaf('tab').openFile(note)
}

/** Asks whether a deleted PDF's companion notes go too (to the trash, as Obsidian's settings say). */
class DeleteCompanionModal extends Modal {
	/** @param notes - the note, then its parts */
	constructor(
		app: App,
		private pdfName: string,
		private notes: TFile[]
	) {
		super(app)
	}

	onOpen(): void {
		holdsWhileOpen(this, 'a question about a PDF’s notes')
		this.setTitle('Delete its annotations too?')
		const parts = this.notes.length - 1
		const where = `“${this.notes[0].name}”${parts ? ` and ${parts === 1 ? 'one more note' : `${parts} more notes`} beside it` : ''}`
		this.contentEl.createEl('p', { text: `“${this.pdfName}” was deleted. Its highlights, drawings and comments are in ${where}.` })
		// (The Enter that deleted the PDF may still be held down.)
		this.contentEl.addEventListener('keydown', ignoreHeldEnter)
		const row = this.contentEl.createDiv({ cls: 'modal-button-container' })
		row.createEl('button', { text: parts ? 'Delete the notes' : 'Delete the note', cls: 'mod-warning' }).addEventListener('click', () => {
			this.close()
			for (const note of this.notes) void this.app.fileManager.trashFile(note).catch((error: unknown) => console.error(`[Oxidian] PDFs: ${note.path} could not be deleted`, error))
		})
		row.createEl('button', { text: 'Keep the note', cls: 'mod-cta' }).addEventListener('click', () => this.close())
	}

	onClose(): void {
		this.contentEl.empty()
	}
}

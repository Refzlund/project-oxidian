import { Modal, Notice, Setting, TFile, type App } from 'obsidian'
import { AgentApi, type FileVersion } from '@oxidian/sync-client'
import { describeNoteVersion, describeRestored, describeVersion } from './history-text'
import { formatAgo } from './status-text'
import type { SyncController } from './index'
import { holdsWhileOpen } from '../../shared/held-work'

const KEEP_MS = 30 * 86_400_000

/** The versions the server keeps of a file (30 days after each was replaced), each with Restore. */
export class HistoryModal extends Modal {
	constructor(
		app: App,
		private readonly sync: SyncController,
		private readonly file: TFile
	) {
		super(app)
	}

	async onOpen() {
		holdsWhileOpen(this, 'a file’s versions')
		this.titleEl.setText(`History of ${this.file.name}`)
		const engine = this.sync.engine
		const fileId = engine?.fileIdOf(this.file.path)
		if (!engine || !fileId) {
			this.contentEl.setText('This file isn’t synced yet.')
			return
		}
		let versions: FileVersion[]
		try {
			versions = (await engine.api.versions(fileId)).versions
		} catch (e) {
			this.contentEl.setText(`No history: ${e instanceof Error ? e.message : String(e)}`)
			return
		}
		this.contentEl.empty()
		this.contentEl.createEl('p', { text: 'Earlier versions are kept for 30 days after they’re replaced. Restoring one makes it the newest version on every device; the history keeps the others.' })
		for (const v of versions) {
			const { name, desc } = describeVersion(v, Date.now(), KEEP_MS)
			const row = new Setting(this.contentEl).setName(name).setDesc(desc)
			if (!v.current) {
				row.addButton((b) =>
					b.setButtonText('Restore').onClick(async () => {
						b.setDisabled(true)
						try {
							const path = this.file.path
							const at = await engine.restoreVersion(fileId, v.version)
							new Notice(describeRestored(path, at, v.created, Date.now()))
							this.close()
						} catch (e) {
							new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
							b.setDisabled(false)
						}
					})
				)
			}
		}
	}

	onClose() {
		this.contentEl.empty()
	}
}

/** Shown when looking at an earlier text; the rest is left out. */
const SHOW_CHARS = 20_000

/** A note that was deleted, as the server still keeps it. */
export interface DeletedNote {
	fileId: string
	/** Where it was. */
	path: string
	/** Called once a text of it was brought back. */
	restored?(): void
}

/**
 * A note's earlier texts, kept by the server: one from before each stretch of editing (at most one per ten
 * minutes), for 30 days. Show reads one, and Copy takes the whole of it along; Restore brings the note back to it on
 * every device, keeping the text it had as a version too. Of a deleted note it makes a new one with that text.
 */
export class NoteHistoryModal extends Modal {
	/** @param note - the note's file, or one that was deleted */
	constructor(
		app: App,
		private readonly sync: SyncController,
		private readonly note: TFile | DeletedNote
	) {
		super(app)
	}

	async onOpen() {
		holdsWhileOpen(this, 'a note’s versions')
		const { note } = this
		const deleted = note instanceof TFile ? null : note
		const title = note.path.slice(note.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
		this.titleEl.setText(`History of ${title}`)
		const engine = this.sync.engine
		const fileId = deleted?.fileId ?? engine?.fileIdOf(note.path)
		if (!engine || !fileId) {
			this.contentEl.setText("This note isn't synced yet.")
			return
		}
		let versions: { n: number; created: number; size: number; by: string | null }[]
		let names = new Map<string, string>()
		try {
			const [list, people] = await Promise.all([engine.api.noteVersions(fileId), engine.api.people().catch(() => null)])
			versions = list.versions
			if (people) names = new Map(people.people.map((p) => [p.personId, p.name]))
			// Agents' names, only when one of them changed this note. RECOVER: without an answer it says "an agent".
			if (versions.some((v) => v.by?.startsWith('agent:'))) {
				for (const a of await new AgentApi(engine.api).list().catch(() => [])) names.set(`agent:${a.agentId}`, a.name)
			}
		} catch (e) {
			this.contentEl.setText(`No history: ${e instanceof Error ? e.message : String(e)}`)
			return
		}
		this.contentEl.empty()
		this.contentEl.createEl('p', {
			text: deleted
				? "This note was deleted. Its texts are kept for 30 days. Restoring one makes a note with it where it was, or beside what is there now, on every device. Only a note's owner sees its history."
				: "Earlier texts are kept for 30 days: the text from before each stretch of editing. Restoring one changes the note on every device, and keeps the text it has now as a version too. Only a note's owner sees its history."
		})
		if (!versions.length) this.contentEl.createEl('p', { text: 'No earlier texts yet.' })
		const shown = this.contentEl.createEl('pre', { cls: 'oxidian-history-text' })
		shown.hide()
		for (const v of versions) {
			const { name, desc } = describeNoteVersion(v, names, Date.now(), KEEP_MS)
			new Setting(this.contentEl)
				.setName(name)
				.setDesc(desc)
				.addButton((b) =>
					b.setButtonText('Show').onClick(async () => {
						try {
							const { text } = await engine.api.noteVersion(fileId, v.n)
							// Never cutting a character made of two UTF-16 units in half.
							const cut = /[\uD800-\uDBFF]/.test(text[SHOW_CHARS - 1] ?? '') ? SHOW_CHARS - 1 : SHOW_CHARS
							shown.setText(text.length > SHOW_CHARS ? text.slice(0, cut) + '\n…' : text)
							shown.show()
						} catch (e) {
							new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
						}
					})
				)
				.addButton((b) =>
					b.setButtonText('Copy').onClick(async () => {
						try {
							await navigator.clipboard.writeText((await engine.api.noteVersion(fileId, v.n)).text)
							new Notice(`Copied the text from ${formatAgo(v.created, Date.now())}.`)
						} catch (e) {
							new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
						}
					})
				)
				.addButton((b) =>
					b.setButtonText('Restore').onClick(async () => {
						b.setDisabled(true)
						try {
							if (deleted) {
								new Notice(`Restored ${await engine.restoreDeletedNote(fileId, v.n)}.`)
								deleted.restored?.()
							} else {
								await engine.api.restoreNote(fileId, v.n)
								await engine.syncNow()
								new Notice(`${title} is back to the text from ${formatAgo(v.created, Date.now())}.`)
							}
							this.close()
						} catch (e) {
							new Notice(`Sync: ${e instanceof Error ? e.message : String(e)}`)
							b.setDisabled(false)
						}
					})
				)
		}
	}

	onClose() {
		this.contentEl.empty()
	}
}

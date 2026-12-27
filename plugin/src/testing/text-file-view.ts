import type { TFile } from 'obsidian'

/*
	──────────────────────────────
	   Obsidian's `TextFileView`, in tests
	──────────────────────────────
	How Obsidian (1.16.2, read in its program) loads, saves and lets go of a file: `View.close`, `FileView.onClose` and
	`loadFile`, and `TextFileView`'s saves, the one that waits two seconds included. For the tests of what happens to a note
	as its view goes, where the order of these steps is what matters.

	→ KEY: closed, a view hears of no change of its file any more (its events went with `unload`), but a save still waiting
	  runs, unless `onUnloadFile` called it off.
*/

/** What the view asks of the vault. */
export interface TextVault {
	read(file: TFile): Promise<string>
	modify(file: TFile, text: string): Promise<void>
	/** Tells `heard` of each change of a file, until `offref` of what it gives back. */
	on(name: 'modify', heard: (file: TFile) => void): unknown
	offref(ref: unknown): void
}

/** How long a save asked for waits (Obsidian: 2000 ms); shortened here, so the tests needn't. */
export const saveWaits = 300

/** Whether `save` writes the file itself, as in Obsidian 1.15: a view's own `writeData` isn't asked then. */
export const olderObsidian = { on: false }

export class TextFileViewStandIn {
	app: { vault: TextVault }
	file: TFile | null = null
	data: string | null = ''
	lastSavedData: string | null = null
	savePromise: Promise<void> | null = null
	dirty = false
	contentEl = { addClass() {}, empty() {} }
	containerEl: unknown = {}
	scope: unknown = null
	#waiting: ReturnType<typeof setTimeout> | null = null
	#modified: unknown

	constructor(public leaf: { app: { vault: TextVault } }) {
		this.app = leaf.app
		this.#modified = this.app.vault.on('modify', (file) => this.onModify(file))
	}

	/** `Component.registerEvent` (nothing here fires it) and `register`, done as it unloads. */
	registerEvent(_ref: unknown) {}
	register(cleanup: () => void) {
		this.#cleanups.push(cleanup)
	}
	readonly #cleanups: (() => void)[] = []

	/** `View.close`: its events end, then it lets its file go. */
	async close(): Promise<void> {
		this.app.vault.offref(this.#modified)
		for (const cleanup of this.#cleanups.splice(0)) cleanup()
		await this.onClose()
	}
	async onClose(): Promise<void> {
		this.contentEl.empty()
		await this.loadFile(null)
	}

	async loadFile(file: TFile | null): Promise<boolean> {
		const before = this.file
		if (before === file) return false
		if (before) await this.onUnloadFile(before)
		this.file = null
		if (file) {
			this.file = file
			await this.onLoadFile(file)
		}
		return true
	}
	async onUnloadFile(_file: TFile): Promise<void> {
		await this.save(true)
		this.#callOff()
		this.dirty = false
	}
	async onLoadFile(file: TFile): Promise<void> {
		const text = await this.app.vault.read(file)
		this.lastSavedData = text
		this.setData(text, true)
	}
	async onRename(_file: TFile): Promise<void> {}
	onModify(_file: TFile): void {}

	get saving(): boolean {
		return this.savePromise !== null
	}
	/** Saves in `saveWaits`, once, counted from the first time it was asked. */
	requestSave(): void {
		this.dirty = true
		this.#waiting ??= setTimeout(() => {
			this.#waiting = null
			void this.save().catch(() => {})
		}, saveWaits)
	}
	/** Obsidian's own name for the save asked for. */
	readonly _pendingSave = { cancel: () => this.#callOff() }
	#callOff(): void {
		if (this.#waiting !== null) clearTimeout(this.#waiting)
		this.#waiting = null
	}
	async save(clear?: boolean): Promise<void> {
		this.dirty = false
		while (this.savePromise !== null) await this.savePromise.catch(() => {})
		const { file } = this
		if (!file || (file as { deleted?: boolean }).deleted) return
		const text = this.getViewData()
		if (this.lastSavedData === text || this.lastSavedData === null) return
		const before = this.lastSavedData
		this.data = text
		this.lastSavedData = text
		this.savePromise = (olderObsidian.on ? TextFileViewStandIn.prototype : this).writeData.call(this, file, text, before)
		try {
			await this.savePromise
		} finally {
			this.savePromise = null
		}
		if (clear) {
			this.data = null
			this.lastSavedData = null
			this.clear()
		}
	}

	/** Obsidian's own write of a save. (Spreadsheets and drawings have their own, `shared/save-over.ts`.) */
	async writeData(file: TFile, text: string, before: string | null): Promise<void> {
		try {
			await this.app.vault.modify(file, text)
		} catch (error) {
			this.lastSavedData = before
			throw error
		}
	}

	setData(text: string, clear: boolean): void {
		if (this.data === text && !clear) return
		this.data = text
		this.setViewData(text, clear)
	}
	getViewData(): string {
		return this.data ?? ''
	}
	setViewData(_data: string, _clear: boolean): void {}
	setEphemeralState(_state: unknown): void {}
	onPaneMenu(): void {}
	clear(): void {}
}

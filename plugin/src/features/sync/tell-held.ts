/*
	──────────────────────────────
	   Telling of what waits
	──────────────────────────────
	Files that another program moved, or that moved while Oxidian was closed, may wait for this person to share them, and folders are Private
	under a new name. The server says that there is something (`waits-to-be-shared`), a few files at a time.

	→ KEY: what is said is read off the list it points to ("Held back from others"), once things are quiet. So a file that has gone by its
	  folder's mark meanwhile isn't named, and nobody is sent to a list that has nothing in it.
*/

import type { HeldFile } from '@oxidian/sync-client'
import type { MarkedFolder } from '@oxidian/protocol'
import { waitsText } from './notice-text'

/** How long nothing more has to come before it's said. */
const QUIET_MS = 5000

export interface TellHeldPorts {
	held(): Promise<{ files: HeldFile[]; folders: MarkedFolder[] }>
	/** Where a file is on this device; null: it isn't. */
	pathOf(fileId: string): string | null
	/** What was in the list when it was last told of, on this device. */
	told(): readonly string[]
	setTold(keys: string[]): void
	notice(text: string): void
	/** @returns stops it */
	after(ms: number, run: () => void): () => void
}

export class TellHeld {
	private stop: (() => void) | null = null
	/** Files of theirs that made place for one that waits now (`replaced`). */
	private readonly replaced = new Set<string>()

	constructor(private readonly ports: TellHeldPorts) {}

	/** There is something new in the list. */
	soon(): void {
		this.stop?.()
		this.stop = this.ports.after(QUIET_MS, () => {
			this.stop = null
			// RECOVER: the list is there in the settings, and the next time says what is new in it since.
			this.tell().catch((e: unknown) => console.debug("[Oxidian] Sync: couldn't ask what waits to be shared", e))
		})
	}

	/** A file of theirs is among the deleted ones, as another was put over it. */
	gone(path: string): void {
		this.replaced.add(path)
		this.soon()
	}

	/** Sync stops: what wasn't said is said by the next that starts, once something new comes. */
	end(): void {
		this.stop?.()
		this.stop = null
	}

	private async tell(): Promise<void> {
		const { files, folders } = await this.ports.held()
		const moved = files.filter((file) => file.reason === 'was-closed')
		const told = new Set(this.ports.told())
		const isNew = (key: string) => !told.has(key)
		const news = moved.filter((file) => isNew(`file ${file.fileId}`))
		const like = [...new Set(news.flatMap((file) => (file.like && this.ports.pathOf(file.like)) || []))]
		const text = waitsText({ files: news.map((file) => file.path), like, folders: folders.filter((folder) => isNew(`folder ${folder.folder}`)), replaced: [...this.replaced] })
		this.replaced.clear()
		this.ports.setTold([...moved.map((file) => `file ${file.fileId}`), ...folders.map((folder) => `folder ${folder.folder}`)])
		if (text) this.ports.notice(text)
	}
}

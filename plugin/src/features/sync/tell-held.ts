/*
	──────────────────────────────
	   Telling of what waits
	──────────────────────────────
	Files that another program moved, or that moved while Oxidian was closed, may wait for this person to share them, as may some that no note
	shows, and new ones where nobody can tell which note they belong to, and folders are Private under a new name. So may what their AI
	accesses make. And others may not get a note as its properties can't be read: only its person can put that right. The server says that
	there is something (`waits-to-be-shared`), a few files at a time. In the same way it says once, after an update, that others don't get
	some files any more.

	→ KEY: what is said is read off the list it points to ("Held back from others"), once things are quiet. So a file that has gone by its
	  folder's mark meanwhile isn't named, and nobody is sent to a list that has nothing in it.
	→ KEY: an AI may make files all day. It's said when the first of an access wait, and then not before a day has passed, unless all of them
	  were shared or deleted in between.
*/

import type { HeldFile } from '@oxidian/sync-client'
import type { MarkedFolder, UnreadNote, UpdateLeft } from '@oxidian/protocol'
import { cut } from './agents/wording'
import { leftText, madeText, UNREADABLE_WHYS, unreadText, waitsText } from './notice-text'

/** How long nothing more has to come before it's said. */
const QUIET_MS = 5000
/** How long after one notice of an AI access's files the next may come, while some of them wait on. */
const AGAIN_MS = 24 * 60 * 60_000

/** Of each AI access whose files wait ('' for one that isn't known any more): when that was last said, which waited when the list was last read, and whether some of those came since it was said. */
export type ToldMade = Readonly<Record<string, { at: number; files: readonly string[]; more?: boolean }>>

export interface TellHeldPorts {
	held(): Promise<{ files: HeldFile[]; folders: MarkedFolder[]; unread: UnreadNote[]; left?: UpdateLeft | null }>
	/** Where a file is on this device; null: it isn't. */
	pathOf(fileId: string): string | null
	/** What was in the list when it was last told of, on this device. */
	told(): readonly string[]
	setTold(keys: string[]): void
	/** What was told of files that AI accesses made, on this device. */
	toldMade(): ToldMade
	setToldMade(all: ToldMade): void
	now(): number
	notice(text: string): void
	/** @returns stops it */
	after(ms: number, run: () => void): () => void
}

export class TellHeld {
	private stop: (() => void) | null = null
	/** How often the list is being read just now. */
	private reading = 0
	/** Files of theirs that made place for one that waits now (`replaced`). */
	private readonly replaced = new Set<string>()

	constructor(private readonly ports: TellHeldPorts) {}

	/** Whether something is about to be said that no notice says yet. */
	get isDue(): boolean {
		return this.stop !== null || this.reading > 0
	}

	/** There is something new in the list. */
	soon(): void {
		this.stop?.()
		this.stop = this.ports.after(QUIET_MS, () => {
			this.stop = null
			// RECOVER: the list is there in the settings, and the next time says what is new in it since.
			this.reading++
			this.tell()
				.catch((e: unknown) => console.debug("[Oxidian] Sync: couldn't ask what waits to be shared", e))
				.finally(() => this.reading--)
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
		const { files, folders, unread, left } = await this.ports.held()
		const waits = files.filter((file) => file.reason === 'was-closed' || file.unshown || file.unclear)
		const told = new Set(this.ports.told())
		const isNew = (key: string) => !told.has(key)
		const news = waits.filter((file) => isNew(`file ${file.fileId}`))
		const like = [...new Set(news.flatMap((file) => (file.like && this.ports.pathOf(file.like)) || []))]
		const text = waitsText({ files: news.map((file) => file.path), like, folders: folders.filter((folder) => isNew(`folder ${folder.folder}`)), replaced: [...this.replaced] })
		this.replaced.clear()
		// (One that says Private no more, and stays closed all the same, is news.)
		const keyOf = (note: UnreadNote) => `${note.why} ${note.fileId}`
		const newNotes = unread.filter((note) => isNew(keyOf(note)))
		const gone = left ? [`left ${left.at}`] : []
		this.ports.setTold([...waits.map((file) => `file ${file.fileId}`), ...folders.map((folder) => `folder ${folder.folder}`), ...unread.map(keyOf), ...gone])
		if (text) this.ports.notice(text)
		for (const why of UNREADABLE_WHYS) {
			const notes = unreadText(newNotes, why)
			if (notes) this.ports.notice(notes)
		}
		if (left && gone.some(isNew)) this.ports.notice(leftText(left.files, left.stay))
		this.tellMade(files)
	}

	/** What AI accesses made that waits. */
	private tellMade(files: readonly HeldFile[]): void {
		const before = this.ports.toldMade()
		const now = this.ports.now()
		const waits = new Map<string, { name: string | null; ids: string[] }>()
		for (const { reason, agent, fileId } of files) {
			if (reason !== 'agent-made') continue
			const id = agent?.agentId ?? ''
			if (!waits.has(id)) waits.set(id, { name: agent ? cut(agent.name) : null, ids: [] })
			waits.get(id)!.ids.push(fileId)
		}

		const news: { name: string | null; files: number }[] = []
		const told = [...waits].map(([id, { name, ids }]) => {
			const known = new Set(before[id]?.files)
			const more = !!before[id]?.more || ids.some((fileId) => !known.has(fileId))
			const isFirst = !ids.some((fileId) => known.has(fileId))
			// (A clock that was set back isn't waited for.)
			const isDue = isFirst || (more && Math.abs(now - before[id].at) >= AGAIN_MS)
			if (isDue) news.push({ name, files: ids.length })
			return [id, isDue ? { at: now, files: ids } : { at: before[id].at, files: ids, ...(more ? { more } : {}) }]
		})
		this.ports.setToldMade(Object.fromEntries(told))
		const text = madeText(news)
		if (text) this.ports.notice(text)
	}
}

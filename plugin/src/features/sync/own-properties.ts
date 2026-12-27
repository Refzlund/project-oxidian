import { frontmatterBlock } from '@oxidian/metadata'
import { Y } from '@oxidian/notes'
import { fromBase64, SyncError, toBase64 } from '@oxidian/protocol'
import { REMOTE, type LiveNote, type SyncEngine } from '@oxidian/sync-client'

/** A change of the properties goes out within this long (`LIMITS.liveBatchMs` and a slow line), so the server is asked no sooner. */
const firstAskMs = 100
/** The longest between two asks while the server doesn't have them. */
const longestAskMs = 2000

/** The server's answer for a segment of a note (`Api.noteState`). */
type NoteState = { update: string; sv: string }

/**
 * Whether the server has a note's properties as this device has them. What a view shares beside the note, such as a text
 * while it is typed, comes after them (`LiveLink.propertiesWait`).
 *
 * → KEY: an edit that goes over the socket is never answered, so the server is asked: once for a note bound here, and again
 *   after each change of the properties made on this device, in any of its panes. It is asked only when somebody wants to
 *   know (`waits`), so a note nobody shares anything beside costs nothing.
 * → KEY: somebody else's change of the properties came from the server, which has it: nothing waits for that.
 */
export class OwnProperties {
	/** Counts what this device changed in the properties (what was there when it was bound is the first), and up to which the server has them. */
	#changes = 1
	#confirmed = 0
	/** The properties as the note's document has them. */
	#inNote = ''
	#asking = false
	#askAt = -Infinity
	#askWait = firstAskMs
	#unwatch: () => void = () => {}

	/**
	 * @param note - the note bound
	 * @param inView - the note's text as the view has it now
	 * @param ask - the server's word on one segment, by its key and this device's state vector; null while it can't be asked
	 * @param now - the time in ms
	 */
	constructor(
		private readonly note: LiveNote,
		private readonly inView: () => string,
		private readonly ask: (key: string, sv: string) => Promise<NoteState> | null,
		private readonly now: () => number = () => performance.now()
	) {
		this.#watch()
		// (Other documents: made here or not, what they say of the properties is asked about once more.)
		note.onLayout(() => {
			this.#changed()
			this.#watch()
		})
	}

	/** @description Whether the server may lack a change of the properties made here. Has it asked then, if it is time to. */
	waits(): boolean {
		if (this.note.ready?.() === false) return true
		// (Not in the note's document yet: the view is about to send it, or holds it back.)
		if (frontmatterBlock(this.inView()) !== this.#inNote) return true
		if (this.#confirmed === this.#changes) return false
		void this.#ask()
		return true
	}

	/** Stops listening to the note. */
	stop(): void {
		this.#unwatch()
	}

	/** Follows the properties in the note's first segment, which holds all of them. */
	#watch(): void {
		this.#unwatch()
		this.#unwatch = () => {}
		if (this.note.ready?.() === false) return
		const text = this.note.segments()[0]
		const doc = text.doc!
		this.#inNote = frontmatterBlock(text.toString())
		const updated = (_: Uint8Array, origin: unknown) => {
			const now = frontmatterBlock(text.toString())
			if (now === this.#inNote) return
			this.#inNote = now
			if (origin !== REMOTE) this.#changed()
		}
		doc.on('update', updated)
		this.#unwatch = () => doc.off('update', updated)
	}

	#changed(): void {
		this.#changes++
		this.#askWait = firstAskMs
		this.#askAt = this.now() + firstAskMs
	}

	/** Asks the server whether it has all this device's document of the first segment has now. */
	async #ask(): Promise<void> {
		if (this.#asking || this.now() < this.#askAt) return
		const changes = this.#changes
		const doc = this.note.segments()[0].doc!
		const sv = Y.encodeStateVector(doc)
		// (Against its own state vector, what a document knows of is its deletions alone, which no state vector tells of.)
		const deletions = Y.encodeStateAsUpdate(doc, sv)
		const answer = this.ask(this.note.keys()[0], toBase64(sv))
		if (!answer) return
		this.#asking = true
		try {
			if (hasAll(await answer, sv, deletions)) this.#confirmed = changes
		} catch (error) {
			// RECOVER: out of reach, or the note's segments changed: asked again. Anything else is a fault: REPORT.
			if (!(error instanceof SyncError)) console.error('[Oxidian] Live note: whether the server has its properties could not be told.', error)
		} finally {
			this.#asking = false
			this.#askAt = this.now() + this.#askWait
			this.#askWait = Math.min(this.#askWait * 2, longestAskMs)
		}
	}
}

/** Whether the server, going by its answer, has everything up to `sv` and every deletion in `deletions`. */
function hasAll(answer: NoteState, sv: Uint8Array, deletions: Uint8Array): boolean {
	const theirs = Y.decodeStateVector(fromBase64(answer.sv))
	for (const [client, clock] of Y.decodeStateVector(sv)) if ((theirs.get(client) ?? 0) < clock) return false
	// (Whatever else is in its answer, it holds every deletion the server has.)
	const server = Y.createSnapshot(Y.mergeDeleteSets([Y.decodeUpdate(fromBase64(answer.update)).ds]), theirs)
	return Y.snapshotContainsUpdate(server, deletions)
}

/** A note as its file on this device has it. */
export interface NoteFile {
	path: string
	text: string
}

/**
 * Whether the server has the properties of notes that aren't bound here, as their files have them: what `OwnProperties` says of a
 * note that is.
 *
 * → KEY: there is no document here to ask with, so the server is asked whether it has what the files hold (`engine.atServer`). It
 *   has their properties then, and isn't asked again until those change here, whatever else is written into the notes.
 * → KEY: here, too, it is asked only when somebody wants to know (`waits`).
 */
export class FileProperties {
	/** By path: the properties that the server has of a note. */
	readonly #there = new Map<string, string>()
	/** What it was asked about last. */
	#asked = ''
	#asking = false
	#askAt = -Infinity
	#askWait = firstAskMs

	/**
	 * @param ask - which of these paths the server has as they are here; null while it can't be asked
	 * @param now - the time in ms
	 */
	constructor(
		private readonly ask: (paths: string[]) => Promise<string[]> | null,
		private readonly now: () => number = () => performance.now()
	) {}

	/** @description Whether the server may lack the properties of one of these notes. Has it asked then, if it is time to. */
	waits(notes: readonly NoteFile[]): boolean {
		const lacking = notes.map(({ path, text }) => ({ path, block: frontmatterBlock(text) })).filter(({ path, block }) => this.#there.get(path) !== block)
		if (!lacking.length) return false
		// (Changed and changed back, they are asked about again: the server may have what was in between.)
		for (const { path } of lacking) this.#there.delete(path)
		void this.#ask(lacking)
		return true
	}

	/** What the server goes by before it has a note is as its properties are here, so nothing waits once it has it. */
	settle({ path, text }: NoteFile): void {
		this.#there.set(path, frontmatterBlock(text))
	}

	async #ask(lacking: readonly { path: string; block: string }[]): Promise<void> {
		const asked = JSON.stringify(lacking)
		if (asked !== this.#asked) {
			this.#asked = asked
			this.#askWait = firstAskMs
			this.#askAt = Math.min(this.#askAt, this.now() + firstAskMs)
		}
		if (this.#asking || this.now() < this.#askAt) return
		const answer = this.ask(lacking.map(({ path }) => path))
		if (!answer) return
		this.#asking = true
		try {
			const has = new Set(await answer)
			// (Changed since: that is asked about by itself.)
			if (this.#asked === asked) for (const { path, block } of lacking) if (has.has(path)) this.#there.set(path, block)
		} catch (error) {
			// REPORT: asked again. (Being out of reach is an answer: it has none of them.)
			console.error('[Oxidian] Whether the server has the properties of a PDF’s notes could not be told.', error)
		} finally {
			this.#asking = false
			this.#askAt = this.now() + this.#askWait
			this.#askWait = Math.min(this.#askWait * 2, longestAskMs)
		}
	}
}

/** @description Which of these files the server has with the content they have here (`engine.atServer`). */
export async function sameAtServer(engine: Pick<SyncEngine, 'atServer'>, paths: string[]): Promise<string[]> {
	// (No hash of a note's very bytes is made: `not-exact` then says that the server has its text.)
	const found = await engine.atServer(paths, () => ({ update: () => {}, digest: () => '' }))
	return paths.filter((path) => {
		const at = found.get(path)
		return at?.state === 'synced' || (at?.state === 'refused' && at.reason === 'not-exact')
	})
}

import { SyncError } from '@oxidian/protocol'
import type { HeldFile } from '@oxidian/sync-client'
import { count, cut, listed } from './agents/wording'

/** Why a file is kept from others that was made through an AI access that has Private files. */
export const AGENT_MADE = "Others don't see this file yet. An AI that has your Private files made it. Share it when you've looked at it. If it's a note, pictures in it that the AI made and that wait too are shared with it."

/** Why one of your files isn't shared yet, in a sentence. */
export function describeHeld(f: HeldFile): string {
	if (f.reason === 'waiting') {
		return `New, and waiting for the edits made on ${f.device} to arrive (a note there may embed it). Until then nobody else gets it. If that device is lost or can't connect, share it now.`
	}
	if (f.reason === 'agent-made') return AGENT_MADE
	return "A change by someone else, or by an AI of yours, would share it more widely, so it stays as it was until you share it as it is now."
}

/** The new files one AI access made that wait for their owner's look: an AI can easily make fifty. */
export interface MadeGroup {
	id: string
	title: string
	files: HeldFile[]
}

/** What waits, those an AI made by the access they were made with, in the order they came in. */
export function heldGroups(files: readonly HeldFile[]): { made: MadeGroup[]; rest: HeldFile[] } {
	const made = new Map<string, MadeGroup>()
	for (const file of files) {
		if (file.reason !== 'agent-made') continue
		const id = file.agent?.agentId ?? ''
		if (!made.has(id)) made.set(id, { id, title: file.agent ? `Made with “${cut(file.agent.name)}”` : 'Made by an AI', files: [] })
		made.get(id)!.files.push(file)
	}
	return { made: [...made.values()], rest: files.filter((f) => f.reason !== 'agent-made') }
}

/** Over a group's files. */
export const groupText = (n: number): string => (n === 1 ? AGENT_MADE : "Others don't see these files yet. An AI that has your Private files made them. Share them when you've looked at them. With a note, pictures in it that the AI made and that wait too are shared.")

// ── Sharing them ──

/** A file that waits, as far as sharing it goes. */
type Waiting = Pick<HeldFile, 'fileId' | 'path'>

/** Notes wait once more as they're shared (`LIMITS.holdMs`), so there's time to think again. Any other file is there at once. */
const isNote = ({ path }: Pick<Waiting, 'path'>) => /\.md$/i.test(path)
const names = (files: readonly Waiting[]) => listed(files.map((f) => cut(f.path, 120)), 10)

/** When others get what is shared now. */
function whenText(files: readonly Waiting[]): string {
	const notes = files.filter(isNote).length
	if (notes && notes < files.length) return 'Others get the notes after about 30 seconds, the other files at once.'
	return `Others get ${files.length === 1 ? 'it' : 'them'} ${notes ? 'after about 30 seconds' : 'at once'}.`
}

/** What is asked before one that isn't a note is shared, as nothing can be taken back then; null for a note. */
export const atOnceQuestion = (file: Waiting): string | null => (isNote(file) ? null : "It isn't a note, so others get it at once.")

/** What "Share now" asks before going ahead, or null when there's nothing to say first. */
export function shareWarning(f: HeldFile): string | null {
	if (!f.embedded && f.reason !== 'agent-made') return 'The note that embeds this never arrived. It will follow your rules, and with none everyone gets it, at once.'
	return atOnceQuestion(f)
}
/** What "Share all" asks first. */
export const shareAllQuestion = (files: readonly Waiting[]): string => `Share the ${files.length} files listed here, as they are now? ${whenText(files)}`

/** What came of sharing some files. */
interface Tried {
	/** The server said that these are shared. */
	done: Waiting[]
	/** It refused these, or its answer never came, and it may have shared them all the same: each with why. */
	open: { file: Waiting; error: unknown }[]
}

/** Shares exactly these files, one after the other. One that is refused stops none of the others; once the server is out of reach no more are tried. */
export async function shareAll(files: readonly Waiting[], release: (fileId: string) => Promise<unknown>): Promise<Tried> {
	const tried: Tried = { done: [], open: [] }
	for (const [i, file] of files.entries()) {
		try {
			await release(file.fileId)
			tried.done.push(file)
		} catch (e) {
			// REPORT: said to the person, by what waits after it (`sharedText`).
			const gone = e instanceof SyncError && e.code === 'network'
			tried.open.push(...(gone ? files.slice(i) : [file]).map((f) => ({ file: f, error: e })))
			if (gone) return tried
		}
	}
	return tried
}

/**
 * @description What to say of it.
 * → KEY: by what the server lists as waiting now, never by the error alone: a file whose answer got lost may be shared, and somebody
 *   told that it isn't would leave it there.
 * @param waiting - the ids of what waits, asked for after sharing; null: it couldn't be asked
 * @returns `stays`: it's more than that all went well
 */
export function sharedText({ done, open }: Tried, waiting: ReadonlySet<string> | null): { text: string; stays: boolean } {
	const waits = (f: Waiting) => waiting?.has(f.fileId) ?? false
	const them = (files: readonly Waiting[]) => (files.length === 1 ? 'it' : 'them')
	const why = (files: readonly Waiting[]) => {
		const reasons = open.filter((o) => files.includes(o.file)).map(({ error }) => (error instanceof Error ? error.message : String(error)).replace(/\.$/, ''))
		return reasons.length ? ` (${[...new Set(reasons)].join('; ')})` : ''
	}

	const shared = done.filter((f) => !waits(f))
	const tried = open.map((o) => o.file)
	const left = [...done, ...tried].filter(waits)
	const unsure = tried.filter((f) => !waits(f))
	const parts: string[] = []
	if (shared.length) parts.push(`${shared.length === 1 ? `${names(shared)} is shared as it is` : `${shared.length} files are shared as they are`} now. ${whenText(shared)}`)
	if (left.length) parts.push(`Still held back: ${names(left)}${why(left)}.`)
	if (unsure.length && waiting) parts.push(`Not held back any more, though the server's answer never said so: ${names(unsure)}. Take it that others get ${them(unsure)}.`)
	if (unsure.length && !waiting) parts.push(`Nobody can say yet whether ${unsure.length === 1 ? 'this was' : 'these were'} shared: ${names(unsure)}${why(unsure)}. Take it that others get ${them(unsure)}.`)
	return { text: parts.join(' '), stays: left.length + unsure.length > 0 }
}

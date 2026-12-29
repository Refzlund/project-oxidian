import { SyncError, type Unreadable } from '@oxidian/protocol'
import type { HeldFile } from '@oxidian/sync-client'
import { count, cut, listed } from './agents/wording'
import { putRight, unreadSentence } from './notice-text'

/** Why a file is kept from others that was made through an AI access that has Private files. */
export const AGENT_MADE = "Others don't see this file yet. An AI that has your Private files made it. Share it when you've looked at it. If it's a note, pictures in it that the AI made and that wait too are shared with it."

/** Why a file waits that no note of theirs shows. */
export const UNSHOWN = "Oxidian finds no note of yours that shows this file, so it can't tell who may see it. Others get it when a note of yours that they can see shows it, or when you share it. If a note does show it, look at that note's properties, and whether it is held back too."

/** Why new files wait for which no note could be told, as sync ended where they were made before that was clear. */
export const unclearText = (n: number): string =>
	n === 1
		? "This file is new, and Oxidian can't tell which note it belongs to, as sync stopped soon after it came. Others get it when a note of yours that they can see shows it, or when you share it."
		: "These files are new, and Oxidian can't tell which notes they belong to, as sync stopped soon after they came. Others get each of them when a note of yours that they can see shows it, or when you share it."

/** Why files wait that were moved, or got another name, where Oxidian didn't see it, or that may have been. */
const wasClosed = (n: number): string =>
	n === 1
		? "This may be a file that others couldn't see, moved or put back here, or a copy or a backup of one. So others don't see it until you share it."
		: "These may be files that others couldn't see, moved or put back here, or copies or backups of some. So others don't see them until you share them. To keep the folder they're in from others, mark it Private in the Sharing view."

/** Over folders that are Private under a new name. */
export const foldersText = (n: number): string => `Oxidian didn't see ${n === 1 ? 'this folder get its name. It is Private, as it was' : 'these folders get their names. They are Private, as they were'} under the one before, with all that you put in ${n === 1 ? 'it' : 'them'}.`

/** The name of a group of notes that others don't get as they can't be read as a whole. */
export const UNREAD_TITLES: Record<Unreadable, string> = {
	'says-private': "Private, and its properties can't be read",
	'off-top': "Private, but its properties aren't at the top",
	'as-it-was': "Properties that can't be read",
	'long-link': 'A link that is too long to read'
}

/** Over such a group. */
export function unreadNotesText(n: number, why: Unreadable): string {
	const [these, them] = n === 1 ? ['this note', 'it'] : ['these notes', 'them']
	const says = unreadSentence(these, n, why).replaceAll('’', "'")
	const whole = `${says[0].toUpperCase()}${says.slice(1)} ${putRight(why, n)}`
	if (why === 'says-private' || why === 'off-top') return whole
	return `${whole} Then others get ${them}, as far as your rules let them. To keep ${them} from others, choose Private in the Sharing view first.`
}

/** What is asked before folders' marks are taken off. */
export const unmarkQuestion = (folders: readonly string[]): string => `Take the Private mark off ${listed(folders.map((folder) => `“${cut(folder, 120)}”`), 10)}? Others get what is in ${folders.length === 1 ? 'it' : 'them'} after about 30 seconds, except what has a Private mark of its own.`

/** Why one of your files isn't shared yet, in a sentence. */
export function describeHeld(f: HeldFile): string {
	if (f.unclear) return unclearText(1)
	if (f.reason === 'waiting') {
		return `New, and waiting for the edits made on ${f.device} to arrive (a note there may embed it). Until then nobody else gets it. If that device is lost or can't connect, share it now.`
	}
	if (f.reason === 'agent-made') return AGENT_MADE
	if (f.reason === 'was-closed') return wasClosed(1)
	if (f.unshown && !f.embedded) return UNSHOWN
	return "A change by someone else, or by an AI of yours, would share it more widely, so it stays as it was until you share it as it is now."
}

/** Files that wait for one reason, which is said once over them: the new ones of an AI access, those that were moved, or new ones no note is known of. Each can easily be fifty. */
export interface HeldGroup {
	id: string
	title: string
	/** Why these wait. */
	why: string
	files: HeldFile[]
}

/** What waits: those that were moved together, so are new ones no note is known of, those an AI made by the access they were made with, in the order they came in. */
export function heldGroups(files: readonly HeldFile[]): { groups: HeldGroup[]; rest: HeldFile[] } {
	const byId = new Map<string, Omit<HeldGroup, 'why'> & { why: (n: number) => string }>()
	const rest: HeldFile[] = []
	const add = (id: string, title: string, why: (n: number) => string, file: HeldFile) => {
		if (!byId.has(id)) byId.set(id, { id, title, why, files: [] })
		byId.get(id)!.files.push(file)
	}
	for (const file of files) {
		if (file.reason !== 'agent-made' && file.reason !== 'was-closed') {
			if (file.unclear) add('unclear', 'New, and no note is known of', unclearText, file)
			else rest.push(file)
			continue
		}
		const moved = file.reason === 'was-closed'
		const id = moved ? 'moved' : `by ${file.agent?.agentId ?? ''}`
		const title = moved ? 'Moved, copied or backed up' : file.agent ? `Made with “${cut(file.agent.name)}”` : 'Made by an AI'
		add(id, title, moved ? wasClosed : groupText, file)
	}
	return { groups: [...byId.values()].map((group) => ({ ...group, why: group.why(group.files.length) })), rest }
}

/** Over the files an AI made. */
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
	if (!f.embedded && !f.unshown && !f.unclear && f.reason !== 'agent-made' && f.reason !== 'was-closed') return 'The note that embeds this never arrived. It will follow your rules, and with none everyone gets it, at once.'
	return f.unshown || f.unclear ? "It isn't a note, so others get it at once, as far as your rules let them." : atOnceQuestion(f)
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

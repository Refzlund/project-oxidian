/*
	──────────────────────────────
	   What the AI access screens say
	──────────────────────────────
	Rows, notices and confirms about accesses, exact folders and lanes. Pure, so every sentence is tested against what it
	describes. Written for people who aren't programmers: a computer, not a machine or a session.

	→ KEY: an ACCESS is the entry a person makes: a name, folders, one key, used by any number of chats. "Agent" is only the
	  program or chat that comes in through it. In code both keep the older name (`Agent` is the entry).
	→ KEY: names of accesses, chats, computers, files and folders come from others. Everything here is plain text, shown as
	  text (never as HTML) and cut to size (`cut`); in the marks' stylesheet it goes through `cssString` (`marks.ts`).
*/

import {
	ERROR_MESSAGES,
	hasEnd,
	LIMITS,
	SyncError,
	type Agent,
	type AgentChange,
	type AgentChangeBy,
	type AgentChat,
	type AgentChatLabel,
	type AgentFolder,
	type AgentLogEntry,
	type AgentMachine,
	type Claim,
	type Lane,
	type LaneFile,
	type LaneMergeResult
} from '@oxidian/protocol'
import { within } from '@oxidian/sync-client'
import { formatAgo } from '../status-text'
import { chosenFolders, type FolderChoice } from './folders'

const DAY_MS = 86_400_000

export const count = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`

/** "a, b and c", with "and 4 more" past `most`. */
export function listed(names: readonly string[], most = 5, word: 'and' | 'or' = 'and'): string {
	const shown = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names
	if (shown.length < 2) return shown.join('')
	return `${shown.slice(0, -1).join(', ')} ${word} ${shown[shown.length - 1]}`
}

/**
 * @description A text somebody else chose, as a row shows it: on one line, without the characters nobody sees (some turn the
 *   direction of what is around them), and at most `most` characters, the last being "…" when more was there.
 */
export function cut(text: string, most = 60): string {
	const line = [...text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()]
	return line.length > most ? `${line.slice(0, most - 1).join('').trimEnd()}…` : line.join('')
}
const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1)

/** A folder as a sentence says it. */
export const folderName = (path: string) => (path === '' ? 'the whole vault' : path)

// ── Old servers and errors ──

export const UPDATE_SERVER = 'Your server needs an update for this. Settings → Oxidian → Updates says how.'
/** A server before 0.5 can't make an access without an end. It's said, never made up for with an end nobody chose. */
export const NO_END_UPDATE = "Your server needs an update before an access can go on without an end. Settings → Oxidian → Updates says how. Until then, choose when it ends."

/** Whether a refusal means the server is from before agents (every one of its agent routes answers so). */
export const isOldServer = (e: unknown) => e instanceof SyncError && e.code === 'not-found'

/** Whether an access without an end was refused because the server is from before those (it answers `bad-request`). */
export const refusesNoEnd = (e: unknown, days: number | null | undefined) => days === null && e instanceof SyncError && e.code === 'bad-request'

/** Whether files marked Private were refused: the server is from before an access could have them. */
export const refusesPrivate = (e: unknown) => e instanceof SyncError && e.code === 'no-private'
/** Said where it was asked for all the same. */
export const PRIVATE_UPDATE = "Your server needs an update before an access can get files you marked Private, so this one doesn't get them. Settings → Oxidian → Updates says how."

/** What a failed action says. `what`: what the refusal is about, where the server's own words are too general. */
export function errorText(e: unknown, what: 'agent' | 'exact' | 'exact-off' | 'claim' | 'lane' | 'new-agent'): string {
	if (e instanceof SyncError) {
		if (e.code === 'not-found') return what === 'agent' ? "That access isn't there any more." : what === 'lane' ? "That lane isn't there any more." : UPDATE_SERVER
		if (refusesPrivate(e)) return PRIVATE_UPDATE
		if (e.code === 'agent-ended') return 'That access has ended. Make a new one instead.'
		// Only a server before 0.5 counts them.
		if (e.code === 'conflict' && what === 'new-agent') return 'Your server allows no more than you have. End one you no longer use, or update your server: a newer one has no limit.'
		if (e.code === 'forbidden' && what === 'exact') return 'Only an admin, or whoever owns every file in the folder, can change that.'
		if (e.code === 'forbidden' && what === 'exact-off') return 'Only an admin, or whoever turned this on, can turn it off.'
		if (e.code === 'forbidden' && what === 'claim') return "Only the person who gave that access, or an admin, can free the folder. It also frees itself 5 minutes after the agent's computer is gone."
	}
	return e instanceof Error ? e.message : String(e)
}

// ── The list ──

export const ABOUT =
	'An access lets AI agents, such as Claude, work in this vault from their own computers. Any number of chats can use the same one. Each sees only the folders you gave it, and you can end it at any time.'

/** What it means that an access has files its person marked Private. */
const PRIVATE_MEANS =
	"The computer the AI works on then holds them, and the company that runs the AI gets what a chat reads. Other people still don't see them. But what the AI writes into a file others can already see, they see, also when it copies from a Private one. From then on, new files it makes in a shared folder wait for you to share them: see “Held back from others” in the sync settings."
/** Said wherever such an access is given or shown. (Oxidian's pages once advised to mark a note with passwords Private to keep it from an AI.) */
const PRIVATE_TOO = `files you marked Private, with any passwords or other secrets in them. ${PRIVATE_MEANS}`
/**
 * What keeps a file from an access that has Private files: its folders and its name, and nothing else (`agentSees`).
 * @param hidden - the hidden folders this one gives
 */
const staysOut = (hidden: readonly string[]): string =>
	`What still keeps a file from it: a folder you leave out, a hidden folder such as .obsidian${hidden.length ? " that you didn't add" : ''}, and a name known for logins (.env, *.pem…).`

/**
 * What an access without Private files doesn't give.
 * @param hidden - the hidden folders this one gives
 * → GOTCHA: files with logins are known by their NAME alone (`isSecretFile`), and a note never is one: `Passwords.md` is given.
 *   Never say here that logins are left out without saying that.
 */
export const neverIncluded = (hidden: readonly string[] = []): string =>
	`Never included: ${hidden.length ? 'other hidden folders' : 'hidden folders'} such as .obsidian, notes you marked Private, and login files known by their name (.env, *.pem…). A password in any other note or file is included.`
/**
 * What an access gives and leaves out beside its folders, a paragraph each.
 * @param privateToo - it has, or will have, files its person marked Private
 */
export const whatComes = (hidden: readonly string[], privateToo: boolean): string[] => (privateToo ? [`It gets what you can see in its folders, also ${PRIVATE_TOO}`, staysOut(hidden)] : [neverIncluded(hidden)])
export const give = (privateToo: boolean): string =>
	`Whole vault: chats can read and edit what you can, also what others share with you and what you add later, until you end it. ${privateToo ? `They also get ${PRIVATE_TOO} ${staysOut([])}` : neverIncluded()}`

/** On the page of an access made before Private files could be given, until its person gives them. */
export const NOT_PRIVATE = {
	name: "It doesn't get files you marked Private",
	/** Beside the button. (An AI that has read something has read it: no switch says it can be taken back.) */
	about: (hidden: readonly string[] = []) =>
		`Give them, and it gets what you can see in its folders, also notes with passwords or other secrets in them. ${PRIVATE_MEANS} ${staysOut(hidden)} You can't undo this, but you can still leave out folders or end the access.`,
	button: 'Give them too',
	/** The server can't give them. */
	never: 'Your notes marked Private are never given.'
} as const
/** After the press, by what the server says the access has now; null: its answer got lost, and it couldn't be asked again. */
export function privateGiven(name: string, has: boolean | null): string {
	if (has === null) return `Nobody can say yet whether “${cut(name)}” gets files you marked Private: the server's answer didn't come. Take it that it does, until its page says otherwise.`
	return has ? `“${cut(name)}” now gets files you marked Private.` : `“${cut(name)}” still doesn't get files you marked Private. Please try again.`
}
/** An access to the whole vault wasn't made: what it would have isn't what stood beside the button. */
export const READ_AGAIN = 'Your server has changed what an access gets since this was shown. Please read it again below, then give access.'
/** Above the list, once for all accesses that don't have them; null without one. */
export function notPrivateHint(names: readonly string[]): string | null {
	if (!names.length) return null
	return names.length === 1 ? `“${cut(names[0])}” doesn't get files you marked Private. Open it to change that.` : `${names.length} accesses don't get files you marked Private. Open each to change that.`
}

/**
 * The name an access to the whole vault gets by itself: the first not taken by one that still works. It's what its cursor
 * and a note's history call it; that it has the whole vault is said by its line in the list (`reachLine`).
 */
export function wholeName(taken: readonly string[]): string {
	const names = new Set(taken.map((n) => n.toLowerCase()))
	for (let n = 1; ; n++) {
		const name = n === 1 ? 'AI' : `AI ${n}`
		if (!names.has(name.toLowerCase())) return name
	}
}

/** What an access is doing or stopped by, the most pressing first. */
export type AgentState = 'ended' | 'expired' | 'deletes-held' | 'waiting' | 'working' | 'never-joined' | 'quiet'

/** Until when a server before 0.5 makes it wait, having asked for as much as that server allows; null when it doesn't. */
export function waitsUntil(agent: Agent, now: number): number | null {
	// (Gone from the contract: a newer server has no such limit and never sends it.)
	const { limitedUntil } = agent as { limitedUntil?: number | null }
	return limitedUntil && limitedUntil > now ? limitedUntil : null
}
export const waitText = (until: number) =>
	`Your server allows no more requests for now. It goes on by itself at ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. A newer server has no such limit.`

/** @param now - the reader's clock */
export function agentState(agent: Agent, now: number): AgentState {
	if (agent.ended !== null) return 'ended'
	if (agent.expires <= now) return 'expired'
	if (agent.deletesHeldUntil !== null && agent.deletesHeldUntil > now) return 'deletes-held'
	if (waitsUntil(agent, now)) return 'waiting'
	if (agent.working.length) return 'working'
	return agent.machines.length ? 'quiet' : 'never-joined'
}

/**
 * Whether its key is older than what the server remembers: computers and chats not heard of for `LIMITS.agentForgetMs` are
 * forgotten, so when none is listed it may have been used all the same.
 */
export const mayBeForgotten = (agent: Agent, now: number) => now - agent.keyMade > LIMITS.agentForgetMs
/** Said in place of "not yet" then. */
export const LONG_QUIET = 'Not used for 90 days'

/** When it was last used, in words; null when no computer is known that joined with the key it has now. */
export function lastThere(agent: Agent, now: number): string | null {
	const last = Math.max(0, ...agent.machines.map((m) => m.lastSeen))
	return last ? formatAgo(last, now) : null
}

/** "in 12 days", "tomorrow", "in 3 hours": how long until it ends. */
export function runsOut(expires: number, now: number): string {
	const left = expires - now
	if (left >= 1.5 * DAY_MS) return `in ${Math.round(left / DAY_MS)} days`
	if (left >= DAY_MS / 2) return 'in a day'
	const hours = Math.max(1, Math.round(left / 3_600_000))
	return `in ${count(hours, 'hour')}`
}

/** The line under an access's name in the list. One without an end says nothing about ending. */
export function agentLine(agent: Agent, now: number): string {
	const state = agentState(agent, now)
	if (state === 'ended') return `Ended ${formatAgo(agent.ended!, now)}`
	if (state === 'expired') return `Ended by itself ${formatAgo(agent.expires, now)}. Change it to give it more time.`
	const parts: string[] = []
	if (state === 'deletes-held') parts.push('Its deletes are stopped')
	else if (state === 'waiting') parts.push('Made to wait by your server')
	else if (state === 'working') parts.push(`In use in ${listed(agent.working.map((w) => cut(folderName(w.folder))), 2)}`)
	const last = lastThere(agent, now)
	if (last === null) parts.push(parts.length ? '' : mayBeForgotten(agent, now) ? LONG_QUIET : 'Not used yet')
	else if (state !== 'working') parts.push(`last used ${last}`)
	if (agent.unseen) parts.push(`${count(agent.unseen, 'file')} since you last looked`)
	if (hasEnd(agent.expires)) parts.push(`ends ${runsOut(agent.expires, now)}`)
	return capital(parts.filter(Boolean).join(' · '))
}

/** Another person's access, as an admin sees it: that it exists, not what it has or what was made. */
export function othersLine(agent: Agent, owner: string, now: number): string {
	const last = lastThere(agent, now)
	const parts = [`Given by ${cut(owner)}`, last ? `last used ${last}` : mayBeForgotten(agent, now) ? LONG_QUIET.toLowerCase() : 'not used yet']
	if (hasEnd(agent.expires)) parts.push(`ends ${runsOut(agent.expires, now)}`)
	return parts.join(' · ')
}

/** How much it asked of the server today, or null where the server doesn't say. */
export const requestsLine = (agent: Agent): string | null => (agent.requestsToday === undefined ? null : `Requests today: ${agent.requestsToday.toLocaleString('en-US')}`)

// ── Folders ──

const CHOICE_WORDS: Record<FolderChoice, string> = { edit: 'Read and edit', propose: 'Propose changes', read: 'Read only', hidden: 'Not visible' }
/** The choices for a folder, from least to most, as the menu lists them. */
export const CHOICES: readonly { choice: FolderChoice; label: string }[] = (['hidden', 'read', 'propose', 'edit'] as const).map((choice) => ({ choice, label: CHOICE_WORDS[choice] }))

/** What an access has, one line per folder ("Projects/Site: propose changes"). */
export const folderLines = (folders: readonly AgentFolder[]) => chosenFolders(folders).map((f) => ({ path: f.path, text: `${f.path === '' ? 'The whole vault' : cut(f.path, 120)}: ${CHOICE_WORDS[f.choice].toLowerCase()}` }))

/** The same on one line, for the list: "The whole vault (read and edit), except Diary". */
export function reachLine(folders: readonly AgentFolder[]): string {
	const all = chosenFolders(folders)
	const given = all.filter((f) => f.choice !== 'hidden').map((f) => `${cut(folderName(f.path))} (${CHOICE_WORDS[f.choice].toLowerCase()})`)
	const hidden = all.filter((f) => f.choice === 'hidden').map((f) => cut(f.path))
	return capital(`${listed(given, 3)}${hidden.length ? `, except ${listed(hidden, 3)}` : ''}`)
}

/**
 * @description What the chosen folders amount to, under the folder list. A folder with something else chosen inside it is
 *   "the rest of" it, and what's kept out is always said: the person decides by this whether it really is.
 */
export function foldersSummary(folders: readonly AgentFolder[]): string {
	const all = chosenFolders(folders)
	/** The folders with one choice, each "the rest of" itself when one inside it has more. */
	const named = (choice: FolderChoice, more: readonly FolderChoice[]) =>
		all
			.filter((f) => f.choice === choice)
			.map((f) => {
				const inside = all.some((o) => o !== f && more.includes(o.choice) && within(o.path, f.path))
				return inside ? `the rest of ${f.path === '' ? 'the vault' : f.path}` : folderName(f.path)
			})
	const edit = named('edit', [])
	const propose = named('propose', ['edit'])
	const read = named('read', ['edit', 'propose'])
	const hidden = named('hidden', ['edit', 'propose', 'read'])
	if (!edit.length && !propose.length && !read.length) return 'Chats see nothing yet.'
	const parts: string[] = []
	if (edit.length) parts.push(`Chats can read and edit ${listed(edit)}.`)
	if (propose.length) parts.push(`They can read ${listed(propose)} and propose changes: each piece of work goes into a lane, and you merge what you want.`)
	if (read.length) parts.push(`They can${parts.length ? ' only' : ''} read ${listed(read)}.`)
	if (hidden.length) parts.push(`They can't see ${listed(hidden, 10)}.`)
	if (all.some((f) => f.path === '' && f.choice === 'propose')) parts.push('A lane is for a folder, so files at the very top of the vault, in no folder, stay as they are.')
	if (!edit.length && !propose.length) parts.push("They can't write anywhere, so nothing they make is kept. Choose “Propose changes” or “Read and edit” for a folder.")
	return parts.join(' ').replace(/^They/, 'Chats')
}

/** What the form says about hidden folders (`AgentHidden`). */
export const HIDDEN = {
	about: "Folders whose name starts with a dot are closed, unless you add them here. What chats may do in one is what they may do in the folder it's in.",
	/** What those in the list give. */
	inside: 'Chats get everything in them, except login files known by their name (.env, *.pem…) and the settings of Obsidian and Git.',
	/** (What an agent writes there can run on a person's own computer: they have to know before they add one, so it's always shown.) */
	runs: "Other programs run what is in some hidden folders, such as .claude and .vscode, by themselves. Add those only for chats you'd let run commands on your computer, and on those of people you share the folder with.",
	hint: "Type a name (.scratch) for every folder of that name, or a place (Projects/Site/.scratch) for only that one. One at the very top of the vault is yours alone and can't be given.",
	exact: "Every file there stays exactly as it was written, for everyone in the vault. Notes there then can't be edited by two at the same time. Update Oxidian on every device first: on an older one, a new note made there stays on that device, without a message.",
	/** A file of a hidden folder can't be opened in Obsidian, though it's on this device. */
	notShown: (path: string) => `${path} is in a hidden folder. Obsidian doesn't show those, so it can't be opened here.`,
	/** Why the form can't be saved: a name was typed and the button beside it not pressed. */
	notAdded: 'Add the hidden folder you typed, or clear it.',
	/** The server took the rest and dropped this. */
	dropped: 'Your server needs an update before hidden folders can be given, so they stay closed. Settings → Oxidian → Updates says how.'
} as const

/** A hidden folder an access gives, in words: one chosen by name is any folder of that name. */
export const hiddenLine = (entry: string): string => (entry.includes('/') ? cut(entry, 120) : `Every ${cut(entry, 120)} in its folders`)

/** A warning when the whole vault is chosen, or null. */
export const wholeVaultWarning = (folders: readonly AgentFolder[]): string | null =>
	folders.some((f) => f.path === '' && f.level !== 'hidden')
		? "The whole vault is everything in it, also what others share with you and what you add later. Text in a note can try to mislead an agent, so leave out what it doesn't need."
		: null

// ── The chats and computers that use it ──

const WEEK_MS = 7 * DAY_MS
/** Splits chats or computers at those not heard of for a week: many cloud computers come once and never again. */
export function splitQuiet<T>(items: readonly T[], last: (item: T) => number, now: number): { recent: T[]; quiet: T[] } {
	return { recent: items.filter((i) => last(i) > now - WEEK_MS), quiet: items.filter((i) => last(i) <= now - WEEK_MS) }
}

/** The computer's name in the list, and the line under it. */
export function machineLine(machine: AgentMachine, now: number): { name: string; desc: string } {
	const parts = [`last there ${formatAgo(machine.lastSeen, now)}`, `joined ${formatAgo(machine.created, now)}`]
	if (machine.chats?.length) parts.push(count(machine.chats.length, 'chat'))
	if (machine.country) parts.push(countryName(machine.country))
	if (machine.build) parts.push(`version ${cut(machine.build, 20)}`)
	return { name: isTools(machine.deviceId) ? 'Requests without the program' : cut(machine.name), desc: capital(parts.join(' · ')) }
}
/** The stand-in for a computer that requests with the key alone come under. */
const isTools = (deviceId: string) => deviceId.startsWith('tools-')

/** An id's own part: without a word in front that all of a kind share ("session_…"). */
const idPart = (id: string) => id.replace(/^[a-z]{1,12}_(?=.{8})/i, '')
/**
 * @description The ids as rows show them: the first 8 characters, and more where two would read the same.
 * @returns the short form of each id
 */
export function shortIds(ids: readonly string[]): Map<string, string> {
	const out = new Map<string, string>()
	let open = [...new Set(ids)]
	for (let length = 8; open.length; length += 4) {
		const by = new Map<string, string[]>()
		for (const id of open) {
			const short = idPart(id).slice(0, length)
			by.set(short, [...(by.get(short) ?? []), id])
		}
		open = []
		for (const [short, same] of by) {
			// Told apart, or as long as they are and still the same but for the word in front: shown whole.
			if (same.length === 1) out.set(same[0], cut(short, 40))
			else if (same.every((id) => idPart(id).length <= length)) for (const id of same) out.set(id, cut(id, 40))
			else open.push(...same)
		}
	}
	return out
}

/** What a chat is called on its own row. */
export function chatTitle(chat: AgentChatLabel): string {
	if (chat.kind === 'unnamed') return chat.name ? `${cut(chat.name)}, not known which chat` : "Chats that didn't say which they are"
	return chat.name ? cut(chat.name) : chat.kind === 'connection' ? 'A connection over MCP' : 'A chat without a name'
}

/** The line under a chat's name: what it is, where it was last, when, and what it changed. */
export function chatLine(chat: AgentChat, now: number): string {
	const kind = { chat: 'Chat', connection: 'Connection over MCP, usually one chat', unnamed: 'Can be several chats' }[chat.kind] ?? 'Chat'
	const parts = [kind]
	if (!isTools(chat.deviceId)) parts.push(`on ${cut(chat.machine)}`)
	parts.push(`last there ${formatAgo(chat.last, now)}`)
	parts.push(chat.files ? `${count(chat.files, 'file')}${chat.unseen ? `, ${chat.unseen} new to you` : ''}` : 'changed nothing')
	return parts.join(' · ')
}

/** A chat within a sentence ("Fix the header (4f3c2a1b)"). `short`: its id as rows show it. */
export function chatRef(chat: AgentChatLabel, short: string): string {
	if (chat.kind === 'unnamed') {
		if (chat.name) return `a chat of ${cut(chat.name, 40)}`
		return chat.machine && !isTools(chat.id) ? `a chat on ${cut(chat.machine, 40)} that didn't say which` : "a chat that didn't say which"
	}
	if (chat.kind === 'connection') return chat.name ? `${cut(chat.name, 40)}, over MCP` : 'a connection over MCP'
	return chat.name ? `${cut(chat.name, 40)} (${short})` : `chat ${short}`
}

/**
 * @description Who changed a file, as far as it's known: the chats known for sure, then those of which it was one.
 * @param ref - a chat within a sentence, by its id
 * @returns null when nobody can say
 */
export function whoText(by: readonly AgentChangeBy[] | undefined, ref: (id: string) => string): string | null {
	if (!by?.length) return null
	const sure = by.filter((b) => b.chats.length === 1).map((b) => ref(b.chats[0]))
	const unsure = by.filter((b) => b.chats.length > 1).map((b) => `one of these chats: ${listed(b.chats.map(ref), 4, 'or')}`)
	return `by ${[...(sure.length ? [listed(sure, 4)] : []), ...unsure].join('; also by ')}`
}

/** One chat's part in a file, for its own list: what it did, when, and who else it may have been or who else was at it. */
export function chatsPart(change: AgentChange, chat: string, ref: (id: string) => string): { action: AgentChange['action']; last: number; who: string | null } {
	const mine = change.by?.filter((b) => b.chats.includes(chat)) ?? []
	const own = mine.find((b) => b.chats.length === 1) ?? mine[0]
	if (!own) return { action: change.action, last: change.last, who: null }
	const maybe = own.chats.filter((id) => id !== chat)
	const others = change.by!.filter((b) => !b.chats.includes(chat))
	const said = [...(maybe.length ? [`this chat or ${listed(maybe.map(ref), 4, 'or')}: it isn't known which`] : []), ...(others.length ? [`also changed ${whoText(others, ref)!}`] : [])]
	return { action: own.action, last: own.last, who: said.join('; ') || null }
}

/**
 * @description What stands where no chat is listed. Computers whose program named no chat are listed as such only, and files
 *   from before the server kept chats have none: with either, it was used.
 * @returns null once it has ended: its computers are forgotten then, and nothing says whether it was used
 */
export function noChats(agent: Agent, use: { machines: number; unknown: number }, now: number): string | null {
	if (agent.ended !== null) return null
	if (use.machines || use.unknown) return 'It was used, but no chat has said which one it is.'
	return mayBeForgotten(agent, now) ? `${LONG_QUIET}.` : 'No chat has used it yet.'
}

/** The same for its computers, which the server forgets as it ends. */
export function noComputers(agent: Agent, now: number): string {
	if (agent.ended !== null) return 'Signed out when it ended. “What happened to it” says which had joined.'
	return mayBeForgotten(agent, now) ? `${LONG_QUIET}.` : 'None has joined with its key yet.'
}

export const CHATS = {
	/** Under the row for files of which nobody can say who changed them. */
	unknown: 'Changed before your server kept which chat it was.',
	quiet: (n: number) => `Not there for a week (${n})`
} as const

/** "Germany" for "DE"; the letters themselves when they aren't a country the computer knows. */
export function countryName(code: string): string {
	try {
		return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
	} catch {
		// RECOVER: not two letters after all: shown as it came.
		return code
	}
}

/** One entry of what is written down about an access. */
export function logLine(entry: AgentLogEntry): string {
	const detail = entry.detail ?? ''
	switch (entry.kind) {
		case 'made':
			return 'You made it.'
		case 'edited':
			return 'You changed its name, colour, folders or end, or gave it files you marked Private.'
		case 'new-key':
			return 'You gave it a new key. The old one stopped working.'
		case 'ended':
			return 'It was ended.'
		case 'joined':
			return detail ? `A new computer joined: ${cut(detail)}.` : 'A new computer joined.'
		case 'refused':
			return `An agent tried something it may not do${/^\d+$/.test(detail) ? `, ${count(Number(detail), 'time')} in an hour` : ''}. Nothing happened.`
		case 'deletes-held':
			return `${LIMITS.agentDeletesHour} files were deleted in an hour, so its deletes were stopped.`
		case 'limited':
			return detail === 'history'
				? 'So much of what others wrote was replaced or deleted that no more of it could be kept for you, so it was refused. What was made with this access can still be changed.'
				: 'Too much was asked for or changed in a short time, so it was made to wait.'
	}
}

export const DELETES_HELD = `${LIMITS.agentDeletesHour} files were deleted with it in an hour, so the server stopped its deletes. They go on by themselves once that hour is over, or now if you allow it: for an hour nothing stops them then. To stop them for good, end the access. Everything deleted is under Recently deleted for 30 days.`

// ── The form ──

/** How long an access may be given, in days, with words. "Never" comes before these. */
export const DAY_CHOICES: readonly { days: number; label: string }[] = [
	{ days: 1, label: 'A day' },
	{ days: 7, label: 'A week' },
	{ days: 30, label: '30 days' },
	{ days: 90, label: '90 days' },
	{ days: 365, label: 'A year' }
]

/** Beside an access's folders, when files in them stay out of it (`AgentChanges.leftOut`). */
export const LEFT_OUT = "Some files in these folders aren't given to it: somebody who would see a new file there can't see those files."

export const FORM = {
	name: 'What you call it. Shown on its cursor, its files and its folders.',
	folders:
		"Chats see nothing else in the vault. A folder has what the folder above it has, unless you choose something else for it. With “Propose changes” they read a folder and put their changes beside it, in lanes, for you to merge.",
	/** Under the list, once a folder is kept out of one that is given. */
	rename: 'Rename a folder you keep out in Obsidian only: renamed in another program, or while Obsidian is closed, it counts as a new folder and has what the folder above it has.',
	/** Under the list, while a folder is on screen whose "Read only" can't be chosen. */
	proposedAbove: "Below a folder with “Propose changes” you can't choose “Read only”: a lane is for everything in its folder.",
	end: "You can end it yourself whenever you want. If you choose a time, nobody gets in with it after that until you give it more. What was made stays.",
	newFolder: "Its path in the vault. It appears once a chat writes there."
} as const

/** What a name can't be, or null. */
export function nameProblem(name: string): string | null {
	const text = name.trim()
	if (!text) return 'Give it a name.'
	return text.length > LIMITS.nameMax ? `That name is too long (${LIMITS.nameMax} characters at most).` : null
}

// ── The key ──

export const KEY = {
	about: 'Give the instruction to each chat that should use this access, as many as you like. It says how to join, which folders it has, and how to keep its work safe.',
	once: 'The instruction can be copied only now. Keep it somewhere safe if more chats are to use this later: a new key signs out all that have this one.',
	withKey: 'Paste it into your chat with the agent. It has the key in it, so whoever can read that chat can use it.',
	withoutKey: 'For an agent whose own settings can hold a secret: put the key there, named OXIDIAN_KEY. Whoever can use those settings can read it.',
	mcp: "For an agent that can't run programs but can use an MCP server: give it this address, and the key as its bearer token (the authorization header).",
	unsafe: "Your server's address doesn't start with https://, so others on the network could read the key. The agent's program refuses to use it."
} as const

/** Beside "New key", before it's pressed. */
export const NEW_KEY = "The instruction can't be copied again. “New key” makes a new one and signs out every chat and computer: for when it's lost, or a computer is there that you don't know."
/** The window was closed before the key could be shown, and what had been made couldn't be ended. */
export const UNSEEN_LEFT = (name: string) => `“${name}” was made, but its key was never shown. End it in Settings → Oxidian → Sync → AI access.`
export const newKeyConfirm = (name: string) => `The old key of ${name} stops working at once, for every chat, and every computer is signed out. Give the new instruction to the chats that should go on. What was made stays.`
export const endConfirm = (name: string) => `${name} stops at once, for every chat on every computer, and its key never works again. Its open lanes close too. What was made stays in the vault, in the lanes as well.`

// ── What was made ──

const ACTION_WORDS: Record<AgentChange['action'], string> = { new: 'New', changed: 'Changed', moved: 'Moved', deleted: 'Deleted' }
export const actionWord = (change: Pick<AgentChange, 'action'>) => ACTION_WORDS[change.action]

/**
 * @description The line under a file: where it is, where it was, when, and who it was when that's known.
 * @param change - the file; `action` and `last` are one chat's own in that chat's list
 */
export function changeLine(change: Pick<AgentChange, 'path' | 'action' | 'from' | 'last'>, now: number, who: string | null = null): string {
	const folder = change.path.includes('/') ? change.path.slice(0, change.path.lastIndexOf('/')) : 'top of the vault'
	const parts = [cut(folder, 120)]
	if (change.action === 'moved' && change.from) parts.push(`was ${cut(change.from, 120)}`)
	parts.push(formatAgo(change.last, now))
	if (who) parts.push(who)
	return parts.join(' · ')
}

/** The files split at when the person last looked. */
export function splitChanges(changes: readonly AgentChange[], seen: number): { fresh: AgentChange[]; earlier: AgentChange[] } {
	return { fresh: changes.filter((c) => c.last > seen), earlier: changes.filter((c) => c.last <= seen) }
}

// ── Folders: exact files and claims ──

/** Before a folder's files are kept exactly as written. `notes`: how many live notes are in it now. */
export function exactConfirm(folder: string, notes: number): string {
	const now = notes
		? ` ${notes === 1 ? 'The note' : `The ${count(notes, 'note')}`} already in it ${notes === 1 ? 'goes' : 'go'} on working as before; new ones don't.`
		: ''
	return `Every new file in ${folder} is then kept exactly as one device wrote it: never merged with someone else's changes, and not edited together live, notes included. If two people change one at the same time, both versions are kept.${now} This is for everyone in the vault, so update Oxidian on every device first: on an older one, a new note made there stays on that device, without a message.`
}
export const exactOffConfirm = (folder: string) => `New notes in ${folder} can be edited together again, on every device. Notes already kept exactly stay that way.`

/** Who has a folder, as the menu says it. */
export const claimTitle = (claim: Claim) => `Free this folder (an agent with “${cut(claim.name, 40)}” has it)`
export const claimInfo = (claim: Claim) => `An agent with “${cut(claim.name, 40)}” is working in this folder`
export const freeConfirm = (claim: Claim) =>
	`An agent with the access “${cut(claim.name)}”, on the computer “${cut(claim.machine)}”, asked to be the only one writing in ${claim.folder}. Freed, another can take it, and the first one's changes there may then be refused. You can always write there yourself.`

// ── Lanes ──

export const LANES_HELP = "A lane holds one piece of work on a folder without touching the folder, so many chats can work beside each other. Look at each here, then merge what you want, or discard it."

/** The line under a lane's name: what it is about, how much, and who opened it, down to the chat when that's known. */
export function laneLine(lane: Lane, now: number): string {
	const shorts = shortIds((lane.chats ?? []).map((c) => c.id))
	const chats = (lane.chats ?? []).map((c) => chatRef(c, shorts.get(c.id)!))
	const access = lane.agentId === null ? cut(lane.by) : `an agent with “${cut(lane.by, 40)}”`
	const who = !chats.length ? access : `${chats.length > 1 ? `one of these chats: ${listed(chats, 4, 'or')}` : chats[0]}, with “${cut(lane.by, 40)}”`
	return `Changes to ${cut(lane.base, 120)} · ${lane.files ? count(lane.files, 'file') : 'nothing changed yet'} · opened ${formatAgo(lane.created, now)} by ${who}`
}

const CHANGE_WORDS: Record<LaneFile['change'], string> = { new: 'New', changed: 'Changed', deleted: 'Deletes it' }
export const laneChangeWord = (file: LaneFile) => CHANGE_WORDS[file.change]

/** What a lane's file needs, beside its name. */
export function laneStateText(file: LaneFile, base: string): string {
	if (file.blocked) return ERROR_MESSAGES[file.blocked]
	if (file.state === 'same') return `Already the same in ${base}`
	if (file.state === 'conflict') return `Also changed in ${base}: choose which to keep`
	return ''
}

/** Whose version of a file can stand. One nobody can merge can only be left in the lane, or given up for the folder's. */
export function keepChoices(file: Pick<LaneFile, 'blocked'>, base: string): { value: '' | 'lane' | 'base'; label: string }[] {
	const theirs = { value: 'base' as const, label: `Keep what's in ${base}` }
	if (file.blocked) return [{ value: '', label: 'Leave it in the lane' }, theirs]
	return [{ value: '', label: 'Choose…' }, { value: 'lane', label: "Keep the lane's" }, theirs]
}

export const mergeButton = (n: number) => (n ? `Merge ${count(n, 'file')}` : 'Merge')
/** No count of files: those a person put in the lane's folder stay, and only the server knows which they are. */
export const discardConfirm = (lane: Lane) =>
	`${lane.files ? `What ${lane.agentId === null ? cut(lane.by) : 'agents'} made in ${lane.folder} goes to Recently deleted for 30 days. Files anyone else put there stay. ` : ''}${lane.base} stays as it is.`
/** Nothing was discarded: files aren't as they were shown. */
export const discardLeft = (n: number) => `Nothing was discarded: ${n ? count(n, 'file') : 'the lane'} changed while you were looking. Look again, then discard it.`

/** What a merge did, over all its calls. */
export function mergedNotice(result: Pick<LaneMergeResult, 'merged' | 'conflicts' | 'refused' | 'changed'>, base: string): string {
	const parts = [result.merged.length ? `${count(result.merged.length, 'file')} merged into ${base}.` : 'Nothing was merged.']
	if (result.changed.length) parts.push(`${count(result.changed.length, 'file')} changed while you were looking, so ${result.changed.length === 1 ? 'it was' : 'they were'} left alone: look again, then merge.`)
	if (result.conflicts.length) parts.push(`${count(result.conflicts.length, 'file')} changed in both places: choose which to keep.`)
	if (result.refused.length) parts.push(`You can't change ${listed(result.refused, 3)} in ${base}.`)
	return parts.join(' ')
}
export const MOVED_ON = 'Changed since you looked. Look again before you merge it.'

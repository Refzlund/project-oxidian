/*
	──────────────────────────────
	   What the agent screens say
	──────────────────────────────
	Rows, notices and confirms about agents, exact folders and lanes. Pure, so every sentence is tested against what it
	describes. Written for people who aren't programmers: a computer, not a machine or a session.

	→ KEY: names of agents, computers, files and folders come from others. Everything here is plain text, shown as text
	  (never as HTML); in the marks' stylesheet it goes through `cssString` (`marks.ts`).
*/

import { ERROR_MESSAGES, LIMITS, SyncError, type Agent, type AgentChange, type AgentFolder, type AgentLogEntry, type AgentMachine, type Claim, type Lane, type LaneFile, type LaneMergeResult, type Level } from '@oxidian/protocol'
import { within } from '@oxidian/sync-client'
import { formatAgo } from '../status-text'

const DAY_MS = 86_400_000

export const count = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`

/** "a, b and c", with "and 4 more" past `most`. */
export function listed(names: readonly string[], most = 5): string {
	const shown = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names
	if (shown.length < 2) return shown.join('')
	return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}

/** A folder as a sentence says it. */
export const folderName = (path: string) => (path === '' ? 'the whole vault' : path)

// ── Old servers and errors ──

export const UPDATE_SERVER = 'Update your server to work with agents. Settings → Oxidian → Updates says how.'

/** Whether a refusal means the server is from before agents (every one of its agent routes answers so). */
export const isOldServer = (e: unknown) => e instanceof SyncError && e.code === 'not-found'

/** What a failed action says. `what`: what the refusal is about, where the server's own words are too general. */
export function errorText(e: unknown, what: 'agent' | 'exact' | 'exact-off' | 'claim' | 'lane' | 'new-agent'): string {
	if (e instanceof SyncError) {
		if (e.code === 'not-found') return what === 'agent' ? "That agent isn't there any more." : what === 'lane' ? "That lane isn't there any more." : UPDATE_SERVER
		if (e.code === 'agent-ended') return 'That agent has been ended. Make a new one instead.'
		if (e.code === 'conflict' && what === 'new-agent') return `You already have ${LIMITS.agentsMax} agents. End one you no longer use first.`
		if (e.code === 'forbidden' && what === 'exact') return 'Only an admin, or whoever owns every file in the folder, can change that.'
		if (e.code === 'forbidden' && what === 'exact-off') return 'Only an admin, or whoever turned this on, can turn it off.'
		if (e.code === 'forbidden' && what === 'claim') return "Only the person that agent works for, or an admin, can free the folder. It also frees itself 5 minutes after the agent's computer is gone."
	}
	return e instanceof Error ? e.message : String(e)
}

// ── An agent's row ──

/** What an agent is doing or stopped by, the most pressing first. */
export type AgentState = 'ended' | 'expired' | 'deletes-held' | 'limited' | 'working' | 'never-joined' | 'quiet'

/** @param now - the reader's clock */
export function agentState(agent: Agent, now: number): AgentState {
	if (agent.ended !== null) return 'ended'
	if (agent.expires <= now) return 'expired'
	if (agent.deletesHeldUntil !== null && agent.deletesHeldUntil > now) return 'deletes-held'
	if (agent.limitedUntil !== null && agent.limitedUntil > now) return 'limited'
	if (agent.working.length) return 'working'
	return agent.machines.length ? 'quiet' : 'never-joined'
}

/** When one of its computers was last there, in words; null when none ever joined with the key it has now. */
export function lastThere(agent: Agent, now: number): string | null {
	const last = Math.max(0, ...agent.machines.map((m) => m.lastSeen))
	return last ? formatAgo(last, now) : null
}

/** "in 12 days", "tomorrow", "in 3 hours": how long until it runs out. */
export function runsOut(expires: number, now: number): string {
	const left = expires - now
	if (left >= 1.5 * DAY_MS) return `in ${Math.round(left / DAY_MS)} days`
	if (left >= DAY_MS / 2) return 'in a day'
	const hours = Math.max(1, Math.round(left / 3_600_000))
	return `in ${count(hours, 'hour')}`
}

/** The line under an agent's name in the list. */
export function agentLine(agent: Agent, now: number): string {
	const state = agentState(agent, now)
	if (state === 'ended') return `Ended ${formatAgo(agent.ended!, now)}`
	if (state === 'expired') return `Ran out ${formatAgo(agent.expires, now)}. Change it to give it more time.`
	const parts: string[] = []
	if (state === 'deletes-held') parts.push('Its deletes are stopped')
	else if (state === 'limited') parts.push('Made to wait: it asked for or changed too much')
	else if (state === 'working') parts.push(`Working in ${listed(agent.working.map((w) => folderName(w.folder)), 2)}`)
	const last = lastThere(agent, now)
	if (last === null) parts.push(parts.length ? '' : 'Not joined yet: give it its instruction')
	else if (state !== 'working') parts.push(`last there ${last}`)
	if (agent.unseen) parts.push(`${count(agent.unseen, 'file')} since you last looked`)
	parts.push(`runs out ${runsOut(agent.expires, now)}`)
	const line = parts.filter(Boolean).join(' · ')
	return line.slice(0, 1).toUpperCase() + line.slice(1)
}

/** Another person's agent, as an admin sees it: that it exists, not what it has or made. */
export function othersLine(agent: Agent, owner: string, now: number): string {
	const last = lastThere(agent, now)
	return `${owner}'s agent · ${last ? `last there ${last}` : 'not joined yet'} · runs out ${runsOut(agent.expires, now)}`
}

const LEVEL_WORDS: Record<Level, string> = { edit: 'Read and edit', read: 'Read only', hidden: 'Not visible' }
/** The choices for a folder, in the order the menu lists them. */
export const LEVELS: readonly { level: Level; label: string }[] = [
	{ level: 'hidden', label: LEVEL_WORDS.hidden },
	{ level: 'read', label: LEVEL_WORDS.read },
	{ level: 'edit', label: LEVEL_WORDS.edit }
]
export const levelWords = (level: Level) => LEVEL_WORDS[level]

/** What an agent has, one line per folder ("Projects/Site: read only"). */
export const folderLines = (folders: readonly AgentFolder[]) => folders.map((f) => ({ path: f.path, text: `${f.path === '' ? 'The whole vault' : f.path}: ${LEVEL_WORDS[f.level].toLowerCase()}` }))

/**
 * @description What the chosen folders amount to, under the folder list. A folder with something else chosen inside it is
 *   "the rest of" it, and what's kept out is always said: the person decides by this whether it really is.
 */
export function foldersSummary(folders: readonly AgentFolder[]): string {
	const at = (level: Level) => folders.filter((f) => f.level === level)
	/** The folder, or the rest of it when one inside it has more. */
	const named = (f: AgentFolder, more: readonly Level[]) => {
		const inside = folders.some((o) => o !== f && more.includes(o.level) && within(o.path, f.path))
		return inside ? `the rest of ${f.path === '' ? 'the vault' : f.path}` : folderName(f.path)
	}
	const edit = at('edit').map((f) => folderName(f.path))
	const read = at('read').map((f) => named(f, ['edit']))
	const hidden = at('hidden').map((f) => named(f, ['edit', 'read']))
	if (!edit.length && !read.length) return 'It sees nothing yet.'
	const parts: string[] = []
	if (edit.length) parts.push(`It can read and edit ${listed(edit)}.`)
	if (read.length) parts.push(`It can ${edit.length ? 'only read' : 'read'} ${listed(read)}.`)
	if (hidden.length) parts.push(`Except ${listed(hidden, 10)}, which it can't see.`)
	if (!edit.length) parts.push("It can't write anywhere, so nothing it makes is kept. Give it a folder of its own to edit.")
	return parts.join(' ')
}

/** A warning when the whole vault is chosen, or null. */
export const wholeVaultWarning = (folders: readonly AgentFolder[]): string | null =>
	folders.some((f) => f.path === '' && f.level !== 'hidden')
		? 'The whole vault is everything in it, also what you add later. Something an agent reads can trick it, so give it only the folders it needs.'
		: null

/** The computer's name in the list, and the line under it. */
export function machineLine(machine: AgentMachine, now: number): { name: string; desc: string } {
	const tools = machine.deviceId.startsWith('tools-')
	const parts = [`last there ${formatAgo(machine.lastSeen, now)}`, `joined ${formatAgo(machine.created, now)}`]
	if (machine.country) parts.push(countryName(machine.country))
	if (machine.build) parts.push(`version ${machine.build}`)
	const line = parts.join(' · ')
	return { name: tools ? 'Requests without the program' : machine.name, desc: line.slice(0, 1).toUpperCase() + line.slice(1) }
}

/** "Germany" for "DE"; the letters themselves when they aren't a country the computer knows. */
export function countryName(code: string): string {
	try {
		return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
	} catch {
		// RECOVER: not two letters after all: shown as it came.
		return code
	}
}

/** One entry of what is written down about an agent. */
export function logLine(entry: AgentLogEntry): string {
	const detail = entry.detail ?? ''
	switch (entry.kind) {
		case 'made':
			return 'You made it.'
		case 'edited':
			return 'You changed its name, colour, folders or end date.'
		case 'new-key':
			return 'You gave it a new key. The old one stopped working.'
		case 'ended':
			return 'It was ended.'
		case 'joined':
			return detail ? `A new computer joined: ${detail}.` : 'A new computer joined.'
		case 'refused':
			return `It tried something it may not do${/^\d+$/.test(detail) ? `, ${count(Number(detail), 'time')} in an hour` : ''}. Nothing happened.`
		case 'deletes-held':
			return `It deleted ${LIMITS.agentDeletesHour} files in an hour, so its deletes were stopped.`
		case 'limited':
			return detail === 'history'
				? "It replaced or deleted so much of what others wrote that no more of it could be kept for you, so it was refused. It can still change what it made itself."
				: 'It asked for or changed too much in a short time, so it was made to wait.'
	}
}

export const DELETES_HELD = `It deleted ${LIMITS.agentDeletesHour} files in an hour, so the server stopped its deletes. If that's what you wanted, let it go on for another hour. Everything it deleted is under Recently deleted for 30 days.`
export const limitedText = (until: number) =>
	`It made more than ${LIMITS.agentRequestsHour.toLocaleString('en-US')} requests in an hour, or your agents together used up their half of what your server can do in a day, so the server makes it wait until ${new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. It goes on by itself then.`

// ── The form ──

/** How long an agent may be given, in days, with words. */
export const DAY_CHOICES: readonly { days: number; label: string }[] = [
	{ days: 1, label: 'A day' },
	{ days: 7, label: 'A week' },
	{ days: 30, label: '30 days' },
	{ days: 90, label: '90 days' },
	{ days: 365, label: 'A year' }
]

/** Beside an agent's folders, when files in them stay out of it (`AgentChanges.leftOut`). */
export const LEFT_OUT = "Some files in these folders aren't given to the agent: somebody who would see a new file there can't see those files."

export const FORM = {
	name: 'What you call it. Shown on its cursor, its files and its folders.',
	folders:
		"The agent sees nothing else in the vault, and never a note you marked Private. A folder has what the folder above it has, unless you choose something else for it. Rename a folder you keep from it in Obsidian only: renamed in another program, or while Obsidian is closed, it counts as a new folder and has what the folder above it has.",
	includePrivate: 'Off, it never sees notes you marked Private, not even in its folders.',
	days: "After this it can't get in any more. You can give it more time whenever you want. What it made stays.",
	newFolder: "Add a folder that isn't in the vault yet. It appears when the agent first writes there."
} as const

/** What a name can't be, or null. */
export function nameProblem(name: string): string | null {
	const text = name.trim()
	if (!text) return 'Give it a name.'
	return text.length > LIMITS.nameMax ? `That name is too long (${LIMITS.nameMax} characters at most).` : null
}

// ── The key ──

export const KEY = {
	once: "The key is shown only now. Oxidian doesn't keep it. If you lose it, make a new one.",
	withKey: 'Paste it into your chat with the agent. It has the key in it, so whoever can read that chat can use it.',
	withoutKey: 'For an agent whose own settings can hold a secret: put the key there, named OXIDIAN_KEY. Whoever can use those settings can read it.',
	mcp: "For an agent that can't run programs but can use an MCP server: give it this address, and the key as its bearer token (the authorization header).",
	unsafe: "Your server's address doesn't start with https://, so others on the network could read the key. The agent's program refuses to use it."
} as const

export const newKeyConfirm = (name: string) => `${name}'s old key stops working at once, and every computer it's on is signed out. Give it the new instruction afterwards. What it made stays.`
export const endConfirm = (name: string) => `${name} stops at once, on every computer, and its key never works again. Its open lanes close too. What it made stays in the vault, in its lanes as well.`

// ── What it made ──

const ACTION_WORDS: Record<AgentChange['action'], string> = { new: 'New', changed: 'Changed', moved: 'Moved', deleted: 'Deleted' }
export const actionWord = (change: AgentChange) => ACTION_WORDS[change.action]

/** The line under a file: where it is, where it was, and when. */
export function changeLine(change: AgentChange, now: number): string {
	const folder = change.path.includes('/') ? change.path.slice(0, change.path.lastIndexOf('/')) : 'top of the vault'
	const parts = [folder]
	if (change.action === 'moved' && change.from) parts.push(`was ${change.from}`)
	parts.push(formatAgo(change.last, now))
	return parts.join(' · ')
}

/** Its files split at when the person last looked. */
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
export const claimTitle = (claim: Claim) => `Free this folder (${claim.name} has it)`
export const claimInfo = (claim: Claim) => `${claim.name} is working in this folder`
export const freeConfirm = (claim: Claim) =>
	`${claim.name} asked to be the only agent writing in ${claim.folder}, from the computer "${claim.machine}". Freed, another agent can take it, and ${claim.name}'s changes there may then be refused. You can always write there yourself.`

// ── Lanes ──

export const LANES_HELP = "A lane holds an agent's changes to a folder without touching the folder. Look at them here, then merge what you want, or discard the lane."

/** The line under a lane's name. */
export function laneLine(lane: Lane, now: number): string {
	const what = lane.files ? count(lane.files, 'file') : 'nothing changed yet'
	return `${lane.by}'s changes to ${lane.base} · ${what} · opened ${formatAgo(lane.created, now)}`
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
	`${lane.files ? `What ${lane.by} made in ${lane.folder} goes to Recently deleted for 30 days. Files anyone else put there stay. ` : ''}${lane.base} stays as it is.`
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

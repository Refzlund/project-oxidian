/*
	──────────────────────────────
	   The Sharing view's words
	──────────────────────────────
	What rows, the details panel and the confirms say. Pure, so every sentence is tested against the tree it
	describes.
*/

import { SyncError, type Level, type PersonId, type StoredRule, type Unreadable } from '@oxidian/protocol'
import { filesIn, findNode, isClosed, toggleOf, type FileNode, type Filter, type FolderNode, type LockedToggle, type Reason, type SharingKind, type Status, type TreeNode } from './tree'
import type { DeviceMode } from '@oxidian/sync-client'
import { putRight } from '../notice-text'

/** Display names by person id; someone missing is "someone". */
export type Names = ReadonlyMap<PersonId, string>

const nameOf = (names: Names, id: PersonId) => names.get(id) ?? 'someone'

export const STATUS_LABEL: Record<Exclude<Status, 'theirs'>, string> = {
	shared: 'Shared',
	private: 'Private',
	limited: 'Limited',
	becoming: 'Becoming shared',
	held: 'Held',
	new: 'New'
}

/** A row's pill. */
export function statusLabel(node: FileNode, names: Names): string {
	if (node.status !== 'theirs') return STATUS_LABEL[node.status]
	return `${nameOf(names, node.owner)}'s · ${node.level === 'edit' ? 'Shared' : 'Read only'}`
}

/** A folder row's pill and its counts ("12 private, 3 shared, 2 Basia's"). */
export function folderLabel(node: FolderNode, names: Names): { label: string; counts: string } {
	const label = { private: 'Private', shared: 'Shared', mixed: 'Mixed', theirs: 'Not yours', empty: node.marked ? 'Private' : 'Empty' }[node.summary]
	const parts: string[] = []
	if (node.counts.private) parts.push(`${node.counts.private} private`)
	if (node.counts.shared) parts.push(`${node.counts.shared} shared`)
	for (const [who, n] of node.counts.others) parts.push(`${n} ${nameOf(names, who)}'s`)
	return { label, counts: parts.join(', ') }
}

/** "Opens in 25 s" for a file becoming shared. */
export function countdown(opensAt: number, now: number): string {
	const s = Math.max(0, Math.ceil((opensAt - now) / 1000))
	return s > 0 ? `in ${s} s` : 'now'
}

/** The most of a rule's filter that's shown where the rule is only named. */
const RULE_SHOWN = 200

/** A rule as the Sharing view names it: its number in the rules editor and its filter, and that it can't be read when it can't. */
export function ruleName(rule: StoredRule, number: number): string {
	const filter = typeof rule.filter === 'string' ? rule.filter : JSON.stringify(rule.filter)
	const shown = filter.length > RULE_SHOWN ? `${filter.slice(0, RULE_SHOWN)}…` : filter
	return `${number}: ${shown}${rule.unread === undefined ? '' : " (it can't be read, so it hides every file: see Sharing rules in Oxidian's settings)"}`
}

/** One reason, as a sentence part, for the details panel. `ruleNames`: a rule id → how the rules editor shows it. */
export function reasonText(reason: Reason, ruleNames: ReadonlyMap<string, string>): string {
	switch (reason.kind) {
		case 'property':
			if (reason.unreadable === 'off-top') return "it says Private, but not in properties at its top"
			return reason.unreadable ? "a line in its properties says Private, and the properties can't be read" : "the note's Private property"
		case 'as-it-was':
			return `${WHAT[reason.why]}, so others don't get it yet`
		case 'file':
			return 'marked Private here'
		case 'folder':
			return `folder ${reason.folder} is Private`
		case 'rule':
			return `rule ${ruleNames.get(reason.id) ?? reason.id}`
	}
}

const LEVEL_TEXT: Record<Level, string> = { hidden: "can't see it", read: 'can read it', edit: 'can edit it' }

/** Who gets one of the reader's files, person by person ("Basia can read it", "Carl can't see it, in 20 s: edit"). */
export function accessLines(node: FileNode, names: Names, now: number, skew = 0): string[] {
	const mine = node.entry.mine
	if (!mine) return []
	return mine.access.map((a) => {
		let line = `${nameOf(names, a.person)} ${LEVEL_TEXT[a.level]}`
		if (a.held) line += ', held until you share it'
		else if (a.pending && a.loosenAt !== null) line += ` (opens to ${a.pending === 'edit' ? 'editing' : 'reading'} ${countdown(a.loosenAt + skew, now)})`
		return line
	})
}

/** What Private is about. True of every access, also one that isn't given Private files yet: its page says that. */
export const ABOUT_PRIVATE = 'Private keeps a file from other people and their AIs. What your own AI gets, you choose in Settings → Oxidian → Sync → AI access.'

/** What Private on a file covers, and a Private folder more than that. */
export const ABOUT_COPIES =
	'Private on a file covers only that file. If another program makes a copy with most of its text, that waits until you share it. A copy you make in Obsidian is shared like any new file. In a Private folder, all your files are Private.'

/** The sentence for a locked toggle. */
export const lockedText = (folder: string) => `Private, from folder ${folder}`

/** What can't be read of a note, or is wrong with it: the beginning of a sentence. */
const WHAT: Record<Unreadable, string> = {
	'says-private': "its properties can't be read",
	'off-top': "its properties aren't at the top of the note",
	'as-it-was': "its properties can't be read",
	'long-link': 'a link in it is too long to read'
}

/** The same where it's what the note itself says that locks it. */
export const unreadableText = (why: Unreadable) => `Private: ${WHAT[why]}`
/** What its person does about that. */
export const unreadableHelp = (why: Unreadable) => `${why === 'off-top' ? 'They say' : 'A line in them says'} Private, so nobody else gets this note. ${putRight(why)} Then it goes by what they say.`

/** The sentence for a note that nobody else gets, or not everybody, as it can't be read as a whole, while it says nothing of Private. */
export const asItWasText = (node: TreeNode, why: Unreadable): string => `${WHAT[why][0].toUpperCase()}${WHAT[why].slice(1)}, so ${isClosed(node) ? "others don't get it yet" : "whoever didn't have it doesn't get it yet"}.`
/** What its person does about that. */
export const asItWasHelp = (why: Unreadable) => `${putRight(why)} Then others get it, as far as your rules let them. To keep it from them, choose Private first.`

/** Why a row's toggle is locked, and what would change that. */
export const lockText = (toggle: LockedToggle): string => (toggle.unreadable ? `${unreadableText(toggle.unreadable)}. Put them right to change this.` : `${lockedText(toggle.folder)}. Share that folder to change this.`)

/** The sentence for a row with a mark that others get files of still. `folder`: the one above it whose mark that is. */
export const markedOpenText = (node: TreeNode, folder: string | null) =>
	`Others get ${node.kind === 'folder' ? 'files of yours in it' : 'it'}. Choose Private once more${folder ? ` for folder ${folder}` : ''}.`

/** What the "make it Shared" confirm says, or null when nothing needs confirming. */
export function shareConfirm(node: TreeNode, names: Names, me: PersonId): string | null {
	const others = [...names.keys()].filter((id) => id !== me)
	const audience = others.length ? listNames(others.map((id) => nameOf(names, id))) : 'nobody else yet'
	if (node.kind === 'file') {
		const property = node.reasons.some((r) => r.kind === 'property')
		const head = property ? `This removes the Private property from ${node.name}. ` : ''
		const ruled = node.reasons.some((r) => r.kind === 'rule')
		const tail = ruled ? ' Your sharing rules still apply to it.' : ''
		return `${head}${node.name} will be visible to ${audience} in 30 seconds.${tail}`
	}
	const mine = filesIn(node).filter((f) => f.mine && f.reasons.every((r) => r.kind === 'folder' && r.folder.toLowerCase() === node.path.toLowerCase()))
	let text = `${count(mine.length, 'file')} in ${node.path} will be visible to ${audience} in 30 seconds.`
	const kept = filesIn(node).filter((f) => f.mine).length - mine.length
	if (kept) text += ` ${count(kept, 'other file')} stay private for another reason (a mark, the Private property or a rule).`
	const theirs = [...node.counts.others.entries()]
	if (theirs.length) {
		const who = listNames(theirs.map(([id, n]) => `${nameOf(names, id)} (${n})`))
		text += ` ${who} also ${theirs.length === 1 && theirs[0][1] === 1 ? 'has a file' : 'have files'} here: yours will appear next to theirs.`
	}
	return text
}

/** What the "make it Private" confirm says, or null when it simply applies. */
export function privateConfirm(node: TreeNode, names: Names): string | null {
	if (node.kind === 'file' || !node.counts.others.size) return null
	const theirs = listNames([...node.counts.others.entries()].map(([id, n]) => `${nameOf(names, id)}'s ${count(n, 'file')}`))
	return `${theirs} here stay as their owners set them. Only your files become private.`
}

// ── While a row is being made Private ──

/** The row's own word meanwhile. */
export const MARKING_LABEL = 'Not Private yet…'

/** From the click until the server's answer, which can take a while for a large folder. */
export const markingText = (name: string) => `Making ${name} Private… It isn’t Private yet: others see it as before until the server has finished.`

/** The server said it is. */
export const markedText = (name: string) => `${name} is Private now.`

/**
 * Why a mark didn't take, as the other texts have it in brackets. Errors have words for files, which sync tries again by itself: nothing
 * does that with a mark.
 */
export function whyNotMarked(error: unknown): string {
	switch (error instanceof SyncError ? error.code : null) {
		case 'network':
			return 'the server couldn’t be reached'
		case 'rate-limited':
			return 'the server is over its request limit, which on Cloudflare’s free plan is about 100,000 a day'
		case 'server-error':
			return 'the server had a problem'
		case 'bad-request':
			return 'the server couldn’t do it'
		default:
			return (error instanceof Error ? error.message : String(error)).replace(/\.$/, '')
	}
}

/** It failed, and others get it still. */
export const notMarkedText = (name: string, why: string) => `${name} is NOT Private: making it Private didn’t work (${why}). Others see it as before. Please try again.`

/** It failed. Other people don't get it as it is, but someone invited later may, and an AI access of the reader's own that goes without Private files. */
export const closedAnywayText = ({ kind, name }: TreeNode, why: string) =>
	`${name} is NOT marked Private: it didn’t work (${why}). Other people don’t get ${kind === 'folder' ? 'your files there' : 'it'} as it is, but anybody you invite may, and so may an AI access of yours that doesn’t get Private files. Please try again.`

/** It failed, and it isn't at its place any more. */
export const goneText = (name: string, why: string) => `${name} isn’t there any more, and making it Private didn’t work (${why}). Please look in the Sharing view where it is now.`

/** Nothing was tried: the files that were to be made Private with their folder aren't in it any more. */
export const wentOnText = (name: string) => `Your files aren’t in ${name} any more, so it wasn’t made Private. Please look in the Sharing view where they are now.`

/** It failed, and the server can't be asked. */
export const unknownMarkText = (name: string, why: string) =>
	`Nobody can say yet whether ${name} is Private: it didn’t work or wasn’t confirmed (${why}). Take it that others see it as before, until the Sharing view shows it as Private.`

/**
 * @description What to say of a row that couldn't be made Private, and whether that stays, by the tree that was asked for since: the
 *   server may have done it all the same (the connection went before its answer came).
 * → KEY: by what others get of it, not by the mark.
 * @param root - null: the tree couldn't be asked for
 */
export function standsAs(root: FolderNode | null, { path, name }: Pick<TreeNode, 'path' | 'name'>, why: string): [text: string, stays: boolean] {
	if (!root) return [unknownMarkText(name, why), true]
	const now = findNode(root, path)
	if (!now) return [goneText(name, why), true]
	if (!isClosed(now)) return [notMarkedText(name, why), true]
	return toggleOf(now).state === 'on' ? [markedText(name), false] : [closedAnywayText(now, why), true]
}

/** The banner on someone else's file inside one of the reader's Private folders. */
export function sharedInPrivateBanner(owner: string, folder: string): string {
	return `${owner}'s note, shared as ${owner} chose. It's in your Private folder ${folder}, but it isn't private.`
}

/** The warning before moving one of the reader's own files out of a Private folder. */
export const moveOutWarning = (name: string, folder: string) =>
	`Moving ${name} out of ${folder} will share it in 30 seconds. Move it back to keep it private.`

/** The warning when someone else's file is moved into one of the reader's Private folders. */
export const moveInWarning = (name: string, owner: string, folder: string) =>
	`${name} is ${owner}'s: it stays theirs and stays shared, even in your Private folder ${folder}.`

/** The notice when other people's files appear in one of the reader's Private folders. */
export function addedNotice(owner: string, n: number, folder: string): string {
	return `${owner} added ${count(n, 'file')} to ${folder}. Your files there are still private; ${n === 1 ? 'theirs is' : 'theirs are'} shared as ${owner} chose.`
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

function listNames(names: string[]): string {
	if (names.length < 2) return names.join('')
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

// ── The filter ──

/** The filter's options, in the order its menu lists them, with their words. */
export const SHARING_FILTERS: readonly { kind: SharingKind; label: string }[] = [
	{ kind: 'private', label: 'Private' },
	{ kind: 'shared', label: 'Shared' },
	{ kind: 'theirs', label: 'Shared with me' }
]
export const DEVICE_FILTERS: readonly { mode: DeviceMode; label: string }[] = [
	{ mode: 'keep', label: 'On this device' },
	{ mode: 'demand', label: 'On demand' },
	{ mode: 'skip', label: 'Not on this device' }
]

/**
 * What the filter shows, in words beside its button ("Private or Shared, On demand"), or '' when it shows
 * everything. Options in one group are joined with "or"; the groups with a comma.
 */
export function filterText(filter: Pick<Filter, 'sharing' | 'device'>): string {
	const sharing = SHARING_FILTERS.filter((f) => filter.sharing.includes(f.kind)).map((f) => f.label)
	const device = DEVICE_FILTERS.filter((f) => filter.device.includes(f.mode)).map((f) => f.label)
	return [sharing, device]
		.filter((group) => group.length)
		.map((group) => group.join(' or '))
		.join(', ')
}

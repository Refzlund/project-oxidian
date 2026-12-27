import type { MarkedFolder, PersonNotice, Unreadable, UnreadNote } from '@oxidian/protocol'
import { cut, listed } from './agents/wording'

/**
 * @description What a person's devices show when something happened that they should know of: another device joined
 *   as them with their recovery link ('recovery-used'), or with a join link someone else (an admin) made for them
 *   ('device-joined'); or one of their phones made a join link ('phone-link') or set up link confirmation late
 *   ('step-up-key'), or a device of theirs gave AI access ('agent-made'). Each says how to shut the device out,
 *   because it could be someone else. A kind this release doesn't know (a newer server's) reads neutrally.
 * @param when - how to show the notice's time (the plugin uses the device's locale)
 */
export function personNoticeText(notice: PersonNotice, when: (at: number) => string = (at) => new Date(at).toLocaleString()): string {
	const { deviceName, at } = notice
	// Compared as a plain string: a newer server may send a kind this union doesn't have yet.
	const kind: string = notice.kind
	// The server sends `by: ''` when the link's maker no longer exists: read as unknown, like a missing one.
	if (kind === 'device-joined')
		return `Sync: a new device, "${deviceName}", joined as you with a link made by ${notice.by || 'an admin'} (${when(at)}). If you didn't expect it, shut it out in Settings → Oxidian → Sync → People.`
	if (kind === 'recovery-used')
		return `Sync: "${deviceName}" joined as you with your recovery link (${when(at)}). That link no longer works; make a new one in Settings → Oxidian → Sync → Recovery link. If this wasn't you, shut that device out under Settings → Oxidian → Sync → People at once.`
	if (kind === 'phone-link') {
		const made = notice.link === 'person' ? 'made an invite link for a new person' : notice.link === 'device' ? 'made a join link for setting up another device' : 'made a join link'
		return `Sync: your phone "${deviceName}" ${made} (${when(at)}). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	}
	if (kind === 'step-up-key')
		return `Sync: your phone "${deviceName}" set up link confirmation (${when(at)}). If this wasn't you, unpair that phone in Settings → Oxidian → Sync → People.`
	if (kind === 'agent-made')
		return `Sync: AI access${notice.agent ? `, "${notice.agent}",` : ''} was given on "${deviceName}" (${when(at)}). If this wasn't you, end it in Settings → Oxidian → Sync → AI access, and shut that device out under People there.`
	// Never another kind's words: the recovery link's, once the fallback here, told people a link was used that wasn't.
	return `Sync: there is news about your device "${deviceName}" (${when(at)}). See Settings → Oxidian → Sync → People.`
}

/** Files gone from this device that the person is asked about: how many, and the folder all of them were in (null: the vault). */
export type Missing = { files: number; folder: string | null }

/** @description The words of the question about them that depend on how many they are. */
export const missingWords = (files: number) =>
	files === 1
		? { back: 'Bring it back', they: 'it', them: 'it', until: "Until you choose, it isn't deleted on the server." }
		: { back: 'Bring them back', they: 'they', them: 'them', until: 'Until you choose, none of them is deleted on the server.' }

/** @description How many files are gone from this device, and from where: the first sentence of the question about them. */
export function missingText({ files, folder }: Missing): string {
	const which = `${files.toLocaleString('en-US')} file${files === 1 ? '' : 's'}${folder === null ? '' : ` from the folder "${folder}"`}`
	return `${which} ${files === 1 ? 'is' : 'are'} gone from this device.`
}

/** Which file one that waits is about. */
export const likeText = (path: string) => `It looks like a copy of ${path}`

/**
 * @description What the person reads of what is new in "Held back from others": files that wait for them, and folders that are Private under a
 *   new name (tell-held.ts).
 * @param like - files of theirs that these may be copies of: somebody whose note went away for others has to see why
 * @param replaced - files of theirs that another was put over
 * @returns null when there is nothing to say
 */
export function waitsText({ files, like, folders, replaced }: { files: readonly string[]; like: readonly string[]; folders: readonly MarkedFolder[]; replaced: readonly string[] }): string | null {
	const some = (names: readonly string[]) => (names.length > 3 ? `${names.length.toLocaleString('en-US')} files` : names.join(', '))
	const parts: string[] = []
	if (folders.length === 1) parts.push(`“${folders[0].folder}” is Private, as “${folders[0].was}” was before.`)
	if (folders.length > 1) parts.push(`${folders.length} folders are Private, as they were under the names they had before.`)
	if (files.length) parts.push(`${parts.length ? 'Others' : 'others'} don’t see ${some(files)} until you share ${files.length === 1 ? 'it' : 'them'}.`)
	if (files.length && like.length) parts.push(files.length === 1 ? `${likeText(like[0])}.` : `They look like copies of ${some(like)}.`)
	if (!parts.length && !replaced.length) return null
	if (replaced.length) parts.push(`The ${replaced.length === 1 ? 'file that was there before' : 'files that were there before'}, ${some(replaced)}, ${replaced.length === 1 ? 'is' : 'are'} under Recently deleted.`)
	return `Sync: ${parts.join(' ')} See Settings → Oxidian → Sync → Held back from others.`
}

/** Why a note can't be read as a whole, in the order they're listed in: those that say Private first. */
export const UNREADABLE_WHYS = ['says-private', 'off-top', 'as-it-was', 'long-link'] as const satisfies readonly Unreadable[]

/** What puts a note right that can't be read as a whole, for somebody who may only know the Properties panel. */
export function putRight(why: Unreadable, notes = 1): string {
	const the = notes === 1 ? 'the note' : 'each note'
	if (why === 'off-top') return `Open ${the} and look at its first lines: nothing may stand above the properties, and the line above them is three dashes, ---, and nothing else.`
	if (why === 'long-link') return `Look in ${the} for a link or a tag that goes on for thousands of letters, and shorten it.`
	return `Open ${the} and look at its first lines, between the two ---: often one of them is there twice, or the second --- is missing.`
}

/** What is wrong with a note that can't be read as a whole, and what comes of it, as whole sentences. `which`: what to call it, or them. */
export function unreadSentence(which: string, notes: number, why: Unreadable): string {
	const isOne = notes === 1
	const kept = `So others don’t see ${isOne ? 'it' : 'them'}.`
	const stays = `So others don’t get ${isOne ? 'it' : 'them'} yet, or only those who had ${isOne ? 'it' : 'them'} before.`
	switch (why) {
		case 'says-private':
			return `the properties of ${which} can’t be read, and a line in ${isOne ? 'them' : 'each'} says Private. ${kept}`
		case 'off-top':
			return `${which} ${isOne ? 'says' : 'say'} Private, but the properties aren’t at the top of ${isOne ? 'the note' : 'the notes'}. ${kept}`
		case 'as-it-was':
			return `the properties of ${which} can’t be read. ${stays}`
		case 'long-link':
			return `a link in ${which} is too long to read. ${stays}`
	}
}

/**
 * @description What the person reads when others don't get notes of theirs as these can't be read as a whole.
 * @param notes - the notes this hasn't been said of
 * @param why - of which of them to say it
 * @returns null when there is nothing to say
 */
export function unreadText(notes: readonly UnreadNote[], why: Unreadable): string | null {
	const paths = notes.filter((note) => note.why === why).map((note) => note.path)
	if (!paths.length) return null
	const which = paths.length > 3 ? `${paths.length.toLocaleString('en-US')} notes` : listed(paths.map((path) => cut(path, 120)))
	return `Sync: ${unreadSentence(which, paths.length, why)} ${putRight(why, paths.length)} See Settings → Oxidian → Sync → Held back from others.`
}

/**
 * @description What the person reads once after an update, when it changed who gets files of theirs.
 * @param files - how many others don't get any more
 * @param stay - how many somebody still has, who changed them or shows them in a note
 */
export function leftText(files: number, stay = 0): string {
	const some = (n: number) => (n === 1 ? 'a file' : `${n.toLocaleString('en-US')} files`)
	const them = (n: number) => (n === 1 ? 'it' : 'them')
	const parts = ['Sync: since the update, drawings, tables and pictures in the properties count too for who gets a file.']
	if (files) parts.push(`Others don’t get ${some(files)} of yours any more, as only notes that they don’t get show ${them(files)}.`)
	// (One may have left some people and stay with another: it's in both numbers.)
	if (stay) parts.push(`Somebody who changed ${some(stay)} of yours, or shows ${them(stay)} in a note of their own, still has ${them(stay)}.`)
	return [...parts, 'The Sharing view says who gets a file.'].join(' ')
}

/**
 * @description What the person reads when files that AI accesses of theirs made begin to wait for them (tell-held.ts).
 * @param made - by access: its name (null: it isn't known any more), and how many of its files wait
 * @returns null when there is nothing to say
 */
export function madeText(made: readonly { name: string | null; files: number }[]): string | null {
	if (!made.length) return null
	const parts = made.map(({ name, files }, i) => `${files.toLocaleString('en-US')}${i ? '' : ` file${files === 1 ? '' : 's'}`} that ${name === null ? 'an AI' : `“${name}”`} made`)
	const isOne = made.length === 1 && made[0].files === 1
	const it = isOne ? 'it' : 'them'
	return `Sync: ${listed(parts)} wait${isOne ? 's' : ''} for you. Others don’t see ${it} until you share ${it}. See Settings → Oxidian → Sync → Held back from others.`
}

/**
 * @description What the person reads when sync started over for this vault folder (`folder-reset`): nothing was
 *   deleted, and what's missing comes down again.
 */
export function startedOverText(reset: { reason: 'other-folder' | 'not-here' | 'emptied'; files: number; kept: number }): string {
	const why =
		reset.reason === 'emptied'
			? `all of the vault's notes and files (${reset.files}) were gone from this folder`
			: "this folder isn't known to be the one this device last synced"
	return `Sync: ${why}. Nothing was deleted; the vault's files come down to this device again.`
}

import type { CommentIndex } from './inbox-index'
import { fileTitle, mentionsToAnnounce } from './inbox'

/*
	The notice when someone mentions the user while Obsidian is open ("Dev Gupta mentioned you in Budget"),
	which opens the thread when clicked. See Docs/Comments (design).md → Mentions and the inbox.
*/

/** What announcing mentions needs from Obsidian and the shared comments state. */
export interface NoticePorts {
	/** Whether comments are on (Settings → Comments): off, nothing is announced. */
	enabled(): boolean
	/** The user's author id now (it changes when sync signs in). */
	me(): string
	/** When the plugin loaded, UTC ISO 8601. */
	since: string
	/** A thread's newest message time seen on this device. */
	seenAt(thread: string): string | undefined
	/** An author's name as shown. */
	nameOf(by: string, name: string): string
	/** Shows a notice; `onclick` runs when it is clicked. */
	show(text: string, onclick: () => void): void
	/** Opens a file and its thread's card. */
	open(path: string, thread: string): void
}

/**
 * @description Shows a notice for each message the index meets for the first time that mentions the user (by
 *   someone else, written after the plugin loaded, not already seen on this device). Each message is announced at
 *   most once, since the index reports a message as fresh only once.
 * @returns the unsubscribe
 */
export function announceMentions(index: CommentIndex, ports: NoticePorts): () => void {
	return index.subscribe(({ fresh }) => {
		if (!fresh.length || !ports.enabled()) return
		const pathOf = new Map(fresh.map(({ path, message }) => [message.id, path]))
		const ctx = { me: ports.me(), since: ports.since, seenAt: ports.seenAt }
		for (const message of mentionsToAnnounce(fresh.map((entry) => entry.message), ctx)) {
			const path = pathOf.get(message.id)!
			ports.show(`${ports.nameOf(message.by, message.name)} mentioned you in ${fileTitle(path)}`, () => ports.open(path, message.thread))
		}
	})
}

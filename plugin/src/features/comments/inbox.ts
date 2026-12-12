import type { Thread } from '@oxidian/comments/fold'
import type { MessageLine } from '@oxidian/comments/lines'
import { mentionedIds } from '@oxidian/comments/mentions'
import { readable } from './panel-filter'
import { isUnread } from './when'

/*
	The inbox, as pure functions over the vault's threads: which threads are for the user, in what order,
	which are unread, and which new messages deserve a notice. See Docs/Comments (design).md → Mentions and
	the inbox. `inbox-index.ts` keeps the threads up to date; the panel and the notice read them through here.

	→ Read state is the same per-device record the pins use (`CommentsContext.seen`, a thread's newest message
	  seen here), so opening a thread anywhere marks it read in the inbox too.
	→ GOTCHA: mentions name sync person ids. Without sync the user is `local`, which no mention can name, so
	  only the "replied in a thread you're in" half of the inbox works there.
*/

/** One file's threads, as the index holds them. */
export interface IndexedFile {
	path: string
	threads: readonly Thread[]
}

/** One thread in the inbox. */
export interface InboxItem {
	/** The file whose comments section holds the thread. */
	path: string
	thread: Thread
	/** `mention`: a message by someone else mentions the user. `reply`: someone else wrote after the user joined. */
	why: 'mention' | 'reply'
	/** The thread's newest message: what the row shows under the first one, and what the inbox is sorted by. */
	newest: MessageLine
}

/** Whether a message written by someone else mentions `me`. The user's own messages never count. */
export function mentionsMe(message: MessageLine, me: string): boolean {
	return message.by !== me && mentionedIds(message.text).includes(me)
}

/**
 * @description When the user joined a thread: when they started it, or their first message in it; undefined when
 *   they are not in it.
 */
function joinedAt(thread: Thread, me: string): string | undefined {
	let joined = thread.by === me ? thread.at : undefined
	for (const message of thread.messages) if (message.by === me && (joined === undefined || message.at < joined)) joined = message.at
	return joined
}

/**
 * @description Why a thread is in the user's inbox, or null when it isn't. A mention wins over a reply. A reply is
 *   any message by someone else after the user joined the thread, so a thread stays in the inbox after the user
 *   answers (its unread dot is what says there is news).
 */
function whyListed(thread: Thread, me: string): InboxItem['why'] | null {
	if (thread.messages.some((message) => mentionsMe(message, me))) return 'mention'
	const joined = joinedAt(thread, me)
	if (joined === undefined) return null
	return thread.messages.some((message) => message.by !== me && message.at > joined) ? 'reply' : null
}

/** The newest message by `at` (then id, as the fold orders them): the last one. */
const newestOf = (thread: Thread): MessageLine | undefined => thread.messages.at(-1)

/**
 * @description The user's inbox across every indexed file: threads where someone else mentions them, or where
 *   someone else wrote after they joined. Newest activity first; ties by path, then thread id, so every render
 *   lists them the same way.
 * @param me - the user's author id: a sync person id, or `local`
 */
export function inboxItems(files: Iterable<IndexedFile>, me: string): InboxItem[] {
	const items: InboxItem[] = []
	for (const { path, threads } of files) {
		for (const thread of threads) {
			const why = whyListed(thread, me)
			const newest = newestOf(thread)
			if (why && newest) items.push({ path, thread, why, newest })
		}
	}
	return items.sort(
		(a, b) =>
			(a.newest.at > b.newest.at ? -1 : a.newest.at < b.newest.at ? 1 : 0) ||
			(a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
			(a.thread.id < b.thread.id ? -1 : 1)
	)
}

/**
 * @description How many inbox items have news on this device (`isUnread`: a message by someone else newer than the
 *   newest one seen here).
 * @param seenAt - a thread's newest message time seen on this device (`CommentsContext.seen`)
 */
export function unreadCount(items: readonly InboxItem[], seenAt: (thread: string) => string | undefined, me: string): number {
	return items.filter((item) => isUnread(item.thread, seenAt(item.thread.id), me)).length
}

/** A path's file name without folders or extension, as rows and notices show it. */
export function fileTitle(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1)
	const dot = name.lastIndexOf('.')
	return dot > 0 ? name.slice(0, dot) : name
}

/**
 * @description The items whose thread or file matches every word of `search` (any case): words may be in a
 *   message (mentions read as `@Name`), an author's name, or the file's path. Blank search: every item.
 * @param nameOf - an author's name as shown (the people list's, else the stored one)
 */
export function searchInbox(items: readonly InboxItem[], search: string, nameOf: (by: string, name: string) => string): InboxItem[] {
	const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean)
	if (!words.length) return [...items]
	return items.filter(({ path, thread }) => {
		const haystack = [path, nameOf(thread.by, thread.name), ...thread.messages.flatMap((m) => [readable(m.text), nameOf(m.by, m.name)])].join('\n').toLocaleLowerCase()
		return words.every((word) => haystack.includes(word))
	})
}

/** What deciding on notices needs besides the new messages. */
export interface NoticeContext {
	/** The user's author id. */
	me: string
	/** When the plugin loaded (UTC ISO 8601): older messages are never announced, however late they arrive. */
	since: string
	/** A thread's newest message time seen on this device, if it was ever opened here. */
	seenAt(thread: string): string | undefined
}

/**
 * @description Which of the messages the index has just met for the first time deserve a notice: by someone else,
 *   mentioning the user, written after the plugin loaded, and newer than what this device has already shown of
 *   that thread (a card open when it arrived has marked it seen).
 * @param fresh - messages the index had not held before in this session (`IndexChange.fresh`)
 */
export function mentionsToAnnounce(fresh: readonly MessageLine[], ctx: NoticeContext): MessageLine[] {
	return fresh.filter((message) => {
		if (!mentionsMe(message, ctx.me) || message.at <= ctx.since) return false
		const seen = ctx.seenAt(message.thread)
		return seen === undefined || message.at > seen
	})
}

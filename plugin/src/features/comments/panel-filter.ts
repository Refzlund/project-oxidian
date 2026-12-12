import type { Thread } from '@oxidian/comments/fold'
import { mentionedIds, parseMentions } from '@oxidian/comments/mentions'

/*
	The comments panel's filters, as one pure function: Docs/Comments (design).md → The comments panel.
*/

/** Which threads by state: still open, resolved, or both. */
export const stateFilters = ['open', 'resolved', 'all'] as const
export type StateFilter = (typeof stateFilters)[number]

/** What the panel's controls are set to. */
export interface PanelFilter {
	state: StateFilter
	/** Only threads the user started or wrote in. */
	mine: boolean
	/** Only threads where a message mentions the user. */
	mentionsMe: boolean
	/** Only threads whose anchor is gone. */
	detached: boolean
	/** Words that must all appear in a message or an author's name (any case). Blank: no search. */
	search: string
}

/** The panel's filters as they start: open threads, nothing else narrowed. */
export const defaultFilter: PanelFilter = { state: 'open', mine: false, mentionsMe: false, detached: false, search: '' }

/** What filtering needs to know besides the threads. */
export interface FilterContext {
	/** The user's author id (`by`): a sync person id, or `local`. */
	me: string
	/** The ids of threads whose anchor is gone. */
	detached: ReadonlySet<string>
	/** An author's name as shown (the people list's, else the stored one). */
	nameOf(by: string, name: string): string
}

/** A message's text as read: mentions as `@Name`, so a search for a person's id finds nothing. */
export function readable(text: string): string {
	let out = ''
	let from = 0
	for (const mention of parseMentions(text)) {
		out += text.slice(from, mention.from) + '@' + mention.name
		from = mention.to
	}
	return out + text.slice(from)
}

/** Whether every word of `search` appears in the thread's messages or authors' names. */
function matches(thread: Thread, words: readonly string[], ctx: FilterContext): boolean {
	if (!words.length) return true
	const haystack = [ctx.nameOf(thread.by, thread.name), ...thread.messages.flatMap((m) => [readable(m.text), ctx.nameOf(m.by, m.name)])].join('\n').toLocaleLowerCase()
	return words.every((word) => haystack.includes(word))
}

/**
 * @description The threads the panel lists under `filter`, in the order given.
 * @param threads - the file's threads (`FileThreads.threads`), in the order to list them
 */
export function filterThreads(threads: readonly Thread[], filter: PanelFilter, ctx: FilterContext): Thread[] {
	const words = filter.search.toLocaleLowerCase().split(/\s+/).filter(Boolean)
	return threads.filter((thread) => {
		if (filter.state === 'open' && thread.resolved) return false
		if (filter.state === 'resolved' && !thread.resolved) return false
		if (filter.detached && !ctx.detached.has(thread.id)) return false
		if (filter.mine && thread.by !== ctx.me && !thread.messages.some((m) => m.by === ctx.me)) return false
		if (filter.mentionsMe && !thread.messages.some((m) => mentionedIds(m.text).includes(ctx.me))) return false
		return matches(thread, words, ctx)
	})
}

/**
 * @description Threads in the host's reading order (`CommentHost.anchors()`), then the rest (detached ones, or
 *   ones drawn elsewhere) in the order they were started.
 * @param order - thread ids in reading order
 */
export function inReadingOrder(threads: readonly Thread[], order: readonly string[]): Thread[] {
	const rank = new Map<string, number>()
	order.forEach((id, index) => rank.has(id) || rank.set(id, index))
	const ranked = threads.map((thread, index) => ({ thread, key: rank.get(thread.id) ?? order.length + index }))
	return ranked.sort((a, b) => a.key - b.key).map(({ thread }) => thread)
}

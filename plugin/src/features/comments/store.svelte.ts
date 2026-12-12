import { foldThreads, type Thread } from '@oxidian/comments/fold'
import { newId, type CommentLine, type MessageLine } from '@oxidian/comments/lines'
import { deleteOwn, deleteThread, editOwn, reopen, reply, resolve, startThread, type Author } from '@oxidian/comments/ops'
import { appendLines, readLines, removeLines, replaceLine, type Edit } from '@oxidian/comments/section'
import { SvelteMap } from 'svelte/reactivity'
import { anchoredThreads } from './anchored'
import type { CommentHost, CommentWrite, Draft } from './host'

/*
	──────────────────────────────
	   Threads per file, and writes
	──────────────────────────────
	One `FileThreads` per file any host shows, holding the file's text and everything folded from it. Its
	actions are the only way comments get written: each builds one `CommentWrite` from `ops.ts` and
	`section.ts` and hands it to the host.

	→ KEY: every write's section edits are worked out from the text the host has when it APPLIES them
	  (`change.section(text)`), never from the text here, which can be a moment old.
	→ Creating and deleting a thread are one undo step in the file (`undoable: true`); replies, resolves,
	  reopens and edits stay out of undo (Docs/Comments (design).md → Undo).
*/

/** What writing comments needs from outside the store. */
export interface StoreDeps {
	/** Who is writing now: the sync person id (or `local`) and their name. */
	author(): Author
	/** The build gate's reason not to write into `path` now, or null (`gate.ts`). */
	gate(path: string): string | null
	/** The time written on new lines; `new Date()` unless a test passes its own. */
	now?(): Date
	/** Ids for new lines; `newId` unless a test passes its own. */
	makeId?(): string
}

/** What an action did: written (with the new thread's id, when it made one), or refused with the reason shown. */
export type WriteOutcome = { ok: true; thread?: string } | { ok: false; reason: string }

/** The message line with `id` in `text`, or undefined once it's gone (deleted on another device). */
function messageIn(text: string, id: string): MessageLine | undefined {
	return readLines(text).find((line): line is MessageLine => line.type === 'message' && line.id === id)
}

/** One file's comment threads, read from its text, and the actions that write them. */
export class FileThreads {
	readonly path: string
	/** The file's whole text, as the last host to report it has it. */
	text = $state.raw('')
	readonly lines: CommentLine[] = $derived(readLines(this.text))
	readonly threads: Thread[] = $derived(foldThreads(this.lines))
	readonly byId: ReadonlyMap<string, Thread> = $derived(new Map(this.threads.map((thread) => [thread.id, thread])))
	/** Ids of the threads something in the text anchors (`anchored.ts`). */
	readonly anchored: ReadonlySet<string> = $derived(anchoredThreads(this.text))
	/** Threads nothing anchors any more, in the order they were started. */
	readonly detached: Thread[] = $derived(this.threads.filter((thread) => !this.anchored.has(thread.id)))

	#deps: StoreDeps

	constructor(path: string, deps: StoreDeps) {
		this.path = path
		this.#deps = deps
	}

	#now = () => this.#deps.now?.() ?? new Date()
	#makeId = () => this.#deps.makeId?.() ?? newId()

	/** Refuses when the host or the build gate says so; otherwise writes, then reads the host's text back. */
	async #write(host: CommentHost, change: CommentWrite, thread?: string): Promise<WriteOutcome> {
		const reason = host.cannotWrite() ?? this.#deps.gate(this.path)
		if (reason) return { ok: false, reason }
		await host.write(change)
		this.text = host.text() ?? ''
		return thread === undefined ? { ok: true } : { ok: true, thread }
	}

	/** A write that only adds `lines`, outside undo. */
	#add(host: CommentHost, lines: CommentLine[]): Promise<WriteOutcome> {
		return this.#write(host, { section: (text) => [appendLines(text, lines)], undoable: false })
	}

	/**
	 * Starts a thread on a picked spot with its first message: the thread's lines and the host's anchor, as one
	 * undo step. Nothing was written before this (a new card left empty leaves nothing behind).
	 */
	start = (host: CommentHost, draft: Draft, text: string): Promise<WriteOutcome> => {
		const { threadId, lines } = startThread(this.#deps.author(), text, this.#now(), this.#makeId)
		return this.#write(host, { section: (current) => [appendLines(current, lines)], anchor: { kind: 'add', thread: threadId, draft }, undoable: true }, threadId)
	}

	/** Anchors a detached thread again, on a newly picked spot. Its lines are untouched. */
	placeAgain = (host: CommentHost, thread: string, draft: Draft): Promise<WriteOutcome> =>
		this.#write(host, { section: () => [], anchor: { kind: 'add', thread, draft }, undoable: true })

	reply = (host: CommentHost, thread: string, text: string): Promise<WriteOutcome> => this.#add(host, [reply(this.#deps.author(), thread, text, this.#now(), this.#makeId)])

	resolve = (host: CommentHost, thread: string): Promise<WriteOutcome> => this.#add(host, [resolve(this.#deps.author(), thread, this.#now(), this.#makeId)])

	reopen = (host: CommentHost, thread: string): Promise<WriteOutcome> => this.#add(host, [reopen(this.#deps.author(), thread, this.#now(), this.#makeId)])

	/** Whether `message` (an id) is the user's own, so Edit and Delete may be offered. */
	isOwn = (message: string): boolean => this.lines.some((line) => line.type === 'message' && line.id === message && line.by === this.#deps.author().by)

	/**
	 * Rewrites one of your own messages. Nothing is written when the message was deleted elsewhere meanwhile.
	 * Refused for someone else's message.
	 */
	editOwn = (host: CommentHost, message: string, text: string): Promise<WriteOutcome> => {
		if (!this.isOwn(message)) return Promise.resolve({ ok: false, reason: 'Only your own messages can be edited.' })
		const author = this.#deps.author()
		const edited = this.#now()
		return this.#write(host, {
			section: (current): Edit[] => {
				const line = messageIn(current, message)
				return line ? replaceLine(current, editOwn(line, author, text, edited)) : []
			},
			undoable: false
		})
	}

	/** Deletes one of your own messages (its line). Refused for someone else's message. */
	deleteOwn = (host: CommentHost, message: string): Promise<WriteOutcome> => {
		if (!this.isOwn(message)) return Promise.resolve({ ok: false, reason: 'Only your own messages can be deleted.' })
		const author = this.#deps.author()
		return this.#write(host, {
			section: (current): Edit[] => {
				const line = messageIn(current, message)
				return line ? removeLines(current, deleteOwn(line, author)) : []
			},
			undoable: false
		})
	}

	/** Whether the user started `thread`: only its starter is offered Delete thread. */
	isStarter = (thread: string): boolean => this.byId.get(thread)?.by === this.#deps.author().by

	/** Deletes a whole thread (every line of it) and its anchor, as one undo step. Only its starter may. */
	deleteThread = (host: CommentHost, thread: string): Promise<WriteOutcome> => {
		if (!this.isStarter(thread)) return Promise.resolve({ ok: false, reason: 'Only the person who started a thread can delete it.' })
		return this.#write(host, {
			section: (current) => removeLines(current, deleteThread(readLines(current), thread)),
			anchor: { kind: 'remove', thread },
			undoable: true
		})
	}
}

/** Every file a host shows, each read once however many hosts show it. */
export class CommentsStore {
	#deps: StoreDeps
	#files = new SvelteMap<string, { file: FileThreads; hosts: Set<CommentHost> }>()

	constructor(deps: StoreDeps) {
		this.#deps = deps
	}

	/** The threads of `path`, while a host shows it; null otherwise. Reactive. */
	fileFor = (path: string): FileThreads | null => this.#files.get(path)?.file ?? null

	/**
	 * @description Follows a host's text: its file's threads are read from it now and on every `'text'` change (the
	 *   last host to report wins). Dropped when the last host showing the file detaches.
	 * @returns the detach
	 */
	attach = (host: CommentHost): (() => void) => {
		let entry = this.#files.get(host.path)
		if (!entry) {
			entry = { file: new FileThreads(host.path, this.#deps), hosts: new Set() }
			this.#files.set(host.path, entry)
		}
		const { file, hosts } = entry
		hosts.add(host)
		file.text = host.text() ?? ''
		const unsubscribe = host.subscribe((what) => {
			if (what === 'text') file.text = host.text() ?? ''
		})

		return () => {
			unsubscribe()
			hosts.delete(host)
			if (!hosts.size && this.#files.get(host.path)?.file === file) this.#files.delete(host.path)
		}
	}
}

/*
	──────────────────────────────
	   Who uses an access
	──────────────────────────────
	The chats and computers of one access, for its page, and what each chat changed once it's opened.

	→ KEY: asked for when the page is opened and when the person presses Refresh, never as the server says something changed:
	  the answer costs a look at every file the access ever changed.
	→ KEY: a server before 0.5 doesn't know the question (`not-found`). `known` is then false, and the page shows what that
	  server does say, without a word about chats: nothing is empty or broken, it just isn't there.
	→ A chat's name and id are what its program says. They're for telling chats apart, and prove nothing.
*/

import { SvelteMap } from 'svelte/reactivity'
import type { AgentChange, AgentChat, AgentMachine } from '@oxidian/protocol'
import type { AgentPorts } from './ports'
import { chatRef, errorText, isOldServer, shortIds } from './wording'

/** What one chat changed, as far as it has been fetched. */
export interface ChatFiles {
	changes: AgentChange[]
	next: number | undefined
	loaded: boolean
	error: string | null
}

export class AgentUseList {
	/** Whether this server keeps who uses an access; null until it answered. */
	known = $state<boolean | null>(null)
	chats = $state.raw<AgentChat[]>([])
	machines = $state.raw<AgentMachine[]>([])
	/** Files of which nobody can say who changed them. */
	unknown = $state(0)
	error = $state<string | null>(null)
	/** The chats whose files are shown, by id; '' for the files of which nobody can say who changed them. */
	readonly files = new SvelteMap<string, ChatFiles>()
	private id = ''

	/** Each chat's id as rows show it. */
	readonly shorts: ReadonlyMap<string, string> = $derived(shortIds(this.chats.map((c) => c.id)))
	private readonly byId: ReadonlyMap<string, AgentChat> = $derived(new Map(this.chats.map((c) => [c.id, c])))

	constructor(private readonly ports: Pick<AgentPorts, 'api'>) {}

	/** A chat within a sentence. One this list doesn't have (come since, or long gone) is said by its id. */
	readonly ref = (id: string): string => chatRef(this.byId.get(id) ?? { id }, this.shorts.get(id) ?? shortIds([id]).get(id)!)

	/** Fetches who uses an access. What was opened stays open when it's the same one, fetched anew. */
	async open(id: string): Promise<void> {
		const again = id === this.id && this.known !== null
		if (!again) {
			this.id = id
			this.known = null
			this.chats = []
			this.machines = []
			this.unknown = 0
			this.files.clear()
		}
		try {
			const use = await this.ports.api.use(id)
			if (id !== this.id) return
			this.chats = use.chats
			this.machines = use.machines
			this.unknown = use.unknown
			this.known = true
			this.error = null
		} catch (e) {
			if (id !== this.id) return
			this.known = !isOldServer(e)
			this.error = this.known ? errorText(e, 'agent') : null
			return
		}
		await Promise.all([...this.files.keys()].map((chat) => this.fetch(chat)))
	}

	/** Shows or hides what one chat changed; '' for what nobody can say the chat of. */
	async toggle(chat: string): Promise<void> {
		if (!this.files.delete(chat)) await this.fetch(chat)
	}

	private async fetch(chat: string): Promise<void> {
		const { id } = this
		const had = this.files.get(chat)
		if (!had) this.files.set(chat, { changes: [], next: undefined, loaded: false, error: null })
		await this.take(id, chat, undefined, [])
	}

	/** The next page of one chat's files. */
	async more(chat: string): Promise<void> {
		const had = this.files.get(chat)
		if (had?.next !== undefined) await this.take(this.id, chat, had.next, had.changes)
	}

	/** Fetches a page and puts it after what is there. */
	private async take(id: string, chat: string, before: number | undefined, after: AgentChange[]): Promise<void> {
		let files: ChatFiles
		try {
			const page = await this.ports.api.changes(id, before, chat)
			files = { changes: [...after, ...page.changes], next: page.next, loaded: true, error: null }
		} catch (e) {
			// REPORT: said under the chat, whose files fetched so far stay.
			files = { changes: after, next: before, loaded: true, error: errorText(e, 'agent') }
		}
		// Closed, or another access opened, while it was fetched.
		if (id === this.id && this.files.has(chat)) this.files.set(chat, files)
	}
}

import type { Person } from '@oxidian/protocol'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import type { CommentsSettings } from '../../settings/settings'
import { authorLook, commentAuthor, type AuthorLook, type LocalAuthor, type StoredAuthor, type SyncIdentity } from './authors'
import { BuildGate, type BuildsSource } from './gate'
import { MentionAudience, type AudienceSource } from './mention-audience'
import { CommentsStore } from './store.svelte'

/*
	What every pane's comments share: the store, the build gate, who the user is, the people list, and what
	this device remembers (threads seen, panes with comments hidden). Built once by `index.ts` from Obsidian
	and sync; everything here reaches them only through `CommentsPorts`.
*/

/** What the shared state needs from Obsidian and sync. */
export interface CommentsPorts {
	settings(): CommentsSettings
	/** `SyncController.identity()`: null without sync. */
	identity(): SyncIdentity | null
	/** This device's display name and colour setting. */
	local(): LocalAuthor
	/** The vault's people (removed ones included); [] without sync. Rejects when the server can't be reached. */
	people(): Promise<Person[]>
	/** Sync's answers for the build gate; null without sync. */
	builds: BuildsSource | null
	/** Renders a message's Markdown into `el` (Obsidian's renderer); returns what unloads it. */
	render(el: HTMLElement, markdown: string, path: string): () => void
	/** Asks before something that loses work (`shared/confirm-choice.ts`). */
	confirm(choice: { title: string; message: string; confirm: string }): Promise<boolean>
	/** This device's own storage (`app.loadLocalStorage` / `saveLocalStorage`). */
	storage: { load(key: string): unknown; save(key: string, value: unknown): void }
	/** On a phone a gutter is always too narrow. */
	phone: boolean
	/** Who can't see the user's own files, for greying the `@` list; absent or null without sync. */
	audience?: AudienceSource | null
}

const SEEN_KEY = 'oxidian-comments-seen'
const HIDDEN_KEY = 'oxidian-comments-hidden'
/** How long a loaded people list is used before asking again. */
const PEOPLE_FRESH_MS = 5 * 60 * 1000

/** A record of strings read from storage, anything else dropped. */
function stringRecord(value: unknown): [string, string][] {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
	return Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
}

/** The comments feature's shared state. */
export class CommentsContext {
	readonly ports: CommentsPorts
	readonly gate: BuildGate
	readonly store: CommentsStore
	/** Who can't see which of the user's files (the `@` list greys them). */
	readonly audience: MentionAudience
	/** The vault's people, once loaded. */
	people = $state.raw<Person[]>([])
	/** Per thread, the newest message time seen on this device. */
	readonly seen: SvelteMap<string, string>
	/** The leaf ids of panes whose comments are hidden. */
	readonly hidden: SvelteSet<string>

	#peopleAt = 0
	#peopleLoading: Promise<void> | null = null

	constructor(ports: CommentsPorts) {
		this.ports = ports
		this.gate = new BuildGate(ports.builds)
		this.store = new CommentsStore({ author: () => this.me(), gate: (path) => this.gate.reason(path) })
		this.audience = new MentionAudience(ports.audience ?? null)
		this.seen = new SvelteMap(stringRecord(ports.storage.load(SEEN_KEY)))
		const hidden = ports.storage.load(HIDDEN_KEY)
		this.hidden = new SvelteSet(Array.isArray(hidden) ? hidden.filter((id): id is string => typeof id === 'string') : [])
	}

	get settings(): CommentsSettings {
		return this.ports.settings()
	}

	/** Who new comments are written as. */
	me = (): StoredAuthor => commentAuthor(this.ports.identity(), this.people, this.ports.local())

	/** How an author is shown: name, colour, and whether they left. Reactive on the people list. */
	look = (by: string, name: string): AuthorLook => authorLook({ by, name }, this.people, this.ports.local())

	/** Loads the people list unless it's fresh; a failure keeps the last list (or none). */
	refreshPeople = (): Promise<void> => {
		if (Date.now() - this.#peopleAt < PEOPLE_FRESH_MS) return Promise.resolve()
		this.#peopleLoading ??= this.ports
			.people()
			.then(
				(people) => {
					this.people = people
					this.#peopleAt = Date.now()
				},
				(error: unknown) => {
					// RECOVER: names fall back to the ones stored on each line, and colours to the worked-out ones.
					console.warn('Oxidian comments: could not load the people list', error)
				}
			)
			.finally(() => (this.#peopleLoading = null))
		return this.#peopleLoading
	}

	/** Marks a thread seen up to `at` (its newest message) on this device. */
	markSeen = (thread: string, at: string | undefined): void => {
		if (at === undefined || (this.seen.get(thread) ?? '') >= at) return
		this.seen.set(thread, at)
		this.ports.storage.save(SEEN_KEY, Object.fromEntries(this.seen))
	}

	/** Whether comments are shown in the pane with this leaf id (embeds, without one, always follow the setting). */
	shownIn = (pane: string | null): boolean => this.settings.enabled && (pane === null || !this.hidden.has(pane))

	/** Hides or shows comments in one pane, remembered on this device. */
	togglePane = (pane: string): void => {
		if (this.hidden.has(pane)) this.hidden.delete(pane)
		else this.hidden.add(pane)
		this.ports.storage.save(HIDDEN_KEY, [...this.hidden])
	}
}
